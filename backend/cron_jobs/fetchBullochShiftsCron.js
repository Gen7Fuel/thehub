const cron = require('../runtime/scheduler').forModule('fetchBullochShiftsCron');
const { cronLog } = require('../runtime/cronRunContext');
const moment = require("moment-timezone");
const Location = require("../models/Location");
const { CashSummary } = require("../models/CashSummaryNew");
const { parseSftReport } = require("../utils/parseSftReport");

// Adjust this to your central Office SFTP Sync API server base URL
const OFFICE_SFTP_API_BASE = "http://24.50.55.130:5000";

// Re-entrancy guard
let isCronRunning = false;

/**
 * Helper to do fetch with an AbortSignal timeout so network hangs don't stall the cron forever.
 */
async function fetchWithTimeout(url, opts = {}, ms = 15000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), ms);
  try {
    const _fetch =
      typeof fetch !== "undefined"
        ? fetch
        : (await import("node-fetch")).default;
    return await _fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Helper to convert empty string or invalid numbers to undefined */
function norm(v) {
  if (v === "" || v == null) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

/**
 * Extracts a Date object from SFT filenames formatted like:
 * "SFT 202602181530 00000000000 0000021678.sft" -> 2026-02-18 15:30
 */
function extractDateFromName(filename) {
  if (!filename) return null;
  const m = filename.match(/\s(\d{12})\s/);
  if (!m) return null;
  const ts = m[1];
  const y = Number(ts.slice(0, 4));
  const mo = Number(ts.slice(4, 6)) - 1; // JS months are 0-indexed
  const d = Number(ts.slice(6, 8));
  const h = Number(ts.slice(8, 10));
  const mi = Number(ts.slice(10, 12));
  return new Date(y, mo, d, h, mi);
}

/**
 * Normalizes a JavaScript Date object (or date string) to a midnight Date object
 * corresponding to the specified store timezone (defaulting to America/Toronto).
 */
function normalizeDateToStoreTimezone(rawDate, timezone = "America/Toronto") {
  const dt = rawDate ? new Date(rawDate) : new Date();
  const validTz = timezone || "America/Toronto";

  // Format as YYYY-MM-DD in the target timezone
  const dateStr = moment(dt).tz(validTz).format("YYYY-MM-DD");

  // Re-parse back into a Date at midnight in that timezone
  return moment.tz(dateStr, "YYYY-MM-DD", validTz).toDate();
}

/**
 * Syncs SFT shifts for a single site/station.
 */
async function syncSftShiftsForSite(site, timezone = "America/Toronto") {
  const summary = { listed: 0, recent: 0, imported: 0, existing: 0, empty: 0, failed: 0 };
  console.log(
    `[SFT Sync] Starting sync for site: "${site}" (TZ: ${timezone})...`
  );
  try {
    // 1. Fetch file list for this site from Central SFTP API
    const listUrl = new URL("/api/sftp/receive", OFFICE_SFTP_API_BASE);
    listUrl.searchParams.set("site", site);
    listUrl.searchParams.set("type", "sft");

    const listResp = await fetchWithTimeout(listUrl.toString());
    if (!listResp.ok) {
      console.warn(
        `[SFT Sync] Failed to fetch file list for site "${site}". Status: ${listResp.status}`
      );
      summary.failed++;
      cronLog.error('Could not list Bulloch shift files', { site, httpStatus: listResp.status });
      return summary;
    }

    const { files } = await listResp.json();
    if (!Array.isArray(files) || files.length === 0) {
      console.log(`[SFT Sync] No SFT files found for site "${site}".`);
      if (!Array.isArray(files)) {
        summary.failed++;
        cronLog.error('Bulloch file list returned an unexpected format', { site });
      }
      return summary;
    }
    summary.listed = files.length;

    // --- 3-DAY CUTOFF FILTER ---
    const cutOffDate = moment()
      .tz(timezone)
      .subtract(3, "days")
      .startOf("day")
      .toDate();

    // 2. Extract shift numbers and dates, then filter out files older than 3 days
    const shiftItems = files
      .map((f) => {
        const match = f.name.match(/(\d+)\.sft$/i);
        const parsedDate = extractDateFromName(f.name);
        return match
          ? { shiftNumber: match[1], fileName: f.name, fileDate: parsedDate }
          : null;
      })
      .filter((item) => {
        if (!item) return false;
        // Keep file ONLY if date is available and within the last 3 days
        return item.fileDate && item.fileDate >= cutOffDate;
      });
    summary.recent = shiftItems.length;

    console.log(
      `[SFT Sync] Found ${shiftItems.length} valid shift files within the last 3 days for site "${site}".`
    );

    // 3. Process each filtered shift item sequentially
    for (const { shiftNumber, fileName, fileDate } of shiftItems) {
      const shiftNumStr = String(shiftNumber).trim();

      try {
        // --- ⚡ SKIP IF SHIFT ALREADY EXISTS IN DB ---
        const existingShift = await CashSummary.findOne({
          site,
          shift_number: shiftNumStr,
        }).lean();

        if (existingShift) {
          summary.existing++;
          console.log(
            `[SFT Sync] [SKIP EXISTING] Site: "${site}", Shift #${shiftNumStr} already ingested.`
          );
          continue;
        }

        // Fetch raw file content via central endpoint
        const detailUrl = new URL(
          `/api/sftp/receive/${encodeURIComponent(shiftNumStr)}`,
          OFFICE_SFTP_API_BASE
        );
        detailUrl.searchParams.set("site", site);
        detailUrl.searchParams.set("type", "sft");

        const detailResp = await fetchWithTimeout(detailUrl.toString());
        if (!detailResp.ok) {
          summary.failed++;
          cronLog.error('Could not fetch Bulloch shift file', { site, httpStatus: detailResp.status });
          console.warn(
            `[SFT Sync] Failed to fetch detail for Site: "${site}", Shift #${shiftNumStr}. Status: ${detailResp.status}`
          );
          continue;
        }

        const data = await detailResp.json();
        const content = String(data?.content || "").replace(/^\uFEFF/, ""); // Strip BOM if present
        if (!content) {
          summary.failed++;
          cronLog.warn('Bulloch shift file had no content', { site });
          console.warn(
            `[SFT Sync] Empty file content for Site: "${site}", Shift #${shiftNumStr}. Skipping.`
          );
          continue;
        }

        // Parse SFT report content using utility
        const parsed = parseSftReport(content, site);

        // --- EMPTY SHIFT CHECK ---
        // Calculate AR paid total
        const arTotal = Array.isArray(parsed.arCustomers)
          ? parsed.arCustomers.reduce((sum, c) => sum + (norm(c.paid) || 0), 0)
          : 0;
        const salesTotal = norm(parsed.totalSales) || 0;
        const payoutsTotal = norm(parsed.payouts) || 0;

        // Skip saving if sales, payouts, and AR collections are all 0
        if (arTotal === 0 && salesTotal === 0 && payoutsTotal === 0) {
          summary.empty++;
          console.log(
            `[SFT Sync] [SKIP EMPTY SHIFT] Site: "${site}", Shift #${shiftNumStr} | totalSales: ${salesTotal}, arTotal: ${arTotal}, payoutsTotal: ${payoutsTotal}`
          );
          continue;
        }

        // Determine shift date: precedence filename date > parsed stationEnd > current date
        const rawShiftDate =
          fileDate ||
          (parsed.stationEnd
            ? new Date(parsed.stationEnd.split(" ")[0])
            : new Date());

        const shiftDate = normalizeDateToStoreTimezone(rawShiftDate, timezone);
        // Keep the store's business date explicitly so downstream day-level
        // queries do not need to reconstruct a local day from a UTC Date.
        const businessDate = moment(shiftDate).tz(timezone).format("YYYY-MM-DD");

        // Check for specific brand variations (e.g., Chicken Delight / Wavers West)
        const isWaversWest4x =
          site === "Wavers West" && /^4\d{4}$/.test(shiftNumStr);
        const isChickenDelight = Boolean(
          parsed.isChickenDelight || isWaversWest4x
        );

        // Raw payload mapping
        const rawUpdate = {
          site,
          shift_number: shiftNumStr,
          date: shiftDate,
          businessDate,
          stationStart: parsed.stationStart,
          stationEnd: parsed.stationEnd,
          isChickenDelight,

          item_sales: norm(parsed.itemSales),
          cpl_bulloch: norm(parsed.dealGroupCplDiscounts),
          report_canadian_cash: norm(parsed.canadianCash),
          payouts: norm(parsed.payouts),

          fuelSales: norm(parsed.fuelSales),
          companyCoupon: norm(parsed.companyCoupon),
          dealGroupCplDiscounts: norm(parsed.dealGroupCplDiscounts),
          fuelPriceOverrides: norm(parsed.fuelPriceOverrides),
          parsedItemSales: norm(parsed.itemSales),
          depositTotal: norm(parsed.depositTotal),
          gst: norm(parsed.gst),
          pst: norm(parsed.pst),
          pennyRounding: norm(parsed.pennyRounding),
          totalSales: salesTotal,

          afdCredit: norm(parsed.afdCredit),
          afdDebit: norm(parsed.afdDebit),
          kioskCredit: norm(parsed.kioskCredit),
          kioskDebit: norm(parsed.kioskDebit),
          afdGiftCard: norm(parsed.afdGiftCard),
          kioskGiftCard: norm(parsed.kioskGiftCard),
          totalPos: norm(parsed.totalPos),

          arIncurred: norm(parsed.arIncurred),
          grandTotal: norm(parsed.grandTotal),

          missedCpl: norm(parsed.missedCpl),
          couponsAccepted: norm(parsed.couponsAccepted),
          giftCertificates: norm(parsed.giftCertificates),
          cashOffCoupons: norm(parsed.cashOffCoupons),
          gasolineCoupons: norm(parsed.gasolineCoupons),
          otherCoupons: norm(parsed.otherCoupons),

          canadianCash: norm((parsed.canadianCash || 0) + (parsed.usCash || 0)),
          cashOnHand: norm(parsed.cashOnHand),
          parsedCashBack: norm(parsed.cashBack),
          parsedPayouts: norm(parsed.payouts),

          safedropsCount: norm(parsed.safedrops?.count),
          safedropsAmount: norm(parsed.safedrops?.amount),

          voidedTransactionsAmount: norm(parsed.voidedTransactionsAmount),
          voidedTransactionsCount: norm(parsed.voidedTransactionsCount),

          lottoPayout: norm(parsed.lottoPayout),
          onlineLottoTotal: norm(parsed.onlineLottoTotal),
          instantLottTotal: norm(parsed.instantLottTotal),

          dataWave: norm(parsed.dataWave),
          feeDataWave: norm(parsed.feeDataWave),
          unsettledPrepays: norm(parsed.unsettledPrepays),

          propaneSales: norm(parsed.propaneSales),
          bingoSales: norm(parsed.bingoSales),
          tobaccoCig: norm(parsed.tobaccoCig),
          tobaccoOthers: norm(parsed.tobaccoOthers),

          fuelGrades: parsed.fuelGrades
            ? Object.entries(parsed.fuelGrades).map(([grade, d]) => ({
                grade,
                volume: norm(d.volume),
                amount: norm(d.amount),
              }))
            : undefined,

          arCustomers: Array.isArray(parsed.arCustomers) && parsed.arCustomers.length > 0
            ? parsed.arCustomers.map((c) => ({
                name: c.name,
                incurred: norm(c.incurred),
                paid: norm(c.paid),
              }))
            : undefined,
        };

        // Attach tenders array if not Chicken Delight
        if (!isChickenDelight) {
          rawUpdate.tenders = [
            { key: "debit", value: norm((parsed.debit || 0) + (parsed.kioskDebit || 0)) ?? 0 },
            { key: "visa", value: norm(parsed.visa) ?? 0 },
            { key: "mastercard", value: norm(parsed.mastercard) ?? 0 },
            { key: "amex", value: norm(parsed.amex) ?? 0 },
            { key: "giftcards", value: norm(parsed.kioskGiftCard) ?? 0 },
          ];

          rawUpdate.afdTenders = [
            { key: "debit", value: norm(parsed.afdDebit) ?? 0 },
            { key: "visa", value: norm(parsed.afdTenders?.visa) ?? 0 },
            { key: "mastercard", value: norm(parsed.afdTenders?.mastercard) ?? 0 },
            { key: "amex", value: norm(parsed.afdTenders?.amex) ?? 0 },
            { key: "giftcards", value: norm(parsed.afdGiftCard) ?? 0 },
          ];
        }

        // PRESERVE MANUALLY ADDED DATA:
        // Filter out undefined and null values so existing Mongo values aren't overwritten by missing parsed fields
        const parsedUpdate = Object.fromEntries(
          Object.entries(rawUpdate).filter(([_, v]) => v !== undefined && v !== null)
        );

        // Upsert into CashSummary collection
        await CashSummary.findOneAndUpdate(
          { site, shift_number: shiftNumStr, date: shiftDate },
          {
            $set: parsedUpdate,
            $setOnInsert: { reviewed: false },
          },
          { upsert: true, new: true }
        );
        summary.imported++;

        console.log(
          `[SFT Sync] [UPSERT SUCCESS] Site: "${site}", Shift #${shiftNumStr} | totalSales: $${salesTotal} | Date: ${businessDate} (${shiftDate.toISOString()})`
        );
      } catch (shiftErr) {
        summary.failed++;
        cronLog.error('Could not import Bulloch shift', { site });
        console.error(
          `[SFT Sync Error] Failed processing Shift #${shiftNumStr} for Site "${site}":`,
          shiftErr
        );
      }
    }
  } catch (err) {
    summary.failed++;
    cronLog.error('Bulloch shift scan did not complete for site', { site });
    console.error(`[SFT Sync Error] Failed for site "${site}":`, err);
  }
  return summary;
}

/**
 * Main cron function iterating across all store locations.
 */
const runSftIngestionCron = async () => {
  if (isCronRunning) {
    console.warn(
      "[SFT Ingestion Cron] Previous job execution is still in progress. Skipping..."
    );
    cronLog.skip('bulloch_ingestion_already_running');
    return;
  }

  isCronRunning = true;
  console.log("[SFT Ingestion Cron] Starting execution...");

  try {
    const locations = await Location.find(
      { type: "store" },
      "stationName timezone"
    ).lean();
    let imported = 0;
    let failed = 0;

    for (const loc of locations) {
      if (loc.stationName) {
        const summary = await syncSftShiftsForSite(loc.stationName, loc.timezone);
        imported += summary.imported;
        failed += summary.failed;
        cronLog.info('Bulloch shift scan totals by site', { site: loc.stationName, ...summary });
      }
    }
    cronLog.info('Bulloch ingestion totals', { locations: locations.length, imported, failed });
    if (failed > 0) {
      if (imported > 0) cronLog.partial('some_bulloch_files_failed');
      else cronLog.fail('bulloch_ingestion_incomplete');
    } else if (imported === 0) {
      cronLog.skip('no_new_bulloch_shifts');
    }
  } catch (err) {
    console.error("[SFT Ingestion Cron Execution Error]:", err);
    cronLog.error('Could not complete Bulloch shift ingestion');
    cronLog.fail('bulloch_ingestion_failed');
  } finally {
    isCronRunning = false;
    console.log("[SFT Ingestion Cron] Completed execution.");
  }
};

// Schedule cron to run at 2, 5, 8, 11, 14, 17, 20, 23 hours every day
cron.schedule(
  "0 2,5,8,11,14,17,20,23 * * *",
  () => {
    console.log("Triggering SFT ingestion cron job...");
    return runSftIngestionCron();
  },
  {
    scheduled: true,
    timezone: "America/Toronto",
  }
);

module.exports = { runSftIngestionCron };
