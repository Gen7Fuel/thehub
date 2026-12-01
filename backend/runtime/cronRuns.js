const { Types } = require('mongoose');
const CronJob = require('../models/CronJob');
const CronJobRun = require('../models/CronJobRun');
const { DASHBOARD_CACHE, GVM_CARD_SYNC } = require('./cronRegistry');
const { createRunContext, runContext } = require('./cronRunContext');

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 5000;
const STALE_MS = 10 * 60 * 1000;

const expiresAfter = date => new Date(date.getTime() + RETENTION_MS);

function dispatchError(status, runId) {
  return Object.assign(new Error('Dashboard cache dispatch could not be accepted'), { status, runId });
}

async function reserveDashboardRun({ requestedBy, site, queued }) {
  const job = await CronJob.findOne({ _id: DASHBOARD_CACHE, registered: true, manualEnabled: true }).lean();
  if (!job) throw dispatchError(503);
  const _id = new Types.ObjectId();
  const requestedAt = new Date();
  const state = queued ? { status: 'queued', queueJobId: `dashboard-cache-${_id}` }
    : { status: 'running', startedAt: requestedAt, heartbeatAt: requestedAt };
  try {
    return await CronJobRun.create({ _id, requestedAt, requestedBy, site, jobKey: DASHBOARD_CACHE,
      ...state, trigger: queued ? 'manual-ui' : 'manual-api', exclusive: true,
      expression: job.expression, timezone: job.timezone,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const activeRun = await CronJobRun.findOne({ jobKey: DASHBOARD_CACHE, exclusive: true }).select('_id').lean();
    throw dispatchError(409, activeRun ? String(activeRun._id) : undefined);
  }
}

function diagnostic(label, error) {
  console.error(`[cron tracker] ${label}`, error.code || error.name);
}

function terminalFields(status, reason, now = new Date()) {
  return { status, reason, finishedAt: now, expiresAt: expiresAfter(now), exclusive: false };
}

function snapshot(context) {
  return { logs: context.logs.slice(), droppedLogs: context.droppedLogs };
}

async function executeRun(run, handler) {
  const context = createRunContext(run._id);
  context.append('info', 'Run started', { trigger: run.trigger });
  const elapsedFrom = performance.now();
  const filter = { _id: run._id, status: 'running' };
  let writing;
  const heartbeat = setInterval(() => {
    if (writing) return;
    writing = CronJobRun.updateOne(filter, { $set: { ...snapshot(context), heartbeatAt: new Date() } })
      .then(() => undefined, error => diagnostic('Could not save run progress', error))
      .finally(() => { writing = null; });
  }, HEARTBEAT_MS);
  heartbeat.unref();

  let result;
  let failure;
  try {
    result = await runContext.run(context, handler);
  } catch (error) {
    failure = error;
    if (context.status !== 'partial') context.outcome('failed', 'handler_failed');
    const code = error?.code || error?.name;
    context.append('error', 'Job stopped with an exception',
      typeof code === 'string' && /^[a-z0-9_-]{1,50}$/i.test(code) ? { code } : undefined);
  } finally {
    const finishedAt = new Date();
    const durationMs = Math.round(performance.now() - elapsedFrom);
    clearInterval(heartbeat);
    await writing;
    context.append('info', 'Run finished', { status: context.status, durationMs });
    await CronJobRun.updateOne(filter, { $set: {
      ...terminalFields(context.status, context.reason, finishedAt),
      ...snapshot(context), durationMs, heartbeatAt: finishedAt,
    } }).catch(error => diagnostic('Could not save run outcome', error));
  }
  if (failure) throw failure;
  return { result, status: context.status };
}

async function executeQueuedRun(runId, jobKey, handler) {
  const now = new Date();
  const run = await CronJobRun.findOneAndUpdate({ _id: runId, jobKey, status: 'queued' },
    { $set: { status: 'running', startedAt: now, heartbeatAt: now } }, { new: true });
  if (!run) return;
  const { result, status } = await executeRun(run, () => handler(run));
  if (status === 'failed') throw new Error('Cron handler reported a failed run');
  return result;
}

async function trackScheduledRun(definition, scheduledFor, handler) {
  const now = new Date();
  const fields = {
    jobKey: definition.key,
    requestedAt: now,
    scheduledFor,
    trigger: 'scheduled',
    expression: definition.expression,
    timezone: definition.timezone,
  };
  const deferred = definition.key === GVM_CARD_SYNC;
  let run;
  try {
    run = await CronJobRun.create(deferred ? { ...fields, status: 'queued' } : {
      ...fields, status: 'running', startedAt: now, heartbeatAt: now,
      exclusive: definition.key === DASHBOARD_CACHE,
    });
  } catch (error) {
    if (error.code === 11000) {
      if (definition.key === DASHBOARD_CACHE) {
        await CronJobRun.create({ ...fields, ...terminalFields('skipped', 'already_running'),
          logs: [{ seq: 1, at: now, level: 'info', message: 'Cache refresh skipped because a run is already active' }],
        }).catch(error => { if (error.code !== 11000) diagnostic('Could not record overlapping run', error); });
      }
      return;
    }
    diagnostic('Could not create scheduled run', error);
    if (definition.key !== DASHBOARD_CACHE) return handler();
    throw error;
  }

  if (!deferred) return executeRun(run, handler);

  // The GVM worker owns the actual start and finish timestamps.
  const dispatch = createRunContext(run._id);
  try {
    await runContext.run(dispatch, handler);
  } catch (error) {
    await CronJobRun.updateOne({ _id: run._id, status: 'queued' }, { $set: {
      ...terminalFields('failed', 'dispatch_failed'),
      logs: [{ seq: 1, at: new Date(), level: 'error', message: 'Could not enqueue the GVM card sync' }],
    } });
    throw error;
  }
}

async function interruptStaleRuns(now = new Date()) {
  const interrupted = { status: 'interrupted', interruptedAt: now, expiresAt: expiresAfter(now), exclusive: false };
  await CronJobRun.updateMany({ status: 'running', heartbeatAt: { $lt: new Date(now - STALE_MS) } },
    { $set: { ...interrupted, reason: 'heartbeat_expired' } });
  await CronJobRun.updateMany({ jobKey: GVM_CARD_SYNC, status: 'queued',
    requestedAt: { $lt: new Date(now - 24 * 60 * 60 * 1000) } },
  { $set: { ...interrupted, reason: 'dispatch_unconfirmed' } });
}

module.exports = {
  dispatchError, executeRun, executeQueuedRun, expiresAfter, interruptStaleRuns, reserveDashboardRun, trackScheduledRun,
};
