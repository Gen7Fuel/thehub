const { createWorker } = require('../runtime/workers');
// queues/gvmQueue.js
const { Queue } = require("bullmq");
const connection = require("../utils/redisClient");
const { postPricesToGvm } = require("../utils/gvmScrapper");
const { CARD_SYNC_JOB } = require("../utils/gvmCardSyncJob");
const { CARD_STATUS_JOB, runCardStatusJob, markCardStatusJobFailed } = require("../utils/gvmCardStatusJob");
const { CARD_CREATE_JOB, runCardCreateJob, markCardCreateJobFailed } = require("../utils/gvmCardCreateJob");
const { runGvmCardSync } = require("../utils/gvmCardSyncRunner");
const { executeQueuedRun } = require('../runtime/cronRuns');
const { GVM_CARD_SYNC } = require('../runtime/cronRegistry');
const { cronLog } = require('../runtime/cronRunContext');

const gvmQueue = new Queue("gvmQueue", {
  connection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 20,
      age: 1800, // Keep completed jobs for 30 minutes
    },
    removeOnFail: {
      count: 100, // Keep up to 100 failed jobs
      age: 259200, // Keep failed jobs for 3 days (72 hours)
    },
  },
});

const gvmWorker = createWorker(
  "gvmQueue",
  async (job) => {
    if (job.name === CARD_STATUS_JOB) {
      try {
        return await runCardStatusJob(job.data);
      } catch {
        throw new Error('Could not record the GVM card status');
      }
    }
    if (job.name === CARD_CREATE_JOB) {
      try {
        return await runCardCreateJob(job.data);
      } catch {
        throw new Error('Could not record the GVM card creation');
      }
    }
    // the card sync shares this queue so that only one GVM browser session runs at a time
    if (job.name === CARD_SYNC_JOB) {
      const sync = () => runGvmCardSync({ trigger: job.data.trigger });
      if (!job.data.cronRunId) return sync();
      return executeQueuedRun(job.data.cronRunId, GVM_CARD_SYNC, () => {
        cronLog.info('GVM worker picked up the fleet card sync', { queueJobId: job.id });
        return sync();
      });
    }

    const { gvmLocationName, prices, timezone } = job.data;
    console.log(`🤖 [GVM Worker] Starting price broadcast sync for location: ${gvmLocationName}`);

    await postPricesToGvm({
      gvmLocationName,
      prices,
      timezone
    });

    console.log(`🎉 [GVM Worker] Successfully processed pricing updates for ${gvmLocationName}.`);
  },
  {
    connection,
    concurrency: 1,
    // Safety thresholds for long-running browser sessions:
    stalledInterval: 45000, // Check for stalled jobs every 45 seconds (instead of default 15s)
    maxStalledCount: 1     // Limit automatic retries if an actual stall occurs
  }
);

gvmWorker?.on("failed", (job, err) => {
  if (job?.name === CARD_STATUS_JOB) {
    markCardStatusJobFailed(job.data).catch(() => console.error('[GVM Cards] Could not mark a stopped card status job'));
  }
  if (job?.name === CARD_CREATE_JOB) {
    markCardCreateJobFailed(job.data).catch(() => console.error('[GVM Cards] Could not mark a stopped card creation job'));
  }
  console.error(`❌ [GVM Worker] Synchronization Job ${job?.id} failed with exception:`, err);
});

module.exports = { gvmQueue, gvmWorker };
