const cron = require('../runtime/scheduler').forModule('arCustomerSyncCron');
const { cronLog } = require('../runtime/cronRunContext');
const { getArCustomersFromSQL } = require("../services/sqlService");
const { syncArCustomers } = require("../utils/arCustomerSync");
// Scraper retained for fallback reference; SQL Server is now the source of truth.
// const { downloadCsoCustomerExport } = require("../utils/csoArCustomerScrapper");
// const { parseCsoCustomers } = require("../utils/arCustomerSync");

const TIMEZONE = "America/Toronto";
const MIN_RETAINED_RATIO = 0.5;

async function runArCustomerSync() {
  console.log("🤖 [AR Customer Sync] Loading AR customer master from SQL Server...");
  cronLog.info('Loading customer master from SQL Server');
  const customers = await getArCustomersFromSQL();

  if (customers.length === 0) {
    cronLog.error('Customer sync rejected an empty source result');
    throw new Error("SQL AR customer table contained no valid customer rows");
  }

  const ArCustomer = require("../models/ArCustomer");
  const existingCount = await ArCustomer.countDocuments();
  cronLog.info('Compared source and Hub customer counts', { sourceCount: customers.length, existingCount });
  if (existingCount > 0 && customers.length < existingCount * MIN_RETAINED_RATIO) {
    cronLog.error('Customer sync stopped at the pruning limit');
    throw new Error(
      `SQL AR customer table has ${customers.length} customers vs ${existingCount} in Hub; refusing to prune`,
    );
  }

  const result = await syncArCustomers(customers);
  cronLog.info('Customer sync completed', result);
  console.log(
    `🎉 [AR Customer Sync] ${result.created} created, ${result.updated} updated, ${result.deleted} deleted.`,
  );
  return result;
}

// Daily at 6:00 AM Eastern — syncs directly from the SQL Server source of truth.
cron.schedule("0 6 * * *", async () => {
  try {
    await runArCustomerSync();
  } catch (err) {
    console.error("❌ AR customer sync failed:", err);
    cronLog.fail('ar_customer_sync_failed');
  }
}, { timezone: TIMEZONE });

module.exports = { runArCustomerSync };
