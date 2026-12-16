const { randomUUID } = require('node:crypto');
const { DateTime } = require('luxon');
const Location = require('../models/Location');

const entries = 'cash_account_entries';
const fundingSources = { safe: 'Safe', till: 'Till', bank: 'Bank' };
const cashMethods = Object.keys(fundingSources);
const invalid = message => Object.assign(new Error(message), { status: 400 });

function hasPayableSiteAccess(user, location) {
  return [location.stationName, location.site].filter(Boolean).some(name =>
    name === user.stationName || name === user.site ||
    (user.site_access instanceof Map ? user.site_access.get(name) : user.site_access?.[name]) === true);
}

function fundingAccounts(db, siteId) {
  return db('cash_accounts as account').where({ 'account.site_id': String(siteId), 'account.is_active': true })
    .whereExists(db('cash_account_columns as column').select(1)
      .whereColumn('column.account_id', 'account.id').where({ 'column.balance_effect': 'in', 'column.is_active': true }))
    .whereNotExists(db('cash_account_columns as column').select(1)
      .whereColumn('column.account_id', 'account.id').where('column.balance_effect', 'in')
      .groupBy('column.account_id').havingRaw('count(*) > 1'));
}

function payableProofs(images) {
  if (!Array.isArray(images) || images.some(key =>
    typeof key !== 'string' || !/^[\w.-]{1,255}$/.test(key) || key === '.' || key === '..')) {
    throw invalid('Invalid proof file.');
  }
  return images;
}

async function syncPayableCashAccount(trx, payable, actorId, { location, account, deleting = false } = {}) {
  const payableId = String(payable._id);
  const original = await trx(`${entries} as entry`).where('entry.payable_id', payableId)
    .whereNull('entry.reverses_entry_id')
    .whereNotExists(trx(`${entries} as reversal`).select(1).whereColumn('reversal.reverses_entry_id', 'entry.id'))
    .select('entry.*', trx.raw('entry.business_date::text AS posting_date')).first();
  const actor = String(actorId);
  if (deleting && !original) return;

  let replacement;
  if (!deleting) {
    if (!cashMethods.includes(payable.paymentMethod)) throw invalid('Cash Account funding requires Safe, Till, or Bank.');
    location ??= await Location.findById(payable.location).select('timezone').lean();
    const day = location?.timezone && DateTime.fromISO(payable.date, { zone: location.timezone });
    const cents = Math.round(payable.amount * 100);
    if (!day?.isValid || !Number.isSafeInteger(cents) || cents <= 0) throw invalid('Enter a valid date and positive funding amount.');
    const proofs = payableProofs(payable.images ?? []);
    let columnId = original?.account_column_id;
    if (!columnId) {
      account ??= await fundingAccounts(trx, location._id).where('account.id', payable.cashAccountId)
        .forUpdate().first('account.id');
      if (!account) throw invalid('Select an active Cash Account with one Cash In column for this site.');
      const column = await trx('cash_account_columns').where({
        account_id: account.id, balance_effect: 'in', is_active: true,
      }).first();
      if (!column) throw invalid('The Cash In column is unavailable.');
      if (column.proof_required && !proofs.length) throw invalid('Attach proof for this Cash Account.');
      columnId = column.id;
    }
    const proof = proofs[0] ?? null;
    const description = `Funding from ${fundingSources[payable.paymentMethod]}`;
    if (original && original.posting_date === payable.date && Number(original.amount_cents) === cents &&
      original.description === description && original.proof_file_key === proof) return;
    replacement = {
      account_id: payable.cashAccountId, account_column_id: columnId, payable_id: payableId,
      amount_cents: cents, balance_delta_cents: cents,
      business_date: payable.date, effective_at: day.startOf('day').toJSDate(),
      description, proof_file_key: proof, recorded_by: actor,
    };
  }

  const key = `cash-account-payable:${payableId}:${randomUUID()}`;
  if (original) {
    const { id, posting_date, recorded_at, ...entry } = original;
    await trx(entries).insert({
      ...entry, balance_delta_cents: (-BigInt(entry.balance_delta_cents)).toString(),
      posting_key: deleting ? `cash-account-delete:payable:${payableId}:${id}` : `${key}:reversal`,
      reverses_entry_id: id, recorded_by: actor,
    });
  }
  if (replacement) await trx(entries).insert({ ...replacement, posting_key: key });
}

module.exports = { cashMethods, fundingAccounts, hasPayableSiteAccess, payableProofs, syncPayableCashAccount };
