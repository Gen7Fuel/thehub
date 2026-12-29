const DASHBOARD_CACHE = 'dashboard-cache';
const GVM_CARD_SYNC = 'gvm-card-sync';

function operation(impact, fields = []) {
  return { impact, fields };
}

const actions = {
  [DASHBOARD_CACHE]: operation('Refresh the dashboard cache for all stores.'),
  'ar-customer-sync': operation('Sync the customer master from SQL Server. Customers missing from the source may be removed from Hub.'),
  'audit-issue-report': operation('Generate and queue the prior month’s audit issue report for email.'),
  'cash-summary-auto-submit': operation('Submit eligible cash summaries across all sites and queue their reports for email.'),
  'cycle-count-snapshot': operation('Refresh the inventory snapshot for yesterday’s completed counts and today’s scheduled counts across sites.'),
  'cycle-count-weekly': operation('Generate weekly cycle-count instances and any associated notifications. This action runs generation only.', [
    { name: 'startDate', label: 'Week start date', type: 'date', description: 'Leave blank to use the next Monday.' },
  ]),
  'smart-fuel-sync': operation('Sync sales and tank readings for all stores. This action runs the sync directly, without the scheduled watcher or Supabase purge.', [
    { name: 'attempt', label: 'Attempt', type: 'integer', min: 1, max: 3, defaultValue: 3,
      description: 'Attempts 1 and 2 defer missing opening readings. Attempt 3 saves the available data.' },
  ]),
  'fuel-sales-estimates': operation('Recalculate and save fuel sales estimates for all eligible stores from the first date through the last date, inclusive.', [
    { name: 'fromDate', label: 'From date', type: 'date', required: true },
    { name: 'toDate', label: 'To date', type: 'date', required: true },
  ]),
  'bulloch-shift-ingestion': operation('Check for recent Bulloch shift files across stores and import missing shifts into cash summaries.'),
  [GVM_CARD_SYNC]: operation('Sync fleet cards from GVM, remove Hub cards absent from the verified list, and queue a review email when needed.'),
  'item-book-sanitization': operation('Reconcile the Item Book with source inventory, including soft deletes and changes to future cycle counts.'),
  'hub-log-archive': operation('Archive eligible logs to Azure. Verified archive records are removed from live MongoDB.', [
    { name: 'type', label: 'Log collections', type: 'choice', required: true, choices: [
      { value: 'access', label: 'Access logs' }, { value: 'change', label: 'Change logs' }, { value: 'both', label: 'Both' },
    ] },
    { name: 'safeDays', label: 'Days to keep in MongoDB', type: 'integer', min: 0, max: 100000000, required: true,
      description: 'The cutoff is based on UTC days. Zero makes days before today eligible for archiving.' },
  ]),
  'login-status-reset': operation('Reset the stored login status for every user currently marked as logged in.'),
  'documentation-archive-cleanup': operation('Permanently delete documents, collections, and sections archived in the inclusive Toronto date range, including their descendants and saved content.', [
    { name: 'startDate', label: 'Archive start date', type: 'date', required: true },
    { name: 'endDate', label: 'Archive end date', type: 'date', required: true },
  ]),
  'mongo-csv-export': operation('Export selected MongoDB collections, replacing their current CSV files in Azure.'),
  'postgres-parquet-export': operation('Export selected PostgreSQL tables, replacing their current Parquet files in Azure.'),
  'station-audit-unread-reminders': operation('Queue an email for each eligible assignee with unread audit issues. A repeat can send another reminder.'),
  'station-audit-visitor-report': operation('Generate and queue unsent station visitor reports for the selected business date.', [
    { name: 'date', label: 'Business date', type: 'date', description: 'Leave blank to use yesterday in each station’s time zone.' },
  ]),
  'daily-fuel-discount-promotion': operation('Promote due staged station discounts into live pricing and clear the staged values.'),
  'monthly-fuel-price-promotion': operation('Promote due staged supplier discounts, carrier rates, and haulage into live pricing.'),
  'weekly-ar-report': operation('Generate and queue the weekly AR report for the seven-day period ending two days ago. A repeat can send another report.'),
};

function getManualAction(key) {
  return Object.hasOwn(actions, key) ? actions[key] : null;
}

function parseManualParams(action, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Send parameters as an object.');
  if (Object.keys(input).some(key => !action.fields.some(field => field.name === key))) {
    throw new Error('This job received an unsupported parameter.');
  }

  const params = {};
  for (const field of action.fields) {
    const value = Object.hasOwn(input, field.name) ? input[field.name] : field.defaultValue;
    if (value === undefined) {
      if (field.required) throw new Error(`${field.label} is required.`);
      continue;
    }
    if (field.type === 'choice' && !field.choices.some(choice => choice.value === value)) {
      throw new Error(`Select a valid option for ${field.label.toLowerCase()}.`);
    }
    if (field.type === 'integer' && (!Number.isSafeInteger(value) || value < field.min || value > field.max)) {
      throw new Error(`${field.label} must be a whole number from ${field.min} to ${field.max}.`);
    }
    if (field.type === 'date' && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      new Date(`${value}T00:00:00.000Z`).toJSON()?.slice(0, 10) !== value)) {
      throw new Error(`${field.label} must be a valid date in YYYY-MM-DD format.`);
    }
    params[field.name] = value;
  }
  if (action === actions['documentation-archive-cleanup'] && params.startDate > params.endDate) {
    throw new Error('Archive start date must be on or before the end date.');
  }
  if (action === actions['fuel-sales-estimates'] && params.fromDate > params.toDate) {
    throw new Error('From date must be on or before To date.');
  }
  return params;
}

module.exports = { DASHBOARD_CACHE, GVM_CARD_SYNC, getManualAction, parseManualParams };
