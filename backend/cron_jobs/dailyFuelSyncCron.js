const cron = require('../runtime/scheduler').forModule('dailyFuelSyncCron');
const { cronLog } = require('../runtime/cronRunContext');
const moment = require('moment-timezone');
const Location = require('../models/Location');
const FuelStationTank = require('../models/fuel/FuelStationTank');
const FuelSales = require('../models/fuel/FuelSales');
const { actualFuelSalesUpdate } = require('../utils/fuelSalesUpdates');
const FuelSalesArchived = require('../models/fuel/FuelSalesArchived');
const FuelStationTankArchived = require('../models/fuel/FuelStationTankArchived');
const { getTankReadingsForCron, getProcessedFuelSales, purgeOldData } = require('../services/supaBaseService');

const runSmartSync = async (targetStationId = null, retryAttempt = 1) => {
  console.log(`--- 🕒 [START] Smart Fuel Sync (Attempt ${retryAttempt}) ---`);

  const query = targetStationId ? { _id: targetStationId } : { type: 'store' };
  const locations = await Location.find(query);
  const summary = { stations: locations.length, completed: 0, failed: 0 };

  // Consistency: Day names for the database
  const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  for (const loc of locations) {
    const activity = { site: loc.site || loc.stationName, retryAttempt, salesBatches: 0,
      tanksUpdated: 0, tanksDeferred: 0, fallbackReadings: 0, salesArchived: 0, readingsArchived: 0 };
    try {
      const tz = loc.timezone || 'America/Toronto';
      const stationNow = moment.tz(tz);

      // 1. String formats for Supabase queries
      const yesterdayStr = stationNow.clone().subtract(1, 'day').format('YYYY-MM-DD');
      const todayStr = stationNow.format('YYYY-MM-DD');
      activity.businessDate = yesterdayStr;

      // 2. Database Date Objects (Midnight UTC consistency)
      // This matches your existing 00:00:00.000Z format
      const yesterdayDate = new Date(yesterdayStr + 'T00:00:00.000Z');
      const todayDate = new Date(todayStr + 'T00:00:00.000Z');

      console.log(`\n📍 [${loc.stationName}] Local Time: ${stationNow.format('HH:mm')} | Processing: ${yesterdayStr}`);

      // --- STEP 1: SALES SYNC ---
      if (loc.csoCode) {
        // Check if finalized sales already exist
        const existingSales = await FuelSales.findOne({
          stationId: loc._id,
          date: yesterdayDate,
          isLive: false
        });

        // Only fetch if missing, or if we are retrying (to catch late data)
        if (!existingSales || retryAttempt > 1) {
          const { salesData } = await getProcessedFuelSales(loc.csoCode, yesterdayStr);

          if (salesData && salesData.length > 0) {
            await FuelSales.findOneAndUpdate(
              { stationId: loc._id, date: yesterdayDate },
              actualFuelSalesUpdate(salesData, {
                // FIX: Calculate day of week from the station's yesterday
                dayOfWeek: dayNames[stationNow.clone().subtract(1, 'day').day()],
                isLive: false,
                lastFetchedAt: null,
                lastTransactionAt: null // Matches your existing reset logic
              }),
              { upsert: true }
            );
            activity.salesBatches++;
            console.log(`   ✅ Sales Synced for ${yesterdayStr}`);
          }
        }
      }

      // --- STEP 2: TANK SYNC ---
      const tanks = await FuelStationTank.find({ stationId: loc._id });
      for (const tank of tanks) {
        // Fetch from Supabase using the two-date logic (Yesterday's close, Today's open)
        const { openingVolume: todayOpen, openingTime: todayOpenTime, closingVolume: fetchedYesterdayClose } =
          await getTankReadingsForCron(loc.csoCode, tank.tankNo, yesterdayStr, todayStr);

        // If yesterday's closing reading is missing but today's opening reading
        // exists, use today's opening as the best available closing value for
        // yesterday. This keeps the historical transition continuous.
        const yesterdayClose = fetchedYesterdayClose === 0 && todayOpen !== 0
          ? todayOpen
          : fetchedYesterdayClose;

        if (fetchedYesterdayClose === 0 && todayOpen !== 0) {
          activity.fallbackReadings++;
          console.log(`   ⚠️ Tank ${tank.tankNo}: using today's opening (${todayOpen}) as yesterday's closing fallback.`);
        }

        // Validation: If data is missing (0), skip update on early retries to try again later
        if (todayOpen === 0 && retryAttempt < 3) {
          activity.tanksDeferred++;
          console.log(`   ⚠️ Tank ${tank.tankNo} opening is 0. Skipping for next retry window.`);
          continue;
        }

        const tankDoc = await FuelStationTank.findById(tank._id);
        if (!tankDoc) continue;

        // --- Historical Volume Logic (Yesterday) ---
        const yIdx = tankDoc.historicalVolume.findIndex(h =>
          h.date.toISOString().split('T')[0] === yesterdayStr
        );

        if (yIdx > -1) {
          tankDoc.historicalVolume[yIdx].closingVolume = yesterdayClose;
          // Fallback opening volume if missing
          if (!tankDoc.historicalVolume[yIdx].openingVolume || tankDoc.historicalVolume[yIdx].openingVolume === 0) {
            const prev = tankDoc.historicalVolume[yIdx - 1];
            if (prev) tankDoc.historicalVolume[yIdx].openingVolume = prev.closingVolume;
          }
        } else {
          const lastEntry = tankDoc.historicalVolume[tankDoc.historicalVolume.length - 1];
          tankDoc.historicalVolume.push({
            date: yesterdayDate,
            openingVolume: lastEntry ? lastEntry.closingVolume : 0,
            closingVolume: yesterdayClose
          });
        }

        // --- Historical Volume Logic (Today) ---
        const tIdx = tankDoc.historicalVolume.findIndex(h =>
          h.date.toISOString().split('T')[0] === todayStr
        );

        if (tIdx === -1) {
          tankDoc.historicalVolume.push({
            date: todayDate,
            openingVolume: todayOpen,
            closingVolume: 0
          });
        } else {
          tankDoc.historicalVolume[tIdx].openingVolume = todayOpen;
        }

        // --- Archive logic (Keep 40 days) ---
        if (tankDoc.historicalVolume.length > 40) {
          const toArchive = tankDoc.historicalVolume.slice(0, tankDoc.historicalVolume.length - 40);
          await FuelStationTankArchived.findOneAndUpdate(
            { stationId: loc._id, tankNo: tank.tankNo },
            {
              $push: { historicalVolume: { $each: toArchive } },
              $set: { grade: tank.grade, tankCapacity: tank.tankCapacity }
            },
            { upsert: true }
          );
          activity.readingsArchived += toArchive.length;
          tankDoc.historicalVolume = tankDoc.historicalVolume.slice(-40);
        }

        // Finalize Tank Status
        tankDoc.currentVolume = todayOpen;
        tankDoc.lastUpdatedVolumeReadingDateTime = todayOpenTime;
        tankDoc.historicalVolume.sort((a, b) => a.date - b.date);
        await tankDoc.save();
        activity.tanksUpdated++;
      }

      // --- STEP 3: SALES ARCHIVING ---
      const salesRetentionQuery = { stationId: loc._id, date: { $lte: todayDate } };
      const salesCount = await FuelSales.countDocuments(salesRetentionQuery);
      if (salesCount > 40) {
        const moveCount = salesCount - 40;
        const oldestSales = await FuelSales.find(salesRetentionQuery).sort({ date: 1 }).limit(moveCount);

        if (oldestSales.length > 0) {
          await FuelSalesArchived.insertMany(oldestSales);
          const idsToDelete = oldestSales.map(s => s._id);
          await FuelSales.deleteMany({ _id: { $in: idsToDelete } });
          activity.salesArchived += oldestSales.length;
          console.log(`   📦 [Archive] Moved ${oldestSales.length} Sales records to Archive.`);
        }
      }

      summary.completed++;
      cronLog.info('Station fuel sync finished', activity);
    } catch (err) {
      console.error(`   ❌ [ERROR] ${loc.stationName}:`, err.message);
      summary.failed++;
      cronLog.error('Station fuel sync did not finish', activity);
    }
  }
  return summary;
};

// This cron runs every hour at the 10th minute 
// between 10 PM (22) and 8 AM (08) Toronto time.
// Pattern: '10 22,23,0,1,2,3,4,5,6,7,8 * * *'
cron.schedule('10 22,23,0,1,2,3,4,5,6,7,8 * * *', async () => {
  console.log(`--- 🛰️ [Master Watcher] Checking local station windows at ${new Date().toISOString()} ---`);

  const locations = await Location.find({ type: 'store' });
  const syncs = [];
  let purgeFailed = false;
  const startSync = (loc, attempt) => runSmartSync(loc._id, attempt).then(
    result => result.completed > 0,
    () => {
      cronLog.error('Could not start station fuel sync', { site: loc.site || loc.stationName, attempt });
      return false;
    },
  );

  for (const loc of locations) {
    const tz = loc.timezone || 'America/Toronto';
    const localTime = moment.tz(tz);
    const hour = localTime.hour();

    // Primary Sync (12:10 AM)
    if (hour === 0) {
      console.log(`🚀 Primary Sync window for ${loc.stationName}`);
      syncs.push(startSync(loc, 1));
    }
    // First Retry (02:10 AM)
    else if (hour === 2) {
      console.log(`🔄 Retry 1 window for ${loc.stationName}`);
      syncs.push(startSync(loc, 2));
    }
    // Final Retry (04:10 AM)
    else if (hour === 4) {
      console.log(`🔄 Final Retry window for ${loc.stationName}`);
      syncs.push(startSync(loc, 3));

      // --- NEW PURGE LOGIC ---
      // Only run the purge once per day. 
      // We check if this is the first station in the loop to avoid calling purge 50 times.
      if (loc._id.toString() === locations[0]._id.toString()) {
        console.log("🧹 [Maintenance] Starting Supabase Data Purge...");
        try {
          await purgeOldData();
          cronLog.info('Purged expired Supabase fuel data');
        } catch {
          purgeFailed = true;
          cronLog.error('Could not purge expired Supabase fuel data');
          break;
        }
      }
    }
  }
  const results = await Promise.all(syncs);
  const completed = results.filter(Boolean).length;
  const failed = results.length - completed;
  cronLog.info('Fuel sync window totals', { stores: locations.length, attempted: results.length, completed, failed });
  if (results.length === 0) cronLog.skip('no_station_sync_window');
  else if (completed === 0) cronLog.fail('no_station_syncs_completed');
  else if (failed > 0 || purgeFailed) cronLog.partial('fuel_sync_operations_incomplete');
}, {
  scheduled: true,
  timezone: "America/Toronto"
});

module.exports = { runSmartSync };
