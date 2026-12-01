const cron = require('../runtime/scheduler').forModule('gvmCardSyncCron');
const { cronLog } = require('../runtime/cronRunContext');
const { gvmQueue } = require('../queues/gvmQueue');
const { CARD_SYNC_JOB } = require('../utils/gvmCardSyncJob');

const TIMEZONE = 'America/Toronto';

// Daily at 7:00 PM Eastern. The worker does the reading and writing; this only queues it, once per day.
cron.schedule('0 19 * * *', async () => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
  const cronRunId = cronLog.runId();
  const data = { trigger: 'schedule' };
  if (cronRunId) data.cronRunId = cronRunId;
  const job = await gvmQueue.add(CARD_SYNC_JOB, data, { jobId: `${CARD_SYNC_JOB}-${day}` });
  cronLog.info('Queued GVM fleet card sync', { day, queueJobId: String(job.id) });
  console.log(`[GVM Cards] Queued the daily card sync for ${day}.`);
}, { timezone: TIMEZONE });
