/**
 * Run from backend/ after applying the Safe Sheet ledger migration.
 *   node manual/backfill-safesheet-ledger.js
 *   node manual/backfill-safesheet-ledger.js --apply
 *
 * The default dry run reads only MongoDB. Apply is an insert-only snapshot
 * import and will skip previously imported posting keys on a rerun. Use an
 * unchanged source snapshot when retrying. Reruns do not sync edits or deletes.
 * Use --legacy-timezone=Zone/Name if the API that wrote the old Daily
 * Deposits used a timezone other than UTC.
 */
const mongoose = require('mongoose');
const { DateTime } = require('luxon');
const { getPg } = require('../config/pg');
const Safesheet = require('../models/Safesheet');
const Location = require('../models/Location');

const labels = {
  initial_balance: 'Initial Balance',
  cash_in: 'Cash In',
  expense_out: 'Expense Out',
  bank_deposit: 'Bank Deposit',
};
const batchSize = 500;

function cents(value, context) {
  // Match the legacy running balance's rounding before applying the sign.
  const result = Math.round((value ?? 0) * 100);
  if ((value != null && typeof value !== 'number') || !Number.isSafeInteger(result)) {
    throw new Error(`Invalid amount for ${context}`);
  }
  return result;
}

function localDateTime(date, zone, context) {
  const value = DateTime.fromJSDate(date, { zone });
  if (!value.isValid) throw new Error(`Invalid date or timezone for ${context}`);
  return value;
}

function normalizeName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function indexLocations(locations) {
  const byName = new Map();
  for (const location of locations) {
    for (const name of new Set([location.stationName, location.site].map(normalizeName))) {
      if (!name) continue;
      byName.set(name, byName.has(name) ? null : location);
    }
  }
  return byName;
}

function translateSheet(sheet, location, legacyTimezone) {
  const siteId = String(location._id);
  const importKey = `safesheet:${sheet._id}`;
  const timezone = location.timezone;
  const movements = [];
  for (const entry of sheet.entries ?? []) {
    if (!entry._id) throw new Error(`Missing entry ID for ${sheet.site}`);
    const entryId = String(entry._id);
    const key = `${importKey}:${entryId}`;
    const when = localDateTime(entry.date, timezone, key);
    const legacyWhen = when.setZone(legacyTimezone);
    // The Cash Summary writers used the last millisecond of the legacy
    // server's calendar day. A manually entered label alone is inconclusive.
    const dailyDeposit = entry.description === 'Daily Deposit' &&
      entry.date.getTime() === legacyWhen.endOf('day').toMillis();
    const dateOnly = dailyDeposit || !!entry.payableId;
    // Payables supplied a YYYY-MM-DD string, which Mongo cast to UTC midnight.
    const businessDate = entry.payableId
      ? when.toUTC().toISODate()
      : (dailyDeposit ? legacyWhen : when).toISODate();
    const businessDay = DateTime.fromISO(businessDate, { zone: timezone });
    const effective = dailyDeposit ? businessDay.endOf('day')
      : dateOnly ? businessDay.startOf('day') : when;
    const amounts = [
      ['cash_in', cents(entry.cashIn, key)],
      ['expense_out', -cents(entry.cashExpenseOut, key)],
      ['bank_deposit', -cents(entry.cashDepositBank, key)],
    ];
    const populated = amounts.filter(([, amount]) => amount !== 0);
    // Keep existing zero-value rows, including Daily Deposits reset to zero.
    const zeroType = entry.payableId ? 'expense_out'
      : (entry.photo || entry.assignedDate) ? 'bank_deposit' : 'cash_in';
    const assignedDate = entry.assignedDate || null;
    if (assignedDate && (!/^\d{4}-\d{2}-\d{2}$/.test(assignedDate) ||
        !DateTime.fromISO(assignedDate).isValid)) {
      throw new Error(`Invalid assigned date for ${key}`);
    }
    for (const [entryType, amount] of populated.length ? populated : [[zeroType, 0]]) {
      const payable = entryType === 'expense_out' && entry.payableId;
      movements.push({
        site_id: siteId,
        entry_type: entryType,
        amount_cents: amount,
        business_date: businessDate,
        effective_at: effective.toJSDate(),
        occurred_at: dateOnly ? null : when.toJSDate(),
        assigned_date: entryType === 'bank_deposit' ? assignedDate : null,
        description: entry.description?.trim() ? entry.description : labels[entryType],
        deposit_slip_key: entryType === 'bank_deposit' ? entry.photo || null : null,
        source_type: payable ? 'payable' : 'migration',
        source_key: payable ? String(entry.payableId) : key,
        posting_key: `${key}:${entryType}`,
        recorded_at: entry.createdAt ?? entry.date,
        legacy_entry_id: entryId,
      });
    }
  }

  const firstDate = movements.reduce((first, row) => (
    first === null || row.business_date < first ? row.business_date : first
  ), null);
  const openingDay = firstDate
    ? DateTime.fromISO(firstDate, { zone: timezone }).startOf('day')
    : localDateTime(sheet.createdAt ?? sheet._id.getTimestamp(), timezone, sheet.site).startOf('day');

  return [{
    site_id: siteId,
    entry_type: 'initial_balance',
    amount_cents: cents(sheet.initialBalance, sheet.site),
    business_date: openingDay.toISODate(),
    effective_at: openingDay.toJSDate(),
    description: labels.initial_balance,
    source_type: 'migration',
    source_key: importKey,
    posting_key: `${importKey}:initial_balance`,
    recorded_at: sheet.createdAt ?? openingDay.toJSDate(),
  }, ...movements];
}

class SafeSheetBackfillError extends Error {}

async function importSheets(sheets, locations, legacyTimezone, trx, onSite = console.log) {
  const seenSiteIds = new Set();
  let inserted = 0;
  let totalRows = 0;
  for await (const sheet of sheets) {
    const location = locations.get(normalizeName(sheet.site));
    if (!location) throw new SafeSheetBackfillError(`Missing or ambiguous Location for Safe Sheet "${sheet.site}".`);
    const siteId = String(location._id);
    if (seenSiteIds.has(siteId)) throw new SafeSheetBackfillError(`Multiple Safe Sheets map to Location ${siteId}.`);
    seenSiteIds.add(siteId);

    let rows;
    try {
      rows = translateSheet(sheet, location, legacyTimezone);
    } catch (error) {
      throw new SafeSheetBackfillError(`Could not translate "${sheet.site}": ${error.message}`, { cause: error });
    }
    totalRows += rows.length;
    const closingCents = rows.reduce((total, row) => total + BigInt(row.amount_cents), 0n);
    onSite(`${sheet.site} (${siteId}): ${rows.length} rows, closing balance ${closingCents} cents.`);
    if (!trx) continue;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const saved = await trx('safesheet_ledger')
        .insert(rows.slice(offset, offset + batchSize))
        .onConflict('posting_key').ignore()
        .returning('id').catch(error => {
          if (error.constraint === 'safesheet_ledger_initial_balance_idx') {
            throw new SafeSheetBackfillError(`"${sheet.site}" already has an opening balance under a different posting key. Compare its PostgreSQL and Mongo opening balances before retrying.`, { cause: error });
          }
          throw error;
        });
      inserted += saved.length;
    }
  }
  return { inserted, totalRows, sites: seenSiteIds.size };
}

async function backfillSafeSheetLedger({ apply = false, legacyTimezone = 'UTC', onSite } = {}) {
  if (!DateTime.now().setZone(legacyTimezone).isValid) throw new Error('Invalid legacy timezone');
  const locations = indexLocations(await Location.find().select('stationName site timezone').lean());
  const sheets = Safesheet.find().sort({ site: 1, _id: 1 }).lean().cursor();
  try {
    if (!apply) return await importSheets(sheets, locations, legacyTimezone, undefined, onSite);
    return await getPg().transaction(async trx => {
      await trx.raw("SELECT pg_advisory_xact_lock(hashtext('safesheet-ledger-backfill'))");
      return importSheets(sheets, locations, legacyTimezone, trx, onSite);
    });
  } finally {
    await sheets.close();
  }
}

async function run(args) {
  const [zoneArg] = args.filter((arg) => arg.startsWith('--legacy-timezone='));
  if (args.some((arg) => arg !== '--apply' && arg !== zoneArg)) {
    throw new Error('Usage: node manual/backfill-safesheet-ledger.js [--apply] [--legacy-timezone=Zone/Name]');
  }
  const apply = args.includes('--apply');
  const legacyTimezone = zoneArg === undefined ? 'UTC' : zoneArg.slice('--legacy-timezone='.length);
  if (!DateTime.now().setZone(legacyTimezone).isValid) throw new Error('Invalid legacy timezone');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');

  const db = apply ? getPg() : null;
  try {
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    console.log(`${apply ? 'Apply' : 'Dry run'} (legacy Daily Deposit timezone: ${legacyTimezone})`);
    const result = await backfillSafeSheetLedger({ apply, legacyTimezone });
    console.log(`Mapped ${result.totalRows} ledger rows across ${result.sites} sites.`);
    if (apply) {
      console.log(`Inserted ${result.inserted}; skipped ${result.totalRows - result.inserted} existing posting keys.`);
    }
  } finally {
    await Promise.all([db?.destroy(), mongoose.disconnect()]);
  }
}

if (require.main === module) {
  require('dotenv').config({ quiet: true });
  run(process.argv.slice(2)).catch((error) => {
    console.error('Safe Sheet ledger backfill failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { indexLocations, translateSheet, importSheets, backfillSafeSheetLedger, SafeSheetBackfillError };
