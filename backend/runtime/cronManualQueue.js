const { Queue } = require('bullmq');
const CronJobRun = require('../models/CronJobRun');
const connection = require('../utils/redisClient');
const { createWorker } = require('./workers');
const { DASHBOARD_CACHE, GVM_CARD_SYNC, getManualAction, parseManualParams } = require('./cronManualActions');
const { dispatchError, executeQueuedRun, expiresAfter, reserveManualRun } = require('./cronRuns');
const { CARD_SYNC_JOB } = require('../utils/gvmCardSyncJob');

const handlers = {
  ...require('./cronManualHandlers/operations'),
  ...require('./cronManualHandlers/reports'),
  [DASHBOARD_CACHE]: async (_params, { site }) => {
    await require('../cron_jobs/dashboardCacheCron').runDashboardCache({ site });
  },
};

const NAME = 'cronManualQueue';
const queue = new Queue(NAME, {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { age: 3600, count: 100 },
    removeOnFail: { age: 3 * 24 * 60 * 60, count: 100 },
  },
});

async function withQueueTimeout(operation, runId) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => { timer = setTimeout(() => reject(dispatchError(503, runId)), 5000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function queueFor(jobKey) {
  return jobKey === GVM_CARD_SYNC ? require('../queues/gvmQueue').gvmQueue : queue;
}

async function enqueueManualCron({ jobKey, requestedBy, params, trigger = 'manual-ui' }) {
  const action = getManualAction(jobKey);
  if (!action || (jobKey !== GVM_CARD_SYNC && !Object.hasOwn(handlers, jobKey))) throw dispatchError(404);
  if (connection.status !== 'ready') throw dispatchError(503);
  params = parseManualParams(action, params);
  const gvm = jobKey === GVM_CARD_SYNC;
  if (gvm) {
    const pending = await withQueueTimeout(queueFor(jobKey).getJobs(['active', 'waiting', 'delayed', 'paused']));
    const cardSync = pending.find(job => job?.name === CARD_SYNC_JOB);
    if (cardSync) throw dispatchError(409, cardSync.data?.cronRunId, cardSync.id);
  }

  const { _id, requestedAt, queueJobId } = await reserveManualRun({ jobKey, requestedBy, params, queued: true, trigger });
  const runId = String(_id);
  try {
    const dispatch = gvm
      ? require('../cron_jobs/gvmCardSyncCron').enqueueGvmCardSync({ requestedBy, cronRunId: runId, jobId: queueJobId })
      : queue.add(jobKey, { runId }, { jobId: queueJobId });
    await withQueueTimeout(dispatch, runId);
  } catch (error) {
    console.error('[cron tracker] Manual dispatch unconfirmed', jobKey, error.code || error.name);
    throw dispatchError(503, runId, queueJobId);
  }
  return { runId, requestedAt, queueJobId };
}

function initCronManualWorker(io) {
  return createWorker(NAME, job => {
    const action = getManualAction(job.name);
    if (!action || !Object.hasOwn(handlers, job.name) || !/^[a-f0-9]{24}$/.test(job.data?.runId ?? '')) {
      throw new Error('Unknown manual cron job');
    }
    return executeQueuedRun(job.data.runId, job.name, run =>
      handlers[job.name](parseManualParams(action, run.params), { io, site: run.site }));
  }, { connection, maxStalledCount: 0 });
}

async function reconcileManualDispatch() {
  if (connection.status !== 'ready') return;
  const now = new Date();
  const runs = await CronJobRun.find({ status: 'queued', trigger: { $in: ['manual-ui', 'manual-api'] },
    requestedAt: { $lt: new Date(now - 5 * 60 * 1000) } }).select('jobKey queueJobId').lean();
  await Promise.all(runs.map(async run => {
    try {
      const state = run.queueJobId ? await withQueueTimeout(queueFor(run.jobKey).getJobState(run.queueJobId)) : 'unknown';
      if (!['unknown', 'completed', 'failed'].includes(state)) return;
      await CronJobRun.updateOne({ _id: run._id, status: 'queued' }, { $set: {
        status: 'interrupted', reason: 'dispatch_unconfirmed', interruptedAt: now, expiresAt: expiresAfter(now),
        exclusive: false,
      } });
    } catch (error) {
      console.error('[cron tracker] Could not reconcile manual dispatch', run.jobKey, error.code || error.name);
    }
  }));
}

module.exports = { enqueueManualCron, initCronManualWorker, reconcileManualDispatch };
