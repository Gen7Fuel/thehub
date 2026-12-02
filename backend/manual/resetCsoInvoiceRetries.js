require("dotenv").config();
const mongoose = require("mongoose");
const connectDB = require("../config/db");
const CsoInvoice = require("../models/CsoInvoice");
require("../models/Location");

const invoiceFilter = {
  invoiceDate: { $in: ["2026-12-01", "2026-12-02"] },
  status: "failed_cso_upload",
};
const attemptLimit = 3;
const logsToKeep = attemptLimit - 1;

async function run() {
  const dryRun = !process.argv.includes("--apply");
  await connectDB();

  const invoices = await CsoInvoice.find(invoiceFilter)
    .select("site siteCsoCode invoiceDate docNumber vendorName logs updatedAt")
    .populate("site", "stationName")
    .sort({ invoiceDate: 1, _id: 1 })
    .lean();
  const reset = [];
  const retryable = [];
  const skipped = [];

  for (const invoice of invoices) {
    const details = {
      invoiceId: invoice._id,
      invoiceDate: invoice.invoiceDate,
      store: invoice.site?.stationName || `CSO station ${invoice.siteCsoCode}`,
      docNumber: invoice.docNumber,
      vendor: invoice.vendorName,
    };
    const logs = invoice.logs ?? [];
    if (logs.length < attemptLimit) {
      retryable.push({ ...details, attempts: logs.length });
      continue;
    }

    const removedLogs = logs.slice(logsToKeep).map((log) => ({
      logId: log._id,
      attemptNumber: log.attemptNumber,
      timestamp: log.timestamp,
      executionStep: log.executionStep,
      message: log.message,
    }));
    if (!dryRun) {
      // Match the snapshot so a concurrent retry or invoice edit is left alone.
      const result = await CsoInvoice.updateOne(
        {
          ...invoiceFilter,
          _id: invoice._id,
          updatedAt: invoice.updatedAt,
          logs: { $size: logs.length },
          [`logs.${logs.length - 1}._id`]: logs.at(-1)._id,
        },
        { $push: { logs: { $each: [], $slice: logsToKeep } } },
      );
      if (result.modifiedCount !== 1) {
        skipped.push({ ...details, reason: "Invoice changed during the run" });
        continue;
      }
    }

    const entry = { ...details, attemptsBefore: logs.length, removedLogs };
    reset.push(entry);
    // Print each removal immediately so it is recorded even if a later write fails.
    console.log(dryRun ? "Would reset" : "Reset", JSON.stringify(entry));
  }

  console.log(`Already eligible for retry (${retryable.length})`);
  for (const entry of retryable) console.log(JSON.stringify(entry));

  console.log(`Skipped after a concurrent change (${skipped.length})`);
  for (const entry of skipped) console.log(JSON.stringify(entry));

  console.log(`${dryRun ? "Would reset" : "Reset"} ${reset.length} invoice(s).`);
}

run()
  .catch((error) => {
    console.error("Invoice retry reset failed", error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
