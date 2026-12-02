const express = require('express');
const { Types } = require('mongoose');
const CronJob = require('../models/CronJob');
const CronJobRun = require('../models/CronJobRun');
const { getManualAction, parseManualParams } = require('../runtime/cronManualActions');
const { requirePermission } = require('../utils/requirePermission');

const VIEW_PERMISSION = 'settings.cronJobs.view';
const RUN_PERMISSION = 'settings.cronJobs.run';
const JOB_FIELDS = '_id name description expression timezone registered trackingEnabled nextRunAt';
const RUN_FIELDS = '_id jobKey status trigger requestedAt scheduledFor startedAt finishedAt interruptedAt durationMs reason droppedLogs';
const NEWEST_FIRST = { requestedAt: -1, _id: -1 };
const QUERY_TIMEOUT_MS = 5000;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const JOB_KEY_PATTERN = /^[a-z0-9-]{1,80}$/;
const RUN_ID_PATTERN = /^[a-f0-9]{24}$/;

function toRun({ _id, ...run }) {
  return { id: String(_id), ...run };
}

function encodeCursor({ requestedAt, _id }) {
  return Buffer.from(`${requestedAt.toISOString()}|${_id}`).toString('base64url');
}

function readHistoryQuery({ cursor, limit }) {
  if (limit !== undefined && (typeof limit !== 'string' || !/^\d{1,4}$/.test(limit) || Number(limit) < 1)) {
    throw new Error('Invalid page size.');
  }
  const pageSize = limit === undefined ? DEFAULT_LIMIT : Math.min(Number(limit), MAX_LIMIT);
  if (cursor === undefined) return { pageSize, filter: {} };

  if (typeof cursor !== 'string' || !/^[\w-]{1,80}$/.test(cursor)) throw new Error('Invalid run cursor.');
  const [stamp, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const requestedAt = new Date(stamp);
  if (!Number.isFinite(requestedAt.getTime()) || !RUN_ID_PATTERN.test(id) || encodeCursor({ requestedAt, _id: id }) !== cursor) {
    throw new Error('Invalid run cursor.');
  }

  return {
    pageSize,
    filter: { $or: [
      { requestedAt: { $lt: requestedAt } },
      { requestedAt, _id: { $lt: new Types.ObjectId(id) } },
    ] },
  };
}

function queryFailed(res, error) {
  console.error('[cron jobs] Query failed', error.code || error.name);
  return res.status(500).json({ message: 'Cron job data could not be loaded.' });
}

function createCronJobRouter({
  jobs = CronJob,
  runs = CronJobRun,
  readPermissionMap,
  enqueue = options => require('../runtime/cronManualQueue').enqueueManualCron(options),
  audit = (req, entry) => require('../middleware/changeLogger').logChange(req, entry),
} = {}) {
  const router = express.Router();
  const canView = requirePermission(VIEW_PERMISSION, { getPermissionMap: readPermissionMap });
  const canRun = requirePermission(RUN_PERMISSION, { getPermissionMap: readPermissionMap });

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/', canView, async (_req, res) => {
    try {
      const catalog = await jobs.find({}).select(JOB_FIELDS).sort({ registered: -1, name: 1 }).maxTimeMS(QUERY_TIMEOUT_MS).lean();
      const withLastRun = await Promise.all(catalog.map(async ({ _id: key, ...job }) => {
        const last = await runs.findOne({ jobKey: key }).select(RUN_FIELDS).sort(NEWEST_FIRST).maxTimeMS(QUERY_TIMEOUT_MS).lean();
        // Older catalog rows can still have the Dashboard-only manual flags.
        const manual = job.registered && job.trackingEnabled ? getManualAction(key) : null;
        return { key, ...job, manualEnabled: Boolean(manual), manual, lastRun: last ? toRun(last) : null };
      }));
      return res.json({ jobs: withLastRun });
    } catch (error) {
      return queryFailed(res, error);
    }
  });

  router.get('/:key/runs', canView, async (req, res) => {
    const { key } = req.params;
    if (!JOB_KEY_PATTERN.test(key)) return res.status(404).json({ message: 'Cron job not found.' });

    let page;
    try {
      page = readHistoryQuery(req.query);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    try {
      const job = await jobs.exists({ _id: key }).maxTimeMS(QUERY_TIMEOUT_MS);
      if (!job) return res.status(404).json({ message: 'Cron job not found.' });

      const rows = await runs.find({ jobKey: key, ...page.filter }).select(RUN_FIELDS).sort(NEWEST_FIRST)
        .limit(page.pageSize + 1).maxTimeMS(QUERY_TIMEOUT_MS).lean();
      const visible = rows.slice(0, page.pageSize);
      return res.json({
        runs: visible.map(toRun),
        nextCursor: rows.length > page.pageSize ? encodeCursor(visible.at(-1)) : null,
      });
    } catch (error) {
      return queryFailed(res, error);
    }
  });

  router.get('/:key/runs/:runId', canView, async (req, res) => {
    const { key, runId } = req.params;
    if (!JOB_KEY_PATTERN.test(key) || !RUN_ID_PATTERN.test(runId)) {
      return res.status(404).json({ message: 'Cron job run not found.' });
    }

    try {
      const run = await runs.findOne({ _id: new Types.ObjectId(runId), jobKey: key })
        .select(`${RUN_FIELDS} requestedBy site params logs`).maxTimeMS(QUERY_TIMEOUT_MS).lean();
      if (!run) return res.status(404).json({ message: 'Cron job run not found.' });
      return res.json({ run: toRun(run) });
    } catch (error) {
      return queryFailed(res, error);
    }
  });

  router.post('/:key/runs', canRun, async (req, res) => {
    const jobKey = req.params.key;
    const action = getManualAction(jobKey);
    if (!action) return res.status(404).json({ message: 'This cron job is unavailable for manual execution.' });
    let params;
    try {
      if (Object.keys(req.query).length) throw new Error('Send run parameters in the request body.');
      params = parseManualParams(action, req.body);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    const requestedAt = new Date();
    try {
      const { runId, requestedAt: queuedAt } = await enqueue({ jobKey, requestedBy: req.user._id, params });
      res.status(202).json({ run: {
        id: String(runId), jobKey, trigger: 'manual-ui', status: 'queued', requestedAt: queuedAt ?? requestedAt,
      } });
      void Promise.resolve().then(() => audit(req, {
        action: 'create',
        resourceType: 'cron-run',
        resourceId: runId,
        success: true,
        statusCode: 202,
        message: `Manual cron run requested for ${jobKey}`,
        source: 'settings.cronJobs',
      })).catch(error => console.error('[cron jobs] Manual request audit failed', error.code || error.name));
    } catch (error) {
      if (error.status === 409) {
        return res.status(409).json({ message: 'This cron job is already queued or running.', runId: error.runId });
      }
      if (error.status === 404) {
        return res.status(404).json({ message: 'This cron job is unavailable for manual execution.' });
      }
      if (error.status === 503 && error.runId) {
        return res.status(503).json({ message: 'Could not confirm dispatch. Check this run in the history.', runId: error.runId });
      }
      console.error('[cron jobs] Manual queue failed', jobKey, error.code || error.name);
      return res.status(503).json({ message: 'The cron job queue is unavailable.' });
    }
  });

  return router;
}

module.exports = { createCronJobRouter };
