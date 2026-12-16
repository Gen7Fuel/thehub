const { randomUUID } = require('node:crypto');
const { DateTime } = require('luxon');
const { getPg } = require('../config/pg');
const Payable = require('../models/Payables');
// Rollback-only dependency for the paused Mongo Safe Sheet writers.
// const Safesheet = require('../models/Safesheet');
const { CashSummary } = require('../models/CashSummaryNew');
const Location = require('../models/Location');

const table = 'safesheet_ledger';
const dailyDepositCutoverDate = '2026-12-15';

async function findSafesheetLocation(site) {
  return await Location.findOne({ stationName: site }).select('timezone').lean()
    ?? await Location.findOne({ site }).select('timezone').lean();
}

async function getDailySafeBalances(siteId, from, to) {
  const result = await getPg().raw(`
    WITH daily AS (
      SELECT business_date, SUM(amount_cents) AS net,
        COALESCE(-SUM(amount_cents) FILTER (WHERE entry_type = 'bank_deposit'), 0) AS deposits
      FROM safesheet_ledger
      WHERE site_id = ? AND business_date <= ?::date
        AND entry_type <> 'initial_balance'
        AND reverses_entry_id IS NULL AND reversed_by_entry_id IS NULL
      GROUP BY business_date
    ), opening AS (
      SELECT COALESCE(SUM(net), 0) + COALESCE((
        SELECT amount_cents FROM safesheet_ledger WHERE site_id = ? AND entry_type = 'initial_balance'
      ), 0) AS balance
      FROM daily WHERE business_date < ?::date
    )
    SELECT business_date::text AS date,
      (balance + SUM(net) OVER (ORDER BY business_date)) / 100 AS "endOfDayBalance",
      deposits / 100 AS "bankDepositTotal"
    FROM daily CROSS JOIN opening
    WHERE business_date >= ?::date
    ORDER BY business_date
  `, [siteId, to, siteId, from, from]);
  return result.rows.map(({ date, endOfDayBalance, bankDepositTotal }) => ({
    date,
    endOfDayBalance: Number(endOfDayBalance),
    bankDepositTotal: Number(bankDepositTotal),
  }));
}

async function getBankDepositSlipKey(siteId, businessDate) {
  const entry = await getPg()(table)
    .where({ site_id: siteId, business_date: businessDate, entry_type: 'bank_deposit' })
    .where('amount_cents', '<', 0)
    .whereNull('reverses_entry_id').whereNull('reversed_by_entry_id')
    .whereNotNull('deposit_slip_key').whereNot('deposit_slip_key', '')
    .orderBy([{ column: 'effective_at', order: 'desc' }, { column: 'id', order: 'desc' }])
    .first('deposit_slip_key');
  return entry?.deposit_slip_key ?? null;
}

function nextPosting(row, actorId) {
  const { id, recorded_at, reverses_entry_id, reversed_by_entry_id, ...data } = row;
  return {
    ...data,
    posting_key: randomUUID(),
    source_revision: (BigInt(row.source_revision) + 1n).toString(),
    recorded_by: actorId == null ? null : String(actorId),
  };
}

async function reversePosting(trx, row, actorId) {
  const [reversal] = await trx(table).insert({
    ...nextPosting(row, actorId),
    amount_cents: (-BigInt(row.amount_cents)).toString(),
    reverses_entry_id: row.id,
  }).onConflict('reverses_entry_id').ignore().returning('id');
  return reversal;
}

function payablePostings(trx, payableId) {
  return trx(table).where({ source_type: 'payable', source_key: String(payableId), entry_type: 'expense_out' });
}

function lockPayable(trx, payableId) {
  return trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`safesheet:payable:${payableId}`]);
}

function payableExpense(payable, location) {
  const day = location?.timezone && DateTime.fromISO(payable.date, { zone: location.timezone });
  const cents = Math.round(payable.amount * 100);
  if (!location?._id || !day?.isValid || !Number.isSafeInteger(cents) || cents < 0) {
    throw new Error('Payable has an invalid location, business date, or amount');
  }
  return {
    site_id: String(location._id),
    entry_type: 'expense_out',
    amount_cents: -cents,
    business_date: payable.date,
    effective_at: day.startOf('day').toJSDate(),
    description: `Payout - ${payable.vendorName}`,
    source_type: 'payable',
    source_key: String(payable._id),
  };
}

async function postSafePayable(payable, actorId) {
  const location = payable.location;
  const sourceKey = String(payable._id);
  await getPg().transaction(async trx => {
    await lockPayable(trx, sourceKey);
    const saved = await Payable.findById(payable._id).lean();
    if (saved?.paymentMethod !== 'safe') return;
    await insertSafePayable(trx, saved, location, actorId);
  });
}

async function insertSafePayable(trx, payable, location, actorId) {
  const sourceKey = String(payable._id);
  if (await payablePostings(trx, sourceKey).first('id')) return;
  await trx(table).insert({
    ...payableExpense(payable, location),
    posting_key: `payable:${sourceKey}:expense_out`,
    recorded_by: actorId == null ? null : String(actorId),
  }).onConflict('posting_key').ignore();
}

async function reversePayablePostings(trx, payableId, actorId) {
  await lockPayable(trx, payableId);
  const originals = await payablePostings(trx, payableId)
    .whereNull('reverses_entry_id').whereNull('reversed_by_entry_id')
    .orderBy('id').forUpdate();
  for (const original of originals) await reversePosting(trx, original, actorId);
}

async function syncPayablePosting(payableId, actorId, { paymentMethodProvided, syncCashAccount }) {
  await getPg().transaction(async trx => {
    await lockPayable(trx, payableId);
    const payable = await Payable.findById(payableId).lean();
    if (!payable) return;
    if (payable.cashAccountId && syncCashAccount) await syncCashAccount(trx, payable, actorId);

    const active = payablePostings(trx, payableId)
      .whereNull('reverses_entry_id').whereNull('reversed_by_entry_id').orderBy('id').forUpdate();
    if (payable.paymentMethod !== 'safe') {
      for (const entry of await active) await reversePosting(trx, entry, actorId);
      // Mongo payout removal is paused after the PostgreSQL Safe Sheet cutover. Keep this block for rollback.
      // await Safesheet.updateMany(
      //   { 'entries.payableId': payableId },
      //   { $pull: { entries: { payableId } } },
      // );

      return;
    }

    const cents = Math.round(payable.amount * 100);
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Invalid payable amount');
    const changed = await active.clone().select('*', trx.raw('business_date::text AS posting_date'))
      .where(query => query.where('business_date', '<>', payable.date).orWhere('amount_cents', '<>', -cents));
    for (const { posting_date, ...entry } of changed) {
      const replacement = { ...nextPosting(entry, actorId), amount_cents: -cents };
      if (posting_date !== payable.date) {
        const site = await Location.findById(entry.site_id).select('timezone').lean();
        const day = site?.timezone && DateTime.fromISO(payable.date, { zone: site.timezone });
        if (!day?.isValid) throw new Error('Payable posting has an invalid site timezone or date');
        replacement.business_date = payable.date;
        replacement.effective_at = day.startOf('day').toJSDate();
        replacement.occurred_at = null;
      }
      if (!await reversePosting(trx, entry, actorId)) continue;
      await trx(table).insert(replacement);
    }

    // Mongo payout edits are paused after the PostgreSQL Safe Sheet cutover. Keep this block for rollback.
    // // Keep the original Safe Sheet's UTC-midnight representation of payable dates.
    // const date = new Date(`${payable.date}T00:00:00.000Z`);
    // const mongoUpdate = await Safesheet.updateMany(
    //   { 'entries.payableId': payableId },
    //   { $set: { 'entries.$[entry].date': date, 'entries.$[entry].cashExpenseOut': cents / 100 } },
    //   { arrayFilters: [{ 'entry.payableId': payableId }] },
    // );

    if (!paymentMethodProvided) return;

    const location = await Location.findById(payable.location).select('stationName timezone').lean();
    const posting = payableExpense(payable, location);
    if (!(await active).length) {
      const previous = await payablePostings(trx, payableId).orderBy('id', 'desc').first();
      await trx(table).insert({
        ...posting,
        source_revision: previous ? (BigInt(previous.source_revision) + 1n).toString() : 1,
        posting_key: randomUUID(),
        recorded_by: actorId == null ? null : String(actorId),
      });
    }
    // Mongo payout restoration is paused after the PostgreSQL Safe Sheet cutover. Keep this block for rollback.
    // if (mongoUpdate.matchedCount === 0) {
    //   await Safesheet.updateOne(
    //     { site: location.stationName },
    //     { $setOnInsert: { initialBalance: 0 } },
    //     { upsert: true },
    //   );
    //   await Safesheet.updateOne(
    //     { site: location.stationName, 'entries.payableId': { $ne: payableId } },
    //     { $push: { entries: { date, description: posting.description, cashExpenseOut: cents / 100, payableId } } },
    //   );
    // }

  });
}

async function dailyCashCents(site, businessDate) {
  const [result] = await CashSummary.aggregate([
    { $match: { site, businessDate } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$canadian_cash_collected', 0] } } } },
  ]);
  return Math.round(Number(result?.total ?? 0) * 100);
}

async function postDailyDeposit({ site, businessDate, findLegacyEntryId, actorId }) {
  const location = await findSafesheetLocation(site);
  const day = location?.timezone && DateTime.fromISO(businessDate, { zone: location.timezone });
  if (!day?.isValid) throw new Error('Daily Deposit has an invalid location or business date');

  const siteId = String(location._id);
  const sourceKey = `${siteId}:${businessDate}`;
  const source = { source_type: 'cash_summary', source_key: sourceKey };
  await getPg().transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`safesheet:cash-summary:${sourceKey}`]);
    // Read the saved shifts under the posting lock so a delayed request
    // cannot replace a newer total with a value it calculated earlier.
    const cents = await dailyCashCents(site, businessDate);
    if (!Number.isSafeInteger(cents)) throw new Error('Invalid Daily Deposit amount');
    const originals = trx(table).where({ site_id: siteId, entry_type: 'cash_in' })
      .whereNull('reverses_entry_id').orderBy('id', 'desc').forUpdate();
    let previous = await originals.clone().where(source).first();
    // Only pre-cutover business dates can have a backfilled Mongo deposit to claim.
    const legacyEntryId = !previous && businessDate < dailyDepositCutoverDate
      ? await findLegacyEntryId?.()
      : null;
    if (legacyEntryId) {
      previous = await originals.clone().where({
        legacy_entry_id: String(legacyEntryId), source_type: 'migration', business_date: businessDate,
      }).first();
      if (previous) {
        // Claim the imported cash leg of the exact Mongo Daily Deposit row.
        await trx(table).where({ id: previous.id }).update(source);
        Object.assign(previous, source);
      }
    }
    if (previous && previous.reversed_by_entry_id == null) {
      if (BigInt(previous.amount_cents) === BigInt(cents)) return;
      if (!await reversePosting(trx, previous, actorId)) throw new Error('Daily Deposit was concurrently voided');
    }
    await trx(table).insert({
      ...(previous ? nextPosting(previous, actorId) : {
        posting_key: `cash-summary:${sourceKey}`,
        recorded_by: actorId == null ? null : String(actorId),
      }),
      ...source,
      site_id: siteId,
      entry_type: 'cash_in',
      amount_cents: cents,
      business_date: businessDate,
      effective_at: day.endOf('day').toJSDate(),
      occurred_at: null,
      description: 'Daily Deposit',
    });
  });
}

module.exports = {
  findSafesheetLocation, getDailySafeBalances, getBankDepositSlipKey,
  nextPosting, reversePosting, lockPayable, insertSafePayable, postSafePayable, reversePayablePostings, syncPayablePosting,
  dailyCashCents, postDailyDeposit,
};
