const { cronLog } = require('../cronRunContext');

module.exports = {
  'ar-customer-sync': async () => {
    const { runArCustomerSync } = require('../../cron_jobs/arCustomerSyncCron');
    try {
      await runArCustomerSync();
    } catch {
      cronLog.error('AR customer sync did not complete');
      cronLog.fail('ar_customer_sync_failed');
    }
  },
  'audit-issue-report': async () => {
    const { processAndSendReport } = require('../../cron_jobs/auditIssueReportCron');
    try {
      await processAndSendReport();
    } catch {
      cronLog.error('Monthly audit issue report did not complete');
      cronLog.fail('audit_issue_report_failed');
    }
  },
  'cash-summary-auto-submit': async () => {
    const { autoSubmitCashSummaryReports } = require('../../cron_jobs/autoSumitCashSummaryReportCron');
    await autoSubmitCashSummaryReports();
  },
  'cycle-count-snapshot': async () => {
    const { updateCycleCountCSO } = require('../../cron_jobs/cycleCountReportCron');
    await updateCycleCountCSO();
  },
  'cycle-count-weekly': async ({ startDate }, { io }) => {
    const { runWeeklyInstanceCalculations } = require('../../cron_jobs/cycleCountWeeklyInstanceCron');
    const { generated, failed } = await runWeeklyInstanceCalculations(io, startDate ?? null);
    if (failed && generated) cronLog.partial('weekly_cycle_count_operations_incomplete');
    else if (failed) cronLog.fail('weekly_cycle_count_generation_failed');
    else if (!generated) cronLog.skip('no_weekly_cycle_count_changes');
  },
  'smart-fuel-sync': async ({ attempt = 3 }) => {
    const { runSmartSync } = require('../../cron_jobs/dailyFuelSyncCron');
    const summary = await runSmartSync(null, attempt);
    cronLog.info('Manual fuel sync totals', { ...summary, retryAttempt: attempt });
    if (!summary.stations) cronLog.skip('no_stations_for_fuel_sync');
    else if (!summary.completed) cronLog.fail('no_station_syncs_completed');
    else if (summary.failed) cronLog.partial('fuel_sync_operations_incomplete');
  },
  'bulloch-shift-ingestion': async () => {
    const { runSftIngestionCron } = require('../../cron_jobs/fetchBullochShiftsCron');
    await runSftIngestionCron();
  },
  'fuel-sales-estimates': async (params) => {
    return require('../../services/fuelSalesEstimates').runFuelSalesEstimates(params);
  },
  'item-book-sanitization': async () => {
    const { runSanitizeItemBk } = require('../../cron_jobs/itemBkSanitizationCron');
    try {
      await runSanitizeItemBk();
    } catch {
      cronLog.error('Item Book reconciliation did not complete');
      cronLog.fail('item_book_sanitization_failed');
    }
  },
  'login-status-reset': async () => {
    const { resetUserLoginStatus } = require('../../cron_jobs/logoutUsersCron');
    await resetUserLoginStatus();
  },
  'documentation-archive-cleanup': async (params) => {
    await require('../../services/documentationArchiveCleanup').runDocumentationArchiveCleanup(params);
  },
};
