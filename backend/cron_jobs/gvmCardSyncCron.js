const cron = require('../runtime/scheduler').forModule('gvmCardSyncCron');
const { cronLog } = require('../runtime/cronRunContext');
const { gvmQueue } = require('../queues/gvmQueue');
const { CARD_SYNC_JOB } = require('../utils/gvmCardSyncJob');

const TIMEZONE = 'America/Toronto';

function enqueueGvmCardSync({ trigger = 'manual', requestedBy, cronRunId, jobId } = {}) {
  const data = { trigger };
  if (requestedBy) data.requestedBy = String(requestedBy);
  if (cronRunId) data.cronRunId = String(cronRunId);
  return gvmQueue.add(CARD_SYNC_JOB, data, jobId ? { jobId } : undefined);
}

// Daily at 7:00 PM Eastern. The worker does the reading and writing; this only queues it, once per day.
cron.schedule('0 19 * * *', async () => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
  const job = await enqueueGvmCardSync({
    trigger: 'schedule',
    cronRunId: cronLog.runId(),
    jobId: `${CARD_SYNC_JOB}-${day}`,
  });
  cronLog.info('Queued GVM fleet card sync', { day, queueJobId: String(job.id) });
  console.log(`[GVM Cards] Queued the daily card sync for ${day}.`);
  return String(job.id);
}, { timezone: TIMEZONE });

module.exports = { enqueueGvmCardSync };
