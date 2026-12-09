const cron = require('../runtime/scheduler').forModule('fetchBullochShiftsCron');
const { cronLog } = require('../runtime/cronRunContext');
const moment = require("moment-timezone");
const Location = require("../models/Location");
const { CashSummary } = require("../models/CashSummaryNew");
const { getSftFileIdentity, parseBullochShift, importBullochShift } = require("../services/bullochShiftImport");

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
      .map((f) => getSftFileIdentity(f.name, timezone))
      .filter((item) => {
        if (!item) return false;
        // Keep file ONLY if date is available and within the last 3 days
        return item.fileDate.valueOf() >= cutOffDate.getTime();
      });
    summary.recent = shiftItems.length;

    console.log(
      `[SFT Sync] Found ${shiftItems.length} valid shift files within the last 3 days for site "${site}".`
    );

    // 3. Process each filtered shift item sequentially
    for (const { shiftNumber, fileDate } of shiftItems) {
      const shiftNumStr = String(shiftNumber).trim();

      try {
        // --- ⚡ SKIP IF SHIFT ALREADY EXISTS IN DB ---
        const existingShift = await CashSummary.exists({
          site,
          shift_number: shiftNumStr,
        });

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

        const parsed = parseBullochShift(content, site, { shiftNumber: shiftNumStr, fileDate });
        if (!parsed) {
          summary.empty++;
          continue;
        }

        const result = await importBullochShift(parsed, { timezone, scheduled: true });
        if (result.status === "existing" || result.status === "busy") {
          summary.existing++;
          continue;
        }
        summary.imported++;
        console.log(
          `[SFT Sync] Imported shift #${shiftNumStr} at ${site} for ${result.businessDate}.`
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
        const summary = await syncSftShiftsForSite(loc.stationName, loc.timezone || "America/Toronto");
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
