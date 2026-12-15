const express = require('express');
const { randomUUID } = require('node:crypto');
const { DateTime } = require('luxon');
const { getPg } = require('../config/pg');
const { requirePermission } = require('../utils/requirePermission');
const { findSafesheetLocation } = require('../services/safesheetLedger');
const { logChange } = require('../middleware/changeLogger');
const User = require('../models/User');

const router = express.Router();
const accounts = 'cash_accounts';
const columns = 'cash_account_columns';
const entries = 'cash_account_entries';
const manageAccounts = 'accounting.cashAccount.manageAccounts';
const manage = requirePermission(manageAccounts);
router.use(requirePermission('accounting.cashAccount'));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function id(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    fail(400, 'Invalid account or column ID.');
  }
  return value;
}

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || value.includes('\0')) {
    fail(400, 'Enter a name of 1 to 100 characters.');
  }
  return value.trim();
}

function money(value) {
  if (!Number.isSafeInteger(value)) fail(400, 'Enter a valid amount in cents.');
  return value;
}

function day(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !DateTime.fromISO(value).isValid) {
    fail(400, 'Enter a valid business date.');
  }
  return value;
}

function handle(handler) {
  return async (req, res) => {
    try {
      const name = req.query.site;
      if (typeof name !== 'string' || !name.trim()) fail(400, 'Choose a site.');
      const access = req.user.site_access;
      const allowed = access instanceof Map ? access.get(name) : access?.[name];
      if (name !== req.user.stationName && name !== req.user.site && allowed !== true) {
        fail(403, 'You do not have access to this site.');
      }
      const location = await findSafesheetLocation(name);
      if (!location) fail(404, 'Site not found.');
      const now = DateTime.now().setZone(location.timezone);
      if (!now.isValid) fail(422, 'The site timezone is invalid.');
      await handler(req, res, String(location._id), now);
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'An account or column already uses this name.' });
      if (!error.status) console.error('Cash Accounts:', error);
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Cash Accounts request failed.' });
    }
  };
}

router.get('/', handle(async (_req, res, siteId) => {
  const db = getPg();
  const rows = await db(accounts).where({ site_id: siteId }).orderBy('name');
  const accountColumns = await db(columns).whereIn('account_id', rows.map(row => row.id)).orderBy(['display_order', 'id']);
  const byAccount = new Map(rows.map(row => [row.id, { ...row, columns: [] }]));
  for (const column of accountColumns) byAccount.get(column.account_id).columns.push(column);
  res.json([...byAccount.values()]);
}));

async function saveAccount(req, res, siteId, accountId) {
  const input = req.body ?? {};
  const name = label(input.name);
  if (typeof input.isActive !== 'boolean' || !Array.isArray(input.columns) ||
      !input.columns.length || input.columns.length > 50) {
    fail(400, 'Set the account status and configure 1 to 50 columns.');
  }
  const definitions = input.columns.map((column, index) => {
    if (!column || !['in', 'out', 'none'].includes(column.balanceEffect) ||
        typeof column.proofRequired !== 'boolean' || typeof column.isActive !== 'boolean' ||
        (column.manualEntryEnabled !== undefined && typeof column.manualEntryEnabled !== 'boolean')) {
      fail(400, 'Set each column’s direction, proof requirement, status, and manual entry option.');
    }
    return {
      id: column.id === undefined ? undefined : id(column.id),
      name: label(column.name),
      balance_effect: column.balanceEffect,
      proof_required: column.proofRequired,
      is_active: column.isActive,
      ...(column.manualEntryEnabled !== undefined && { manual_entry_enabled: column.manualEntryEnabled }),
      display_order: index,
    };
  });
  for (const effect of ['in', 'out']) {
    const cashColumns = definitions.filter(column => column.balance_effect === effect);
    if (cashColumns.length > 1 || cashColumns.some(column => !column.is_active)) {
      fail(400, 'Use at most one Cash In and one Cash Out column. Both must be active.');
    }
  }
  const actor = String(req.user._id);
  const result = await getPg().transaction(async trx => {
    const scope = { id: accountId, site_id: siteId };
    const before = accountId ? await trx(accounts).where(scope).forUpdate().first() : null;
    if (accountId && !before) fail(404, 'Cash account not found.');
    if (before?.opening_balance_set_at && input.openingBalanceCents !== undefined) {
      fail(409, 'The initial balance has already been set.');
    }
    const changes = { name, is_active: input.isActive };
    if (input.openingBalanceCents !== undefined) {
      changes.opening_balance_cents = money(input.openingBalanceCents);
      changes.opening_balance_set_at = trx.fn.now();
      changes.opening_balance_set_by = actor;
    }
    const [account] = accountId
      ? await trx(accounts).where(scope).update(changes).returning('*')
      : await trx(accounts).insert({ ...changes, site_id: siteId, created_by: actor }).returning('*');
    const existing = await trx(columns).where({ account_id: account.id });
    const submittedIds = definitions.flatMap(column => column.id ? [column.id] : []);
    const known = new Set(existing.map(column => column.id));
    if (new Set(submittedIds).size !== submittedIds.length || submittedIds.some(columnId => !known.has(columnId)) ||
        existing.some(column => !submittedIds.includes(column.id))) {
      fail(400, 'Keep existing columns in the account and deactivate any you no longer use.');
    }
    // The unique name index also allows an editor to swap two column names.
    for (const column of existing) {
      const definition = definitions.find(item => item.id === column.id);
      if (definition.name !== column.name) {
        await trx(columns).where({ id: column.id }).update({ name: '!rename:' + randomUUID() });
      }
    }
    for (const { id: columnId, ...definition } of definitions) {
      if (columnId) await trx(columns).where({ account_id: account.id, id: columnId }).update(definition);
      else await trx(columns).insert({ account_id: account.id, ...definition });
    }
    return { before: before ? { ...before, columns: existing } : null, after: {
      ...account, columns: await trx(columns).where({ account_id: account.id }).orderBy(['display_order', 'id']),
    } };
  });
  const status = accountId ? 200 : 201;
  await logChange(req, {
    action: accountId ? 'update' : 'create', resourceType: 'cash-account', resourceStore: 'postgresql',
    resourceId: result.after.id, success: true, statusCode: status, source: 'cash-accounts.manage',
    before: result.before, after: result.after, resourceLabel: name,
  });
  res.status(status).json(result.after);
}

router.post('/', manage, requirePermission(`${manageAccounts}.add`),
  handle((req, res, siteId) => saveAccount(req, res, siteId)));
router.put('/:id', manage, requirePermission(`${manageAccounts}.edit`),
  handle((req, res, siteId) => saveAccount(req, res, siteId, id(req.params.id))));

async function getActorNames(actorIds) {
  const ids = [...new Set(actorIds.filter(actor => /^[a-f\d]{24}$/i.test(actor ?? '')))];
  const actors = ids.length ? await User.find({ _id: { $in: ids } }).select('firstName lastName').lean() : [];
  return new Map(actors.map(actor => [String(actor._id), [actor.firstName, actor.lastName].filter(Boolean).join(' ')]));
}

router.get('/:id/change-logs', manage, requirePermission(`${manageAccounts}.viewChangeLogs`),
  handle(async (req, res, siteId, now) => {
    const accountId = id(req.params.id);
    const from = day(req.query.from, now.minus({ days: 6 }).toISODate());
    const to = day(req.query.to, now.toISODate());
    if (from > to) fail(400, 'Start date must be on or before end date.');
    const start = DateTime.fromISO(from, { zone: now.zone }).startOf('day');
    const end = DateTime.fromISO(to, { zone: now.zone }).plus({ days: 1 }).startOf('day');
    const db = getPg();
    if (!await db(accounts).where({ id: accountId, site_id: siteId }).first('id')) fail(404, 'Cash account not found.');
    const result = await db.raw(`
      SELECT reversal.id::text, reversal.recorded_at, reversal.recorded_by, col.name AS column_name,
        CASE WHEN replacement.id IS NOT NULL THEN 'edited'
          WHEN reversal.posting_key LIKE 'cash-account-delete:%'
            OR reversal.posting_key LIKE 'cash-account-void:%' THEN 'deleted'
          ELSE 'reversed' END AS action,
        json_build_object('id', original.id::text, 'business_date', original.business_date,
          'amount_cents', original.amount_cents::text, 'description', original.description,
          'proof_file_key', original.proof_file_key) AS "before",
        CASE WHEN replacement.id IS NOT NULL THEN
          json_build_object('id', replacement.id::text, 'business_date', replacement.business_date,
            'amount_cents', replacement.amount_cents::text, 'description', replacement.description,
            'proof_file_key', replacement.proof_file_key) END AS "after"
      FROM cash_account_entries reversal
      JOIN cash_account_entries original ON original.id = reversal.reverses_entry_id
        AND original.account_id = reversal.account_id
      JOIN cash_account_columns col ON col.id = original.account_column_id
      LEFT JOIN cash_account_entries replacement ON replacement.account_id = reversal.account_id
        AND right(reversal.posting_key, length(':reversal')) = ':reversal'
        AND replacement.posting_key = left(reversal.posting_key, -length(':reversal'))
      WHERE reversal.account_id = ? AND reversal.recorded_at >= ? AND reversal.recorded_at < ?
      ORDER BY reversal.recorded_at DESC, reversal.id DESC
    `, [accountId, start.toJSDate(), end.toJSDate()]);
    const names = await getActorNames(result.rows.map(row => row.recorded_by));
    res.json({
      timezone: now.zoneName,
      logs: result.rows.map(row => ({ ...row, recorded_by_name: names.get(row.recorded_by) || null })),
    });
  }));

router.get('/:id/entries', handle(async (req, res, siteId, now) => {
  const accountId = id(req.params.id);
  const from = day(req.query.from, now.minus({ days: 6 }).toISODate());
  const to = day(req.query.to, now.toISODate());
  if (from > to) fail(400, 'Start date must be on or before end date.');
  const result = await getPg().raw(`
    WITH account AS (
      SELECT id, opening_balance_cents FROM cash_accounts WHERE id = ? AND site_id = ?
    ), opening AS (
      SELECT account.id, opening_balance_cents + COALESCE((
        SELECT SUM(balance_delta_cents) FROM cash_account_entries
        WHERE account_id = account.id AND business_date < ?::date
      ), 0) AS balance FROM account
    ), visible AS (
      SELECT e.id::text AS id, e.account_column_id::text AS account_column_id,
        e.business_date, e.description, e.proof_file_key, e.amount_cents::text AS amount_cents, e.is_manual_entry,
        e.effective_at, e.balance_delta_cents, e.recorded_by,
        (opening.balance + SUM(e.balance_delta_cents) OVER (
          ORDER BY e.business_date, e.effective_at, e.id
        ))::text AS balance_cents
      FROM cash_account_entries e JOIN opening ON opening.id = e.account_id
      WHERE e.business_date BETWEEN ?::date AND ?::date
        AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM cash_account_entries reversal WHERE reversal.reverses_entry_id = e.id)
    )
    SELECT opening.balance::text AS opening_cents,
      (opening.balance + COALESCE((SELECT SUM(balance_delta_cents) FROM visible), 0))::text AS closing_cents,
      COALESCE((SELECT json_agg(visible ORDER BY business_date, effective_at, id::bigint) FROM visible), '[]'::json) AS entries
    FROM opening
  `, [accountId, siteId, from, from, to]);
  if (!result.rows.length) fail(404, 'Cash account not found.');
  const ledger = result.rows[0];
  const names = await getActorNames(ledger.entries.map(entry => entry.recorded_by));
  res.json({
    ...ledger,
    entries: ledger.entries.map(({ recorded_by, ...entry }) => ({ ...entry, recorded_by_name: names.get(recorded_by) || null })),
  });
}));

async function lockAccount(trx, accountId, siteId) {
  const account = await trx(accounts).where({ id: accountId, site_id: siteId }).forUpdate().first();
  if (!account) fail(404, 'Cash account not found.');
  return account;
}

async function getManualEntry(trx, accountId, entryId) {
  const entry = await trx(entries).where({ account_id: accountId, id: entryId }).whereNull('reverses_entry_id')
    .select('*', trx.raw('business_date::text AS business_date')).first();
  if (!entry) fail(404, 'Entry not found.');
  if (!entry.is_manual_entry) fail(403, 'Only manual entries can be changed here.');
  return entry;
}

async function reverseEntry(trx, original, postingKey, actor) {
  await trx(entries).insert({
    account_id: original.account_id, account_column_id: original.account_column_id,
    amount_cents: original.amount_cents, balance_delta_cents: (-BigInt(original.balance_delta_cents)).toString(),
    business_date: original.business_date, effective_at: original.effective_at, occurred_at: original.occurred_at,
    assigned_date: original.assigned_date, description: original.description, proof_file_key: original.proof_file_key,
    posting_key: postingKey, recorded_by: actor, reverses_entry_id: original.id,
  });
}

async function saveManualEntry(req, res, siteId, now, entryId) {
  const accountId = id(req.params.id);
  const input = req.body ?? {};
  const amount = money(input.amountCents);
  if (amount <= 0) fail(400, 'Enter an amount greater than zero.');
  const requestedDescription = input.description ?? '';
  const requestedProof = input.proofFileKey ?? null;
  if (typeof requestedDescription !== 'string' || requestedDescription.length > 500 || requestedDescription.includes('\0') ||
      (requestedProof !== null && (typeof requestedProof !== 'string' || !/^[\w.-]{1,255}$/.test(requestedProof) || requestedProof === '.' || requestedProof === '..'))) {
    fail(400, 'Invalid description or proof file.');
  }
  if (typeof input.requestId !== 'string' || !/^[a-f\d-]{36}$/i.test(input.requestId)) fail(400, 'Invalid posting request ID.');
  const postingKey = entryId ? `cash-account-edit:${accountId}:${entryId}:${input.requestId}`
    : `cash-account:${accountId}:${input.requestId}`;
  const actor = String(req.user._id);
  const entry = await getPg().transaction(async trx => {
    const account = await lockAccount(trx, accountId, siteId);
    const prior = await trx(entries).where({ posting_key: postingKey }).first();
    if (prior) return prior;
    const original = entryId ? await getManualEntry(trx, accountId, entryId) : null;
    if (original && await trx(entries).where({ reverses_entry_id: original.id }).first('id')) {
      fail(409, 'This entry was already reversed. Refresh the ledger.');
    }
    if (original && input.columnId !== undefined && input.columnId !== original.account_column_id) {
      fail(400, 'The column of an existing entry cannot be changed.');
    }
    const columnId = original ? original.account_column_id : id(input.columnId);
    const description = input.description === undefined && original ? original.description : requestedDescription;
    const proof = original && input.proofFileKey === undefined ? original.proof_file_key : requestedProof;
    const businessDate = day(input.businessDate, original?.business_date ?? now.toISODate());
    const column = await trx(columns).where({ account_id: accountId, id: columnId }).first();
    if (!column) fail(404, 'Cash account column not found.');
    if (!account.is_active || !column.is_active) fail(409, 'The account or column is inactive.');
    if (!original && !column.manual_entry_enabled) fail(403, 'This column does not accept manual entries.');
    if (column.proof_required && !proof && (!original || original.proof_file_key)) {
      fail(400, 'Attach proof for this column.');
    }
    const isToday = businessDate === now.toISODate();
    const sameDay = original?.business_date === businessDate;
    const direction = original
      ? Math.sign(Number(original.balance_delta_cents))
      : { in: 1, out: -1, none: 0 }[column.balance_effect];
    if (original && sameDay && Number(original.amount_cents) === amount &&
        original.description === description && original.proof_file_key === proof) return original;
    if (original) await reverseEntry(trx, original, `${postingKey}:reversal`, actor);
    const [row] = await trx(entries).insert({
      account_id: accountId, account_column_id: columnId, amount_cents: amount,
      balance_delta_cents: amount * direction,
      business_date: businessDate,
      effective_at: sameDay ? original.effective_at
        : (isToday ? now : DateTime.fromISO(businessDate, { zone: now.zone }).startOf('day')).toJSDate(),
      occurred_at: sameDay ? original.occurred_at : null,
      assigned_date: original?.assigned_date ?? null,
      description, proof_file_key: proof, posting_key: postingKey, recorded_by: actor, is_manual_entry: true,
    }).returning('*');
    return row;
  });
  res.status(entryId ? 200 : 201).json(entry);
}

router.post('/:id/entries', requirePermission('accounting.cashAccount.add'), handle(saveManualEntry));
router.put('/:id/entries/:entryId', requirePermission('accounting.cashAccount.edit'),
  handle((req, res, siteId, now) => saveManualEntry(req, res, siteId, now, id(req.params.entryId))));

router.delete('/:id/entries/:entryId', requirePermission('accounting.cashAccount.delete'), handle(async (req, res, siteId) => {
  const accountId = id(req.params.id);
  const entryId = id(req.params.entryId);
  await getPg().transaction(async trx => {
    const account = await lockAccount(trx, accountId, siteId);
    const entry = await getManualEntry(trx, accountId, entryId);
    const postingKey = `cash-account-delete:${accountId}:${entryId}`;
    const reversal = await trx(entries).where({ reverses_entry_id: entry.id }).first('posting_key');
    if (reversal?.posting_key === postingKey) return;
    if (reversal) fail(409, 'This entry was already reversed. Refresh the ledger.');
    const column = await trx(columns).where({ account_id: accountId, id: entry.account_column_id }).first();
    if (!account.is_active || !column.is_active) fail(409, 'The account or column is inactive.');
    await reverseEntry(trx, entry, postingKey, String(req.user._id));
  });
  res.status(204).end();
}));

module.exports = router;
