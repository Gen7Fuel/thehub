const cron = require('../runtime/scheduler').forModule('weeklyArReportCron');
const { cronLog } = require('../runtime/cronRunContext');
const fs = require("fs");
const path = require("path");
const archiver = require("archiver");
const { DateTime } = require("luxon");
const { emailQueue } = require("../queues/emailQueue");
const Transaction = require("../models/Transactions");
const { generateArTransactionPdf } = require("../utils/arTransactionPdf");

const SITES = ["Oliver", "Osoyoos"];
const RECIPIENT = "zbaptiste@oib.ca";
const TIMEZONE = "America/Toronto";

function formatCurrency(n) {
  return `$${Number(n).toFixed(2)}`;
}

function formatDate(date) {
  const dt = date instanceof Date
    ? DateTime.fromJSDate(date, { zone: TIMEZONE })
    : DateTime.fromISO(date, { zone: TIMEZONE });
  return dt.toFormat("LLL dd, yyyy");
}

function createZip(filePaths, outputPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver("zip", { zlib: { level: 9 } });
    output.on("close", () => resolve(outputPath));
    archive.on("error", reject);
    archive.pipe(output);
    for (const fp of filePaths) {
      archive.file(fp, { name: path.basename(fp) });
    }
    archive.finalize();
  });
}

function buildSiteTable(site, transactions) {
  if (!transactions.length) {
    return `<h2 style="font-family:Arial,sans-serif;color:#333;">${site}</h2>
<p style="font-family:Arial,sans-serif;color:#666;">No AR transactions for this period.</p>`;
  }

  const rows = transactions
    .map(
      ({ date, customerName, poNumber, driverName, vehicleMakeModel, productCode, quantity, amount }) => `
      <tr>
        <td style="padding:6px 10px;border:1px solid #ddd;">${formatDate(date)}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;">${customerName || ''}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;">${poNumber || ''}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;">${driverName || ''}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;">${vehicleMakeModel || ''}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;">${productCode || ''}</td>
        <td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">${Number(quantity).toFixed(3)} L</td>
        <td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">${formatCurrency(amount)}</td>
      </tr>`
    )
    .join("");

  const total = transactions.reduce((sum, t) => sum + Number(t.amount), 0);

  return `
<h2 style="font-family:Arial,sans-serif;color:#333;margin-top:30px;">${site}</h2>
<table style="border-collapse:collapse;width:100%;font-family:Arial,sans-serif;font-size:13px;">
  <thead>
    <tr style="background-color:#2c5f2e;color:#fff;">
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">Date</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">Customer</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">PO #</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">Driver</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">Vehicle</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:left;">Product</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:right;">Quantity</th>
      <th style="padding:8px 10px;border:1px solid #2c5f2e;text-align:right;">Amount</th>
    </tr>
  </thead>
  <tbody>
    ${rows}
  </tbody>
  <tfoot>
    <tr style="background-color:#f2f2f2;font-weight:bold;">
      <td colspan="7" style="padding:6px 10px;border:1px solid #ddd;text-align:right;">Total</td>
      <td style="padding:6px 10px;border:1px solid #ddd;text-align:right;">${formatCurrency(total)}</td>
    </tr>
  </tfoot>
</table>`;
}

async function sendWeeklyArReport() {
  // On Tuesday: last Monday = today - 8 days, last Sunday = today - 2 days
  const today = DateTime.now().setZone(TIMEZONE).startOf("day");
  const startDate = today.minus({ days: 8 }).toISODate(); // last Monday
  const endDate = today.minus({ days: 2 }).toISODate();   // last Sunday
  const rangeLabel = `${startDate}_to_${endDate}`;
  cronLog.info('Preparing weekly AR report', { startDate, endDate, sites: SITES.length });

  const allPdfPaths = [];
  const zipPaths = [];
  const siteHtmlBlocks = [];

  for (const site of SITES) {
    // Backward compatibility: pre-migration docs have no dateStr, so match
    // those against the old Date-range logic instead of excluding them.
    const startDateObj = DateTime.fromISO(startDate, { zone: TIMEZONE }).startOf("day").toJSDate();
    const endDateObj = DateTime.fromISO(endDate, { zone: TIMEZONE }).endOf("day").toJSDate();

    const transactions = await Transaction.find({
      source: "PO",
      stationName: site,
      poNumber: { $exists: true, $nin: [null, ""] },
      deletedAt: null,
      $or: [
        { dateStr: { $gte: startDate, $lte: endDate } },
        { dateStr: { $exists: false }, date: { $gte: startDateObj, $lte: endDateObj } },
      ],
    }).sort({ date: 1 }).lean();

    // Generate a PDF for each transaction
    const sitePdfPaths = [];
    for (const txn of transactions) {
      const pdfPath = await generateArTransactionPdf(txn, site);
      sitePdfPaths.push(pdfPath);
    }
    allPdfPaths.push(...sitePdfPaths);

    // Build ZIP for this site (even if empty, still attach an empty zip)
    const zipPath = `/tmp/AR_${site}_${rangeLabel}.zip`;
    if (sitePdfPaths.length > 0) {
      await createZip(sitePdfPaths, zipPath);
    } else {
      // Create an empty zip so the attachment is always present
      await createZip([], zipPath);
    }
    zipPaths.push({ site, zipPath, filename: `AR_${site}_${rangeLabel}.zip` });

    siteHtmlBlocks.push(buildSiteTable(site, transactions));
    cronLog.info('Built site AR report archive', { site, transactions: transactions.length });
  }

  const htmlBody = `
<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#333;max-width:900px;margin:0 auto;padding:20px;">
  <h1 style="color:#2c5f2e;">Weekly AR Report</h1>
  <p style="color:#666;">Period: <strong>${formatDate(startDate)}</strong> to <strong>${formatDate(endDate)}</strong></p>
  <hr style="border:none;border-top:2px solid #2c5f2e;margin:20px 0;">
  ${siteHtmlBlocks.join("\n")}
  <hr style="border:none;border-top:1px solid #ddd;margin:30px 0;">
  <p style="font-size:11px;color:#999;">This is an automated report. PDFs for each transaction are attached in the ZIP files.</p>
</body>
</html>`;

  const emailJob = await emailQueue.add("sendWeeklyArReport", {
    to: RECIPIENT,
    cc: ["mario@bosservicesltd.com", "ar@gen7fuel.com", "mohammad@gen7fuel.com"],
    subject: `Weekly AR Report – ${startDate} to ${endDate}`,
    html: htmlBody,
    attachments: zipPaths.map(({ filename, zipPath }) => ({
      filename,
      path: zipPath,
    })),
  });
  cronLog.info('Weekly AR report email queued', {
    emailJobId: String(emailJob.id),
    archives: zipPaths.length,
    pdfs: allPdfPaths.length,
  });

  // Clean up temp PDFs (zip files will be cleaned up by the OS or next run)
  await Promise.allSettled(allPdfPaths.map((pdfPath) => fs.promises.unlink(pdfPath)));

  console.log(`[weeklyArReportCron] Queued AR report for ${startDate} to ${endDate}`);
}

cron.schedule(
  "0 14 * * 2",
  async () => {
    if (process.env.HOST !== "VPS") {
      cronLog.skip('host_not_enabled');
      return;
    }
    try {
      await sendWeeklyArReport();
    } catch (err) {
      console.error("[weeklyArReportCron] Error:", err);
      cronLog.error('Could not prepare or queue the weekly AR report');
      cronLog.fail('weekly_ar_report_failed');
    }
  },
  { scheduled: true, timezone: TIMEZONE }
);

module.exports = { sendWeeklyArReport };
