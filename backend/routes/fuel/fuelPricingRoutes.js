const express = require("express");
const router = express.Router();
const { logChange } = require("../../middleware/changeLogger");
const Location = require("../../models/Location");
const moment = require("moment-timezone");
const User = require("../../models/User"); // Ensure correct path to your User model
const { getFuelPricingDate } = require("../../services/sqlService");
const { downloadFromCdn } = require("../../utils/uploadToCdn"); // Adjust path as needed
const { getPg } = require("../../config/pg");
const { priceTimeoutQueue } = require("../../queues/priceTimeoutQueue");
const { priceScheduleQueue } = require("../../queues/priceScheduleQueue");
const { gasBuddyQueue } = require("../../queues/gasBuddyQueue");
const { gvmQueue } = require("../../queues/gvmQueue");
const { emailQueue } = require("../../queues/emailQueue"); // Import emailQueue for the immediate notification
const { calculateCustomRecPrice } = require("../../utils/fuelPriceRecLogic");
const {
  executeRetailPriceUpdate,
} = require("../../services/pricingCoreService");
const { SITES_WITHOUT_INFONET } = require("../../services/pricingCoreService");
const {
  getCatalog, assignedGrades, validPrices, legacyPriceGrade, resolvePriceGrade, adoptLegacyCurrentPrices,
} = require("../../services/retailPriceGrades");
// Import your custom model layer functions to keep routes lean
const currentPriceModel = require("../../pg/models/fuelCurrentPrice");
const logsModel = require("../../pg/models/fuelPriceLog");

const fuelPriceAuditColumns = [
  "id",
  "site",
  "grade",
  "fuel_grade_id",
  "price",
  "is_scheduled",
  "scheduled_date_time",
  "scheduled_price",
  "updated_at",
];

const getFuelPriceAuditRows = (db, locationId) =>
  db("fuel_current_price")
    .where({ site: locationId })
    .select(fuelPriceAuditColumns)
    .orderBy("grade", "asc");

const requestSource = (req, fallback) =>
  req.headers["x-action-source"] || fallback;

const verificationLocations = (email) => ({ $or: [{ email }, { managerEmails: email }] });

function pendingFuelPriceLogs(db, sites) {
  return db("fuel_price_logs")
    .whereIn("site", sites)
    .andWhere(builder => {
      builder.whereNull("image_url").orWhere(infoNet => {
        infoNet.whereNotIn("site", SITES_WITHOUT_INFONET).whereNull("infonet_image_url");
      });
    })
    .where("created_at", ">=", db.raw("NOW() - INTERVAL '6 hours'"));
}

// GVM Unifi's five price-field labels, keyed by legacy market code.
// Unlike GasBuddy, GVM wants all five grades — no DYED skip.
const GVM_GRADE_MAP = {
  REG: "Regular Gas",
  MID: "Midgrade Gas",
  PNL: "Premium Gas",
  DSL: "Diesel",
  DYED: "Dyed Diesel",
};

// =========================================================================
// 1. PRIMARY FUEL PRICING GRID DASHBOARD ROUTE
// =========================================================================
// router.get('/', async (req, res) => {
//   try {
//     const stores = await Location.find({ type: 'store' }).lean();
//     if (!stores.length) {
//       return res.status(200).json({ stations: [], pricingData: {} });
//     }

//     let dateSK = req.query.date;
//     if (!dateSK) {
//       const today = new Date();
//       const yyyy = today.getFullYear();
//       const mm = String(today.getMonth() + 1).padStart(2, '0');
//       const dd = String(today.getDate()).padStart(2, '0');
//       dateSK = `${yyyy}${mm}${dd}`;
//     }

//     const sqlResult = await getFuelPricingDate(dateSK);
//     const rows = sqlResult.recordset || [];

//     const pricingMap = {};

//     rows.forEach(row => {
//       const cso = row.Station_SK != null ? String(row.Station_SK).trim() : null;
//       const grade = row.Type != null ? String(row.Type).trim() : null;

//       if (!cso || !grade) return;
//       if (!pricingMap[cso]) pricingMap[cso] = {};

//       const rowUpdatedAt = row['UpdatedAt'] ? new Date(row['UpdatedAt']) : null;

//       if (!pricingMap[cso][grade]) {
//         pricingMap[cso][grade] = {
//           updatedAt: rowUpdatedAt ? rowUpdatedAt.toISOString() : null,
//           metrics: {
//             landedCost: row['Landed Cost'],
//             prevLandedCost: row['T-1 Landed Cost'],
//             rackPrice: row["Today's Rack"],
//             prevRackPrice: row["T-1's Rack"],
//             recPrice: row['Rec Price'],
//             low: row['Low'],
//             prevLow: row['T-1 Low'],
//             avg: row['Avg'],
//             prevAvg: row['T-1 Avg'],
//             high: row['High'],
//             prevHigh: row['T-1 High'],
//           },
//           competitors: []
//         };
//       } else {
//         if (rowUpdatedAt) {
//           const existingUpdatedAt = pricingMap[cso][grade].updatedAt
//             ? new Date(pricingMap[cso][grade].updatedAt)
//             : null;

//           if (!existingUpdatedAt || rowUpdatedAt > existingUpdatedAt) {
//             pricingMap[cso][grade].updatedAt = rowUpdatedAt.toISOString();
//           }
//         }
//       }

//       if (row.Competitor && String(row.Competitor).trim().toUpperCase() !== 'NULL') {
//         const compTypeRaw = row['Competitor Type'] != null ? String(row['Competitor Type']).trim() : '';

//         let assignedType = 'City Area';
//         if (compTypeRaw === 'Local Reserve') {
//           assignedType = 'Reserve Area';
//         } else if (compTypeRaw === 'Local City') {
//           assignedType = 'City Area';
//         }

//         pricingMap[cso][grade].competitors.push({
//           type: assignedType,
//           name: String(row.Competitor).trim(),
//           address: row['Competitor Address'] != null && String(row['Competitor Address']).toUpperCase() !== 'NULL'
//             ? String(row['Competitor Address']).trim()
//             : 'N/A',
//           price: row['Competitor Price'],
//           updatedDate: row['C_Updated Date'] && String(row['C_Updated Date']).toUpperCase() !== 'NULL' ? row['C_Updated Date'] : 'N/A',
//           updatedTime: row['C_Updated Time'] && String(row['C_Updated Time']).toUpperCase() !== 'NULL' ? row['C_Updated Time'] : 'N/A'
//         });
//       }
//     });

//     return res.status(200).json({
//       stations: stores.map(s => ({
//         csoCode: s.csoCode,
//         stationName: s.stationName,
//         address: s.address
//       })),
//       pricingData: pricingMap
//     });

//   } catch (error) {
//     console.error("Error processing fuel pricing metrics:", error);
//     return res.status(500).json({ error: "Internal server error assembly failed." });
//   }
// });
// =========================================================================
// 1. PRIMARY FUEL PRICING GRID DASHBOARD ROUTE
// =========================================================================
// router.get("/", async (req, res) => {
//   try {
//     const stores = await Location.find({ type: "store" }).lean();
//     if (!stores.length) {
//       return res.status(200).json({ stations: [], pricingData: {} });
//     }

//     let dateSK = req.query.date;
//     if (!dateSK) {
//       const today = new Date();
//       const yyyy = today.getFullYear();
//       const mm = String(today.getMonth() + 1).padStart(2, "0");
//       const dd = String(today.getDate()).padStart(2, "0");
//       dateSK = `${yyyy}${mm}${dd}`;
//     }

//     const sqlResult = await getFuelPricingDate(dateSK);
//     const rows = sqlResult.recordset || [];

//     // First group all raw rows cleanly by Station_SK -> Fuel Grade
//     const rawGroupedMap = {};
//     rows.forEach((row) => {
//       const cso = row.Station_SK != null ? String(row.Station_SK).trim() : null;
//       const grade = row.Type != null ? String(row.Type).trim() : null;
//       if (!cso || !grade) return;

//       if (!rawGroupedMap[cso]) rawGroupedMap[cso] = {};
//       if (!rawGroupedMap[cso][grade]) rawGroupedMap[cso][grade] = [];
//       rawGroupedMap[cso][grade].push(row);
//     });

//     const pricingMap = {};

//     // Standard loop to assemble your baseline dashboard pricing schema payload
//     rows.forEach((row) => {
//       const cso = row.Station_SK != null ? String(row.Station_SK).trim() : null;
//       const grade = row.Type != null ? String(row.Type).trim() : null;

//       if (!cso || !grade) return;
//       if (!pricingMap[cso]) pricingMap[cso] = {};

//       const rowUpdatedAt = row["UpdatedAt"] ? new Date(row["UpdatedAt"]) : null;

//       if (!pricingMap[cso][grade]) {
//         // Calculate the dynamic recommended price overrides using our row collection rules
//         const customPriceResult = calculateCustomRecPrice(
//           cso,
//           grade,
//           rawGroupedMap[cso][grade],
//         );

//         pricingMap[cso][grade] = {
//           updatedAt: rowUpdatedAt ? rowUpdatedAt.toISOString() : null,
//           metrics: {
//             landedCost: row["Landed Cost"],
//             prevLandedCost: row["T-1 Landed Cost"],
//             rackPrice: row["Today's Rack"],
//             prevRackPrice: row["T-1's Rack"],
//             // Use dynamic override value; if it results in null, gracefully fall back to the DB default 'Rec Price'
//             recPrice:
//               customPriceResult.recPrice !== null
//                 ? customPriceResult.recPrice
//                 : row["Rec Price"],
//             priceExplanation: customPriceResult.explanation,
//             low: row["Low"],
//             prevLow: row["T-1 Low"],
//             avg: row["Avg"],
//             prevAvg: row["T-1 Avg"],
//             high: row["High"],
//             prevHigh: row["T-1 High"],
//           },
//           competitors: [],
//         };
//       } else {
//         if (rowUpdatedAt) {
//           const existingUpdatedAt = pricingMap[cso][grade].updatedAt
//             ? new Date(pricingMap[cso][grade].updatedAt)
//             : null;

//           if (!existingUpdatedAt || rowUpdatedAt > existingUpdatedAt) {
//             pricingMap[cso][grade].updatedAt = rowUpdatedAt.toISOString();
//           }
//         }
//       }

//       if (
//         row.Competitor &&
//         String(row.Competitor).trim().toUpperCase() !== "NULL"
//       ) {
//         const compTypeRaw =
//           row["Competitor Type"] != null
//             ? String(row["Competitor Type"]).trim()
//             : "";

//         let assignedType = "City Area";
//         if (compTypeRaw === "Local Reserve") {
//           assignedType = "Reserve Area";
//         } else if (compTypeRaw === "Local City") {
//           assignedType = "City Area";
//         }

//         pricingMap[cso][grade].competitors.push({
//           type: assignedType,
//           name: String(row.Competitor).trim(),
//           address:
//             row["Competitor Address"] != null &&
//             String(row["Competitor Address"]).toUpperCase() !== "NULL"
//               ? String(row["Competitor Address"]).trim()
//               : "N/A",
//           price: row["Competitor Price"],
//           updatedDate:
//             row["C_Updated Date"] &&
//             String(row["C_Updated Date"]).toUpperCase() !== "NULL"
//               ? row["C_Updated Date"]
//               : "N/A",
//           updatedTime:
//             row["C_Updated Time"] &&
//             String(row["C_Updated Time"]).toUpperCase() !== "NULL"
//               ? row["C_Updated Time"]
//               : "N/A",
//         });
//       }
//     });

//     return res.status(200).json({
//       stations: stores.map((s) => ({
//         csoCode: s.csoCode,
//         stationName: s.stationName,
//         address: s.address,
//       })),
//       pricingData: pricingMap,
//     });
//   } catch (error) {
//     console.error("Error processing fuel pricing metrics:", error);
//     return res
//       .status(500)
//       .json({ error: "Internal server error assembly failed." });
//   }
// });
router.get("/", async (req, res) => {
  try {
    const [stores, gradeRows] = await Promise.all([
      Location.find({ type: "store" }).lean(),
      getPg()("fuel_pricing_grades")
        .where({ active: true, dashboard_visibility: true })
        .select("grade_id", "legacy_code", "name", "color")
        .orderBy(["sort_order", "name", "grade_id"]),
    ]);
    const dashboardGrades = gradeRows.map(({ grade_id, legacy_code, name, color }) => ({
      gradeId: grade_id,
      // The SQL Server pricing feed still identifies existing grades by product code.
      marketGradeCode: legacy_code ?? grade_id,
      name,
      color,
    }));
    if (!stores.length) {
      return res.status(200).json({ stations: [], pricingData: {}, dashboardGrades });
    }

    let dateSK = req.query.date;
    if (!dateSK) {
      const today = new Date();
      const yyyy = today.getFullYear();
      const mm = String(today.getMonth() + 1).padStart(2, "0");
      const dd = String(today.getDate()).padStart(2, "0");
      dateSK = `${yyyy}${mm}${dd}`;
    }

    const sqlResult = await getFuelPricingDate(dateSK);
    const rows = sqlResult.recordset || [];

    // First group all raw rows cleanly by Station_SK -> Fuel Grade
    const rawGroupedMap = {};
    rows.forEach((row) => {
      const cso = row.Station_SK != null ? String(row.Station_SK).trim() : null;
      const grade = row.Type != null ? String(row.Type).trim() : null;
      if (!cso || !grade) return;

      if (!rawGroupedMap[cso]) rawGroupedMap[cso] = {};
      if (!rawGroupedMap[cso][grade]) rawGroupedMap[cso][grade] = [];
      rawGroupedMap[cso][grade].push(row);
    });

    const pricingMap = {};

    // Assemble payload
    rows.forEach((row) => {
      const cso = row.Station_SK != null ? String(row.Station_SK).trim() : null;
      const grade = row.Type != null ? String(row.Type).trim() : null;

      if (!cso || !grade) return;
      if (!pricingMap[cso]) pricingMap[cso] = {};

      const rowUpdatedAt = row["UpdatedAt"] ? new Date(row["UpdatedAt"]) : null;

      if (!pricingMap[cso][grade]) {
        // A. Calculate Baseline (Today's) Custom Recommended Prices
        const customPriceResult = calculateCustomRecPrice(
          cso,
          grade,
          rawGroupedMap[cso][grade],
        );

        // B. Provisioning Tomorrow's Custom Recommended Price Calculation
        // Map tomorrow's data fields into the row array to ensure rule blocks check against tomorrow's metrics
        const tomorrowRowsMapped = rawGroupedMap[cso][grade].map((r) => ({
          ...r,
          "Landed Cost": r["T+1's Landed Cost"],
          "Today's Rack": r["T+1's Rack"],
        }));

        const tomorrowCustomPriceResult = calculateCustomRecPrice(
          cso,
          grade,
          tomorrowRowsMapped,
        );

        const tomorrowLandedCostRaw = row["T+1's Landed Cost"];
        let finalTomorrowRecPrice = tomorrowCustomPriceResult.recPrice;
        let tomorrowExplanation = tomorrowCustomPriceResult.explanation;

        // Fallback rule check: If formula matches null, explicitly default to 12% margin addition
        if (finalTomorrowRecPrice === null) {
          if (tomorrowLandedCostRaw != null && !isNaN(parseFloat(tomorrowLandedCostRaw))) {
            finalTomorrowRecPrice = parseFloat((parseFloat(tomorrowLandedCostRaw) * 1.12).toFixed(4));
            tomorrowExplanation = "Calculated by adding 12% margin to Tomorrow's Landed cost.";
          } else {
            finalTomorrowRecPrice = null;
            tomorrowExplanation = "Unable to calculate due to missing Landed Cost criteria.";
          }
        }

        pricingMap[cso][grade] = {
          updatedAt: rowUpdatedAt ? rowUpdatedAt.toISOString() : null,
          metrics: {
            landedCost: row["Landed Cost"],
            prevLandedCost: row["T-1 Landed Cost"],
            rackPrice: row["Today's Rack"],
            prevRackPrice: row["T-1's Rack"],
            recPrice:
              customPriceResult.recPrice !== null
                ? customPriceResult.recPrice
                : row["Rec Price"],
            priceExplanation: customPriceResult.explanation,
            
            // ⬇️ New Tomorrow Provision Fields Sent to the Frontend
            tomorrowRackPrice: row["T+1's Rack"],
            tomorrowLandedCost: tomorrowLandedCostRaw,
            tomorrowRecPrice: finalTomorrowRecPrice,
            tomorrowPriceExplanation: tomorrowExplanation,

            low: row["Low"],
            prevLow: row["T-1 Low"],
            avg: row["Avg"],
            prevAvg: row["T-1 Avg"],
            high: row["High"],
            prevHigh: row["T-1 High"],
          },
          competitors: [],
        };
      } else {
        if (rowUpdatedAt) {
          const existingUpdatedAt = pricingMap[cso][grade].updatedAt
            ? new Date(pricingMap[cso][grade].updatedAt)
            : null;

          if (!existingUpdatedAt || rowUpdatedAt > existingUpdatedAt) {
            pricingMap[cso][grade].updatedAt = rowUpdatedAt.toISOString();
          }
        }
      }

      if (
        row.Competitor &&
        String(row.Competitor).trim().toUpperCase() !== "NULL"
      ) {
        const compTypeRaw =
          row["Competitor Type"] != null
            ? String(row["Competitor Type"]).trim()
            : "";

        let assignedType = "City Area";
        if (compTypeRaw === "Local Reserve") {
          assignedType = "Reserve Area";
        } else if (compTypeRaw === "Local City") {
          assignedType = "City Area";
        }

        pricingMap[cso][grade].competitors.push({
          type: assignedType,
          name: String(row.Competitor).trim(),
          address:
            row["Competitor Address"] != null &&
            String(row["Competitor Address"]).toUpperCase() !== "NULL"
              ? String(row["Competitor Address"]).trim()
              : "N/A",
          price: row["Competitor Price"],
          updatedDate:
            row["C_Updated Date"] &&
            String(row["C_Updated Date"]).toUpperCase() !== "NULL"
              ? row["C_Updated Date"]
              : "N/A",
          updatedTime:
            row["C_Updated Time"] &&
            String(row["C_Updated Time"]).toUpperCase() !== "NULL"
              ? row["C_Updated Time"]
              : "N/A",
        });
      }
    });

    return res.status(200).json({
      stations: stores.map((s) => ({
        csoCode: s.csoCode,
        stationName: s.stationName,
        site: s.site,
        address: s.address,
      })),
      pricingData: pricingMap,
      dashboardGrades,
    });
  } catch (error) {
    console.error("Error processing fuel pricing metrics:", error);
    return res
      .status(500)
      .json({ error: "Internal server error assembly failed." });
  }
});

router.get("/prices-ticker", async (req, res) => {
  try {
    const db = getPg();

    // 1. Fetch all current active records from PostgreSQL first
    const [currentPrices, catalog] = await Promise.all([
      db("fuel_current_price").whereNotNull("price").orderBy("site").orderBy("grade"),
      getCatalog(db),
    ]);

    if (!currentPrices || currentPrices.length === 0) {
      return res.json([]);
    }

    // Extract unique site IDs present in the pricing dataset
    const uniqueSiteIds = [...new Set(currentPrices.map((row) => row.site))];

    // 2. Query MongoDB ONLY for these active sites, making sure type is "store"
    const locations = await Location.find(
      {
        _id: { $in: uniqueSiteIds },
        type: "store",
      },
      "_id stationName site",
    );

    // Map Mongo object IDs to their real station names for quick lookup
    const locationNameMap = {};
    locations.forEach((loc) => {
      locationNameMap[loc._id.toString()] = loc.site ?? loc.stationName;
    });

    // 3. Group fuel metrics by station name, filtering out any records without a resolved store name
    const groupedTickerData = {};

    currentPrices.forEach((row) => {
      const resolvedStationName = locationNameMap[row.site];

      // If the location ID didn't match a type: "store" document in Mongo, exclude it
      if (!resolvedStationName) return;

      if (!groupedTickerData[resolvedStationName]) {
        groupedTickerData[resolvedStationName] = [];
      }

      groupedTickerData[resolvedStationName].push({
        grade: resolvePriceGrade(row, catalog)?.name ?? row.grade,
        price: parseFloat(row.price).toFixed(3),
        updatedAt: row.updated_at,
      });
    });

    // 4. Flatten the dictionary into the iterable list structure your frontend ticker expects
    const resultPayload = Object.entries(groupedTickerData).map(
      ([name, grades]) => ({
        stationName: name,
        site: name,
        grades: grades,
      }),
    );

    return res.status(200).json(resultPayload);
  } catch (err) {
    console.error(
      "Failed compiling global pricing marquee data from reversed flow:",
      err,
    );
    return res
      .status(500)
      .json({ message: "Ticker data aggregation breakdown." });
  }
});

// // =========================================================================
// // RETRIEVE CURRENT ACTIVE PRICE CONFIGURATIONS BY MONGO ID
// // =========================================================================
// router.get("/current/:locationId", async (req, res) => {
//   const { locationId } = req.params;
//   try {
//     const rows = await currentPriceModel.getCurrentPricesBySite(locationId);

//     // Return both the numeric price AND raw updated_at string for timezone conversion
//     const activeCurrentPrices = rows.reduce((acc, row) => {
//       const frontendCode = REVERSE_GRADE_MAP[row.grade];
//       if (frontendCode) {
//         acc[frontendCode] = {
//           price: parseFloat(row.price),
//           updatedAt: row.updated_at,
//         };
//       }
//       return acc;
//     }, {});

//     res.status(200).json(activeCurrentPrices);
//   } catch (err) {
//     console.error("Failed to query Postgres entries by locationId:", err);
//     res.status(500).json({ message: "Internal record lookup failure." });
//   }
// });
// Make sure to import moment-timezone at the top of your file if not already present:
// const moment = require("moment-timezone");
// const Location = require("../models/Location"); // Ensure you can access the location collection

router.get("/current/:locationId", async (req, res) => {
  const { locationId } = req.params;
  try {
    // 1. Fetch the station profile to discover its actual local timezone context
    const locationDoc = await Location.findById(locationId);
    const targetTimezone = locationDoc?.timezone || "America/Toronto";

    const [rows, catalog] = await Promise.all([
      currentPriceModel.getCurrentPricesBySite(locationId),
      getCatalog(getPg()),
    ]);

    const activeCurrentPrices = rows.reduce((acc, row) => {
      const frontendCode = resolvePriceGrade(row, catalog)?.grade_id;
      if (!frontendCode) return acc;

      acc[frontendCode] = {
        price: row.price == null ? null : parseFloat(row.price),
        updatedAt: row.updated_at,
        scheduled: null,
      };

      const hasSchedule =
        row.is_scheduled ||
        (row.scheduled_date_time &&
          new Date(row.scheduled_date_time) > new Date());

      if (
        hasSchedule &&
        row.scheduled_price !== null &&
        row.scheduled_price !== undefined
      ) {
        // 2. Convert the absolute database timestamp into the station's literal local format
        // This drops the 'Z' offset constraint so it displays identically for all corporate users
        const stationLocalTimeStr = row.scheduled_date_time
          ? moment(row.scheduled_date_time)
              .tz(targetTimezone)
              .format("YYYY-MM-DDTHH:mm:ss")
          : "N/A";

        acc[frontendCode].scheduled = {
          price: parseFloat(row.scheduled_price),
          scheduledAt: stationLocalTimeStr, // e.g., "2026-06-30T16:17:00"
        };
      }

      return acc;
    }, {});

    res.status(200).json(activeCurrentPrices);
  } catch (err) {
    console.error("Failed to query Postgres entries by locationId:", err);
    res.status(500).json({ message: "Internal record lookup failure." });
  }
});

router.get("/check-pending-verification", async (req, res) => {
  const db = getPg();
  const userEmail = req.user?.email;

  if (!userEmail) {
    return res
      .status(401)
      .json({ message: "Unauthorized user session context." });
  }

  try {
    const locations = await Location.find(verificationLocations(userEmail)).select("_id stationName site").lean();
    const locationsById = new Map(locations.map(location => [String(location._id), location]));
    if (!locationsById.size) {
      return res.status(200).json({ requiresVerification: false });
    }
    const pending = await pendingFuelPriceLogs(db, [...locationsById.keys()]).orderBy("id", "desc");
    if (!pending.length) {
      return res.status(200).json({ requiresVerification: false });
    }

    const preferredSite = req.query.locationId;
    const locationMongoId = pending.find(log => log.site === preferredSite)?.site ?? pending[0].site;
    const locationDoc = locationsById.get(locationMongoId);
    const [catalog, currentPrices] = await Promise.all([
      getCatalog(db), currentPriceModel.getCurrentPricesBySite(locationMongoId),
    ]);
    const toItem = (row, oldPrice) => {
      const grade = resolvePriceGrade(row, catalog);
      return {
        gradeId: grade?.grade_id ?? row.fuel_grade_id ?? row.grade,
        label: grade?.name ?? row.grade,
        color: grade?.color,
        legacyCode: grade?.legacy_code,
        newPrice: Number(row.price),
        oldPrice: oldPrice == null ? null : Number(oldPrice),
      };
    };
    const changed = new Map();
    for (const log of pending) {
      if (log.site !== locationMongoId) continue;
      const item = toItem(log, log.old_price);
      if (!changed.has(item.gradeId)) changed.set(item.gradeId, item);
    }
    const unchangedGrades = currentPrices.filter(row => row.price != null)
      .map(row => toItem(row, row.price)).filter(item => !changed.has(item.gradeId));

    return res.status(200).json({
      requiresVerification: true,
      payload: {
        stationName: locationDoc.stationName,
        site: locationDoc.site,
        locationId: locationMongoId,
        changedGrades: [...changed.values()],
        unchangedGrades,
        hasStructuralChanges: true,
        hasInfonet: !SITES_WITHOUT_INFONET.includes(locationMongoId),
      },
    });
  } catch (err) {
    console.error("Failed checkpoint state validation sequence:", err);
    return res
      .status(500)
      .json({ message: "Internal verification engine failure." });
  }
});

// router.get('/check-pending-verification', async (req, res) => {
//   const db = getPg();
//   const userEmail = req.user?.email;

//   if (!userEmail) {
//     return res.status(401).json({ message: "Unauthorized user session context." });
//   }

//   try {
//     const locationDoc = await Location.findOne({
//       $or: [
//         { email: userEmail },
//         { managerEmails: userEmail }
//       ]
//     });

//     if (!locationDoc) {
//       return res.status(200).json({ requiresVerification: false });
//     }

//     const locationMongoId = String(locationDoc._id);

//     // 1. Look for any log rows created in the last 6 hours that are missing EITHER the Bulloch or InfoNet image URL
//     const unverifiedLogs = await db('fuel_price_logs')
//       .where({ site: locationMongoId })
//       .andWhere((builder) => {
//         builder.whereNull('image_url').orWhereNull('infonet_image_url');
//       })
//       .where('created_at', '>=', db.raw("NOW() - INTERVAL '6 hours'"))
//       .orderBy('id', 'asc');

//     // If there are no unverified structural logs in the last 6 hours,
//     // it means any recent action was completely unchanged, so we clear the dialog box!
//     if (!unverifiedLogs || unverifiedLogs.length === 0) {
//       return res.status(200).json({ requiresVerification: false });
//     }

//     // 2. Reconstruct the accurate delta state from those active unverified rows
//     const unverifiedGradesMap = unverifiedLogs.reduce((acc, log) => {
//       const frontendKey = Object.keys(GRADE_MAP).find(key => GRADE_MAP[key] === log.grade) || log.grade;
//       acc[frontendKey] = parseFloat(log.price);
//       return acc;
//     }, {});

//     const currentPrices = await currentPriceModel.getCurrentPricesBySite(locationMongoId);
//     const changedGrades = [];
//     const unchangedGrades = [];

//     // 3. Re-hydrate the full 5 grades accurately for display matching
//     for (const r of currentPrices) {
//       const frontendKey = Object.keys(GRADE_MAP).find(key => GRADE_MAP[key] === r.grade) || r.grade;
//       const currentPriceNum = parseFloat(r.price);
//       const wasChanged = unverifiedGradesMap[frontendKey] !== undefined;

//       // Pull the old price by checking the log row right before our unverified change row
//       let exactOldPrice = currentPriceNum;
//       if (wasChanged) {
//         const previousLog = await db('fuel_price_logs')
//           .where({ site: locationMongoId, grade: r.grade })
//           .whereNotNull('image_url')
//           .whereNotNull('infonet_image_url') // Find the last confirmed baseline price with BOTH images
//           .orderBy('id', 'desc')
//           .first();
//         if (previousLog) exactOldPrice = parseFloat(previousLog.price);
//       }

//       const itemPayload = {
//         gradeId: frontendKey,
//         label: frontendKey,
//         newPrice: currentPriceNum,
//         oldPrice: exactOldPrice
//       };

//       if (wasChanged) {
//         changedGrades.push(itemPayload);
//       } else {
//         unchangedGrades.push(itemPayload);
//       }
//     }

//     return res.status(200).json({
//       requiresVerification: true,
//       payload: {
//         stationName: locationDoc.stationName,
//         locationId: locationMongoId,
//         changedGrades: changedGrades,
//         unchangedGrades: unchangedGrades,
//         hasStructuralChanges: changedGrades.length > 0
//       }
//     });

//   } catch (err) {
//     console.error("Failed checkpoint state validation sequence:", err);
//     return res.status(500).json({ message: "Internal verification engine failure." });
//   }
// });

/**
 * GET /api/fuel-pricing/logs/:locationId
 * Fetches historical pricing logs for a specific site and hydrates Mongo identity fields
 */
router.get("/logs/:locationId", async (req, res) => {
  const { locationId } = req.params;

  try {
    // 1. Fetch the raw sequential audit records from Postgres/MSSQL
    const [rawLogs, catalog] = await Promise.all([logsModel.getLogsBySite(locationId), getCatalog(getPg())]);

    if (!rawLogs || rawLogs.length === 0) {
      return res.status(200).json({ success: true, logs: [] });
    }

    // 2. Extract unique Mongo IDs to avoid redundant database calls
    const uniqueUserIds = new Set();
    uniqueUserIds.add(locationId); // The site itself is a Location ID

    rawLogs.forEach((log) => {
      if (log.posted_by) uniqueUserIds.add(log.posted_by);
      if (log.received_by) uniqueUserIds.add(log.received_by);
    });

    const idList = Array.from(uniqueUserIds);

    // 3. Query Mongo in parallel batches
    const [locations, users] = await Promise.all([
      Location.find({ _id: { $in: idList } }, "stationName email").lean(),
      User.find({ _id: { $in: idList } }, "firstName lastName email").lean(),
    ]);

    // 4. Create optimized hash lookups for quick dictionary access
    const locationMap = new Map(locations.map((loc) => [String(loc._id), loc]));
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    // 5. Stitch, format, and align the fields specifically for your frontend layout
    const formattedLogs = rawLogs.map((log) => {
      const grade = resolvePriceGrade(log, catalog);
      const siteMeta = locationMap.get(String(log.site));
      const postedUser = log.posted_by
        ? userMap.get(String(log.posted_by))
        : null;
      const receivedUser = log.received_by
        ? userMap.get(String(log.received_by))
        : null;

      return {
        id: log.id,
        dateSK: log.date,
        dayName: log.day,
        fuelGrade: grade?.name ?? log.grade,
        fuelGradeColor: grade?.color,
        currentPrice: parseFloat(log.price),
        previousPrice:
          log.old_price !== null ? parseFloat(log.old_price) : null,

        // Image Snapshots previews
        imageUrl: log.image_url || null,
        infonetImageUrl: log.infonet_image_url || null,

        // Hydrated Business Entities
        stationContext: {
          id: log.site,
          stationName: siteMeta ? siteMeta.stationName : "Unknown Station",
        },
        postedBy: postedUser
          ? {
              id: log.posted_by,
              fullName: `${postedUser.firstName} ${postedUser.lastName}`.trim(),
              email: postedUser.email,
            }
          : null,
        receivedBy: receivedByMeta(log, receivedUser, siteMeta),

        // ⏱️ Aligned Timestamp Semantics
        postedAt: log.created_at, // Created At = Sent/Posted Time
        receivedAt: log.updated_at, // Updated At = Final Register Sync Time
      };
    });

    return res.status(200).json({
      success: true,
      count: formattedLogs.length,
      logs: formattedLogs,
    });
  } catch (error) {
    console.error(
      `💥 Failed to aggregate pricing log history matrix for location ${locationId}:`,
      error,
    );
    return res
      .status(500)
      .json({ message: "Internal metadata compilation failure." });
  }
});

/**
 * Helper to normalize structural fallback context for missing or automated operational accounts
 */
function receivedByMeta(log, receivedUser, siteMeta) {
  if (receivedUser) {
    return {
      id: log.received_by,
      fullName: `${receivedUser.firstName} ${receivedUser.lastName}`.trim(),
      email: receivedUser.email,
    };
  }
  if (
    log.received_by === "SYSTEM" ||
    (!log.received_by && log.infonet_image_url)
  ) {
    return {
      id: "SYSTEM",
      fullName: "Automated Hub Register Sync",
      email: "system@gen7fuel.com",
    };
  }
  return null;
}
router.put("/verify-price-receipt", async (req, res) => {
  const db = getPg();
  const userEmail = req.user?.email;
  const userIdStr = req.user?._id ? String(req.user._id) : null;
  const { locationId, filename, infonetFilename } = req.body;

  // 1. Determine if this site uses an InfoNet terminal dynamically
  const hasInfonet = !SITES_WITHOUT_INFONET.includes(String(locationId));

  // 2. Adjust standard parameter validations
  if (
    !userEmail ||
    !locationId ||
    !filename ||
    (hasInfonet && !infonetFilename)
  ) {
    return res
      .status(400)
      .json({ message: "Missing required verification data coordinates." });
  }

  try {
    const locationDoc = await Location.findOne({ _id: locationId, ...verificationLocations(userEmail) });
    if (!locationDoc) return res.status(403).json({ message: "Access denied for station receipt verification." });

    const pendingRowsQuery = () => pendingFuelPriceLogs(db, [locationId]);
    const beforeRows = await pendingRowsQuery().select(
      "id",
      "site",
      "grade",
      "price",
      "image_url",
      "infonet_image_url",
      "received_by",
      "updated_at",
    );

    // 3. Update targeted log records
    const affectedIds = beforeRows.map((row) => row.id);
    const updatedRows = await pendingRowsQuery().whereIn("id", affectedIds)
      .update({
        image_url: filename,
        infonet_image_url: hasInfonet ? infonetFilename : null,
        received_by: userIdStr,
        updated_at: db.raw("CURRENT_TIMESTAMP"),
      });

    const afterRows = affectedIds.length
      ? await db("fuel_price_logs")
          .whereIn("id", affectedIds)
          .select(
            "id",
            "site",
            "grade",
            "price",
            "image_url",
            "infonet_image_url",
            "received_by",
            "updated_at",
          )
          .orderBy("id", "asc")
      : [];

    console.log(
      `⛽ Safe Audit Update Complete. Site: ${locationId} (Has InfoNet: ${hasInfonet}) | Rows Filled: ${updatedRows} within 6hr window.`
    );

    // 🚀 Real-time broadcast to unlock all manager and main accounts on other devices
    const targetStationName =
      locationDoc?.stationName || locationDoc?.site || locationId;

    if (updatedRows > 0) {
      await logChange(req, {
        action: "update",
        resourceType: "fuel-price-log",
        resourceId: affectedIds[0],
        resourceIds: affectedIds,
        resourceStore: "postgresql",
        success: true,
        statusCode: 200,
        source: requestSource(req, "fuel-pricing.verification"),
        message: `Fuel price receipts verified for ${targetStationName} across ${updatedRows} price log row${updatedRows === 1 ? "" : "s"}`,
        before: beforeRows,
        after: afterRows,
        bulk: { affectedCount: updatedRows, truncated: false },
        diffOptions: { ignoredPaths: ["updated_at"] },
      });
    }

    if (locationDoc) {
      const criticalEmails = [
        locationDoc.email,
        ...(locationDoc.managerEmails || []),
      ].filter(Boolean);
      const targetedUsers = await User.find(
        { email: { $in: criticalEmails } },
        "_id"
      );
      const uniqueUserIds = targetedUsers.map((u) => String(u._id));

      const io = req.app.get("io");
      if (io && uniqueUserIds.length > 0) {
        uniqueUserIds.forEach((userId) => {
          io.to(userId).emit("retail-price-verified", { locationId });
        });
      }

      // -----------------------------------------------------------------------
      // 🔗 GVM UNIFI SYNC: fired from here, not from the price-publish step.
      // The site only just confirmed (via this photo upload) that Bulloch's
      // physical price has actually been changed — syncing GVM here instead
      // of at publish time means the cardlock pumps and the street pumps go
      // live at roughly the same time, rather than GVM jumping ahead by
      // however long it takes the cashier to notice the alert and act on it.
      //
      // Gated behind GVM_SYNC_ENABLED — a real runtime switch, not a
      // commented-out placeholder: set GVM_SYNC_ENABLED=true (compose.yaml /
      // the deploy secret) and restart the backend to turn this on; unset or
      // "false" keeps it off. Defaults to off. This intentionally does NOT
      // gate gvmQueue/gvmScrapper.js themselves, so a manual dry-run job can
      // still be enqueued directly for testing while this stays off.
      // -----------------------------------------------------------------------
      try {
        const gvmSyncEnabled = process.env.GVM_SYNC_ENABLED === "true";
        if (gvmSyncEnabled && updatedRows > 0 && locationDoc.gvmLocationName) {
          const [currentPrices, catalog] = await Promise.all([
            currentPriceModel.getCurrentPricesBySite(locationId), getCatalog(db),
          ]);
          const normalizedPrices = {};
          for (const row of currentPrices) {
            const feCode = resolvePriceGrade(row, catalog)?.legacy_code;
            const gvmLabel = feCode && GVM_GRADE_MAP[feCode];
            if (gvmLabel && row.price !== undefined && row.price !== null) {
              normalizedPrices[gvmLabel] = row.price;
            }
          }

          if (Object.keys(normalizedPrices).length > 0) {
            await gvmQueue.add(
              `gvm-sync-${locationId}-${Date.now()}`,
              {
                gvmLocationName: locationDoc.gvmLocationName,
                prices: normalizedPrices,
                timezone: locationDoc.timezone,
              },
              { removeOnComplete: true, removeOnFail: false },
            );
          }
        }
      } catch (err) {
        console.error("Non-blocking operational failure (GVM):", err);
      }

      // -----------------------------------------------------------------------
      // 🖼️ CDN ASSET DOWNLOAD: Fetch uploaded receipts for email attachments
      // -----------------------------------------------------------------------
      const attachments = [];

      // Download primary Bulloch receipt
      const bullochReceipt = await downloadFromCdn(filename);
      if (bullochReceipt) {
        attachments.push({
          filename: `Bulloch_Receipt_${filename}`,
          content: bullochReceipt.content.toString("base64"), // Encoded for Queue safety
          contentType: bullochReceipt.contentType,
          encoding: "base64",
        });
      }

      // Download secondary InfoNet receipt if site requires it
      if (hasInfonet && infonetFilename) {
        const infonetReceipt = await downloadFromCdn(infonetFilename);
        if (infonetReceipt) {
          attachments.push({
            filename: `InfoNet_Receipt_${infonetFilename}`,
            content: infonetReceipt.content.toString("base64"), // Encoded for Queue safety
            contentType: infonetReceipt.contentType,
            encoding: "base64",
          });
        }
      }

      // -----------------------------------------------------------------------
      // ✉️ EMAIL NOTIFICATION: Notify admin/managers with attachments
      // -----------------------------------------------------------------------
      const getStoreAndPermanentCCs = (station) => {
        const ccs = ["kporter@gen7fuel.com", "daksh@gen7fuel.com"];

        const group1Stations = [
          "Silver Grizzly",
          "Oliver",
          "Osoyoos",
          "Charlies",
        ];
        const group2Stations = ["Couchiching", "Wavers West", "Wavers East", "Sioux Valley"];

        if (group1Stations.includes(station)) {
          ccs.push("michelle@gen7fuel.com");
        } else if (group2Stations.includes(station)) {
          ccs.push("dennis@gen7fuel.com");
        }

        return Array.from(new Set(ccs.filter(Boolean)));
      };

      const ccEmails = getStoreAndPermanentCCs(targetStationName);

      const verificationNoticeHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
          <div style="background-color: #f0fdf4; border-left: 4px solid #16a34a; padding: 16px; border-radius: 8px; margin-bottom: 20px;">
            <h2 style="color: #14532d; margin: 0 0 8px 0; font-size: 18px; font-weight: 800; text-transform: uppercase;">
              ✅ Receipt Verification Submitted
            </h2>
            <p style="color: #166534; margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5;">
              Terminal receipt snapshots have been successfully uploaded and verified for this price change cycle.
            </p>
          </div>

          <div style="margin-bottom: 24px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 6px 0; font-size: 13px; color: #64748b; font-weight: bold; width: 140px;">STATION SITE:</td>
                <td style="padding: 6px 0; font-size: 14px; color: #0f172a; font-weight: bold;">${targetStationName}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-size: 13px; color: #64748b; font-weight: bold;">SUBMITTED BY:</td>
                <td style="padding: 6px 0; font-size: 14px; color: #0f172a; font-weight: bold;">${userEmail}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-size: 13px; color: #64748b; font-weight: bold;">TERMINALS VERIFIED:</td>
                <td style="padding: 6px 0; font-size: 14px; color: #16a34a; font-weight: bold;">
                  ${hasInfonet ? "Bulloch POS & InfoNet Terminal" : "Bulloch POS Terminal"}
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-size: 13px; color: #64748b; font-weight: bold;">AUDIT STATUS:</td>
                <td style="padding: 6px 0; font-size: 14px; color: #16a34a; font-weight: bold;">Verified (${updatedRows} record${updatedRows === 1 ? "" : "s"} locked)</td>
              </tr>
            </table>
          </div>

          <p style="font-size: 14px; color: #334155; line-height: 1.6; margin-bottom: 20px;">
            The terminal receipts have been linked to the fuel audit logs and are attached to this email for administrative review.
          </p>

          <div style="border-top: 1px solid #e2e8f0; padding-top: 16px; text-align: center;">
            <span style="font-size: 11px; color: #94a3b8; font-style: italic;">
              Automated operational tracking notification — Gen 7 Fuel Hub System.
            </span>
          </div>
        </div>
      `;

      await emailQueue.add(
        `price-verification-notice-${locationId}-${Date.now()}`,
        {
          to: "mandy@gen7fuel.com",
          cc: ccEmails,
          subject: `Receipt Verified: Fuel Price Change - ${targetStationName}`,
          html: verificationNoticeHtml,
          attachments,
        }
      );
    }

    return res.status(200).json({
      success: true,
      message: `Successfully verified and locked ${updatedRows} fuel grade rows.`,
    });
  } catch (err) {
    console.error("Critical failure during batch log image linking:", err);
    return res
      .status(500)
      .json({ message: "Failed to persist terminal verification asset." });
  }
});
// router.put("/verify-price-receipt", async (req, res) => {
//   const db = getPg();
//   const userEmail = req.user?.email;
//   const userIdStr = req.user?._id ? String(req.user._id) : null;
//   const { locationId, filename, infonetFilename } = req.body;

//   // 1. Determine if this site uses an InfoNet terminal dynamically
//   const hasInfonet = !SITES_WITHOUT_INFONET.includes(String(locationId));

//   // 2. Adjust standard parameter validations (infonetFilename is only mandatory if hasInfonet is true)
//   if (
//     !userEmail ||
//     !locationId ||
//     !filename ||
//     (hasInfonet && !infonetFilename)
//   ) {
//     return res
//       .status(400)
//       .json({ message: "Missing required verification data coordinates." });
//   }

//   try {
//     // 3. Update the targeted log records using conditional filter constraints
//     const updatedRows = await db("fuel_price_logs")
//       .where({ site: locationId })
//       .andWhere((builder) => {
//         if (hasInfonet) {
//           // Standard check: Target rows where either image string is missing
//           builder.whereNull("image_url").orWhereNull("infonet_image_url");
//         } else {
//           // Exception check: Target rows where only the primary Bulloch image string is missing
//           builder.whereNull("image_url");
//         }
//       })
//       .where("created_at", ">=", db.raw("NOW() - INTERVAL '6 hours'"))
//       .update({
//         image_url: filename,
//         // If it does not have InfoNet, save it explicitly as null (or keep a static string like 'N/A' if preferred)
//         infonet_image_url: hasInfonet ? infonetFilename : null,
//         received_by: userIdStr,
//         updated_at: db.raw("CURRENT_TIMESTAMP"),
//       });

//     console.log(
//       `⛽ Safe Audit Update Complete. Site: ${locationId} (Has InfoNet: ${hasInfonet}) | Rows Filled: ${updatedRows} within 6hr window.`,
//     );
//     // 🚀 NEW: Real-time broadcast to unlock all manager and main accounts on other devices
//     const locationDoc = await Location.findById(locationId);
//     if (locationDoc) {
//       const criticalEmails = [
//         locationDoc.email,
//         ...(locationDoc.managerEmails || []),
//       ].filter(Boolean);
//       const targetedUsers = await User.find(
//         { email: { $in: criticalEmails } },
//         "_id",
//       );
//       const uniqueUserIds = targetedUsers.map((u) => String(u._id));

//       const io = req.app.get("io");
//       if (io && uniqueUserIds.length > 0) {
//         uniqueUserIds.forEach((userId) => {
//           // Emit unlock message targeting each channel room
//           io.to(userId).emit("retail-price-verified", { locationId });
//         });
//       }
//     }
//     return res.status(200).json({
//       success: true,
//       message: `Successfully verified and locked ${updatedRows} fuel grade rows.`,
//     });
//   } catch (err) {
//     console.error("Critical failure during batch log image linking:", err);
//     return res
//       .status(500)
//       .json({ message: "Failed to persist terminal verification asset." });
//   }
// });

// =========================================================================
// UPSERT WITH DELTA CHANGE-DETECTION CONSTRAINT
// =========================================================================
router.post("/upsert-retail", async (req, res) => {
  const { locationId, stationName, prices, isScheduled, scheduledDateTime } = req.body;
  const db = getPg();
  const postedByUserIdStr = req.user?._id ? String(req.user._id) : null;
  const userEmail = req.user?.email;

  if (!locationId || !prices) {
    return res
      .status(400)
      .json({ message: "Missing location identification parameters." });
  }

  try {
    const locationDoc = await Location.findById(locationId);
    if (!locationDoc) {
      return res
        .status(404)
        .json({ message: "Target location context not found." });
    }
    const grades = assignedGrades(locationDoc, await getCatalog(db));
    if (!validPrices(prices, grades)) {
      return res.status(400).json({ message: "Submit valid prices for active grades assigned to this station." });
    }

    // Determine target location timezone
    const targetTimezone = locationDoc.timezone || "America/Toronto";
    const io = req.app.get("io");
    const beforeRows = await getFuelPriceAuditRows(db, locationId);
    const auditStationName =
      stationName || locationDoc.stationName || locationDoc.site || locationId;

    // -------------------------------------------------------------------------
    // STORE HOURS UTILITY: Find target execution moment if closed
    // -------------------------------------------------------------------------
    const nowInStationTZ = moment().tz(targetTimezone);
    
    // Helper function to resolve the target execution moment based on operating hours
    const getTargetExecutionMoment = (nowMoment, storeHours) => {
      if (!storeHours) return nowMoment; // Fallback to immediate if hours aren't defined

      for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
        const candidateDate = nowMoment.clone().add(dayOffset, "days");
        const dayKey = candidateDate.format("dddd").toLowerCase();
        const dayConfig = storeHours[dayKey];

        // Skip completely closed days or invalid configs
        if (!dayConfig || dayConfig.isClosed || !dayConfig.open || !dayConfig.close) {
          continue;
        }

        const [openHour, openMinute] = dayConfig.open.split(":").map(Number);
        const [closeHour, closeMinute] = dayConfig.close.split(":").map(Number);

        const openMoment = candidateDate.clone().hour(openHour).minute(openMinute).second(0).millisecond(0);
        const closeMoment = candidateDate.clone().hour(closeHour).minute(closeMinute).second(0).millisecond(0);

        if (dayOffset === 0) {
          // TODAY: If currently within operating hours, execute immediately
          if (nowMoment.isSameOrAfter(openMoment) && nowMoment.isBefore(closeMoment)) {
            return nowMoment;
          }
          // TODAY: If before store open, schedule for today's opening time
          if (nowMoment.isBefore(openMoment)) {
            return openMoment;
          }
          // TODAY: If after store close, continue loop to look at next days
        } else {
          // FUTURE DAY: Schedule for the candidate day's opening time
          return openMoment;
        }
      }

      return nowMoment; // Emergency fallback if all 7 days are marked closed
    };

    // Determine target execution time for explicit or implicit scheduling
    let finalTargetMoment = null;
    let isAutoDeferred = false;

    if (isScheduled && scheduledDateTime) {
      // Manual User-Defined Schedule
      finalTargetMoment = moment.tz(scheduledDateTime, targetTimezone);
      if (finalTargetMoment.diff(nowInStationTZ) <= 0) {
        return res
          .status(400)
          .json({ message: "Scheduled date and time must be in the future." });
      }
    } else {
      // Immediate Publish: Check against Store Operating Hours
      const targetMoment = getTargetExecutionMoment(nowInStationTZ, locationDoc.storeHours);
      if (targetMoment.isAfter(nowInStationTZ)) {
        finalTargetMoment = targetMoment;
        isAutoDeferred = true;
      }
    }

    // -------------------------------------------------------------------------
    // BRANCH A: QUEUE SCHEDULED EXECUTION (Manual OR Deferred Off-Hours)
    // -------------------------------------------------------------------------
    if (finalTargetMoment) {
      let calculatedDelayMs = finalTargetMoment.diff(nowInStationTZ);

      // Subtract 10-second safety buffer to align execution closely with exact time
      const safetyBufferMs = 10 * 1000;
      calculatedDelayMs = Math.max(0, calculatedDelayMs - safetyBufferMs);

      const dbTimestamp = finalTargetMoment.toDate();

      // Persist scheduled states across grade records
      await db.transaction(async (trx) => {
        await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [locationId]);
        await adoptLegacyCurrentPrices(trx, locationId, grades);
        await trx("fuel_current_price").where({ site: locationId, is_scheduled: true })
          .update({ is_scheduled: false, scheduled_date_time: null, scheduled_price: null });
        for (const grade of grades) {
          if (Object.hasOwn(prices, grade.grade_id)) {
            const scheduledValues = {
              is_scheduled: true,
              scheduled_date_time: dbTimestamp,
              scheduled_price: prices[grade.grade_id],
            };
            await trx("fuel_current_price")
              .insert({
                site: locationId,
                grade: legacyPriceGrade(grade),
                fuel_grade_id: grade.grade_id,
                ...scheduledValues,
              })
              .onConflict(["site", "fuel_grade_id"])
              .merge(scheduledValues);
          }
        }
      });

      // Dispatch job to BullMQ queue
      await priceScheduleQueue.add(
        `execute-scheduled-price-${locationId}-${Date.now()}`,
        {
          locationId,
          stationName,
          postedByUserIdStr,
          userEmail,
          isSocketEnabled: true,
          lockScheduledDateTime: dbTimestamp.toISOString(),
        },
        {
          delay: calculatedDelayMs,
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      const formattedTime = finalTargetMoment.format("YYYY-MM-DD hh:mm A z");
      const scheduleMessage = isAutoDeferred
        ? `Station is currently closed. Price updates automatically scheduled for store opening at ${formattedTime}.`
        : `Price adjustments scheduled successfully across grades. Execution set for ${formattedTime}.`;

      const afterRows = await getFuelPriceAuditRows(db, locationId);
      await logChange(req, {
        action: "update",
        resourceType: "fuel-price",
        resourceId: afterRows[0]?.id,
        resourceIds: afterRows.map((row) => row.id),
        resourceStore: "postgresql",
        success: true,
        statusCode: 200,
        source: requestSource(req, "fuel-pricing.desktop"),
        message: `Fuel prices for ${auditStationName} ${isAutoDeferred ? "automatically deferred" : "scheduled"} for ${formattedTime}`,
        before: beforeRows,
        after: afterRows,
        bulk: {
          affectedCount: Object.values(prices).filter((value) => value != null).length,
          truncated: false,
        },
        diffOptions: { ignoredPaths: ["updated_at"] },
      });

      return res.status(200).json({
        success: true,
        message: scheduleMessage,
        isScheduled: true,
        scheduledDateTime: dbTimestamp,
        autoDeferred: isAutoDeferred,
      });
    }

    // -------------------------------------------------------------------------
    // BRANCH B: IMMEDIATE LIVE PUBLISH (Store is currently OPEN)
    // -------------------------------------------------------------------------
    const executionResults = await executeRetailPriceUpdate({
      locationId,
      stationName,
      prices,
      postedByUserIdStr,
      userEmail,
      appIo: io,
    });

    const afterRows = await getFuelPriceAuditRows(db, locationId);
    await logChange(req, {
      action: "update",
      resourceType: "fuel-price",
      resourceId: afterRows[0]?.id,
      resourceIds: afterRows.map((row) => row.id),
      resourceStore: "postgresql",
      success: true,
      statusCode: 200,
      source: requestSource(req, "fuel-pricing.desktop"),
      message: `Live fuel prices published for ${auditStationName} across ${executionResults.databaseWritesExecutedCount} grade${executionResults.databaseWritesExecutedCount === 1 ? "" : "s"}`,
      before: beforeRows,
      after: afterRows,
      bulk: {
        affectedCount: executionResults.databaseWritesExecutedCount,
        truncated: false,
      },
      diffOptions: { ignoredPaths: ["updated_at"] },
    });

    return res.status(200).json({
      success: true,
      updatesApplied: executionResults.databaseWritesExecutedCount,
      notifiedUserCount: executionResults.uniqueUserIdsCount,
    });
  } catch (err) {
    console.error("Transaction Pipeline Process Interrupted:", err);
    return res
      .status(500)
      .json({ message: "Persistence engine operation failure." });
  }
});

// router.post("/upsert-retail", async (req, res) => {
//   const { locationId, stationName, prices, isScheduled, scheduledDateTime } =
//     req.body;
//   const db = getPg();
//   const postedByUserIdStr = req.user?._id ? String(req.user._id) : null;
//   const userEmail = req.user?.email;

//   if (!locationId || !prices) {
//     return res
//       .status(400)
//       .json({ message: "Missing location identification parameters." });
//   }

//   try {
//     const locationDoc = await Location.findById(locationId);
//     if (!locationDoc) {
//       return res
//         .status(404)
//         .json({ message: "Target location context not found." });
//     }

//     // Determine target location timezone (fallback to Americas/Toronto index configurations)
//     const targetTimezone = locationDoc.timezone || "America/Toronto";
//     const io = req.app.get("io");

//     // -------------------------------------------------------------------------
//     // BRANCH A: DELAYED TASK SCHEDULING PIPELINE (Per-Grade Rows)
//     // -------------------------------------------------------------------------
//     if (isScheduled && scheduledDateTime) {
//       const nowInStationTZ = moment().tz(targetTimezone);
//       const targetTimeInStationTZ = moment.tz(
//         scheduledDateTime,
//         targetTimezone,
//       );

//       let calculatedDelayMs = targetTimeInStationTZ.diff(nowInStationTZ);

//       if (calculatedDelayMs <= 0) {
//         return res
//           .status(400)
//           .json({ message: "Scheduled date and time must be in the future." });
//       }

//       // Subtract 10-second safety cushion buffer
//       const safetyBufferMs = 10 * 1000;
//       calculatedDelayMs = Math.max(0, calculatedDelayMs - safetyBufferMs);

//       const masterFrontendCodes = Object.keys(GRADE_MAP);
//       const dbTimestamp = targetTimeInStationTZ.toDate();

//       // Update the scheduling details for EACH grade row for this site
//       await db.transaction(async (trx) => {
//         for (const frontendCode of masterFrontendCodes) {
//           const correspondingDbGradeName = GRADE_MAP[frontendCode];
//           const targetPriceRaw = prices[frontendCode];

//           if (targetPriceRaw !== undefined && targetPriceRaw !== null) {
//             await trx("fuel_current_price")
//               .where({
//                 site: locationId,
//                 grade: correspondingDbGradeName,
//               })
//               .update({
//                 is_scheduled: true,
//                 scheduled_date_time: targetTimeInStationTZ.toDate(),
//                 scheduled_price: parseFloat(targetPriceRaw),
//               });
//           }
//         }
//       });

//       // Dispatch a single worker trigger for the station safely
//       await priceScheduleQueue.add(
//         `execute-scheduled-price-${locationId}-${Date.now()}`,
//         {
//           locationId,
//           stationName,
//           postedByUserIdStr,
//           userEmail,
//           isSocketEnabled: true,
//           lockScheduledDateTime: dbTimestamp.toISOString(), // ✅ The Validation Lock
//         },
//         {
//           delay: calculatedDelayMs,
//           removeOnComplete: true,
//           removeOnFail: false,
//         },
//       );

//       return res.status(200).json({
//         success: true,
//         message: `Price adjustments scheduled successfully across grades. Execution in ~${Math.round(calculatedDelayMs / 1000)}s.`,
//         isScheduled: true,
//       });
//     }

//     // -------------------------------------------------------------------------
//     // BRANCH B: IMMEDIATE INTERACTIVE LIVE PUBLISH
//     // -------------------------------------------------------------------------
//     const executionResults = await executeRetailPriceUpdate({
//       locationId,
//       stationName,
//       prices,
//       postedByUserIdStr,
//       userEmail,
//       appIo: io,
//     });

//     return res.status(200).json({
//       success: true,
//       updatesApplied: executionResults.databaseWritesExecutedCount,
//       notifiedUserCount: executionResults.uniqueUserIdsCount,
//     });
//   } catch (err) {
//     console.error("Transaction Pipeline Process Interrupted:", err);
//     return res
//       .status(500)
//       .json({ message: "Persistence engine operation failure." });
//   }
// });

// -------------------------------------------------------------------------
// ROUTE 1: CANCEL / DELETE ENTIRE SITE SCHEDULE
// -------------------------------------------------------------------------
// Backend Route Update (If choosing Option B)
router.delete("/cancel-schedule/:locationId", async (req, res) => {
  const { locationId } = req.params; // Extracts directly out of the URL path slug
  const db = getPg();

  if (!locationId) {
    return res
      .status(400)
      .json({ message: "Missing location parameter context." });
  }

  try {
    const locationDoc = await Location.findById(locationId).lean();
    const beforeRows = await db.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [locationId]);
      const rows = (await getFuelPriceAuditRows(trx, locationId)).filter(row => row.is_scheduled);
      await trx("fuel_current_price").where({ site: locationId, is_scheduled: true }).update({
        is_scheduled: false,
        scheduled_date_time: null,
        scheduled_price: null,
      });
      return rows;
    });

    if (beforeRows.length > 0) {
      const scheduledIds = new Set(beforeRows.map((row) => String(row.id)));
      const afterRows = (await getFuelPriceAuditRows(db, locationId)).filter(
        (row) => scheduledIds.has(String(row.id)),
      );
      await logChange(req, {
        action: "delete",
        resourceType: "fuel-price-schedule",
        resourceId: beforeRows[0]?.id,
        resourceIds: beforeRows.map((row) => row.id),
        resourceStore: "postgresql",
        success: true,
        statusCode: 200,
        source: requestSource(req, "fuel-pricing.desktop"),
        message: `Scheduled fuel price update cancelled for ${locationDoc?.stationName || locationDoc?.site || locationId}`,
        before: beforeRows,
        after: afterRows,
        bulk: { affectedCount: beforeRows.length, truncated: false },
        diffOptions: { ignoredPaths: ["updated_at"] },
      });
    }

    return res.status(200).json({
      success: true,
      message: "All pending scheduled price updates for this location have been successfully deleted.",
    });
  } catch (err) {
    console.error("Failed to cancel station schedule:", err);
    return res
      .status(500)
      .json({ message: "Persistence engine operation failure during removal." });
  }
});

// -------------------------------------------------------------------------
// ROUTE 2: EDIT BULK PRICE FOR EXISTING LOCKED SCHEDULE
// -------------------------------------------------------------------------
router.put("/edit-schedule-prices", async (req, res) => {
  const { locationId, prices, scheduledDateTime } = req.body;
  const db = getPg();
  const postedByUserIdStr = req.user?._id ? String(req.user._id) : null;
  const userEmail = req.user?.email;

  if (!locationId || !prices || !scheduledDateTime) {
    return res
      .status(400)
      .json({ message: "Missing required modification parameters." });
  }

  try {
    // 1. Fetch Location Context to obtain the valid Timezone configuration
    const locationDoc = await Location.findById(locationId);
    if (!locationDoc) {
      return res
        .status(404)
        .json({ message: "Target location context not found." });
    }
    const grades = assignedGrades(locationDoc, await getCatalog(db));
    if (!validPrices(prices, grades)) {
      return res.status(400).json({ message: "Submit valid prices for active grades assigned to this station." });
    }
    const targetTimezone = locationDoc.timezone || "America/Toronto";
    const stationName =
      locationDoc.stationName || locationDoc.site || "Station";

    // 2. Fetch current database row state to ensure an active schedule even exists
    const existingRows = await db("fuel_current_price")
      .where({
        site: locationId,
        is_scheduled: true,
      })
      .select(fuelPriceAuditColumns)
      .orderBy("grade", "asc");

    if (!existingRows || existingRows.length === 0) {
      return res
        .status(400)
        .json({
          message: "No active schedule found to modify for this location.",
        });
    }

    // 3. Check if the execution time window has actually shifted
    const incomingTargetTime = moment.tz(scheduledDateTime, targetTimezone);
    const existingDbTime = moment(existingRows[0].scheduled_date_time).tz(targetTimezone);

    // Compare down to the minute to avoid slight millisecond/second mismatches
    const isTimeChanged = !incomingTargetTime.isSame(existingDbTime, "minute");
    
    let calculatedDelayMs = 0;
    const dbTimestamp = incomingTargetTime.toDate();

    if (isTimeChanged) {
      const nowInStationTZ = moment().tz(targetTimezone);
      calculatedDelayMs = incomingTargetTime.diff(nowInStationTZ);

      if (calculatedDelayMs <= 0) {
        return res
          .status(400)
          .json({ message: "Scheduled date and time must be in the future." });
      }

      // Subtract 10-second safety cushion buffer
      const safetyBufferMs = 10 * 1000;
      calculatedDelayMs = Math.max(0, calculatedDelayMs - safetyBufferMs);
    }

    // 4. Execute atomic updates modifying target price parameters (and time if changed)
    const edited = await db.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [locationId]);
      const currentSchedule = await trx("fuel_current_price").where({ site: locationId, is_scheduled: true })
        .where({ scheduled_date_time: existingRows[0].scheduled_date_time }).first("id");
      if (!currentSchedule) return false;
      await adoptLegacyCurrentPrices(trx, locationId, grades);
      if (isTimeChanged) {
        await trx("fuel_current_price").where({ site: locationId, is_scheduled: true })
          .update({ scheduled_date_time: dbTimestamp });
      }
      for (const grade of grades) {
        if (Object.hasOwn(prices, grade.grade_id)) {
          const scheduledValues = {
            is_scheduled: true,
            scheduled_date_time: isTimeChanged ? dbTimestamp : existingRows[0].scheduled_date_time,
            scheduled_price: prices[grade.grade_id],
          };
          await trx("fuel_current_price")
            .insert({
              site: locationId,
              grade: legacyPriceGrade(grade),
              fuel_grade_id: grade.grade_id,
              ...scheduledValues,
            })
            .onConflict(["site", "fuel_grade_id"])
            .merge(scheduledValues);
        }
      }
      return true;
    });
    if (!edited) {
      return res.status(409).json({ message: "The schedule changed. Refresh and try again." });
    }

    // 5. Conditional Queue Dispatching
    if (isTimeChanged) {
      // Dispatch a brand new worker trigger task because the timeline moved
      await priceScheduleQueue.add(
        `execute-scheduled-price-${locationId}-${Date.now()}`,
        {
          locationId,
          stationName,
          postedByUserIdStr,
          userEmail,
          isSocketEnabled: true,
          lockScheduledDateTime: dbTimestamp.toISOString(), // ✅ New Validation Lock
        },
        {
          delay: calculatedDelayMs,
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
    }

    const afterRows = await getFuelPriceAuditRows(db, locationId);
    await logChange(req, {
      action: "update",
      resourceType: "fuel-price-schedule",
      resourceId: afterRows[0]?.id,
      resourceIds: afterRows.map((row) => row.id),
      resourceStore: "postgresql",
      success: true,
      statusCode: 200,
      source: requestSource(req, "fuel-pricing.desktop"),
      message: `Scheduled fuel prices updated for ${stationName}${isTimeChanged ? ` with execution moved to ${incomingTargetTime.format("YYYY-MM-DD hh:mm A z")}` : " with the existing execution time preserved"}`,
      before: existingRows,
      after: afterRows.filter((row) => row.is_scheduled),
      bulk: { affectedCount: existingRows.length, truncated: false },
      diffOptions: { ignoredPaths: ["updated_at"] },
    });

    return res.status(200).json({
      success: true,
      message: isTimeChanged
        ? `Scheduled pricing and execution timeline modified successfully. Next execution in ~${Math.round(calculatedDelayMs / 1000)}s.`
        : "Scheduled prices updated cleanly. Original target execution window preserved with no extra queue overhead.",
      isScheduled: true,
    });
  } catch (err) {
    console.error("Failed to modify schedule price elements:", err);
    return res
      .status(500)
      .json({
        message: "Persistence engine operation failure during modification.",
      });
  }
});

module.exports = router;
