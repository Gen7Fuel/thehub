const cron = require("../runtime/scheduler").forModule("stationAuditVisitorReportCron");
const { cronLog } = require('../runtime/cronRunContext');
const { runStationAuditVisitorReports } = require("../services/stationAuditVisitorReportService");

async function runVisitorReportCron({ date, manual = false } = {}) {
  if (process.env.HOST !== "VPS" && manual !== true) {
    console.log("Skipping scheduled Station Audit Visitor report because HOST is not VPS.");
    cronLog.skip('host_not_enabled');
    return;
  }
  cronLog.info('Preparing Station Audit visitor reports');
  const summary = await runStationAuditVisitorReports({ date });
  console.log("Station Audit Visitor report run completed:", {
    locations: summary.locations,
    queued: summary.queued,
    skipped: summary.skipped,
    failed: summary.failed,
  });
  for (const result of summary.results) {
    const context = {
      siteId: String(result.site),
      reportDate: result.reportDate,
      status: result.status,
    };
    if (result.status === 'failed') {
      cronLog.error('Could not prepare or queue a station visitor report', context);
    } else {
      cronLog.info('Station visitor report result', context);
    }
  }
  const { locations, queued, skipped, failed, requestedDate } = summary;
  cronLog.info('Station Audit visitor report totals', { locations, queued, skipped, failed, requestedDate });
  if (failed > 0) {
    if (queued > 0) cronLog.partial('some_visitor_reports_failed');
    else cronLog.fail('visitor_reports_failed');
  } else if (queued === 0) {
    cronLog.skip('no_visitor_reports_to_queue');
  }
  return summary;
}

// The report service calculates yesterday independently for each station.
cron.schedule("0 9 * * *", () => runVisitorReportCron(), {
  scheduled: true,
  timezone: "America/Toronto",
});

module.exports = { runVisitorReportCron };
