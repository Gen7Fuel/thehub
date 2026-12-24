const { Transform } = require('json2csv');
const { BlobServiceClient } = require("@azure/storage-blob");
const { Transform: StreamTransform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const cron = require('../runtime/scheduler').forModule('mongoCsvExportCron');
const { cronLog } = require('../runtime/cronRunContext');
const mongoose = require('mongoose');
const AuditTemplate = require("../manual/legacy-audit-models/auditTemplate");
const AuditInstance = require("../manual/legacy-audit-models/auditInstance");
const AuditItem = require("../manual/legacy-audit-models/auditItem");
const { CashSummary, CashSummaryReport } = require('../models/CashSummaryNew')
const Safesheet = require('../models/Safesheet')
const Lottery = require('../models/Lottery')
const Location = require('../models/Location')
const Payable = require('../models/Payables');
const CycleCount = require('../models/CycleCount');
const OrderRec = require('../models/OrderRec');
const Vendor = require('../models/Vendor');
const Transaction = require("../models/Transactions");
const SelectTemplate = require("../manual/legacy-audit-models/selectTemplate");
// const WriteOff = require("../models/writeOff");


const generalizedFlattener = (doc) => {
  const flattened = {};

  const worker = (obj, prefix = '') => {
    // Handle null/undefined immediately
    if (obj === null || obj === undefined) return;

    Object.keys(obj).forEach(key => {
      // 1. Skip internal Mongoose versioning
      if (key === '__v') return;

      const value = obj[key];
      const propName = prefix ? `${prefix}_${key}` : key;

      // 2. Handle Special MongoDB Types (The "Fix")
      if (value instanceof mongoose.Types.ObjectId || (value && value._bsontype === 'ObjectID')) {
        flattened[propName] = value.toString();
      }
      else if (value instanceof Date) {
        flattened[propName] = value.toISOString();
      }
      // 3. Handle Nested Objects (Recursion)
      // We check if it's a "plain" object and not a special type
      else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        worker(value, propName);
      }
      // 4. Handle Arrays
      else if (Array.isArray(value)) {
        // Check if array contains objects; if so, stringify it
        if (value.length > 0 && typeof value[0] === 'object') {
          flattened[propName] = JSON.stringify(value);
        } else {
          flattened[propName] = value.join('|');
        }
      }
      // 5. Primitives (String, Number, Boolean)
      else {
        flattened[propName] = value;
      }
    });
  };

  worker(doc);
  return flattened;
};

async function exportToAzureCSV(model, collectionName) {
  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
  const containerName = process.env.AZURE_CONTAINER;

  const blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
  const containerClient = blobServiceClient.getContainerClient(containerName);

  // 1. Create a cursor
  const cursor = model.find().lean().cursor();
  let rows = 0;
  let bytes = 0;

  // 2. CSV Transform
  const schemaFields = Object.keys(model.schema.paths).filter(path => path !== '__v');

  const json2csv = new Transform({
    fields: schemaFields, // This forces these headers to appear in the CSV
    defaultValue: '',   // Handles missing values gracefully
    transforms: [(item) => {
      rows++;
      return generalizedFlattener(item);
    }]
  }, { objectMode: true });

  // 3. STATIC FILE NAME (No timestamp)
  // This will overwrite the existing file in Azure every time it runs.
  const blobName = `hub_csv_exports/${collectionName}/${collectionName}_master.csv`;
  const blockBlobClient = containerClient.getBlockBlobClient(blobName);

  const uploadStream = new StreamTransform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  const uploadController = new AbortController();

  // uploadStream will replace the blob if it already exists
  const uploadPromise = blockBlobClient.uploadStream(uploadStream,
    4 * 1024 * 1024, // 4MB buffer size
    20,              // concurrency
    { blobHTTPHeaders: { blobContentType: "text/csv" }, abortSignal: uploadController.signal }
  );

  console.log(`➤ Overwriting ${blobName} with fresh data...`);
  const streamPromise = pipeline(cursor, json2csv, uploadStream);
  try {
    await Promise.all([streamPromise, uploadPromise]);
  } catch (error) {
    uploadController.abort();
    uploadStream.destroy();
    await Promise.allSettled([streamPromise, uploadPromise]);
    throw error;
  }

  return { blobName, rows, bytes };
}

// 1. Define exactly which collections to export
const exportConfig = [
  { modelName: 'Location', collectionName: 'locations' },
  { modelName: 'AuditTemplate', collectionName: 'audit_template' },
  { modelName: 'AuditInstance', collectionName: 'audit_instance' },
  { modelName: 'AuditItem', collectionName: 'audit_item' },
  { modelName: 'CashSummary', collectionName: 'cash_summary' },
  { modelName: 'CashSummaryReport', collectionName: 'cash_summary_report' },
  // { modelName: 'CycleCount', collectionName: 'cycle_count' },
  { modelName: 'Lottery', collectionName: 'lottery' },
  { modelName: 'OrderReconciliation', collectionName: 'order_reconciliation' },
  { modelName: 'Payable', collectionName: 'payable' },
  { modelName: 'Transaction', collectionName: 'transaction' },
  { modelName: 'Safesheet', collectionName: 'safesheet' },
  { modelName: 'SelectTemplate', collectionName: 'select_template' },
  { modelName: 'Vendor', collectionName: 'vendor' },
  // { modelName: 'WriteOff', collectionName: 'write_off' }
];

async function runMongoCsvExport() {
  let uploaded = 0;
  let collection;
  cronLog.info('Starting MongoDB CSV exports', { collections: exportConfig.length });

  try {
    console.log(`🚀 Starting targeted export for ${exportConfig.length} collections...`);

    for (const config of exportConfig) {
      collection = config.collectionName;
      // Get the model from Mongoose's registry
      const Model = mongoose.model(config.modelName);

      if (!Model) {
        console.error(`⚠️ Model ${config.modelName} not found. Skipping...`);
        continue;
      }
      console.log(`➤ Processing: ${Model.modelName} -> ${config.collectionName}.csv`);

      // Call the export function with our custom filename
      const { blobName, rows, bytes } = await exportToAzureCSV(Model, collection);
      uploaded++;
      cronLog.info('Uploaded MongoDB CSV export to Azure', { collection, rows, bytes });

      console.log(`✔ Successfully uploaded ${config.collectionName} to ${blobName}`);
    }
  } catch (err) {
    console.error('❌ Export Failed:', err);
    cronLog.error('MongoDB CSV export stopped before all collections were uploaded', { collection, uploaded });
    if (uploaded > 0) cronLog.partial('some_mongo_csv_exports_failed');
    else cronLog.fail('mongo_csv_export_failed');
  } finally {
    cronLog.info('MongoDB CSV export totals', { uploaded, planned: exportConfig.length });
    console.log('Export Completed.');
  }
}

/**
 * CRON SCHEDULER
 * Runs daily at 06:00 America/Toronto
 * 0  - Minute (0)
 * 6 - Hour (6 AM)
 * * - Day of Month (Every)
 * * - Month (Every)
 * * - Day of Week (Every)
 */
cron.schedule("0 6 * * *", async () => {
  console.log(`[${new Date().toISOString()}] ⏰ Starting Scheduled Daily Export...`);
  try {
    await runMongoCsvExport();
  } catch (err) {
    console.error(`[${new Date().toISOString()}] ❌ Scheduled Export Failed:`, err);
    cronLog.fail('mongo_csv_export_failed');
  }
}, {
  scheduled: true,
  timezone: "America/Toronto" // Handles Daylight Savings (EST/EDT) automatically
});

module.exports = { runMongoCsvExport };
