const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const OrderRec = require('../models/OrderRec');
const Vendor = require('../models/Vendor');
const CycleCount = require('../models/CycleCount');
const ProductCategory = require('../models/ProductCategory');
const Location = require('../models/Location');
const Role = require('../models/Role');
const User = require('../models/User');
const { getUPC_barcode, getCoreMarkPriceBookByUPCs, getScanItemMetrics, getOrderRecExportVins } = require('../services/sqlService');
const { isOffPlanogram, loadPlanogramGtinSet } = require('../utils/planogram');
const { calcSingleVendorLeadTime } = require('../utils/calcSingleVendorLeadTime');
const { pushNotification } = require('../services/notificationService');
const { createOrderRecScanRouter } = require('./orderRecScanRoutes');
const { getPg } = require('../config/pg');
const { getPermissionMap } = require('../utils/permissionStore');
const { createOrderRecVendorRouter } = require('./orderRecVendorRoutes');
const { createOrderRecExportRouter } = require('./orderRecExportRoutes');
const { ensureVendorAssigned } = require('../services/orderRecScanner');
const { logChange } = require('../middleware/changeLogger');

const requestSource = (req, fallback) => req.headers['x-action-source'] || fallback;

router.use('/scan', createOrderRecScanRouter({ getPg, Location, Vendor, getPermissionMap, createOrderRec, getScanItemMetrics }));
router.use(createOrderRecVendorRouter({ OrderRec, Vendor, Location, getOrderRecExportVins, getPermissionMap }));
router.use(createOrderRecExportRouter({ OrderRec, Vendor, Location, getPermissionMap, getOrderRecExportVins }));

// Get all
router.get('/', async (req, res) => {
  try {
    const { site, vendor, date } = req.query;
    const query = {};

    if (site) query.site = site;
    if (vendor) query.vendor = vendor;
    if (date) {
      // Expecting date in 'YYYY-MM-DD' format
      const start = new Date(date);
      start.setHours(0, 0, 0, 0);
      const end = new Date(date);
      end.setHours(23, 59, 59, 999);
      query.createdAt = { $gte: start, $lte: end };
    }

    const orderRecs = await OrderRec.find(query).sort({ createdAt: -1 });
    res.json(orderRecs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/order-rec/coremark-price-book — batch UOM/MOQ lookup for the CoreMark template export
router.post('/coremark-price-book', async (req, res) => {
  try {
    const { upcs } = req.body;
    if (!Array.isArray(upcs) || upcs.length === 0) {
      return res.status(400).json({ message: 'upcs array is required' });
    }
    const data = await getCoreMarkPriceBookByUPCs(upcs);
    res.json(data);
  } catch (err) {
    console.error('POST /api/order-rec/coremark-price-book failed:', err);
    res.status(500).json({ message: 'Failed to fetch CoreMark price book data.' });
  }
});

// GET /api/order-rec/workflow
router.get('/workflow', async (req, res) => {
  try {
    const { week } = req.query;
    const query = {};

    if (week) {
      const start = new Date(week); 
      start.setUTCHours(0, 0, 0, 0);
      
      const end = new Date(start);
      end.setUTCDate(start.getUTCDate() + 7); 
      
      query.createdAt = { $gte: start, $lt: end };
    }

    const orderRecs = await OrderRec.find(query).sort({ createdAt: -1 });
    res.json(orderRecs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Get all with optional startDate and endDate filtering
router.get('/range', async (req, res) => {
  try {
    const { site, vendor, startDate, endDate } = req.query;
    const query = {};

    if (site) query.site = site;
    if (vendor) query.vendor = vendor;

    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) {
        const start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        query.createdAt.$gte = start;
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.createdAt.$lte = end;
      }
    }

    const orderRecs = await OrderRec.find(query).sort({ createdAt: -1 });

    // Status keys and their matching values
    const statusKeys = {
      created: "Created",
      completed: "Completed",
      placed: "Placed",
      delivered: "Delivered",
      invoice_received: "Invoice Received"
    };

    // Initialize result object
    const categorized = {
      created: [],
      completed: [],
      placed: [],
      delivered: [],
      invoice_received: []
    };

    orderRecs.forEach(rec => {
      // Find the key that matches the currentStatus
      const key = Object.keys(statusKeys).find(
        k => (rec.currentStatus || "").toLowerCase() === statusKeys[k].toLowerCase()
      );
      if (key) {
        categorized[key].push(rec);
      } else {
        // If currentStatus doesn't match, default to "created"
        categorized.created.push(rec);
      }
    });

    res.json(categorized);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Get one
// router.get('/:id', async (req, res) => {
//   try {
//     const orderRec = await OrderRec.findById(req.params.id);
//     if (!orderRec) return res.status(404).json({ message: 'Not found' });
//     res.json(orderRec);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });
router.get('/:id', async (req, res) => {
  try {
    const orderRec = await OrderRec.findById(req.params.id).lean();
    if (!orderRec) return res.status(404).json({ message: 'Not found' });

    const gtins = [...new Set((orderRec.categories || [])
      .flatMap((category) => category.items || [])
      .map((item) => String(item.gtin || '').trim())
      .filter(Boolean))];
    const location = await Location.findOne({
      $or: [{ site: orderRec.site }, { stationName: orderRec.site }]
    }).select('_id').lean();
    const itemBookRows = location && gtins.length
      ? await getPg()('item_bk')
        .select('gtin', 'image_url')
        .where('site', String(location._id))
        .whereIn('gtin', gtins)
      : [];
    const imageByGtin = new Map(
      itemBookRows.map((row) => [String(row.gtin).trim(), row.image_url || null])
    );

    // Load product categories (your master category table)
    const productCategories = await ProductCategory.find().lean();

    // Build lookup map { number: name }
    const categoryMap = {};
    for (const pc of productCategories) {
      categoryMap[String(pc.Number)] = pc.Name;
    }

    // Enrich categories in this OrderRec
    orderRec.categories = orderRec.categories.map(cat => ({
      ...cat,
      items: (cat.items || []).map((item) => ({
        ...item,
        image_url: imageByGtin.get(String(item.gtin || '').trim()) || null
      })),
      name: categoryMap[String(cat.number)] ?? cat.name // fallback to existing name
    }));

    return res.json(orderRec);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});



// Update item completion
// router.put('/:id/item/:catIdx/:itemIdx', async (req, res) => {
//   try {
//     const { completed, isChanged } = req.body;
//     const orderRec = await OrderRec.findById(req.params.id);
//     if (!orderRec) return res.status(404).json({ message: 'Not found' });

//     const catIdx = Number(req.params.catIdx);
//     const itemIdx = Number(req.params.itemIdx);

//     // Validate indices
//     if (
//       !orderRec.categories ||
//       catIdx < 0 ||
//       catIdx >= orderRec.categories.length ||
//       !orderRec.categories[catIdx].items ||
//       itemIdx < 0 ||
//       itemIdx >= orderRec.categories[catIdx].items.length
//     ) {
//       return res.status(400).json({ message: 'Invalid category or item index' });
//     }

//     const category = orderRec.categories[catIdx];
//     const item = category.items[itemIdx];
//     item.completed = completed;

//     // Update category completion
//     category.completed = category.items.every(i => i.completed);

//     // Update orderRec completion
//     orderRec.completed = orderRec.categories.every(c => c.completed);

//     orderRec.markModified('categories'); // Ensure Mongoose tracks changes

//     const status = "Completed";

//     if (orderRec.completed) {
//       orderRec.currentStatus = status;
//       let statusEntry = orderRec.statusHistory.find(e => e.status === status);
//       if (!statusEntry) {
//         // Add new status with current timestamp
//         orderRec.statusHistory.push({ status, timestamp: new Date() });
//       } else {
//         // Moving forward in hierarchy → update timestamp
//         statusEntry.timestamp = new Date();
//       }
//     } else {
//       orderRec.currentStatus = "Created";
//     }

//     await orderRec.save();
//     const io = req.app.get("io");
//     if (io) {
//       io.emit("orderUpdated", orderRec);
//     }

//     let isActuallyChanged = false;
//     if (isChanged) {
//       const productCategory = await ProductCategory.findOne({ Number: category.number });

//       let varianceThreshold = productCategory?.OrderRecVariance ?? 0;

//       const qtyDiff = Math.abs(item.onHandQty - item.onHandQtyOld);

//       // Determine if the item should be flagged
//       isActuallyChanged = qtyDiff > varianceThreshold;
//     }

//     const site = orderRec.site;

//     // temposrary patch for PCG order not flagging these items in cyclecount module
//     let vendorName = "";
//     if (mongoose.isValidObjectId(orderRec.vendor)) {
//       const vendorDoc = await Vendor.findById(orderRec.vendor);
//       vendorName = vendorDoc ? vendorDoc.name : "";
//     }

//     // 2. Define the exclusion logic
//     const isPCGVendor = vendorName === "Proulx Commercial Growers";
    
    
//     if (category.number !== "5001" && !isPCGVendor && item.completed && item.gtin) {
//     // if (category.number !== "5001" && item.completed && item.gtin) {

//       let cycleCount = await CycleCount.findOne({ site, gtin: item.gtin });

//       // 🔧 Helper: get UPC/barcode from SQL
//       async function fetchFromSQL(gtin) {
//         let upc = "";
//         let upc_barcode = "";
//         try {
//           const itembook = await getUPC_barcode(gtin);
//           if (itembook.length > 0) {
//             upc = itembook[0].UPC || "";
//             upc_barcode = itembook[0].UPC_barcode || "";
//           }
//         } catch (err) {
//           console.error("SQL lookup failed for gtin:", gtin, err);
//         }
//         return { upc, upc_barcode };
//       }

//       if (cycleCount) {
//         // ✅ Case 1: Existing site+gtin → update flagged + maybe backfill UPC/barcode
//         if (!cycleCount.upc || !cycleCount.upc_barcode) {
//           const { upc, upc_barcode } = await fetchFromSQL(item.gtin);
//           if (upc || upc_barcode) {
//             cycleCount.upc = cycleCount.upc || upc;
//             cycleCount.upc_barcode = cycleCount.upc_barcode || upc_barcode;
//           }
//         }
//         // Ensure flags are true for existing docs when updating from an OrderRec
//         if (!cycleCount.active) {
//           console.log(`Setting active=true for existing CycleCount (gtin=${cycleCount.gtin}, upc=${cycleCount.upc})`);
//           cycleCount.active = true;
//         }
//         if (!cycleCount.inventoryExists) {
//           console.log(`Setting inventoryExists=true for existing CycleCount (gtin=${cycleCount.gtin}, upc=${cycleCount.upc})`);
//           cycleCount.inventoryExists = true;
//         }
//         cycleCount.flagged = !!isActuallyChanged;
//         if (isActuallyChanged) {
//           cycleCount.flaggedAt = new Date();
//         }
//         await cycleCount.save({ timestamps: false });

//         console.log(
//           `Updated CycleCount (${cycleCount.flagged ? "flagged=true" : "flagged=false"}):`,
//           cycleCount.upc
//         );
//       } else {
//         // 🚀 Case 2: No site+gtin entry → need to create new
//         let baseData = null;

//         const otherSite = await CycleCount.findOne({ gtin: item.gtin }).lean();

//         if (otherSite) {
//           // 🟢 Use other site's UPC/barcode, but backfill if missing
//           let { upc, upc_barcode } = {
//             upc: otherSite.upc,
//             upc_barcode: otherSite.upc_barcode,
//           };

//           if (!upc || !upc_barcode) {
//             const sqlData = await fetchFromSQL(item.gtin);
//             upc = upc || sqlData.upc;
//             upc_barcode = upc_barcode || sqlData.upc_barcode;
//           }

//           baseData = {
//             site,
//             upc,
//             upc_barcode,
//             name: item.itemName || "",
//             categoryNumber: category.number,
//             grade: "C",
//             foh: 0,
//             boh: 0,
//             gtin: otherSite.gtin,
//             updatedAt: new Date("2025-09-18T00:00:00Z"),
//           };
//         } else {
//           // 🟡 Case 3: No other site → SQL fallback directly
//           const { upc, upc_barcode } = await fetchFromSQL(item.gtin);

//           baseData = {
//             site,
//             upc,
//             upc_barcode,
//             name: item.itemName || "",
//             categoryNumber: category.number,
//             grade: "C",
//             foh: 0,
//             boh: 0,
//             gtin: item.gtin,
//             updatedAt: new Date("2025-09-18T00:00:00Z"),
//           };
//         }

//         // Add flagged fields
//         baseData.flagged = !!isActuallyChanged;
//         if (isActuallyChanged) {
//           baseData.flaggedAt = new Date();
//         }

//         // Insert new doc (safe due to unique index on site+gtin)
//         cycleCount = await CycleCount.findOneAndUpdate(
//           { site, gtin: item.gtin },
//           { $setOnInsert: baseData },
//           { new: true, upsert: true, timestamps: false }
//         );

//         console.log(
//           `Created CycleCount (${cycleCount.flagged ? "flagged=true" : "flagged=false"}):`,
//           cycleCount.upc
//         );
//       }
//     }

//     res.json(orderRec);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

router.put('/:id/item/:catIdx/:itemIdx', async (req, res) => {
  try {
    const { completed, isChanged } = req.body;
    const orderRec = await OrderRec.findById(req.params.id);
    if (!orderRec) return res.status(404).json({ message: 'Not found' });
    const before = orderRec.toObject();

    const catIdx = Number(req.params.catIdx);
    const itemIdx = Number(req.params.itemIdx);

    // Validate indices
    if (
      !orderRec.categories ||
      catIdx < 0 ||
      catIdx >= orderRec.categories.length ||
      !orderRec.categories[catIdx].items ||
      itemIdx < 0 ||
      itemIdx >= orderRec.categories[catIdx].items.length
    ) {
      return res.status(400).json({ message: 'Invalid category or item index' });
    }

    const category = orderRec.categories[catIdx];
    const item = category.items[itemIdx];
    item.completed = completed;

    // Update category completion
    category.completed = category.items.every(i => i.completed);

    // Update orderRec completion
    orderRec.completed = orderRec.categories.every(c => c.completed);

    orderRec.markModified('categories'); // Ensure Mongoose tracks changes

    const status = "Completed";

    if (orderRec.completed) {
      orderRec.currentStatus = status;
      let statusEntry = orderRec.statusHistory.find(e => e.status === status);
      if (!statusEntry) {
        // Add new status with current timestamp
        orderRec.statusHistory.push({ status, timestamp: new Date() });
      } else {
        // Moving forward in hierarchy → update timestamp
        statusEntry.timestamp = new Date();
      }
    } else {
      orderRec.currentStatus = "Created";
    }

    await orderRec.save();
    await logChange(req, {
      action: 'update', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.detail'),
      message: `Order Rec item ${item.itemName || item.gtin || itemIdx} marked ${completed ? 'complete' : 'incomplete'} for ${orderRec.site}`,
      before, after: orderRec.toObject(),
    });
    const io = req.app.get("io");
    if (io) {
      io.emit("orderUpdated", orderRec);
    }

    // ==========================================================================
    // DEPRECATED: RETIRED VARIANCE & FLAG CALCULATION BLOCKS
    // Commented out to prevent redundant DB calls to ProductCategory and Vendor collections.
    // ==========================================================================
    /*
    let isActuallyChanged = false;
    if (isChanged) {
      const productCategory = await ProductCategory.findOne({ Number: category.number });

      let varianceThreshold = productCategory?.OrderRecVariance ?? 0;

      const qtyDiff = Math.abs(item.onHandQty - item.onHandQtyOld);

      // Determine if the item should be flagged
      isActuallyChanged = qtyDiff > varianceThreshold;
    }

    const site = orderRec.site;

    // temporary patch for PCG order not flagging these items in cyclecount module
    let vendorName = "";
    if (mongoose.isValidObjectId(orderRec.vendor)) {
      const vendorDoc = await Vendor.findById(orderRec.vendor);
      vendorName = vendorDoc ? vendorDoc.name : "";
    }

    // Define the exclusion logic
    const isPCGVendor = vendorName === "Proulx Commercial Growers";
    
    if (category.number !== "5001" && !isPCGVendor && item.completed && item.gtin) {

      let cycleCount = await CycleCount.findOne({ site, gtin: item.gtin });

      // 🔧 Helper: get UPC/barcode from SQL
      async function fetchFromSQL(gtin) {
        let upc = "";
        let upc_barcode = "";
        try {
          const itembook = await getUPC_barcode(gtin);
          if (itembook.length > 0) {
            upc = itembook[0].UPC || "";
            upc_barcode = itembook[0].UPC_barcode || "";
          }
        } catch (err) {
          console.error("SQL lookup failed for gtin:", gtin, err);
        }
        return { upc, upc_barcode };
      }

      if (cycleCount) {
        if (!cycleCount.upc || !cycleCount.upc_barcode) {
          const { upc, upc_barcode } = await fetchFromSQL(item.gtin);
          if (upc || upc_barcode) {
            cycleCount.upc = cycleCount.upc || upc;
            cycleCount.upc_barcode = cycleCount.upc_barcode || upc_barcode;
          }
        }
        if (!cycleCount.active) {
          cycleCount.active = true;
        }
        if (!cycleCount.inventoryExists) {
          cycleCount.inventoryExists = true;
        }
        cycleCount.flagged = !!isActuallyChanged;
        if (isActuallyChanged) {
          cycleCount.flaggedAt = new Date();
        }
        await cycleCount.save({ timestamps: false });
      } else {
        let baseData = null;
        const otherSite = await CycleCount.findOne({ gtin: item.gtin }).lean();

        if (otherSite) {
          let { upc, upc_barcode } = {
            upc: otherSite.upc,
            upc_barcode: otherSite.upc_barcode,
          };

          if (!upc || !upc_barcode) {
            const sqlData = await fetchFromSQL(item.gtin);
            upc = upc || sqlData.upc;
            upc_barcode = upc_barcode || sqlData.upc_barcode;
          }

          baseData = {
            site,
            upc,
            upc_barcode,
            name: item.itemName || "",
            categoryNumber: category.number,
            grade: "C",
            foh: 0,
            boh: 0,
            gtin: otherSite.gtin,
            updatedAt: new Date("2025-09-18T00:00:00Z"),
          };
        } else {
          const { upc, upc_barcode } = await fetchFromSQL(item.gtin);

          baseData = {
            site,
            upc,
            upc_barcode,
            name: item.itemName || "",
            categoryNumber: category.number,
            grade: "C",
            foh: 0,
            boh: 0,
            gtin: item.gtin,
            updatedAt: new Date("2025-09-18T00:00:00Z"),
          };
        }

        baseData.flagged = !!isActuallyChanged;
        if (isActuallyChanged) {
          baseData.flaggedAt = new Date();
        }

        cycleCount = await CycleCount.findOneAndUpdate(
          { site, gtin: item.gtin },
          { $setOnInsert: baseData },
          { new: true, upsert: true, timestamps: false }
        );
      }
    }
    */
    // ==========================================================================

    res.json(orderRec);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update one
router.put('/:id', async (req, res) => {
  try {
    const current = await OrderRec.findById(req.params.id).lean();
    if (!current) return res.status(404).json({ message: 'Not found' });
    if (req.body.orderPlaced || req.body.delivered) {
      ensureVendorAssigned(current, req.body);
    }
    const update = {};
    if ('categories' in req.body) update.categories = req.body.categories;
    if ('orderPlaced' in req.body) update.orderPlaced = req.body.orderPlaced;
    if ('delivered' in req.body) update.delivered = req.body.delivered;

    const orderRec = await OrderRec.findByIdAndUpdate(
      req.params.id,
      update,
      { new: true }
    );
    if (!orderRec) return res.status(404).json({ message: 'Not found' });
    await logChange(req, {
      action: 'update', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.detail'),
      message: `Order Rec ${orderRec.filename || orderRec.integerId || orderRec._id} updated for ${orderRec.site}`,
      before: current, after: orderRec.toObject(),
    });
    res.json(orderRec);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
});
// router.put('/:id', async (req, res) => {
//   try {
//     const { categories } = req.body;
//     const orderRec = await OrderRec.findByIdAndUpdate(
//       req.params.id,
//       { categories },
//       { new: true }
//     );
//     if (!orderRec) return res.status(404).json({ message: 'Not found' });
//     res.json(orderRec);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

// Create one
// router.post('/', async (req, res) => {
//   try {
//     let { categories, site, vendor, email, includeStationSupplies } = req.body;

//     console.log('includeStationSupplies:', includeStationSupplies);
//     console.log('Looking for vendor:', { _id: vendor, location: site });

//     if (!categories || !Array.isArray(categories) || categories.length === 0) {
//       return res.status(400).json({ message: 'Categories are required.' });
//     }
//     if (!site) {
//       return res.status(400).json({ message: 'Site is required.' });
//     }
//     if (!vendor) {
//       return res.status(400).json({ message: 'Vendor is required.' });
//     }

//     // If includeStationSupplies is true, fetch vendor and append station supplies
//     if (includeStationSupplies) {
//       const vendorDoc = await Vendor.findOne({ _id: vendor, location: site });
//       if (vendorDoc && vendorDoc.station_supplies && vendorDoc.station_supplies.length > 0) {
//         categories.push({
//           number: "5001",
//           // name: 'Station Supplies',
//           items: vendorDoc.station_supplies.map(supply => ({
//             gtin: supply.upc,
//             vin: supply.vin,
//             itemName: supply.name,
//             size: supply.size,
//             onHandQty: 0,
//             forecast: 0,
//             minStock: 0,
//             itemsToOrder: 0,
//             unitInCase: 0,
//             casesToOrder: 0,
//             onHandQtyOld: 0,
//             casesToOrderOld: 0,
//           })),
//         });
//       }

//       console.log('Found vendorDoc:', vendorDoc);
//     }


//     // Set onHandQtyOld and casesToOrderOld for each item
//     const categoriesWithOld = categories.map(category => ({
//       ...category,
//       items: category.items.map(item => ({
//         ...item,
//         onHandQtyOld: item.onHandQty,
//         casesToOrderOld: item.casesToOrder,
//       })),
//     }));

//     const orderRec = new OrderRec({
//       categories: categoriesWithOld, site, vendor, email,
//       currentStatus: "Created", statusHistory: [{ status: "Created", timestamp: new Date() }],
//       comments: []
//     });
//     await orderRec.save();
//     const io = req.app.get("io");
//     if (io) {
//       // console.log("Emitting orderCreated for", orderRec._id);
//       io.emit("orderCreated", orderRec);
//     }

//     // Notify all SSE clients about the update
//     // broadcastSSE(req.app, "orderUpdated", orderRec);

//     res.status(201).json(orderRec);
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });
router.post('/', createOrderRec);

async function createOrderRec(req, res) {
  try {
    let { categories, site, vendor, email, includeStationSupplies, scanCategory } = req.body;

    console.log('includeStationSupplies:', includeStationSupplies);
    console.log('Looking for vendor:', { _id: vendor, location: site });

    if (!categories || !Array.isArray(categories) || categories.length === 0) {
      return res.status(400).json({ message: "Categories are required." });
    }
    if (!site) {
      return res.status(400).json({ message: "Site is required." });
    }
    if (!vendor && req.orderRecSource !== 'scanner') {
      return res.status(400).json({ message: "Vendor is required." });
    }

    // -------------------------------
    // 1. Add Station Supplies if enabled
    // -------------------------------
    if (includeStationSupplies) {
      const vendorDoc = await Vendor.findOne({ _id: vendor, location: site });

      if (vendorDoc?.station_supplies?.length > 0) {
        categories.push({
          number: "5001",
          // name: "Station Supplies", // temporary for validation
          items: vendorDoc.station_supplies.map(supply => ({
            gtin: supply.upc,
            vin: supply.vin,
            itemName: supply.name,
            size: supply.size,
            onHandQty: 0,
            forecast: 0,
            minStock: 0,
            itemsToOrder: 0,
            unitInCase: 0,
            casesToOrder: 0,
            onHandQtyOld: 0,
            casesToOrderOld: 0,
          }))
        });
      }

      console.log("Found vendorDoc:", vendorDoc);
    }

    // -------------------------------------------------------------------
    // 1b. Snapshot which categories are station supplies, BEFORE step 2.
    //
    // Station supplies are exempt from the planogram check, but step 2 can
    // change cat.number out from under us: the injected 5001 block has no
    // `name` (see above), so if no ProductCategory has Number 5001, step 2
    // falls through to findOne({ Name: undefined }) — which Mongoose reduces
    // to findOne({}) and matches an arbitrary category. Capturing the indexes
    // now keeps the exemption correct either way. Indexes stay aligned since
    // step 2 mutates in place and step 3 is a .map().
    // -------------------------------------------------------------------
    const stationSupplyIdx = new Set();
    categories.forEach((cat, i) => {
      if (String(cat?.number ?? '') === '5001') stationSupplyIdx.add(i);
    });

    // ------------------------------------------
    // 2. VALIDATE CATEGORY NUMBER & NAME
    // ------------------------------------------
    for (let cat of categories) {
      const incomingNumber = cat.number;
      const incomingName = cat.name;

      // Try number first
      let existingByNumber = await ProductCategory.findOne({ Number: incomingNumber });

      if (existingByNumber) {
        // Number valid → enforce canonical name
        cat.number = existingByNumber.Number;
        cat.name = existingByNumber.Name;
        continue;
      }

      // Try name next
      let existingByName = await ProductCategory.findOne({ Name: incomingName });

      if (existingByName) {
        cat.number = existingByName.Number;
        cat.name = existingByName.Name;
        continue;
      }

      // Neither number nor name exists → create new ProductCategory
      const created = new ProductCategory({
        Number: incomingNumber,
        Name: incomingName
      });

      await created.save();

      console.log(`Created new ProductCategory: ${incomingNumber} - ${incomingName}`);
    }

    // ------------------------------------------
    // 3. REMOVE CATEGORY NAME (only store number)
    // ------------------------------------------
    categories = categories.map(cat => {
      const { name, ...rest } = cat;
      return rest;
    });

    // ------------------------------------------
    // 4. Add old quantities + planogram flags to items
    // ------------------------------------------
    // One query for the whole order rec; membership is then an O(1) Set hit.
    // A null set means the site has no planogram on file, in which case nothing
    // is flagged at all.
    let planogramGtins = null;
    try {
      planogramGtins = await loadPlanogramGtinSet(site);
    } catch (e) {
      // Fail open — a planogram lookup must never block order rec creation.
      console.error('[planogram] lookup failed for site', site, e);
      planogramGtins = null;
    }

    const categoriesWithOld = categories.map((category, catIdx) => {
      // String() is required: at this point category.number is the raw JS
      // Number copied off ProductCategory.Number (a Number path), not the
      // string "5001" — Mongoose has not cast it to the schema type yet.
      const isStationSupply =
        stationSupplyIdx.has(catIdx) || String(category.number ?? '') === '5001';

      return {
        ...category,
        items: category.items.map(item => ({
          ...item,
          onHandQtyOld: item.onHandQty,
          casesToOrderOld: item.casesToOrder,
          offPlanogram: isOffPlanogram(item, planogramGtins, isStationSupply),
        })),
      };
    });

    // ------------------------------------------
    // 5. CREATE ORDERREC DOCUMENT
    // ------------------------------------------
    const orderRec = new OrderRec({
      categories: categoriesWithOld,
      site,
      vendor,
      email,
      currentStatus: "Created",
      statusHistory: [{ status: "Created", timestamp: new Date() }],
      comments: [],
      source: req.orderRecSource === 'scanner' ? 'scanner' : 'upload',
      // Only the validated scanner route may set this; the public create route cannot.
      scanCategory: req.orderRecSource === 'scanner' ? scanCategory || '' : '',
      planogramCheckedAt: planogramGtins ? new Date() : null
    });

    await orderRec.save();

    await logChange(req, {
      action: 'create', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 201,
      source: requestSource(req, req.orderRecSource === 'scanner' ? 'order-rec.scanner' : 'order-rec.create'),
      message: `${req.orderRecSource === 'scanner' ? 'Store-created' : 'Uploaded'} Order Rec created for ${site}`,
      before: undefined, after: orderRec.toObject(),
    });

    // Emit WebSocket event
    const io = req.app.get("io");
    if (io) io.emit("orderCreated", orderRec);

    // planogramApplied tells the caller whether the check actually ran. Without
    // it, a site-name mismatch looks exactly like a clean order rec.
    res.status(201).json({
      ...orderRec.toObject(),
      planogramApplied: !!planogramGtins
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
}


// PATCH /api/order-rec/:id
router.patch('/:id', async (req, res) => {
  try {
    const { extraItemsNote } = req.body;
    const before = await OrderRec.findById(req.params.id).lean();
    if (!before) return res.status(404).json({ error: 'Order rec not found' });
    const orderRec = await OrderRec.findByIdAndUpdate(
      req.params.id,
      { extraItemsNote },
      { new: true }
    );
    if (!orderRec) return res.status(404).json({ error: 'Order rec not found' });
    await logChange(req, {
      action: 'update', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.detail'),
      message: `Extra-items note updated for Order Rec ${orderRec.filename || orderRec.integerId || orderRec._id}`,
      before, after: orderRec.toObject(),
    });
    res.json(orderRec);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update extra items note' });
  }
});

// Delete an order rec by ID
router.delete('/:id', async (req, res) => {
  try {
    const deleted = await OrderRec.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Order rec not found.' });
    }
    await logChange(req, {
      action: 'delete', resourceType: 'order-rec', resourceId: deleted._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.detail'),
      message: `Order Rec ${deleted.filename || deleted.integerId || deleted._id} deleted for ${deleted.site}`,
      before: deleted.toObject(), after: undefined,
    });
    const io = req.app.get("io");
    if (io) {
      // console.log("Emitting orderDeleted for", deleted._id);
      io.emit("orderDeleted", deleted);
    }
    res.json({ success: true, message: 'Order rec deleted.' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete order rec.' });
  }
});

// Update order status
// const STATUS_HIERARCHY = ["Created", "Completed", "Placed", "Delivered", "Invoice Received"];
const STATUS_HIERARCHY = ["Created", "Completed", "Not Placed", "Placed", "Delivered", "Invoice Received"];

router.put('/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    const invoiceId = typeof req.body.invoiceId === 'string' ? req.body.invoiceId.trim() : '';
    const invoiceDate = typeof req.body.invoiceDate === 'string' ? req.body.invoiceDate.trim() : '';
    const orderRec = await OrderRec.findById(req.params.id);
    if (!orderRec) return res.status(404).json({ message: 'Not found' });
    const before = orderRec.toObject();

    ensureVendorAssigned(orderRec, { status });

    if (status === "Invoice Received" && (!invoiceId || !invoiceDate)) {
      return res.status(400).json({ message: 'Invoice ID and invoice date are required.' });
    }

    const currentStatus = orderRec.currentStatus || "Created";
    const currentIndex = STATUS_HIERARCHY.indexOf(currentStatus);
    const newIndex = STATUS_HIERARCHY.indexOf(status);

    // Update current status
    orderRec.currentStatus = status;

    // Ensure "Created" exists with proper timestamp
    let createdEntry = orderRec.statusHistory.find(e => e.status === "Created");
    if (!createdEntry) {
      orderRec.statusHistory.unshift({ status: "Created", timestamp: orderRec.createdAt });
    } else if (!createdEntry.timestamp) {
      createdEntry.timestamp = orderRec.createdAt;
    }

    // Find or create entry for the new status
    let statusEntry = orderRec.statusHistory.find(e => e.status === status);
    if (!statusEntry) {
      // Add new status with current timestamp
      orderRec.statusHistory.push({ status, timestamp: new Date() });
    } else if (newIndex > currentIndex) {
      // Moving forward in hierarchy → update timestamp
      statusEntry.timestamp = new Date();
    }

    // If status is "Placed", update vendor lastPlacedOrder
    if (status === "Placed" && orderRec.vendor) {
      await Vendor.findOneAndUpdate(
        { _id: orderRec.vendor, location: orderRec.site },
        { lastPlacedOrder: new Date() }
      );
    }

    if (status === "Invoice Received") {
      orderRec.invoiceId = invoiceId;
      orderRec.invoiceDate = invoiceDate;
    }

    await orderRec.save();
    await logChange(req, {
      action: 'update', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.workflow'),
      message: `Order Rec ${orderRec.filename || orderRec.integerId || orderRec._id} moved from ${currentStatus} to ${status}`,
      before, after: orderRec.toObject(),
    });

    // ✅ Recalculate lead time ONLY when transitioning to Delivered
    if (
      status === "Delivered" &&
      orderRec.vendor &&
      orderRec.site
    ) {
      await calcSingleVendorLeadTime(orderRec.vendor, orderRec.site);
    }

    const io = req.app.get("io");
    if (io) {
      io.emit("orderUpdated", orderRec);
    }

    res.json(orderRec);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ message: err.message });
  }
});



// Adding comments
router.post('/:id/comments', async (req, res) => {
  try {
    const { text, photos } = req.body;
    if (!text?.trim() && (!Array.isArray(photos) || photos.length === 0)) {
      return res.status(400).json({ message: 'Please provide a message or attach a photo.' });
    }

    const orderRec = await OrderRec.findById(req.params.id);
    if (!orderRec) return res.status(404).json({ message: 'Not found' });
    const before = orderRec.toObject();

    const author = req.user
      ? (`${req.user.firstName || ''} ${req.user.lastName || ''}`).trim() || req.user.email
      : 'Unknown';

    orderRec.comments.push({
      text: text.trim(),
      author,
      senderRole: req.user?.role?.role_name ?? null,
      timestamp: new Date(),
      photos: Array.isArray(photos) ? photos : []
    });
    await orderRec.save();

    await logChange(req, {
      action: 'update', resourceType: 'order-rec', resourceId: orderRec._id,
      resourceStore: 'mongodb', success: true, statusCode: 200,
      source: requestSource(req, 'order-rec.detail'),
      message: `Comment added to Order Rec ${orderRec.filename || orderRec.integerId || orderRec._id}`,
      before, after: orderRec.toObject(),
    });

    res.json(orderRec);

    // Fire notifications after response (non-blocking)
    try {
      const senderRoleName = req.user?.role?.role_name;
      const io = req.app.get('io');
      if (!senderRoleName || !io) return;

      let recipientEmails = [];

      if (['Station Cashier', 'Station Manager'].includes(senderRoleName)) {
        // Notify only the Inventory Team member who uploaded this specific order rec
        if (orderRec.email) recipientEmails = [orderRec.email];
      } else if (senderRoleName === 'Inventory Team') {
        // Notify Station Cashier/Manager users at this order rec's site
        const storeRoles = await Role.find({ role_name: { $in: ['Station Cashier', 'Station Manager'] } });
        if (storeRoles.length) {
          const storeUsers = await User.find({
            role: { $in: storeRoles.map(r => r._id) },
            stationName: orderRec.site,
            is_active: true
          }).select('email');
          recipientEmails = storeUsers.map(u => u.email).filter(Boolean);
        }
      }

      if (!recipientEmails.length) return;

      await pushNotification({
        io,
        senderId: req.user._id,
        recipientEmails,
        slug: 'order-rec-comment',
        fieldValues: {
          senderName: author,
          site: orderRec.site,
          message: text.trim().substring(0, 200),
          orderRecId: orderRec._id.toString()
        },
        subject: `New message on order rec for ${orderRec.site}`,
        type: 'system'
      });
    } catch (notifErr) {
      console.error('Order rec comment notification failed:', notifErr);
    }
  } catch (err) {
    console.error("Error adding comment:", err);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
