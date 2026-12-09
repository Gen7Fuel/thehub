const { createWorker } = require('../runtime/workers');
const { Queue } = require("bullmq");
const connection = require("../utils/redisClient");
const { executeRetailPriceUpdate } = require("../services/pricingCoreService");

const priceScheduleQueue = new Queue("priceScheduleQueue", {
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

/**
 * Bootstraps the execution worker with a direct structural reference to the socket system.
 * @param {Object} io - The live initialized Socket.IO server engine instance
 */
function initPriceScheduleWorker(io) {
  const priceScheduleWorker = createWorker(
    "priceScheduleQueue",
    async (job) => {
      const {
        locationId,
        stationName,
        postedByUserIdStr,
        userEmail,
        isSocketEnabled,
        lockScheduledDateTime,
      } = job.data;
      if (!lockScheduledDateTime) throw new Error("Scheduled price job requires an execution timestamp.");

      await executeRetailPriceUpdate({
        locationId,
        stationName,
        scheduledAt: lockScheduledDateTime,
        postedByUserIdStr,
        userEmail,
        appIo: isSocketEnabled ? io : null,
      });
    },
    { connection },
  );

  priceScheduleWorker?.on("failed", (job, err) => {
    console.error(`❌ Scheduled queue job execution exception tracking:`, err);
  });

  return priceScheduleWorker;
}

module.exports = { priceScheduleQueue, initPriceScheduleWorker };
