const express = require('express');
const { Types } = require('mongoose');
const AccessLog = require('../models/AccessLog');
const ChangeLog = require('../models/ChangeLog');
const { requirePermission } = require('../utils/requirePermission');

const PERMISSION = 'settings.hubLogs';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const OPTION_PAGE_SIZE = 50;
const MAX_FILTER_SELECTIONS = 20;
const QUERY_TIMEOUT_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_FIELDS = '_id eventId eventType createdAt userId username role locationId locationName site action resourceType resourceId success statusCode message source method path ip userAgent requestId correlationId';
const CHANGE_FIELDS = 'resourceIds resourceStore changes changeSummary changesTruncated bulk';
const SENSITIVE_FIELD = /password|token|authorization|secret|managercode|pushoveruserkey|fleetcardnumber|api[_-]?key/i;
const OPTION_FIELDS = {
  sites: { keys: ['site', 'locationName'], maxLength: 150 },
  usernames: { keys: ['username'], maxLength: 254 },
  actions: { keys: ['action'], maxLength: 150 },
  sources: { keys: ['source'], maxLength: 150 },
  resourceTypes: { keys: ['resourceType'], maxLength: 150 },
  statusCodes: { keys: ['statusCode'], maxLength: 3, numeric: true },
};

function readText(query, field, maxLength = 150) {
  const input = query[field];
  if (input === undefined) return undefined;
  if (typeof input !== 'string' || input.length > maxLength || input.includes('\0')) {
    throw new Error(`Invalid ${field} filter.`);
  }
  return input.trim() || undefined;
}

function parseUtcDay(value, name) {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || !date.toISOString().startsWith(value)) {
    throw new Error(`Invalid ${name} date. Use YYYY-MM-DD.`);
  }
  return date;
}

function readDateRange(query) {
  const from = parseUtcDay(readText(query, 'from'), 'from');
  const to = parseUtcDay(readText(query, 'to'), 'to');
  if (from && to && from > to) throw new Error('Start date must be on or before the end date.');
  if (!from && !to) return {};

  const createdAt = {};
  if (from) createdAt.$gte = from;
  if (to) createdAt.$lt = new Date(to.getTime() + DAY_MS);
  return { createdAt };
}

function readOptionValue(value, field, config) {
  if (typeof value !== 'string' || !value.trim() || value.length > config.maxLength || value.includes('\0')) {
    throw new Error(`Invalid ${field} filter.`);
  }
  if (!config.numeric) return value;
  if (!/^[1-5]\d{2}$/.test(value)) throw new Error('Invalid HTTP status code.');
  return Number(value);
}

function readSelection(query, field, config) {
  const input = query[field];
  if (input === undefined) return [];
  const values = Array.isArray(input) ? input : [input];
  if (values.length > MAX_FILTER_SELECTIONS) {
    throw new Error(`Select at most ${MAX_FILTER_SELECTIONS} values for ${field}.`);
  }
  return [...new Set(values.map(value => readOptionValue(value, field, config)))];
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function encodeCursor({ createdAt, _id }) {
  return Buffer.from(`${createdAt.toISOString()}|${_id}`).toString('base64url');
}

function parseCursor(cursor) {
  if (!/^[\w-]+$/.test(cursor)) throw new Error('Invalid log cursor.');
  const [timestamp, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(timestamp);
  if (!Number.isFinite(createdAt.getTime()) || !/^[a-f0-9]{24}$/.test(id)
    || encodeCursor({ createdAt, _id: id }) !== cursor) {
    throw new Error('Invalid log cursor.');
  }
  return { createdAt, _id: new Types.ObjectId(id) };
}

function matchResourceId(id, isChangeLog) {
  const objectId = /^[a-f\d]{24}$/i.test(id) ? new Types.ObjectId(id) : null;
  if (!isChangeLog) {
    if (!objectId) throw new Error('Invalid access log resource ID.');
    return { resourceId: objectId };
  }

  const values = [id];
  if (objectId) values.push(objectId);
  const numeric = Number(id);
  if (Number.isSafeInteger(numeric) && String(numeric) === id) values.push(numeric);
  return { $or: [{ resourceId: { $in: values } }, { resourceIds: { $in: values } }] };
}

function buildLogQuery(query, isChangeLog) {
  const filter = readDateRange(query);
  const sort = readText(query, 'sort') ?? 'desc';
  if (sort !== 'asc' && sort !== 'desc') throw new Error('Invalid sort. Use asc or desc.');
  const sortDirection = sort === 'asc' ? 1 : -1;
  const alternatives = [];
  for (const name of ['action', 'source', 'resourceType', 'requestId']) {
    const value = readText(query, name);
    if (value) filter[name] = value;
  }

  const site = readText(query, 'site');
  if (site) alternatives.push({ $or: [{ site }, { locationName: site }] });

  const resourceId = readText(query, 'resourceId');
  if (resourceId) alternatives.push(matchResourceId(resourceId, isChangeLog));

  const search = readText(query, 'q', 120);
  if (search) {
    const escaped = escapeRegExp(search);
    const literal = new RegExp(escaped, 'i');
    const fields = [{ username: literal }, { message: literal }];
    // Some historical auth logs include query strings in their paths.
    if (!search.includes('?')) fields.push({ path: new RegExp(`^[^?]*${escaped}`, 'i') });
    alternatives.push({ $or: fields });
  }

  const message = readText(query, 'message', 120);
  if (message) filter.message = new RegExp(escapeRegExp(message), 'i');

  const success = readText(query, 'success');
  if (success !== undefined) {
    if (success !== 'true' && success !== 'false') throw new Error('Invalid success filter. Use true or false.');
    filter.success = success === 'true';
  }

  const statusCode = readText(query, 'statusCode');
  if (statusCode !== undefined) {
    if (!/^[1-5]\d{2}$/.test(statusCode)) throw new Error('Invalid HTTP status code.');
    filter.statusCode = Number(statusCode);
  }

  for (const [field, config] of Object.entries(OPTION_FIELDS)) {
    const values = readSelection(query, field, config);
    if (!values.length) continue;
    const conditions = config.keys.map(key => ({ [key]: { $in: values } }));
    if (conditions.length > 1) alternatives.push({ $or: conditions });
    else alternatives.push(conditions[0]);
  }

  const cursor = readText(query, 'cursor', 100);
  if (cursor) {
    const { createdAt, _id } = parseCursor(cursor);
    const comparison = sort === 'asc' ? '$gt' : '$lt';
    alternatives.push({ $or: [{ createdAt: { [comparison]: createdAt } }, { createdAt, _id: { [comparison]: _id } }] });
  }
  if (alternatives.length) filter.$and = alternatives;

  const pageSize = readText(query, 'limit');
  if (pageSize && (!/^\d+$/.test(pageSize) || Number(pageSize) < 1)) throw new Error('Invalid page size.');
  const limit = pageSize ? Math.min(Number(pageSize), MAX_LIMIT) : DEFAULT_LIMIT;
  return { filter, limit, sortDirection };
}

function encodeOptionCursor(field, value) {
  return Buffer.from(`${field}:${value}`).toString('base64url');
}

function parseOptionCursor(cursor, field, config) {
  if (!/^[\w-]+$/.test(cursor)) throw new Error('Invalid filter options cursor.');
  const value = Buffer.from(cursor, 'base64url').toString().slice(field.length + 1);
  if (encodeOptionCursor(field, value) !== cursor) throw new Error('Invalid filter options cursor.');
  return readOptionValue(value, field, config);
}

function buildOptionsQuery(query) {
  const field = readText(query, 'field');
  if (!Object.hasOwn(OPTION_FIELDS, field)) throw new Error('Unknown log filter field.');
  const config = OPTION_FIELDS[field];
  const cursor = readText(query, 'after', 2_000);
  const after = cursor ? parseOptionCursor(cursor, field, config) : undefined;
  const sourceFields = config.keys.map(key => `$${key}`);
  const matchValue = config.numeric
    ? { $type: 'number', $gte: 100, $lte: 599 }
    : { $type: 'string', $regex: new RegExp(`^[^\\x00]{1,${config.maxLength}}$`) };
  if (after !== undefined) matchValue.$gt = after;

  const pipeline = [{ $match: readDateRange(query) }];
  if (sourceFields.length > 1) {
    pipeline.push({ $project: { value: sourceFields } }, { $unwind: '$value' });
  } else {
    pipeline.push({ $project: { value: sourceFields[0] } });
  }
  pipeline.push(
    { $match: { value: matchValue } },
    { $group: { _id: '$value' } },
    { $sort: { _id: 1 } },
    { $limit: OPTION_PAGE_SIZE + 1 },
  );
  return { field, pipeline };
}

function sendLogQueryError(res, error) {
  if (error.code === 50) {
    return res.status(503).json({ message: 'Log search timed out. Try a narrower date range or another filter.' });
  }
  console.error('Hub Logs query failed:', error.code || error.name);
  return res.status(500).json({ message: 'Failed to load Hub Logs.' });
}

function redactChangeDetails(value) {
  if (Array.isArray(value)) return value.map(redactChangeDetails);
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;

  // Structured diffs store the sensitive field name in `path` and its
  // contents separately. Older entries may have values nested directly.
  const sensitivePath = typeof value.path === 'string' && SENSITIVE_FIELD.test(value.path);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    SENSITIVE_FIELD.test(key) || (sensitivePath && (key === 'before' || key === 'after'))
      ? '[REDACTED]'
      : redactChangeDetails(item),
  ]));
}

function createHubLogRouter({
  accessLog = AccessLog,
  changeLog = ChangeLog,
  readPermissionMap,
} = {}) {
  const router = express.Router();
  const models = new Map([['access', accessLog], ['change', changeLog]]);
  const checkPermission = requirePermission(PERMISSION, { getPermissionMap: readPermissionMap });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/:type/filter-options', checkPermission, async (req, res) => {
    const model = models.get(req.params.type);
    if (!model) return res.status(404).json({ message: 'Unknown log type.' });

    let options;
    try {
      options = buildOptionsQuery(req.query);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    try {
      const { field, pipeline } = options;
      const entries = await model.aggregate(pipeline).option({ maxTimeMS: QUERY_TIMEOUT_MS });
      const values = entries.slice(0, OPTION_PAGE_SIZE).map(({ _id }) => String(_id));
      return res.json({
        values,
        nextCursor: entries.length > OPTION_PAGE_SIZE ? encodeOptionCursor(field, values.at(-1)) : null,
      });
    } catch (error) {
      return sendLogQueryError(res, error);
    }
  });
  router.get('/:type', checkPermission, async (req, res) => {
    const model = models.get(req.params.type);
    if (!model) return res.status(404).json({ message: 'Unknown log type.' });

    const isChangeLog = req.params.type === 'change';
    let options;
    try {
      options = buildLogQuery(req.query, isChangeLog);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    try {
      const { filter, limit, sortDirection } = options;
      const projection = isChangeLog ? `${LOG_FIELDS} ${CHANGE_FIELDS}` : LOG_FIELDS;
      const entries = await model.find(filter)
        .select(projection)
        .sort({ createdAt: sortDirection, _id: sortDirection })
        .limit(limit + 1)
        .maxTimeMS(QUERY_TIMEOUT_MS)
        .lean();
      const logs = entries.slice(0, limit).map((entry) => ({
        ...entry,
        path: entry.path?.split('?')[0],
        ...(isChangeLog && {
          changes: redactChangeDetails(entry.changes),
          bulk: redactChangeDetails(entry.bulk),
        }),
      }));
      return res.json({
        logs,
        nextCursor: entries.length > limit ? encodeCursor(logs.at(-1)) : null,
      });
    } catch (error) {
      return sendLogQueryError(res, error);
    }
  });

  return router;
}

module.exports = { createHubLogRouter };
