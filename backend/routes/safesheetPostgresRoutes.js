const express = require('express');
const { randomUUID } = require('node:crypto');
const { DateTime } = require('luxon');
const { getPg } = require('../config/pg');
const { requirePermission, requireAnyPermission } = require('../utils/requirePermission');
const { logChange } = require('../middleware/changeLogger');
const Maintenance = require('../models/Maintenance');
const { backfillSafeSheetLedger, SafeSheetBackfillError } = require('../manual/backfill-safesheet-ledger');
const { findSafesheetLocation, getDailySafeBalances, nextPosting, reversePosting } = require('../services/safesheetLedger');

const router = express.Router();
const table = 'safesheet_ledger';
const permission = 'accounting.safesheet';
const canAssignDate = requirePermission(`${permission}.setAssignedDate`);
const amountFields = [
  ['cashIn', 'cash_in', 1],
  ['cashExpenseOut', 'expense_out', -1],
  ['cashDepositBank', 'bank_deposit', -1],
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function handle(handler) {
  return async (req, res) => {
    try {
      const name = req.params.site ?? req.body?.site;
      if (typeof name !== 'string' || !name.trim()) fail(400, 'Site is required');
      const site = await findSafesheetLocation(name);
      if (!site) return res.status(404).json({ error: 'Site not found' });
      const now = DateTime.now().setZone(site.timezone);
      if (!now.isValid) return res.status(422).json({ error: 'Site timezone is invalid' });
      await handler(req, res, String(site._id), now);
    } catch (err) {
      if (!err.status) console.error('PostgreSQL Safe Sheet:', err);
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Safe Sheet request failed' });
    }
  };
}

function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    DateTime.fromISO(value).isValid;
}

function balanceRange(query, now) {
  const from = isDay(query.from) ? query.from : now.minus({ days: 6 }).toISODate();
  const to = isDay(query.to) ? query.to : now.toISODate();
  if (from > to) fail(400, 'Start date must be on or before end date');
  return { from, to };
}

const canReadDailyBalances = requireAnyPermission(['dashboard', 'accounting.cashSummary.overShortReport']);
router.get('/site/:site/daily-balances', canReadDailyBalances, handle(async (req, res, siteId, now) => {
  const { from, to } = balanceRange(req.query, now);
  res.json({ data: await getDailySafeBalances(siteId, from, to) });
}));

const canManageSites = requirePermission('settings');
router.post('/backfill', canManageSites, requirePermission('settings.maintenance'), async (req, res) => {
  const logs = [];
  try {
    const { apply } = req.body ?? {};
    if (typeof apply !== 'boolean') return res.status(400).json({ error: 'Specify whether to apply the backfill.' });
    if (!await Maintenance.exists({ status: 'ongoing' })) {
      return res.status(409).json({ error: 'Start maintenance mode before running the Safe Sheet backfill.' });
    }
    const result = await backfillSafeSheetLedger({ apply, onSite: line => logs.push(line) });
    if (apply) {
      await logChange(req, {
        action: 'create', resourceType: 'safesheet', resourceStore: 'postgresql',
        success: true, statusCode: 200, source: 'settings.safesheet-backfill',
        message: `Safe Sheet backfill inserted ${result.inserted} rows across ${result.sites} sites`,
        after: result,
      });
    }
    res.json({ ...result, logs });
  } catch (error) {
    console.error('Safe Sheet ledger backfill failed:', error);
    const message = error instanceof SafeSheetBackfillError ? error.message
      : error.code === '42P01' ? 'The Safe Sheet ledger table is unavailable. Check that the PostgreSQL migration was applied.'
      : 'Safe Sheet backfill failed. Check the backend logs for details.';
    res.status(error instanceof SafeSheetBackfillError ? 409 : 500).json({ error: message, details: { logs } });
  }
});

router.get('/:site', canManageSites, handle(async (req, res, siteId) => {
  const opening = await getPg()(table).where({ site_id: siteId, entry_type: 'initial_balance' }).first('id');
  res.json({ exists: !!opening });
}));

router.post('/', canManageSites, handle(async (req, res, siteId, now) => {
  const { initialBalance = 0, site } = bodyOf(req, ['site', 'initialBalance']);
  const amount = inputMoney(initialBalance, 'initial balance');
  const db = getPg();
  const { first_day: firstDay } = await db(table).where({ site_id: siteId })
    .first(db.raw('MIN(business_date)::text AS first_day'));
  const today = now.toISODate();
  const businessDate = firstDay && firstDay < today ? firstDay : today;
  const [opening] = await db(table).insert({
    site_id: siteId,
    entry_type: 'initial_balance',
    amount_cents: amount,
    business_date: businessDate,
    effective_at: DateTime.fromISO(businessDate, { zone: now.zone }).startOf('day').toJSDate(),
    description: 'Initial Balance',
    source_type: 'safesheet',
    source_key: siteId,
    posting_key: `safesheet:${siteId}:initial_balance`,
    recorded_by: String(req.user._id),
  }).onConflict(db.raw("(site_id) WHERE entry_type = 'initial_balance'")).ignore().returning('*');
  if (!opening) fail(409, 'Safe Sheet already has an initial balance');

  await logChange(req, {
    action: 'create',
    resourceType: 'safesheet',
    resourceId: opening.id,
    resourceStore: 'postgresql',
    success: true,
    statusCode: 201,
    source: 'settings.sites',
    resourceLabel: site,
    after: opening,
  });
  res.status(201).json({ _id: siteId, site, initialBalance: amount / 100 });
}));

router.use(requirePermission(permission));

function inputMoney(value, field) {
  const cents = Math.round(value * 100);
  if (typeof value !== 'number' || !Number.isSafeInteger(cents)) fail(400, `Invalid ${field} amount`);
  return cents;
}

function textValue(value, field) {
  if (typeof value !== 'string' || value.includes('\0')) fail(400, `Invalid ${field}`);
  return value;
}

function bodyOf(req, allowedFields) {
  const body = req.body;
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).some(field => !allowedFields.includes(field))) {
    fail(400, 'Invalid entry fields');
  }
  return body;
}

function audit(req, action, entryId, before, after, statusCode = 200) {
  return logChange(req, {
    action,
    resourceType: 'safesheet-entry',
    resourceId: entryId,
    resourceStore: 'postgresql',
    success: true,
    statusCode,
    source: 'safesheet-postgres.page',
    resourceLabel: req.params.site,
    before,
    after,
  });
}

// A legacy Mongo row can have multiple movements. Present those movements
// together so the page can compare and edit the same row shape on either API.
router.get('/site/:site', handle(async (req, res, siteId, now) => {
  const { from, to } = balanceRange(req.query, now);

  const result = await getPg().raw(`
    WITH scoped AS (
      SELECT id, entry_type, amount_cents, business_date, effective_at, assigned_date, deposit_slip_key,
        COALESCE('legacy:' || legacy_entry_id, 'entry:' || source_key) AS entry_key,
        reverses_entry_id IS NULL AND reversed_by_entry_id IS NULL AS active
      FROM safesheet_ledger WHERE site_id = ? AND entry_type <> 'initial_balance'
    ), grouped AS (
      SELECT entry_key,
        MIN(id) AS sort_id,
        MIN(id) FILTER (WHERE active) AS first_active_id,
        MIN(business_date) FILTER (WHERE active) AS business_date,
        MIN(effective_at) FILTER (WHERE active) AS effective_at,
        MAX(assigned_date) FILTER (WHERE active AND entry_type = 'bank_deposit') AS assigned_date,
        MAX(deposit_slip_key) FILTER (WHERE active AND entry_type = 'bank_deposit') AS photo,
        COALESCE(SUM(amount_cents) FILTER (WHERE active AND entry_type = 'cash_in'), 0) AS cash_in,
        COALESCE(-SUM(amount_cents) FILTER (WHERE active AND entry_type = 'expense_out'), 0) AS expense_out,
        COALESCE(-SUM(amount_cents) FILTER (WHERE active AND entry_type = 'bank_deposit'), 0) AS bank_deposit,
        SUM(amount_cents) FILTER (WHERE active) AS net
      FROM scoped
      GROUP BY entry_key
      HAVING COUNT(*) FILTER (WHERE active) > 0
    ), dated AS (
      SELECT *, CASE WHEN ? THEN COALESCE(assigned_date, business_date)
                     ELSE business_date END AS sort_date
      FROM grouped
    ), totals AS (
      SELECT COALESCE((SELECT amount_cents FROM safesheet_ledger WHERE site_id = ? AND entry_type = 'initial_balance'), 0)
        AS initial, COALESCE(SUM(net) FILTER (WHERE sort_date < ?::date), 0) AS prior
      FROM dated
    ), visible AS (
      SELECT dated.*, initial + prior + SUM(net) OVER (ORDER BY sort_date, effective_at, sort_id) AS balance
      FROM dated CROSS JOIN totals WHERE sort_date BETWEEN ?::date AND ?::date
    )
    SELECT initial, (initial + prior) AS opening,
      COALESCE((SELECT balance FROM visible ORDER BY sort_date DESC, effective_at DESC, sort_id DESC LIMIT 1),
               initial + prior) AS closing,
      COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT(
        '_id', entry_key, 'date', visible.effective_at, 'businessDate', visible.business_date,
        'assignedDate', visible.assigned_date, 'description', detail.description, 'photo', photo,
        'cashIn', cash_in / 100, 'cashExpenseOut', expense_out / 100,
        'cashDepositBank', bank_deposit / 100, 'cashOnHandSafe', balance / 100
      ) ORDER BY sort_date, visible.effective_at, sort_id)
        FROM visible JOIN safesheet_ledger AS detail ON detail.id = visible.first_active_id), '[]'::json) AS entries
    FROM totals
  `, [siteId, req.query.sortAssigned === 'true', siteId, from, from, to]);

  const { initial, opening, closing, entries } = result.rows[0];
  res.json({
    _id: siteId, site: req.params.site, from, to, entries,
    today: now.toISODate(),
    initialBalance: Number(initial) / 100,
    openingBalance: Number(opening) / 100,
    closingBalance: Number(closing) / 100,
  });
}));

router.post('/site/:site/entries', handle(async (req, res, siteId, now) => {
  const body = bodyOf(req, ['date', 'description', ...amountFields.map(([field]) => field)]);
  const occurred = typeof body.date === 'string'
    ? DateTime.fromISO(body.date, { zone: now.zone })
    : DateTime.invalid('missing date');
  if (!occurred.isValid) fail(400, 'Invalid entry date');
  const description = textValue(body.description, 'description').trim();
  if (!description) fail(400, 'Description is required');

  const sourceKey = randomUUID();
  const rows = amountFields.flatMap(([field, type, sign]) => {
    const amount = Object.hasOwn(body, field) ? inputMoney(body[field], field) : 0;
    if (!amount) return [];
    return [{
      site_id: siteId,
      entry_type: type,
      amount_cents: sign * amount,
      business_date: occurred.toISODate(),
      effective_at: occurred.toJSDate(),
      occurred_at: occurred.toJSDate(),
      description,
      source_type: 'safesheet',
      source_key: sourceKey,
      posting_key: `safesheet:${sourceKey}:${type}`,
      recorded_by: String(req.user._id),
    }];
  });
  if (!rows.length) fail(400, 'At least one amount is required');

  const saved = await getPg()(table).insert(rows).returning('*');
  const entryId = `entry:${sourceKey}`;
  await audit(req, 'create', entryId, null, saved, 201);
  res.status(201).json({ _id: entryId });
}));

// All mutations to the same page row share one lock, including edits to
// different movements that originated from the same legacy row.
async function withEntry(siteId, entryId, mutate) {
  const match = /^(legacy|entry):([a-f0-9:-]+)$/i.exec(entryId);
  if (!match) fail(404, 'Entry not found');
  const [, kind, key] = match;
  return getPg().transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`safesheet:${siteId}:${entryId}`]);
    const rows = await trx(table)
      .where({ site_id: siteId, [kind === 'legacy' ? 'legacy_entry_id' : 'source_key']: key })
      .modify(query => {
        if (kind === 'entry') query.whereIn('source_type', ['safesheet', 'payable', 'cash_summary']).whereNull('legacy_entry_id');
      })
      .whereNot('entry_type', 'initial_balance')
      .orderBy('id')
      .forUpdate();
    if (!rows.length) fail(404, 'Entry not found');
    const reversedIds = new Set(rows.map(row => row.reverses_entry_id));
    const active = rows.filter(row => row.reverses_entry_id === null &&
      row.reversed_by_entry_id == null && !reversedIds.has(row.id));
    return mutate(trx, active);
  });
}

router.put('/site/:site/entries/:entryId', (req, res, next) => (
  Object.hasOwn(req.body ?? {}, 'assignedDate') ? canAssignDate(req, res, next) : next()
), handle(async (req, res, siteId) => {
  const entryId = req.params.entryId;
  const body = bodyOf(req, ['description', 'photo', 'assignedDate', ...amountFields.map(([field]) => field)]);
  const metadata = {};
  if (Object.hasOwn(body, 'description')) metadata.description = textValue(body.description, 'description');
  if (Object.hasOwn(body, 'photo')) metadata.deposit_slip_key = body.photo === null ? null : textValue(body.photo, 'photo');
  if (Object.hasOwn(body, 'assignedDate')) {
    if (body.assignedDate !== null && !isDay(body.assignedDate)) fail(400, 'Invalid assigned date');
    metadata.assigned_date = body.assignedDate;
  }

  const result = await withEntry(siteId, entryId, async (trx, active) => {
    if (!active.length) fail(404, 'Entry has been voided');
    if ((Object.hasOwn(metadata, 'assigned_date') || Object.hasOwn(metadata, 'deposit_slip_key')) &&
        !active.some(row => row.entry_type === 'bank_deposit')) {
      fail(400, 'Only bank deposits can have a slip or assigned date');
    }
    const after = [];
    for (const [field, type, sign] of amountFields) {
      const row = active.find(item => item.entry_type === type);
      const hasAmount = Object.hasOwn(body, field);
      if (!row && !hasAmount) continue;
      const amount = hasAmount ? String(sign * inputMoney(body[field], field)) : row.amount_cents;
      if (!row && amount === '0') continue;
      const changes = type === 'bank_deposit' ? metadata :
        Object.hasOwn(metadata, 'description') ? { description: metadata.description } : {};
      if (row && row.amount_cents === amount) {
        if (Object.keys(changes).length) {
          const [updated] = await trx(table).where({ id: row.id }).update(changes).returning('*');
          after.push(updated);
        } else after.push(row);
        continue;
      }
      if (row && !await reversePosting(trx, row, req.user._id)) fail(409, 'Entry has already been voided');
      const [replacement] = await trx(table).insert({
        ...nextPosting(row ?? active[0], req.user._id),
        entry_type: type,
        amount_cents: amount,
        ...(!row && { assigned_date: null, deposit_slip_key: null }),
        ...changes,
      }).returning('*');
      after.push(replacement);
    }
    return { before: active, after };
  });
  await audit(req, 'update', entryId, result.before, result.after);
  res.json({ _id: entryId });
}));

router.delete('/site/:site/entries/:entryId', requirePermission(`${permission}.deleteEntry`),
  handle(async (req, res, siteId) => {
    const entryId = req.params.entryId;
    const voided = await withEntry(siteId, entryId, async (trx, active) => {
      for (const row of active) await reversePosting(trx, row, req.user._id);
      return active;
    });
    if (voided.length) await audit(req, 'delete', entryId, voided, { voided: true });
    res.json({ _id: entryId });
  }));

module.exports = router;
