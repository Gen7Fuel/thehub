const { getPg } = require("../config/pg");
const Location = require("../models/Location");
const ProductCategory = require("../models/ProductCategory");
const { getSanitizationBackupData } = require("../services/sqlService");
const { format } = require("date-fns");
const cron = require('../runtime/scheduler').forModule('itemBkSanitizationCron');
const { cronLog } = require('../runtime/cronRunContext');

const toNullableNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// ----------------------------------------------------
// 🛠️ NUMERIC & GENERAL VALUE EQUALITY HELPERS
// ----------------------------------------------------
const isSameNum = (val1, val2) => {
  const n1 = toNullableNumber(val1);
  const n2 = toNullableNumber(val2);
  return n1 === n2;
};

const isSame = (val1, val2) => {
  const normalize = (v) => {
    if (v === null || v === undefined || v === "") return null;
    if (v instanceof Date) return format(v, "yyyy-MM-dd");
    return String(v).trim();
  };
  return normalize(val1) === normalize(val2);
};

/**
 * Syncs newly inserted and soft-deleted/archived items with future scheduled cycle count instances.
 * 
 * @param {import('knex').Knex.Transaction} trx 
 * @param {Array<Object>} newlyInsertedItems Array of inserted item_bk objects containing id, site, and filter attributes.
 * @param {Array<number>} removedItemIds Array of item_bk IDs that were soft-deleted/archived.
 * @param {string} todayDateStr YYYY-MM-DD date string.
 */
async function syncScheduledInstances(trx, newlyInsertedItems, removedItemIds, todayDateStr) {
  // ----------------------------------------------------------------------
  // STEP 1: REMOVE ARCHIVED/DELETED ITEMS FROM FUTURE UNCOMPLETED COUNTS
  // ----------------------------------------------------------------------
  if (removedItemIds && removedItemIds.length > 0) {
    const removedCount = await trx("cycle_count_items")
      .whereIn("product_id", removedItemIds)
      .whereIn("instance_id", function () {
        this.select("id")
          .from("cycle_count_instance")
          .where("date", ">", todayDateStr);
      })
      .andWhere("count_completed", false)
      .del();

    if (removedCount > 0) {
      console.log(`[FUTURE COUNT PURGE] Removed ${removedCount} scheduled item entries from upcoming cycles.`);
      cronLog.info('Removed item entries from upcoming cycle counts', { removed: removedCount });
    }
  }

  // ----------------------------------------------------------------------
  // STEP 2: EVALUATE NEWLY ADDED ITEMS AGAINST FUTURE SCHEDULED INSTANCES
  // ----------------------------------------------------------------------
  if (!newlyInsertedItems || newlyInsertedItems.length === 0) {
    return;
  }

  // Get distinct sites where new items were added
  const addedSites = [...new Set(newlyInsertedItems.map((item) => item.site))];

  // Fetch future scheduled instances for these sites that have an active group assigned
  const futureInstances = await trx("cycle_count_instance as cci")
    .join("cycle_count_groups as ccg", "cci.group_id", "ccg.id")
    .where("cci.is_scheduled", true)
    .where("cci.date", ">", todayDateStr)
    .whereIn("cci.site_mongo_id", addedSites)
    .whereNotNull("cci.group_id")
    .where("ccg.is_active", true)
    .select(
      "cci.id as instance_id",
      "cci.site_mongo_id",
      "cci.group_id",
      "ccg.filter_column"
    );

  if (futureInstances.length === 0) {
    console.log("[SCHEDULE SYNC] No future scheduled instances found for updated sites.");
    cronLog.info('No upcoming cycle counts matched the new items');
    return;
  }

  // Fetch filter values for all target group IDs
  const groupIds = [...new Set(futureInstances.map((inst) => inst.group_id))];
  const groupValuesRows = await trx("cycle_count_group_values")
    .whereIn("group_id", groupIds)
    .select("group_id", "value");

  // Map group_id -> Set of allowed values (normalized to string)
  const groupValuesMap = new Map();
  for (const row of groupValuesRows) {
    if (!groupValuesMap.has(row.group_id)) {
      groupValuesMap.set(row.group_id, new Set());
    }
    groupValuesMap.get(row.group_id).add(String(row.value).trim());
  }

  const itemsToScheduleInsert = [];

  // Match inserted items with future instances according to group rules
  for (const instance of futureInstances) {
    const allowedValues = groupValuesMap.get(instance.group_id);
    if (!allowedValues || allowedValues.size === 0) continue;

    const filterCol = instance.filter_column;

    // Filter items matching site and group filter criteria
    const matchingItems = newlyInsertedItems.filter((item) => {
      if (item.site !== instance.site_mongo_id) return false;
      const itemVal = item[filterCol];
      if (itemVal === null || itemVal === undefined) return false;
      return allowedValues.has(String(itemVal).trim());
    });

    for (const item of matchingItems) {
      itemsToScheduleInsert.push({
        instance_id: instance.instance_id,
        product_id: item.id,
        foh: null,
        boh: null,
        count_completed: false,
        priority: false,
      });
    }
  }

  if (itemsToScheduleInsert.length > 0) {
    if (typeof trx.raw === "function") {
      await trx.raw(`
        SELECT setval(
          pg_get_serial_sequence('cycle_count_items', 'id'),
          COALESCE((SELECT MAX(id) FROM cycle_count_items), 0) + 1,
          false
        )
      `);
    }

    // Insert in chunks with conflict resolution to prevent duplicate key errors
    const chunkSize = 1000;
    for (let i = 0; i < itemsToScheduleInsert.length; i += chunkSize) {
      const chunk = itemsToScheduleInsert.slice(i, i + chunkSize);
      await trx("cycle_count_items")
        .insert(chunk)
        .onConflict(["instance_id", "product_id"])
        .ignore();
    }
    console.log(`[SCHEDULE SYNC] Successfully attached ${itemsToScheduleInsert.length} newly qualified item mappings to future scheduled instances.`);
    cronLog.info('Applied item mappings to upcoming cycle counts', {
      candidates: itemsToScheduleInsert.length,
      instances: futureInstances.length,
    });
  }
}

async function runSanitizeItemBk() {
  const prefix = '[Item Book reconciliation]';
  const startedAt = Date.now();
  let stage;
  let details;
  const setStage = (nextStage, nextDetails = {}, logStart = true) => {
    stage = nextStage;
    details = nextDetails;
    if (logStart) {
      console.log(prefix, stage, { ...details, elapsedMs: Date.now() - startedAt });
    }
  };

  try {
    await reconcileItemBook(setStage);
  } catch (error) {
    console.error(prefix, 'Failed', {
      stage,
      ...details,
      elapsedMs: Date.now() - startedAt,
      errorName: error?.name,
      errorCode: error?.code,
      table: error?.table,
      column: error?.column,
      constraint: error?.constraint,
      routine: error?.routine,
    });
    throw error;
  }
}

async function reconcileItemBook(setStage) {
  setStage('Read Azure SQL and MongoDB inputs');
  console.log("--- Starting Saturday Morning Item Sanitization Protocol ---");
  cronLog.info('Reading the upstream Item Book and location mappings');
  const db = getPg();
  const todayDateStr = format(new Date(), "yyyy-MM-dd");

  // 1. Fetch Azure SQL, Mongo Locations, and Product Categories concurrently
  const [azureData, mongoLocations, mongoCategories] = await Promise.all([
    getSanitizationBackupData(),
    Location.find({}, "csoCode stationName _id"),
    ProductCategory.find({}),
  ]);

  // ==========================================
  // 🛡️ CRITICAL ETL SAFETY GATE
  // ==========================================
  const ABSOLUTE_MINIMUM_ROWS = 5000;
  const sourceRows = azureData?.length || 0;
  console.log(`Fetched ${sourceRows} records from Azure SQL.`);
  cronLog.info('Read upstream Item Book input', { sourceRows, minimumRows: ABSOLUTE_MINIMUM_ROWS });

  if (!azureData || azureData.length === 0) {
    console.error(`🚨 [CRITICAL ALERT] Azure SQL returned 0 records! This indicates a upstream ETL pipeline failure. Skipping sanitization loop to protect production data.`);
    cronLog.warn('Item Book source contained no records. No changes were applied.');
    cronLog.skip('item_book_source_empty');
    return; // Safe early exit
  }

  if (azureData.length < ABSOLUTE_MINIMUM_ROWS) {
    console.error(`🚨 [CRITICAL ALERT] Azure SQL returned only ${azureData.length} records, which is below the safe threshold of ${ABSOLUTE_MINIMUM_ROWS}. This drop looks anomalous. Aborting execution.`);
    cronLog.warn('Item Book source fell below the minimum row count. No changes were applied.');
    cronLog.skip('item_book_source_below_minimum');
    return; // Safe early exit
  }
  // ==========================================

  // 2. Build Location Mappings
  const locationMap = new Map(mongoLocations.map(loc => [String(loc.csoCode), loc._id.toString()]));

  // 3. Build Mongo Category Map Dictionary 
  const categoryDictionary = new Map(mongoCategories.map(cat => [Number(cat.Number), cat.Name]));

  // 4. Fetch all current Postgres records into memory
  setStage('Read PostgreSQL item_bk', { sourceRows, locations: mongoLocations.length });
  const pgItems = await db("item_bk")
                  .select("id", "site", "upc", "gtin", "upc_barcode", "description", 
                          "retail", "vendor_id", "vendor_name", "category_id", "department_id", 
                          "department", "price_group_id", "price_group", "promo_group_id", "promo_group", 
                          "on_hand_qty", "last_inv_date", "active", "image_url", "pk_in_crt");

  const pgMap = new Map(pgItems.map(item => [`${item.site}_${item.upc}`, item]));

  const rowsToInsert = [];
  const rowsToUpdate = [];
  const sourceItemsByKey = new Map();
  let categoryUpdates = 0;
  let unmatchedSourceRows = 0;
  let duplicateSourceRows = 0;
  let updatesWithoutId = 0;
  const stationCounts = new Map([...locationMap.keys()].map(stationSk => [
    stationSk, { stationSk, mapped: true, sourceRows: 0, inserts: 0, updates: 0 },
  ]));
  setStage('Deduplicate Azure SQL rows', { sourceRows });

  // A Master_Item join can return several rows for the same station and UPC.
  for (const item of azureData) {
    const upc = item?.UPC != null ? String(item.UPC) : null;
    const stationSk = item?.Station_SK != null ? String(item.Station_SK) : null;
    const mongoSiteId = locationMap.get(stationSk);
    if (!stationCounts.has(stationSk)) {
      stationCounts.set(stationSk, {
        stationSk, mapped: false, sourceRows: 0, inserts: 0, updates: 0,
      });
    }
    const station = stationCounts.get(stationSk);
    station.sourceRows++;
    if (!upc || !stationSk || !mongoSiteId) {
      unmatchedSourceRows++;
      continue;
    }

    const azureKey = `${mongoSiteId}_${upc}`;
    if (sourceItemsByKey.has(azureKey)) {
      duplicateSourceRows++;
      continue;
    }
    sourceItemsByKey.set(azureKey, { item, upc, stationSk, mongoSiteId });
  }

  setStage('Build change plan', {
    sourceRows, uniqueSourceRows: sourceItemsByKey.size, duplicateSourceRows, postgresRows: pgItems.length,
  });
  for (const [azureKey, { item, upc, stationSk, mongoSiteId }] of sourceItemsByKey) {
    const station = stationCounts.get(stationSk);
    const gtin = item?.GTIN != null ? String(item.GTIN) : null;
    const categoryId = toNullableNumber(item?.categoryId);

    let lastInvDate = null;
    if (item?.last_inv_date) {
      try { lastInvDate = format(new Date(item.last_inv_date), "yyyy-MM-dd"); } catch (e) { lastInvDate = null; }
    }

    // --- MONGO PRODUCT CATEGORY CHECKSUM ---
    if (categoryId !== null && item.categoryName) {
      const existingName = categoryDictionary.get(categoryId);
      if (existingName !== item.categoryName) {
        console.log(`[CATEGORY MISMATCH] ID ${categoryId}: Syncing Mongo value to "${item.categoryName}"`);

        setStage('Update MongoDB product category', { stationSk, categoryId }, false);
        await ProductCategory.updateOne(
          { Number: categoryId },
          { $set: { Name: item.categoryName } },
          { upsert: true }
        );

        categoryDictionary.set(categoryId, item.categoryName);
        categoryUpdates++;
        setStage('Build change plan', {}, false);
        cronLog.info('Updated MongoDB product category', { categoryId });
      }
    }

    const match = pgMap.get(azureKey);

    if (!match) {
      // SCENARIO A: Item exists in SQL but is missing in Postgres -> ADD IT
      const newRow = {
        site: mongoSiteId, 
        upc, 
        gtin,
        upc_barcode: item?.upc_barcode != null ? String(item.upc_barcode) : null,
        description: item?.Description ?? null,
        retail: item?.Retail != null ? String(item.Retail) : null,
        vendor_id: item?.vendorId != null ? String(item.vendorId) : null,
        vendor_name: item?.vendorName ?? null,
        category_id: categoryId,
        department_id: item?.departmentId != null ? String(item.departmentId) : null,
        department: item?.Department ?? null,
        price_group_id: item?.priceGroupId != null ? String(item.priceGroupId) : null,
        price_group: item?.priceGroup ?? null,
        promo_group_id: item?.promoGroupId != null ? String(item.promoGroupId) : null,
        promo_group: item?.promoGroup ?? null,
        on_hand_qty: toNullableNumber(item?.onHandQty),
        last_inv_date: lastInvDate,
        last_counted_at: lastInvDate,
        active: true,
        allow_cycle_count: true,
        image_url: item?.image_url ?? null,
        pk_in_crt: toNullableNumber(item?.pk_in_crt),
        sync_date: db.fn.now()
      };

      station.inserts++;
      rowsToInsert.push(newRow);
    } else {
      // SCENARIO B: Item exists in both -> VERIFY AND CORRECT SHIFTS
      
      // Determine resolved pk_in_crt: preserve Postgres value if SQL returns null/undefined
      const incomingPkInCrt = toNullableNumber(item?.pk_in_crt);
      const targetPkInCrt = incomingPkInCrt !== null ? incomingPkInCrt : toNullableNumber(match.pk_in_crt);

      const hasChanged =
        match.active !== true ||
        !isSame(match.gtin, gtin) ||
        !isSame(match.upc_barcode, item?.upc_barcode) ||
        !isSame(match.description, item?.Description) ||
        !isSameNum(match.retail, item?.Retail) || 
        !isSame(match.vendor_id, item?.vendorId) ||
        !isSame(match.vendor_name, item?.vendorName) ||
        !isSameNum(match.category_id, categoryId) ||
        !isSame(match.department_id, item?.departmentId) ||
        !isSame(match.department, item?.Department) ||
        !isSame(match.price_group_id, item?.priceGroupId) ||
        !isSame(match.price_group, item?.priceGroup) ||
        !isSame(match.promo_group_id, item?.promoGroupId) ||
        !isSame(match.promo_group, item?.promoGroup) ||
        !isSameNum(match.on_hand_qty, item?.onHandQty) || 
        !isSame(match.last_inv_date, lastInvDate) ||
        !isSame(match.image_url, item?.image_url) ||
        !isSameNum(match.pk_in_crt, targetPkInCrt);

      if (hasChanged) {
        station.updates++;
        if (match.id == null) updatesWithoutId++;
        rowsToUpdate.push({
          id: match.id,
          gtin,
          upc_barcode: item?.upc_barcode != null ? String(item.upc_barcode) : null,
          description: item?.Description ?? null,
          retail: item?.Retail != null ? String(item.Retail) : null,
          vendor_id: item?.vendorId != null ? String(item.vendorId) : null,
          vendor_name: item?.vendorName ?? null,
          category_id: categoryId,
          department_id: item?.departmentId != null ? String(item.departmentId) : null,
          department: item?.Department ?? null,
          price_group_id: item?.priceGroupId != null ? String(item.priceGroupId) : null,
          price_group: item?.priceGroup ?? null,
          promo_group_id: item?.promoGroupId != null ? String(item.promoGroupId) : null,
          promo_group: item?.promoGroup ?? null,
          on_hand_qty: toNullableNumber(item?.onHandQty),
          last_inv_date: lastInvDate,
          image_url: item?.image_url ?? null,
          pk_in_crt: targetPkInCrt,
          active: true, // Auto-reactivate if it reappeared in system feed
          sync_date: db.fn.now()
        });
      }
    }
  }

  // SCENARIO C: Exists in Postgres but missing from Azure SQL -> SOFT-DELETE & LOG IT
  const idsToRemove = [];
  const logEntriesToInsert = [];

  for (const [key, pgItem] of pgMap.entries()) {
    if (!sourceItemsByKey.has(key) && pgItem.active !== false) {
      idsToRemove.push(pgItem.id);
      logEntriesToInsert.push({
        upc: pgItem.upc,
        upc_barcode: pgItem.upc_barcode,
        description: pgItem.description,
        gtin: pgItem.gtin,
        site: pgItem.site,
        removed_at: todayDateStr
      });
    }
  }

  console.log(`Summary: Inserts: ${rowsToInsert.length} | Updates: ${rowsToUpdate.length} | Deletions & Logs: ${idsToRemove.length}`);
  const plan = { inserts: rowsToInsert.length, updates: rowsToUpdate.length, softDeletes: idsToRemove.length };
  cronLog.info('Item Book changes planned', { ...plan, categoryUpdates, unmatchedSourceRows });

  console.log('[Item Book reconciliation] Station coverage', {
    stations: [...stationCounts.values()],
    unmatchedSourceRows,
    duplicateSourceRows,
    updatesWithoutId,
  });

  const newlyInsertedItemsWithIds = [];

  // Execute all mutations and sync logic inside a transaction wrapper
  setStage('Begin PostgreSQL transaction', plan);
  await db.transaction(async (trx) => {

    // 1. Execute Soft Deletions and Logs
    if (idsToRemove.length > 0) {
      setStage('Soft-delete PostgreSQL items', { rows: idsToRemove.length });
      await trx("item_bk")
        .whereIn("id", idsToRemove)
        .update({ 
          active: false, 
          allow_cycle_count: false, // 👈 Ensures soft-deleted items don't appear in upcoming counts
          on_hand_qty: 0, // 👈 Reset on-hand quantity to zero for soft-deleted items
          sync_date: db.fn.now() 
        });

      const logChunks = chunkArray(logEntriesToInsert, 200);
      for (const [index, batch] of logChunks.entries()) {
        setStage('Insert PostgreSQL deletion logs', {
          batch: index + 1, batches: logChunks.length, rows: batch.length,
        }, index === 0);
        await trx("deleted_items_log").insert(batch);
      }
      console.log(`Successfully soft-deleted ${idsToRemove.length} records and wrote to logs.`);
    }

    // 2. Execute Inserts and capture returned IDs with filter fields
    if (rowsToInsert.length > 0) {
      const insertChunks = chunkArray(rowsToInsert, 200);
      for (const [index, batch] of insertChunks.entries()) {
        setStage('Insert PostgreSQL items', {
          batch: index + 1, batches: insertChunks.length, rows: batch.length,
        }, index === 0);
        const insertedBatch = await trx("item_bk")
          .insert(batch)
          .returning([
            "id",
            "site",
            "category_id",
            "department_id",
            "department",
            "vendor_id",
            "vendor_name",
            "price_group_id",
            "price_group",
            "promo_group_id",
            "promo_group"
          ]);

        newlyInsertedItemsWithIds.push(...insertedBatch);
      }
      console.log(`Successfully inserted ${rowsToInsert.length} new records into item_bk.`);
    }

    // 3. Execute Updates
    if (rowsToUpdate.length > 0) {
      for (const [index, row] of rowsToUpdate.entries()) {
        const { id, ...data } = row;
        setStage('Update PostgreSQL items', {
          row: index + 1, rows: rowsToUpdate.length, itemId: id ?? null,
        }, index % 1000 === 0);
        await trx("item_bk").where({ id }).update(data);
      }
      console.log(`Successfully updated ${rowsToUpdate.length} existing records in item_bk.`);
    }

    // 4. Run Scheduled Instance Synchronization Protocol
    setStage('Sync upcoming cycle counts', {
      insertedItems: newlyInsertedItemsWithIds.length, removedItems: idsToRemove.length,
    });
    await syncScheduledInstances(trx, newlyInsertedItemsWithIds, idsToRemove, todayDateStr);
    setStage('Commit PostgreSQL transaction');
  });

  console.log("Sanitization complete.");
  cronLog.info('Item Book transaction committed', plan);
  if (categoryUpdates === 0 && plan.inserts === 0 && plan.updates === 0 && plan.softDeletes === 0) {
    cronLog.skip('no_item_book_changes');
  }
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Runs every Saturday at exactly 06:00 AM
cron.schedule("0 6 * * 6", async () => {
  console.log(`[${new Date().toISOString()}] Triggering scheduled Saturday morning Item Book Sanitization Protocol...`);
  try {
    await runSanitizeItemBk();
  } catch (error) {
    console.error("Critical Failure running Saturday Item Book Sanitization:", error);
    cronLog.error('Item Book reconciliation did not complete');
    cronLog.fail('item_book_sanitization_failed');
  }
}, {
  scheduled: true,
  timezone: "America/Toronto"
});

module.exports = { runSanitizeItemBk, syncScheduledInstances };
