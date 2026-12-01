const { Queue } = require('bullmq');
const CronJobRun = require('../models/CronJobRun');
const connection = require('../utils/redisClient');
const { createWorker } = require('./workers');
const { DASHBOARD_CACHE } = require('./cronRegistry');
const { dispatchError, executeQueuedRun, expiresAfter, reserveDashboardRun } = require('./cronRuns');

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

async function enqueueDashboardCache({ requestedBy }) {
  if (connection.status !== 'ready') throw dispatchError(503);
  const { _id, requestedAt, queueJobId } = await reserveDashboardRun({ requestedBy, queued: true });
  const runId = String(_id);
  try {
    await withQueueTimeout(queue.add(DASHBOARD_CACHE, { runId }, { jobId: queueJobId }), runId);
  } catch (error) {
    console.error('[cron tracker] Dashboard dispatch unconfirmed', error.code || error.name);
    throw dispatchError(503, runId);
  }
  return { runId, requestedAt };
}

function initCronManualWorker() {
  return createWorker(NAME, job => {
    if (job.name !== DASHBOARD_CACHE || !/^[a-f0-9]{24}$/.test(job.data?.runId ?? '')) {
      throw new Error('Unknown manual cron job');
    }
    return executeQueuedRun(job.data.runId, DASHBOARD_CACHE, run =>
      require('../cron_jobs/dashboardCacheCron').runDashboardCache({ site: run.site }));
  }, { connection, maxStalledCount: 0 });
}

async function reconcileDashboardDispatch() {
  if (connection.status !== 'ready') return;
  // Only one queued cache run can exist because it holds the cache lock.
  const now = new Date();
  const run = await CronJobRun.findOne({ jobKey: DASHBOARD_CACHE, status: 'queued',
    requestedAt: { $lt: new Date(now - 5 * 60 * 1000) } }).select('queueJobId').lean();
  if (!run) return;
  const state = await withQueueTimeout(queue.getJobState(run.queueJobId));
  if (!['unknown', 'completed', 'failed'].includes(state)) return;
  await CronJobRun.updateOne({ _id: run._id, status: 'queued' }, { $set: {
    status: 'interrupted', reason: 'dispatch_unconfirmed', interruptedAt: now, expiresAt: expiresAfter(now),
    exclusive: false,
  } });
}

module.exports = { enqueueDashboardCache, initCronManualWorker, reconcileDashboardDispatch };
