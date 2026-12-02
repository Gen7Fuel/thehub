module.exports = {
  'hub-log-archive': async ({ type, safeDays } = {}) => {
    if (!['access', 'change', 'both'].includes(type) || !Number.isSafeInteger(safeDays) || safeDays < 0) {
      throw new Error('Hub log archival requires an archive type and non-negative safe days');
    }
    const types = type === 'both' ? ['access', 'change'] : [type];
    await require('../../cron_jobs/logArchiveService').runLogArchive({ types, safeDays });
  },
  'mongo-csv-export': async () => {
    await require('../../cron_jobs/mongoCsvExportCron').runMongoCsvExport();
  },
  'postgres-parquet-export': async () => {
    await require('../../cron_jobs/postgresParquetExportCron').runPostgresParquetExport();
  },
  'daily-fuel-discount-promotion': async () => {
    await require('../../cron_jobs/syncDailyStgLiveFuelCron').processDailyScheduledSync();
  },
  'monthly-fuel-price-promotion': async () => {
    await require('../../cron_jobs/syncStgLiveFuelPriceCron').processMonthlySync();
  },
  'station-audit-unread-reminders': async () => {
    await require('../../cron_jobs/stationAuditUnreadIssueReminderCron').runStationAuditUnreadIssueReminder({ manual: true });
  },
  'station-audit-visitor-report': async ({ date } = {}) => {
    await require('../../cron_jobs/stationAuditVisitorReportCron').runVisitorReportCron({ date, manual: true });
  },
  'weekly-ar-report': async () => {
    await require('../../cron_jobs/weeklyArReportCron').sendWeeklyArReport();
  },
};
