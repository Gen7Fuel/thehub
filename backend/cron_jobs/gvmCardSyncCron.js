const cron = require('../runtime/scheduler').forModule('gvmCardSyncCron');
const { gvmQueue } = require('../queues/gvmQueue');
const { CARD_SYNC_JOB } = require('../utils/gvmCardSyncJob');

const TIMEZONE = 'America/Toronto';

// Daily at 7:00 PM Eastern. The worker does the reading and writing; this only queues it, once per day.
cron.schedule('0 19 * * *', async () => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(new Date());
  await gvmQueue.add(CARD_SYNC_JOB, { trigger: 'schedule' }, { jobId: `${CARD_SYNC_JOB}-${day}` });
  console.log(`[GVM Cards] Queued the daily card sync for ${day}.`);
}, { timezone: TIMEZONE });
