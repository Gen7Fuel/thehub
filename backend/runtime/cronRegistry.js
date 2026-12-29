const { DASHBOARD_CACHE, GVM_CARD_SYNC, getManualAction } = require('./cronManualActions');
const scheduleOnlyModules = new Set(['archiveOldNotification', 'cycleCountCron', 'poFleetCardCheckNotificationCron']);

const jobsByModule = {
  archiveOldNotification: ['notification-cleanup', 'Notification cleanup', 'Archive fully read notifications and delete expired notifications.'],
  arCustomerSyncCron: ['ar-customer-sync', 'AR customer sync', 'Sync the customer master from SQL Server.'],
  auditIssueReportCron: ['audit-issue-report', 'Monthly audit issue report', 'Build and queue the prior month’s issue report.'],
  autoSumitCashSummaryReportCron: ['cash-summary-auto-submit', 'Cash summary auto-submit', 'Submit eligible site cash summaries and queue reports.'],
  cycleCountCron: ['cycle-count-cso', 'Mongo cycle-count CSO sync', 'Refresh prior-day inventory values from CSO.'],
  cycleCountReportCron: ['cycle-count-snapshot', 'Postgres cycle-count snapshot', 'Refresh completed and scheduled cycle-count inventory.'],
  cycleCountWeeklyInstanceCron: ['cycle-count-weekly', 'Weekly cycle-count generation and archive', 'Generate weekly instances and archive historical records.'],
  fuelSalesEstimatesCron: ['fuel-sales-estimates', 'Fuel sales estimates', 'Store daily fuel sales estimates for the upcoming seven days.'],
  dailyFuelSyncCron: ['smart-fuel-sync', 'Smart fuel sync', 'Sync fuel sales and tank readings in each station’s local window.'],
  dashboardCacheCron: [DASHBOARD_CACHE, 'Dashboard cache refresh', 'Refresh cached dashboard data for store locations.'],
  fetchBullochShiftsCron: ['bulloch-shift-ingestion', 'Bulloch shift ingestion', 'Import shift files and update cash summaries.'],
  gvmCardSyncCron: [GVM_CARD_SYNC, 'GVM fleet card sync', 'Sync fleet cards through the GVM worker.'],
  itemBkSanitizationCron: ['item-book-sanitization', 'Item Book sanitization', 'Reconcile the Item Book and future cycle counts.'],
  logArchiveCron: ['hub-log-archive', 'Hub Logs archive', 'Archive eligible access and change logs to Azure.'],
  logoutUsersCron: ['login-status-reset', 'Global login-status reset', 'Reset stored login flags.'],
  poFleetCardCheckNotificationCron: ['po-fleet-card-check-notifications', 'PO card check notifications', 'Queue pending purchase-order card check alert emails.'],
  documentationArchiveCleanupCron: ['documentation-archive-cleanup', 'Documentation archive cleanup', 'Permanently delete eligible archived documentation and its descendants.'],
  mongoCsvExportCron: ['mongo-csv-export', 'Mongo CSV export', 'Export selected MongoDB collections to Azure.'],
  postgresParquetExportCron: ['postgres-parquet-export', 'Postgres Parquet export', 'Export selected PostgreSQL tables to Azure.'],
  stationAuditUnreadIssueReminderCron: ['station-audit-unread-reminders', 'Station audit unread-issue reminders', 'Queue reminders for assignees with unread issues.'],
  stationAuditVisitorReportCron: ['station-audit-visitor-report', 'Station audit visitor report', 'Generate and queue visitor reports by site.'],
  syncDailyStgLiveFuelCron: ['daily-fuel-discount-promotion', 'Daily staged fuel discount promotion', 'Promote eligible staged station discounts.'],
  syncStgLiveFuelPriceCron: ['monthly-fuel-price-promotion', 'Monthly staged fuel pricing promotion', 'Promote staged monthly fuel pricing.'],
  weeklyArReportCron: ['weekly-ar-report', 'Weekly AR report', 'Build and queue weekly accounts receivable reports.'],
};

function getDefinition(moduleName, index, expression, timezone) {
  if (index !== 0 || !Object.hasOwn(jobsByModule, moduleName)) return null;
  const [key, name, description] = jobsByModule[moduleName];
  return {
    key, name, description, expression, timezone, registered: true,
    manualEnabled: Boolean(getManualAction(key)),
    trackingEnabled: !scheduleOnlyModules.has(moduleName),
  };
}

module.exports = { DASHBOARD_CACHE, GVM_CARD_SYNC, getDefinition };
