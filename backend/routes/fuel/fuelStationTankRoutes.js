const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { logChange } = require('../../middleware/changeLogger');
const Location = require("../../models/Location");
const FuelStationTank = require("../../models/fuel/FuelStationTank");
const FuelSales = require("../../models/fuel/FuelSales");
const FuelOrder = require("../../models/fuel/FuelOrder");
const { createKardpollSalesResolver } = require("../../services/kardpollFuelSales");
const {
  getLiveTankVolumes,
  getSingleTankHistoryByDay,
} = require("../../services/supaBaseService");
const { runDailyFuelSync } = require("../../manual/oldDailyFuelSync");
const { subDays, format } = require("date-fns");
const moment = require("moment-timezone");

// @route   GET /api/fuel-station-tanks/all-locations
// @desc    Get only "store" locations with their fuel rack/carrier + tank count
router.get("/all-locations", async (req, res) => {
  try {
    // 1. Filter by type: 'store' to ignore offices/other entities
    const locations = await Location.find({ type: "store" })
      .populate("defaultFuelRack", "rackName")
      .populate("defaultFuelCarrier", "carrierName")
      .lean();

    // 2. Get IDs of the filtered locations to narrow down the aggregation
    const storeIds = locations.map((loc) => loc._id);

    // 3. Get tank counts only for these specific stores
    const tankCounts = await FuelStationTank.aggregate([
      {
        $match: { stationId: { $in: storeIds } },
      },
      {
        $group: {
          _id: "$stationId",
          count: { $sum: 1 },
          // Collect all fuel grades and then use $addToSet to get unique ones
          availableGrades: { $addToSet: "$grade" },
        },
      },
    ]);

    // 4. Merge the counts into the store objects
    const merged = locations
      .map((loc) => {
        const data = tankCounts.find(
          (t) => t._id.toString() === loc._id.toString(),
        );
        return {
          ...loc,
          tankCount: data ? data.count : 0,
          // Default to empty array if no tanks found
          availableStationGrades: data ? data.availableGrades : [],
        };
      })
      .filter((loc) => loc.tankCount > 0);

    res.json(merged);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// This route will filter in manage configuration to show all stations without any filter
router.get("/stations", async (req, res) => {
  try {
    // 1. Filter by type: 'store' to ignore offices/other entities
    const locations = await Location.find({ type: "store" })
      .populate("defaultFuelRack", "rackName")
      .populate("defaultFuelCarrier", "carrierName")
      .lean();

    // 2. Get IDs of the filtered locations to narrow down the aggregation
    const storeIds = locations.map((loc) => loc._id);

    // 3. Get tank counts only for these specific stores
    const tankCounts = await FuelStationTank.aggregate([
      {
        $match: { stationId: { $in: storeIds } },
      },
      {
        $group: {
          _id: "$stationId",
          count: { $sum: 1 },
          // Collect all fuel grades and then use $addToSet to get unique ones
          availableGrades: { $addToSet: "$grade" },
        },
      },
    ]);

    // 4. Merge the counts into the store objects
    const merged = locations.map((loc) => {
      const data = tankCounts.find(
        (t) => t._id.toString() === loc._id.toString(),
      );
      return {
        ...loc,
        tankCount: data ? data.count : 0,
        // Default to empty array if no tanks found
        availableStationGrades: data ? data.availableGrades : [],
      };
    });

    res.json(merged);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Native Helper: Get 3-week average for a specific day of week
async function getAverageSales(stationId, targetDate, getCardlockSales, getPosGrade) {
  const dayOfWeek = targetDate.clone().locale("en").format("dddd");
  const startOfTarget = new Date(`${targetDate.format("YYYY-MM-DD")}T00:00:00.000Z`);

  // Fetch up to 5 instances to increase the chance of finding 3 "good" data points
  const pastSales = await FuelSales.find({
    stationId,
    dayOfWeek,
    date: { $lt: startOfTarget },
  })
    .sort({ date: -1 })
    .limit(5)
    .lean();

  const posByDate = new Map();
  for (const record of pastSales) {
    const date = record.date.toISOString().slice(0, 10);
    if (!posByDate.has(date)) posByDate.set(date, record.salesData);
  }
  const recentWeekdays = Array.from({ length: 5 }, (_, index) =>
    targetDate.clone().subtract(index + 1, "weeks").format("YYYY-MM-DD"),
  );
  const dates = [...new Set([...posByDate.keys(), ...recentWeekdays])];
  const cardlockByDate = await getCardlockSales(dates);
  const sampleDates = dates.filter(date =>
    posByDate.has(date) || cardlockByDate.get(date)?.volumes.size,
  ).sort().reverse().slice(0, 5);

  // Combine POS and Cardlock for each business date before filtering outliers.
  const gradeVolumes = Object.create(null);
  for (const date of sampleDates) {
    const dailyVolumes = new Map(cardlockByDate.get(date)?.volumes);
    for (const { grade, volume } of posByDate.get(date) ?? []) {
      const tankGrade = getPosGrade(grade);
      dailyVolumes.set(tankGrade, (dailyVolumes.get(tankGrade) ?? 0) + (volume || 0));
    }
    for (const [grade, volume] of dailyVolumes) {
      if (volume <= 0) continue;
      gradeVolumes[grade] ??= [];
      gradeVolumes[grade].push(volume);
    }
  }

  const averages = Object.create(null);

  Object.keys(gradeVolumes).forEach((grade) => {
    let volumes = gradeVolumes[grade];

    if (volumes.length > 2) {
      // Need at least 3 points to detect an outlier effectively
      volumes = volumes.filter((val, index, self) => {
        const others = self.filter((_, i) => i !== index);
        const avgOfOthers = others.reduce((a, b) => a + b, 0) / others.length;

        const isTooLow = val < avgOfOthers * 0.5; // 50% below average
        const isTooHigh = val > avgOfOthers * 1.5; // 50% above average

        return !isTooLow && !isTooHigh;
      });
    }

    if (volumes.length > 0) {
      const finalVolumes = volumes.slice(0, 3);
      const sum = finalVolumes.reduce((a, b) => a + b, 0);
      averages[grade] = sum / finalVolumes.length;
    } else {
      averages[grade] = 0;
    }
  });

  return averages;
}

/**
 * GET /api/fuel-station-tanks/history/:tankId
 * Fetches time-series volume data for a specific tank using Supabase
 */
router.get("/history/:tankId", async (req, res) => {
  try {
    const { tankId } = req.params;
    const { date } = req.query; // Expecting format 'YYYY-MM-DD'

    // 1. Fetch Tank & Location metadata from MongoDB
    // We populate 'stationId' to get the csoCode (station_sk)
    const tank = await FuelStationTank.findById(tankId).populate("stationId");

    if (!tank) {
      return res.status(404).json({ message: "Tank configuration not found" });
    }

    if (!tank.stationId || !tank.stationId.csoCode) {
      return res
        .status(400)
        .json({ message: "Station CSO Code mapping is missing" });
    }

    // 2. Call your existing Supabase Service function
    // Mapping: station_sk = csoCode, tank_id = tankNo
    const historyData = await getSingleTankHistoryByDay(
      tank.stationId.csoCode,
      tank.tankNo,
      date,
    );

    // 3. Return the array of readings to the frontend chart
    res.json(historyData);
  } catch (err) {
    console.error("Error in Tank History Route:", err);
    res.status(500).json({
      message: "Internal Server Error fetching tank history",
      error: err.message,
    });
  }
});

// router.get('/reconciliation/:stationId', async (req, res) => {
//   try {
//     const { stationId } = req.params;
//     if (!stationId || stationId === "[object Object]") {
//       return res.status(400).json({ message: "Invalid Station ID provided" });
//     }

//     const sId = new mongoose.Types.ObjectId(stationId);

//     // 1. Get Today's date string in YYYY-MM-DD format
//     const todayStr = new Date().toISOString().split('T')[0];

//     const searchDate = new Date();
//     searchDate.setDate(searchDate.getDate() - 15);

//     const tanks = await FuelStationTank.find({ stationId: sId });
//     const sales = await FuelSales.find({
//       stationId: sId,
//       date: { $gte: searchDate }
//     }).sort({ date: -1 });

//     // Helper: Consistent YYYY-MM-DD conversion
//     const toISODate = (date) => new Date(date).toISOString().split('T')[0];

//     const reconciliationData = sales
//       .filter(saleDay => toISODate(saleDay.date) !== todayStr) // 2. Strictly exclude today
//       .map(saleDay => {
//         const saleDateStr = toISODate(saleDay.date);

//         return {
//           date: saleDay.date,
//           grades: saleDay.salesData.map(s => {
//             const gradeTanks = tanks.filter(t => t.grade === s.grade);
//             let openingSum = 0;
//             let closingSum = 0;

//             gradeTanks.forEach(tank => {
//               // 3. Match historical records using the ISO date string
//               const hist = tank.historicalVolume?.find(h => toISODate(h.date) === saleDateStr);
//               if (hist) {
//                 openingSum += hist.openingVolume;
//                 closingSum += hist.closingVolume;
//               }
//             });

//             const draw = openingSum - closingSum;
//             return {
//               grade: s.grade,
//               salesVolume: s.volume || 0,
//               physicalDraw: draw,
//               variance: (s.volume || 0) - draw
//             };
//           })
//         };
//       });

//     res.json(reconciliationData);
//   } catch (err) {
//     console.error("Reconciliation Error:", err);
//     res.status(500).json({ message: err.message });
//   }
// });

router.get("/reconciliation/:stationId", async (req, res) => {
  try {
    const { stationId } = req.params;
    const sId = new mongoose.Types.ObjectId(stationId);

    const location = await Location.findById(sId).select("timezone").lean();
    const tz = location?.timezone || "America/Toronto";

    // 1. Define the overall search window (Last 15 days) based on Station Time
    const startOfWindow = moment
      .tz(tz)
      .subtract(15, "days")
      .startOf("day")
      .toDate();
    const endOfWindow = moment.tz(tz).startOf("day").toDate();

    // 2. Fetch all necessary data in parallel
    const [tanks, sales, orders] = await Promise.all([
      FuelStationTank.find({ stationId: sId }).lean(),
      FuelSales.find({
        stationId: sId,
        date: { $gte: startOfWindow, $lt: endOfWindow },
        isLive: false,
      })
        .sort({ date: -1 })
        .lean(),
      FuelOrder.find({
        station: sId,
        estimatedDeliveryDate: { $gte: startOfWindow, $lt: endOfWindow },
        currentStatus: "Delivered",
      }).lean(),
    ]);

    // Helper: Force date to a simple YYYY-MM-DD string using UTC baseline
    const getSimpleDateString = (date) => {
      if (!date) return null;
      return moment.utc(date).format("YYYY-MM-DD");
    };

    // 3. Process the reconciliation data
    const reconciliationData = sales.map((saleDay) => {
      // Use UTC format for the sale day as the anchor (e.g., "2026-04-28")
      const saleDateStr = getSimpleDateString(saleDay.date);

      return {
        date: saleDay.date,
        grades: saleDay.salesData.map((s) => {
          const gradeTanks = tanks.filter((t) => t.grade === s.grade);
          let openingSum = 0;
          let closingSum = 0;

          // A. Deliveries: Filter using the simple UTC date string
          const dayDeliveries = orders
            .filter((o) => {
              const orderDateStr = getSimpleDateString(o.estimatedDeliveryDate);
              return orderDateStr === saleDateStr;
            })
            .reduce((sum, o) => {
              // --- E15 RECONCILIATION TWEAK ---
              // If we are evaluating the Regular grade, grab both Regular and E15 volumes
              const itemsToSum = o.items.filter(
                (i) =>
                  i.grade === s.grade ||
                  (s.grade === "Regular" && i.grade === "E15"),
              );
              const orderVolume = itemsToSum.reduce(
                (acc, i) => acc + (i.ltrs || 0),
                0,
              );
              return sum + orderVolume;
            }, 0);

          // B. Tank Readings: Match historical records to the same UTC date string
          gradeTanks.forEach((tank) => {
            const hist = tank.historicalVolume?.find(
              (h) => getSimpleDateString(h.date) === saleDateStr,
            );
            if (hist) {
              openingSum += hist.openingVolume || 0;
              closingSum += hist.closingVolume || 0;
            }
          });

          // C. Math: (Opening + Inbound) - Closing = Outbound (Physical Draw)
          const physicalDraw = openingSum + dayDeliveries - closingSum;

          return {
            grade: s.grade,
            openingVolume: openingSum,
            closingVolume: closingSum,
            deliveries: dayDeliveries,
            salesVolume: s.volume || 0,
            physicalDraw: physicalDraw,
            // Variance: How much "extra" or "less" left the tank vs what was sold
            variance: physicalDraw - (s.volume || 0),
          };
        }),
      };
    });

    res.json(reconciliationData);
  } catch (err) {
    console.error("Reconciliation Error:", err);
    res.status(500).json({ message: err.message });
  }
});

router.get("/station/:stationId", async (req, res) => {
  try {
    const { stationId } = req.params;
    const { date: dateStr } = req.query; // Expecting "YYYY-MM-DD" from frontend

    // 1. Setup Station Timezone
    const station = await Location.findById(stationId)
      .select("timezone site stationName csoCode")
      .lean();
    const tz = station?.timezone || "America/Toronto";

    // 2. Define Time Markers in Station Local Time
    const stationNow = moment.tz(tz).startOf("day");
    const targetDate = moment.tz(dateStr, tz).startOf("day");

    const isPast = targetDate.isBefore(stationNow, "day");
    const isToday = targetDate.isSame(stationNow, "day");
    const isFuture = targetDate.isAfter(stationNow, "day");

    const targetDay = targetDate.format("YYYY-MM-DD");

    // 3. Fetch Base Data
    const tanks = await FuelStationTank.find({ stationId }).lean();
    const regularGrade = tanks.some(tank => tank.grade === "E15") &&
      !tanks.some(tank => tank.grade === "Regular") ? "E15" : "Regular";
    const getCardlockSales = await createKardpollSalesResolver(station, regularGrade);
    const getPosGrade = grade => grade === "Regular" ? regularGrade : grade;
    const estimateSales = day => getAverageSales(stationId, day, getCardlockSales, getPosGrade);
    const [avgSales, cardlockByDate] = await Promise.all([
      isPast ? {} : estimateSales(targetDate),
      getCardlockSales([targetDay]),
    ]);
    const cardlockSales = cardlockByDate.get(targetDay);

    // 4. Projection Pipeline (for Future dates)
    let gradePipeline = {};
    if (isFuture || isToday) {
      const todayStr = stationNow.format("YYYY-MM-DD");

      // Step A: Initialize with Today's Opening Volume
      tanks.forEach((tank) => {
        const todayHist = tank.historicalVolume?.find(
          (h) => new Date(h.date).toISOString().split("T")[0] === todayStr,
        );
        let startVol = todayHist?.openingVolume || 0;

        // --- FALLBACK LOGIC ---
        if (startVol === 0) {
          const yesterdayStr = stationNow
            .clone()
            .subtract(1, "day")
            .format("YYYY-MM-DD");
          const yesterdayHist = tank.historicalVolume?.find(
            (h) =>
              new Date(h.date).toISOString().split("T")[0] === yesterdayStr,
          );

          if (yesterdayHist && yesterdayHist.closingVolume > 0) {
            startVol = yesterdayHist.closingVolume;
          }
        }
        gradePipeline[tank.grade] = (gradePipeline[tank.grade] || 0) + startVol;
      });

      // Step B: IMPORTANT - Add Today's deliveries and subtract Today's sales
      const todayAvgSales = isToday ? avgSales : await estimateSales(stationNow);
      const todayOrders = await FuelOrder.find({
        station: stationId,
        currentStatus: { $ne: "Cancelled" },
        estimatedDeliveryDate: {
          $gte: stationNow.clone().startOf("day").toDate(),
          $lte: stationNow.clone().endOf("day").toDate(),
        },
      }).lean();

      Object.keys(gradePipeline).forEach((grade) => {
        const todayOrderVol = todayOrders.reduce((sum, o) => {
          // --- E15 LOGIC TWEAK ---
          // If compiling for Regular, match both Regular and E15 items
          const itemsToSum = o.items.filter(
            (i) =>
              i.grade === grade || (grade === "Regular" && i.grade === "E15"),
          );
          const orderVolume = itemsToSum.reduce(
            (acc, i) => acc + (i.ltrs || 0),
            0,
          );
          return sum + orderVolume;
        }, 0);

        // Move the needle from Opening -> Estimated Closing of Today
        gradePipeline[grade] =
          gradePipeline[grade] + todayOrderVol - (todayAvgSales[grade] || 0);
      });

      // Step C: If we are looking further than tomorrow, loop through the gap
      if (isFuture) {
        let cursor = stationNow.clone().add(1, "day"); // Start from Tomorrow
        while (cursor.isBefore(targetDate, "day")) {
          const dayAvg = await estimateSales(cursor);
          const dayOrders = await FuelOrder.find({
            station: stationId,
            currentStatus: { $ne: "Cancelled" },
            estimatedDeliveryDate: {
              $gte: cursor.clone().startOf("day").toDate(),
              $lte: cursor.clone().endOf("day").toDate(),
            },
          }).lean();

          Object.keys(gradePipeline).forEach((grade) => {
            const dailyOrderVol = dayOrders.reduce((sum, o) => {
              // --- E15 LOGIC TWEAK ---
              // If compiling for Regular, match both Regular and E15 items
              const itemsToSum = o.items.filter(
                (i) =>
                  i.grade === grade ||
                  (grade === "Regular" && i.grade === "E15"),
              );
              const orderVolume = itemsToSum.reduce(
                (acc, i) => acc + (i.ltrs || 0),
                0,
              );
              return sum + orderVolume;
            }, 0);

            gradePipeline[grade] =
              gradePipeline[grade] + dailyOrderVol - (dayAvg[grade] || 0);
          });
          cursor.add(1, "day");
        }
      }
    }

    // 5. Fetch Target Day Records
    const startOfTarget = targetDate.clone().startOf("day").toDate();
    const endOfTarget = targetDate.clone().endOf("day").toDate();
    const utcMidnight = new Date(`${dateStr}T00:00:00.000Z`);

    const salesQuery = { stationId, date: { $in: [utcMidnight, startOfTarget] } };
    const [orders, actualSalesRecord] = await Promise.all([
      FuelOrder.find({
        station: stationId,
        currentStatus: { $ne: "Cancelled" },
        estimatedDeliveryDate: { $gte: startOfTarget, $lte: endOfTarget },
      }).lean(),

      FuelSales.findOne(salesQuery).lean(),
    ]);
    const posVolumes = new Map();
    for (const { grade, volume } of actualSalesRecord?.salesData ?? []) {
      const tankGrade = getPosGrade(grade);
      posVolumes.set(tankGrade, (posVolumes.get(tankGrade) ?? 0) + (volume || 0));
    }

    // 6. Enrichment Logic
    const enrichedTanks = tanks.map((tank) => {
      let openingL = 0;
      let estSalesL = 0;
      let currentSalesL = 0;
      let closingL = 0;

      const tanksOfSameGrade =
        tanks.filter((t) => t.grade === tank.grade).length || 1;
      const posVolume = posVolumes.get(tank.grade) ?? 0;
      const cardlockVolume = cardlockSales.volumes.get(tank.grade) ?? 0;

      // --- E15 LOGIC TWEAK ---
      // If the tank grade is Regular, look up both Regular and E15 volumes within target day orders
      const totalGradeOrders = orders.reduce((sum, o) => {
        const itemsToSum = o.items.filter(
          (i) =>
            i.grade === tank.grade ||
            (tank.grade === "Regular" && i.grade === "E15"),
        );
        const orderVolume = itemsToSum.reduce(
          (acc, i) => acc + (i.ltrs || 0),
          0,
        );
        return sum + orderVolume;
      }, 0);

      const splitOrders = totalGradeOrders / tanksOfSameGrade;

      // --- STRATEGIC COMPILATION WINDOWS ---
      if (isPast || isToday) {
        const hist = tank.historicalVolume?.find((h) => {
          if (!h.date) return false;
          const dbDateStr = new Date(h.date).toISOString().split("T")[0];
          return dbDateStr === dateStr;
        });

        if (hist) {
          openingL = hist.openingVolume || 0;
          closingL = isPast ? hist.closingVolume || 0 : 0;

          if (isToday && openingL === 0) {
            const yesterdayStr = targetDate
              .clone()
              .subtract(1, "day")
              .format("YYYY-MM-DD");
            const yesterdayHist = tank.historicalVolume?.find((h) => {
              if (!h.date) return false;
              const dbStr = new Date(h.date).toISOString().split("T")[0];
              return dbStr === yesterdayStr;
            });

            if (yesterdayHist && yesterdayHist.closingVolume > 0) {
              openingL = yesterdayHist.closingVolume;
            }
          }
        } else if (isToday) {
          const yesterdayStr = targetDate
            .clone()
            .subtract(1, "day")
            .format("YYYY-MM-DD");
          const yesterdayHist = tank.historicalVolume?.find((h) => {
            if (!h.date) return false;
            const dbStr = new Date(h.date).toISOString().split("T")[0];
            return dbStr === yesterdayStr;
          });
          openingL = yesterdayHist?.closingVolume || 0;
        }

        if (isPast) {
          estSalesL = (posVolume + cardlockVolume) / tanksOfSameGrade;
        } else {
          estSalesL = (avgSales[tank.grade] || 0) / tanksOfSameGrade;
          const livePosVolume = actualSalesRecord?.isLive ? posVolume : 0;
          currentSalesL = (livePosVolume + cardlockVolume) / tanksOfSameGrade;
          closingL = openingL + splitOrders - estSalesL;
        }
      } else if (isFuture) {
        openingL = (gradePipeline[tank.grade] || 0) / tanksOfSameGrade;
        estSalesL = (avgSales[tank.grade] || 0) / tanksOfSameGrade;
        closingL = openingL + splitOrders - estSalesL;
      }

      return {
        ...tank,
        openingL: Math.round(openingL),
        estSalesL: Math.round(estSalesL),
        currentSalesL: Math.round(currentSalesL),
        closingL: Math.round(closingL),
        orderL: Math.round(splitOrders),
      };
    });

    res.json({
      tanks: enrichedTanks,
      lastTransaction: actualSalesRecord?.lastTransactionAt || null,
      stationToday: stationNow.format("YYYY-MM-DD"),
      hasCardlockSales: cardlockSales.hasSales,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// router.get('/station/:stationId', async (req, res) => {
//   try {
//     // const { stationId } = req.params;
//     // const selectedDate = new Date(req.query.date);
//     // const today = new Date();
//     // today.setHours(0, 0, 0, 0);

//     // const compareDate = new Date(selectedDate);
//     // compareDate.setHours(0, 0, 0, 0);

//     // const isPast = compareDate < today;
//     // const isToday = compareDate.getTime() === today.getTime();
//     // const isFuture = compareDate > today;
//     const { stationId } = req.params;
//     const { date: dateStr } = req.query; // e.g., "2026-04-22"

//     const location = await Location.findById(stationId).lean();
//     const tz = location.timezone || 'America/Toronto';

//     // "Today" relative to the station's location
//     const stationNow = moment().tz(tz).startOf('day');
//     const compareDate = moment.tz(dateStr, tz).startOf('day');

//     const isPast = compareDate.isBefore(stationNow);
//     const isToday = compareDate.isSame(stationNow);
//     const isFuture = compareDate.isAfter(stationNow);

//     // Normalize start/end for queries
//     const startOfDay = compareDate.clone().startOf('day').toDate();
//     const endOfDay = compareDate.clone().endOf('day').toDate();

//     // const [tanks, avgSales] = await Promise.all([
//     //   FuelStationTank.find({ stationId }).lean(),
//     //   getAverageSales(stationId, selectedDate)
//     // ]);

//     const [tanks, avgSales] = await Promise.all([
//       FuelStationTank.find({ stationId }).lean(),
//       getAverageSales(stationId, compareDate.toDate()) // Use the moment object
//     ]);

//     // PIPELINE: Aggregate all tanks of the same grade into one "Grade Volume"
//     let gradePipeline = {};

//     if (isFuture || isToday) {
//       // Initialize the pipeline with the sum of all tanks per grade for Today
//       tanks.forEach(tank => {
//         // const todayHist = tank.historicalVolume?.find(h =>
//         //   new Date(h.date).toDateString() === today.toDateString()
//         // );
//         const todayHist = tank.historicalVolume?.find(h =>
//           moment(h.date).tz(tz).format('YYYY-MM-DD') === dateStr
//         );
//         const startVol = todayHist?.openingVolume || 0;
//         gradePipeline[tank.grade] = (gradePipeline[tank.grade] || 0) + startVol;
//       });

//       // If looking at a future date, run the daily recursion
//       if (isFuture) {
//         let tempDate = new Date(today);
//         while (tempDate < compareDate) {
//           const dayAvg = await getAverageSales(stationId, tempDate);
//           const dayOrders = await FuelOrder.find({
//             station: stationId,
//             estimatedDeliveryDate: {
//               $gte: new Date(tempDate).setHours(0, 0, 0, 0),
//               $lte: new Date(tempDate).setHours(23, 59, 59, 999)
//             }
//           }).lean();

//           // Calculate for each grade across all its tanks
//           Object.keys(gradePipeline).forEach(grade => {
//             const dailyOrderVol = dayOrders.reduce((sum, order) => {
//               const item = order.items.find(i => i.grade === grade);
//               return sum + (item?.ltrs || 0);
//             }, 0);

//             const dailySales = dayAvg[grade] || 0;
//             // Carrying the total grade volume forward
//             gradePipeline[grade] = (gradePipeline[grade] + dailyOrderVol) - dailySales;
//           });

//           tempDate.setDate(tempDate.getDate() + 1);
//         }
//       }
//     }

//     // Fetch orders and actual sales for the target date
//     const [orders, actualSalesRecord] = await Promise.all([
//       FuelOrder.find({
//         station: stationId,
//         estimatedDeliveryDate: { $gte: startOfDay, $lte: endOfDay }
//       }).lean(),
//       FuelSales.findOne({
//         stationId,
//         date: { $gte: startOfDay, $lte: endOfDay }
//       }).lean()
//     ]);

//     // const enrichedTanks = tanks.map(tank => {
//     //   let openingL = 0;
//     //   let estSalesL = 0;
//     //   let currentSalesL = 0;
//     //   let closingL = 0;

//     //   // Sales are usually grade-based, so we split them across tanks of the same grade
//     //   // (Assuming equal draw or just for display purposes)
//     //   const tanksOfSameGrade = tanks.filter(t => t.grade === tank.grade).length;
//     //   const salesEntry = actualSalesRecord?.salesData?.find(s => s.grade === tank.grade);

//     //   const gradeOrders = orders.reduce((sum, order) => {
//     //     const item = order.items.find(i => i.grade === tank.grade);
//     //     return sum + (item?.ltrs || 0);
//     //   }, 0);

//     //   if (isPast || isToday) {
//     //     const hist = tank.historicalVolume?.find(h =>
//     //       new Date(h.date).toISOString().split('T')[0] === selectedDate.toISOString().split('T')[0]
//     //     );
//     //     openingL = hist?.openingVolume || 0;

//     //     if (isPast) {
//     //       // Show actual historical sales split by tank
//     //       estSalesL = (salesEntry?.volume || 0) / tanksOfSameGrade;
//     //       closingL = hist?.closingVolume || 0;
//     //     } else {
//     //       estSalesL = (avgSales[tank.grade] || 0) / tanksOfSameGrade;
//     //       currentSalesL = (actualSalesRecord?.isLive) ? (salesEntry?.volume || 0) / tanksOfSameGrade : 0;
//     //       closingL = (openingL + gradeOrders) - estSalesL;
//     //     }
//     //   }
//     //   // else if (isFuture) {
//     //   //   // FUTURE: Use the recursive pipeline total divided by number of tanks
//     //   //   openingL = (gradePipeline[tank.grade] || 0) / tanksOfSameGrade;
//     //   //   estSalesL = (avgSales[tank.grade] || 0) / tanksOfSameGrade;
//     //   //   closingL = (openingL + gradeOrders) - estSalesL;
//     //   // }
//     //   else if (isFuture) {
//     //     // FIX: Instead of giving the WHOLE pipeline volume to each tank,
//     //     // divide it by the number of tanks so the frontend SUM is correct.

//     //     const totalGradeVolume = (gradePipeline[tank.grade] || 0);

//     //     // Calculate the Opening, Sales, and Closing for the WHOLE grade first
//     //     const totalOpening = totalGradeVolume;
//     //     const totalSales = (avgSales[tank.grade] || 0);
//     //     const totalClosing = (totalOpening + gradeOrders) - totalSales;

//     //     // Split them equally across the tanks
//     //     openingL = totalOpening / tanksOfSameGrade;
//     //     estSalesL = totalSales / tanksOfSameGrade;
//     //     closingL = totalClosing / tanksOfSameGrade;
//     //   }
//     //   return {
//     //     ...tank,
//     //     openingL: Math.round(openingL),
//     //     estSalesL: Math.round(estSalesL),
//     //     currentSalesL: Math.round(currentSalesL),
//     //     closingL: Math.round(closingL)
//     //   };
//     // });
//     const enrichedTanks = tanks.map(tank => {
//       let openingL = 0;
//       let estSalesL = 0;
//       let currentSalesL = 0;
//       let closingL = 0;

//       const tanksOfSameGrade = tanks.filter(t => t.grade === tank.grade).length;
//       const salesEntry = actualSalesRecord?.salesData?.find(s => s.grade === tank.grade);

//       // Total volume ordered for this specific grade today
//       const totalGradeOrders = orders.reduce((sum, order) => {
//         const item = order.items.find(i => i.grade === tank.grade);
//         return sum + (item?.ltrs || 0);
//       }, 0);

//       // DIVIDE the orders by number of tanks so the frontend sum is correct
//       const splitOrders = totalGradeOrders / tanksOfSameGrade;

//       if (isPast || isToday) {
//         // const hist = tank.historicalVolume?.find(h =>
//         //   new Date(h.date).toISOString().split('T')[0] === selectedDate.toISOString().split('T')[0]
//         // );
//         // Replace the .find inside enrichedTanks:
//         const hist = tank.historicalVolume?.find(h =>
//           moment(h.date).tz(tz).format('YYYY-MM-DD') === dateStr
//         );

//         openingL = hist?.openingVolume || 0;

//         if (isPast) {
//           estSalesL = (salesEntry?.volume || 0) / tanksOfSameGrade;
//           closingL = hist?.closingVolume || 0;
//         } else {
//           // TODAY logic
//           estSalesL = (avgSales[tank.grade] || 0) / tanksOfSameGrade;
//           currentSalesL = (actualSalesRecord?.isLive) ? (salesEntry?.volume || 0) / tanksOfSameGrade : 0;

//           // FIX: Ensure closing volume includes the split orders
//           closingL = (openingL + splitOrders) - estSalesL;
//         }
//       }
//       else if (isFuture) {
//         const totalGradeVolume = (gradePipeline[tank.grade] || 0);
//         const totalSales = (avgSales[tank.grade] || 0);

//         // Split everything equally
//         openingL = totalGradeVolume / tanksOfSameGrade;
//         estSalesL = totalSales / tanksOfSameGrade;
//         // Closing = (Grade Opening / n + Grade Orders / n) - (Grade Sales / n)
//         closingL = (openingL + splitOrders) - estSalesL;
//       }

//       return {
//         ...tank,
//         openingL: Math.round(openingL),
//         estSalesL: Math.round(estSalesL),
//         currentSalesL: Math.round(currentSalesL),
//         closingL: Math.round(closingL),
//         orderL: Math.round(splitOrders) // Adding this helps debugging on frontend
//       };
//     });

//     // res.json(enrichedTanks);
//     res.json({
//       tanks: enrichedTanks,
//       // Add this metadata to the top level of the response
//       lastTransaction: actualSalesRecord?.lastTransactionAt || null
//     });
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

// GET /api/fuel-station-tanks/sync-all-volumes
// router.get('/sync-all-volumes', async (req, res) => {
//   try {
//     const liveReadings = await getLiveTankVolumes();
//     // Populate stationId to access stationName and csoCode
//     const allTanks = await FuelStationTank.find({}).populate('stationId');

//     const updatePromises = allTanks.map(async (tank) => {
//       const reading = liveReadings.find(r =>
//         r.Station_SK === tank.stationId?.csoCode &&
//         Number(r.Tank_No) === tank.tankNo
//       );

//       let updatedDoc = tank;
//       if (reading) {
//         updatedDoc = await FuelStationTank.findByIdAndUpdate(tank._id, {
//           currentVolume: Math.round(reading.Volume),
//           lastUpdatedVolumeReadingDateTime: reading.ReadingTime
//         }, { new: true }).populate('stationId'); // Re-populate for the response
//       }

//       // Return a flattened object so stationName is at the top level
//       return {
//         ...updatedDoc.toObject(),
//         stationName: updatedDoc.stationId?.stationName || "Unknown"
//       };
//     });

//     const results = await Promise.all(updatePromises);
//     res.json(results);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

// router.get('/sync-all-volumes', async (req, res) => {
//   try {
//     const liveReadings = await getLiveTankVolumes();
//     const allTanks = await FuelStationTank.find({}).populate('stationId');

//     const updatePromises = allTanks.map(async (tank) => {
//       const reading = liveReadings.find(r =>
//         r.Station_SK === tank.stationId?.csoCode &&
//         Number(r.Tank_No) === tank.tankNo
//       );

//       let statusString = "No latest reading available";
//       let currentVolume = tank.currentVolume;

//       if (reading) {
//         // 1. Get current date at the station's timezone
//         const stationTimezone = tank.stationId?.timezone || 'UTC';
//         const nowAtStation = new Intl.DateTimeFormat('en-CA', {
//           timeZone: stationTimezone,
//           year: 'numeric', month: '2-digit', day: '2-digit'
//         }).format(new Date()); // Returns YYYY-MM-DD

//         const yesterdayAtStation = format(subDays(new Date(nowAtStation), 1), 'yyyy-MM-dd');
//         const readingDateStr = reading.ReadingDate; // Already YYYY-MM-DD from Supabase

//         // 2. Logic Check
//         if (readingDateStr === nowAtStation) {
//           statusString = reading.ReadingTime; // Normal
//         } else if (readingDateStr === yesterdayAtStation) {
//           statusString = `${reading.ReadingTime} (Yesterday)`;
//         } else {
//           statusString = "No latest reading available";
//         }

//         currentVolume = Math.round(reading.Volume);
//       } else if (tank.lastUpdatedVolumeReadingDateTime?.includes("(Manual)")) {
//         // ATG failed, but check if we have a manual reading
//         // Format is "HH:mm YYYY-MM-DD (Manual)"
//         const parts = tank.lastUpdatedVolumeReadingDateTime.split(" ");
//         const manualDateStr = parts[1]; // Get YYYY-MM-DD

//         const stationTimezone = tank.stationId?.timezone || 'UTC';
//         const nowAtStation = new Intl.DateTimeFormat('en-CA', {
//           timeZone: stationTimezone,
//           year: 'numeric', month: '2-digit', day: '2-digit'
//         }).format(new Date());

//         const yesterdayAtStation = format(subDays(new Date(nowAtStation), 1), 'yyyy-MM-dd');

//         if (manualDateStr === nowAtStation) {
//           statusString = tank.lastUpdatedVolumeReadingDateTime; // Keep as is
//         } else if (manualDateStr === yesterdayAtStation) {
//           // Inject (Yesterday) before (Manual)
//           statusString = `${parts[0]} ${parts[1]} (Yesterday) (Manual)`;
//         } else {
//           statusString = "No latest reading available";
//         }
//       }

//       const updatedDoc = await FuelStationTank.findByIdAndUpdate(tank._id, {
//         currentVolume: currentVolume,
//         lastUpdatedVolumeReadingDateTime: statusString
//       }, { new: true }).populate('stationId');

//       return {
//         ...updatedDoc.toObject(),
//         stationName: updatedDoc.stationId?.stationName || "Unknown"
//       };
//     });

//     const results = await Promise.all(updatePromises);
//     res.json(results);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

router.get("/sync-all-volumes", async (req, res) => {
  try {
    const liveReadings = await getLiveTankVolumes();
    const allTanks = await FuelStationTank.find({}).populate("stationId");

    const updatePromises = allTanks.map(async (tank) => {
      const reading = liveReadings.find(
        (r) =>
          r.Station_SK === tank.stationId?.csoCode &&
          Number(r.Tank_No) === tank.tankNo,
      );

      // Default state
      let statusString = "No latest reading available";
      let currentVolume = tank.currentVolume;

      // 1. Calculate Station Context
      const stationTimezone = tank.stationId?.timezone || "UTC";
      const nowAtStation = new Intl.DateTimeFormat("en-CA", {
        timeZone: stationTimezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      const yesterdayAtStation = format(
        subDays(new Date(nowAtStation), 1),
        "yyyy-MM-dd",
      );

      // 2. Logic Check - Check Supabase Freshness
      const isSupabaseFresh =
        reading &&
        (reading.ReadingDate === nowAtStation ||
          reading.ReadingDate === yesterdayAtStation);

      if (isSupabaseFresh) {
        // PRIORITY 1: Supabase has current/yesterday data
        statusString =
          reading.ReadingDate === nowAtStation
            ? `${reading.ReadingDate} ${reading.ReadingTime}`
            : `${reading.ReadingDate} ${reading.ReadingTime} (Yesterday)`;
        currentVolume = Math.round(reading.Volume);
      } else if (tank.lastUpdatedVolumeReadingDateTime?.includes("(Manual)")) {
        // PRIORITY 2: Supabase is stale/missing, but we have a Manual reading record
        const parts = tank.lastUpdatedVolumeReadingDateTime.split(" ");
        const manualDateStr = parts[0]; // "2026-04-20"
        const manualTimeStr = parts[1]; // "14:30"

        if (manualDateStr === nowAtStation) {
          // It's from today - Keep the original manual string as is
          statusString = tank.lastUpdatedVolumeReadingDateTime;
        } else if (manualDateStr === yesterdayAtStation) {
          // It's from yesterday - Inject the (Yesterday) tag if not already present
          statusString = tank.lastUpdatedVolumeReadingDateTime.includes(
            "(Yesterday)",
          )
            ? tank.lastUpdatedVolumeReadingDateTime
            : `${manualDateStr} ${manualTimeStr} (Yesterday) (Manual)`;
        } else {
          // Too old
          statusString = "No latest reading available";
        }
      } else {
        statusString = "No latest reading available";
      }

      const updatedDoc = await FuelStationTank.findByIdAndUpdate(
        tank._id,
        {
          currentVolume: currentVolume,
          lastUpdatedVolumeReadingDateTime: statusString,
        },
        { new: true },
      ).populate("stationId");

      return {
        ...updatedDoc.toObject(),
        stationName: updatedDoc.stationId?.stationName || "Unknown",
      };
    });

    const results = await Promise.all(updatePromises);
    res.json(results);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// @route   GET /api/fuel-station-tanks/location/:id
// @desc    Get location fuel settings and its tanks
router.get("/location/:id", async (req, res) => {
  try {
    const location = await Location.findById(req.params.id)
      .populate("defaultFuelRack")
      .populate("defaultFuelCarrier");
    const tanks = await FuelStationTank.find({ stationId: req.params.id });
    res.json({ location, tanks });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// @route   PUT /api/fuel-station-tanks/location/:id
// @desc    Update only the 4 allowed fuel-related fields for a Location
// router.put('/location/:id', async (req, res) => {
//   const { fuelStationNumber, address, defaultFuelRack, defaultFuelCarrier, fuelCustomerName } = req.body;
//   try {
//     const updated = await Location.findByIdAndUpdate(
//       req.params.id,
//       { fuelStationNumber, address, defaultFuelRack, defaultFuelCarrier, fuelCustomerName },
//       { new: true }
//     );
//     res.json(updated);
//   } catch (err) {
//     res.status(400).json({ message: err.message });
//   }
// });
// @route   PUT /api/fuel-station-tanks/location/:id
// @desc    Update allowed fuel-related fields for a Location including available selling grades
router.put("/location/:id", async (req, res) => {
  const {
   
    fuelStationNumber,
   
    address,
   
    defaultFuelRack,
   
    defaultFuelCarrier,
   
    fuelCustomerName,
    availableGrades // Destructured here
 ,
  } = req.body;

  try {
    const before = await Location.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ message: 'Location not found' });
    const updated = await Location.findByIdAndUpdate(
      req.params.id,
      {
       
        fuelStationNumber,
       
        address,
       
        defaultFuelRack,
       
        defaultFuelCarrier,
       
        fuelCustomerName,

        availableGrades // Included in update document payload
      },
      { new: true },
    );
    await logChange(req, {
      action: 'update', resourceType: 'fuel-station', resourceId: updated._id,
      resourceLabel: updated.stationName || updated.site, before, after: updated.toObject(),
      success: true, statusCode: 200, source: 'fuel-management.manage.stations',
    });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// @route   POST /api/fuel-station-tanks/tanks
// @desc    Add a new tank to a station
router.post("/tanks", async (req, res) => {
  try {
    const newTank = new FuelStationTank(req.body);
    const saved = await newTank.save();
    await logChange(req, {
      action: 'create', resourceType: 'fuel-station-tank', resourceId: saved._id,
      resourceLabel: `Tank #${saved.tankNo}`, before: null, after: saved.toObject(),
      success: true, statusCode: 201, source: 'fuel-management.manage.stations',
    });
    res.status(201).json(saved);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// @route   PUT /api/fuel-station-tanks/tanks/:id
// @desc    Update tank details (capacity, ullage, etc)
router.put("/tanks/:id", async (req, res) => {
  try {
    const before = await FuelStationTank.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ message: 'Tank not found' });
    const updated = await FuelStationTank.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true },
    );
    await logChange(req, {
      action: 'update', resourceType: 'fuel-station-tank', resourceId: updated._id,
      resourceLabel: `Tank #${updated.tankNo}`, before, after: updated.toObject(),
      success: true, statusCode: 200, source: 'fuel-management.manage.stations',
    });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// for attempting manual override of current volume with a timestamp note in the UI during atg failure
router.patch("/manual-update/:tankId", async (req, res) => {
  try {
    const { volume, manualTime, manualDate } = req.body;

    // Combine strings: "YYYY-MM-DD HH:mm (Manual)"
    const statusString = `${manualDate} ${manualTime} (Manual)`;

    const before = await FuelStationTank.findById(req.params.tankId).lean();
    if (!before) return res.status(404).json({ message: 'Tank not found' });
    const updatedTank = await FuelStationTank.findByIdAndUpdate(
      req.params.tankId,
      {
        currentVolume: Number(volume),
        lastUpdatedVolumeReadingDateTime: statusString,
      },
      { new: true },
    );

    await logChange(req, {
      action: 'update', resourceType: 'fuel-station-tank', resourceId: updatedTank._id,
      resourceLabel: `Tank #${updatedTank.tankNo}`, before, after: updatedTank.toObject(),
      success: true, statusCode: 200,
      source: req.headers['x-action-source'] || 'fuel-management.volume',
    });

    res.json(updatedTank);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// @route   DELETE /api/fuel-station-tanks/tanks/:id
router.delete("/tanks/:id", async (req, res) => {
  try {
    const deleted = await FuelStationTank.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Tank not found' });
    await logChange(req, {
      action: 'delete', resourceType: 'fuel-station-tank', resourceId: deleted._id,
      resourceLabel: `Tank #${deleted.tankNo}`, before: deleted.toObject(), after: null,
      success: true, statusCode: 200, source: 'fuel-management.manage.stations',
    });
    res.json({ message: "Tank removed" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// router.post('/manual-daily-sync', async (req, res) => { ... })
router.post("/manual-daily-sync", async (req, res) => {
  try {
    console.log("--- 🚀 [MANUAL TRIGGER] Daily Fuel Sync & Archive ---");

    // Call the function logic here
    await runDailyFuelSync();

    const completedAt = new Date().toISOString();
    await logChange(req, {
      action: 'update',
      resourceType: 'fuel-data-sync',
      resourceStore: 'external',
      success: true,
      statusCode: 200,
      source: req.headers['x-action-source'] || 'settings.system',
      message: 'Manual daily fuel sync and archive completed',
      changes: [{ operation: 'replace', path: 'syncStatus', before: 'requested', after: 'completed' }],
      changeSummary: { added: 0, removed: 0, replaced: 1, total: 1 },
      correlationId: completedAt,
    });

    res.json({
      message: "Daily fuel sync and archive completed successfully.",
    });
  } catch (err) {
    console.error("Manual Sync Error:", err);
    res
      .status(500)
      .json({ error: "Failed to complete manual sync: " + err.message });
  }
});

module.exports = router;
