const cron = require('../runtime/scheduler').forModule('auditIssueReportCron');
const { cronLog } = require('../runtime/cronRunContext');
const { emailQueue } = require("../queues/emailQueue");
const { StationAuditIssue, StationAuditIssueActivity } = require('../models/station-audits');
const ExcelJS = require('exceljs');
const { DateTime } = require('luxon');

function normalizePeriod(key, frequency) {
  if (!key) return null;
  if (frequency === 'weekly') {
    const [year, week] = key.split('-W').map(Number);
    const januaryFirst = DateTime.utc(year, 1, 1);
    const start = januaryFirst.minus({ days: januaryFirst.weekday % 7 }).plus({ weeks: week - 1 });
    if (start.isValid) return `${start.toFormat('MMM d')} - ${start.plus({ days: 6 }).toFormat('MMM d, yyyy')}`;
    return key;
  }
  const date = DateTime.fromISO(key, { zone: 'UTC' });
  return date.isValid ? date.toFormat(frequency === 'monthly' ? 'MMMM yyyy' : 'MMM d, yyyy') : key;
}

async function generateAuditIssueReport() {
  const currentMonth = DateTime.now().setZone('America/Toronto').startOf('month');
  const previousMonth = currentMonth.minus({ months: 1 });
  const monthLabel = previousMonth.toFormat('MMMM yyyy');
  const issues = await StationAuditIssue.find({
    raisedAt: { $gte: previousMonth.toJSDate(), $lt: currentMonth.toJSDate() },
  })
    .populate({ path: 'run', select: 'periodKey frequency', match: { type: 'store' } })
    .populate('site', 'site stationName')
    .populate('currentDepartment', 'name')
    .lean();
  const storeIssues = issues.filter((issue) => issue.run);
  if (!storeIssues.length) return { data: [], monthLabel };
  const firstProgress = await StationAuditIssueActivity.aggregate([
    { $match: {
      issue: { $in: storeIssues.map((issue) => issue._id) },
      eventType: 'status_changed',
      changes: { $elemMatch: { field: 'status', 'to.value': 'in_progress' } },
    } },
    { $group: { _id: '$issue', firstAt: { $min: '$createdAt' } } },
  ]);
  const progressByIssue = new Map(firstProgress.map((entry) => [String(entry._id), entry.firstAt]));
  const statusLabels = { created: 'Created', in_progress: 'In Progress', on_hold: 'On Hold', resolved: 'Resolved' };
  const data = storeIssues.map((issue) => ({
    site: issue.site?.site || issue.site?.stationName || 'Unknown',
    periodKey: issue.run.periodKey,
    displayPeriod: normalizePeriod(issue.run.periodKey, issue.run.frequency),
    frequency: issue.run.frequency,
    itemName: issue.snapshot.checklistItem,
    category: issue.snapshot.category,
    assignedTo: issue.currentDepartment?.name || issue.snapshot.departmentName,
    currentStatus: statusLabels[issue.status] || issue.status,
    originalComment: issue.snapshot.originalComment,
    raisedAt: issue.raisedAt,
    inProgressAt: progressByIssue.get(String(issue._id)) || null,
    resolvedAt: issue.resolvedAt || null,
  }));

  const frequencyOrder = { daily: 1, weekly: 2, monthly: 3 };
  data.sort((left, right) =>
    left.site.localeCompare(right.site) ||
    frequencyOrder[left.frequency] - frequencyOrder[right.frequency] ||
    left.periodKey.localeCompare(right.periodKey, undefined, { numeric: true })
  );
  return { data, monthLabel };
}

async function processAndSendReport() {
  // Get the data and the month label for the email subject
  const { data, monthLabel } = await generateAuditIssueReport();
  cronLog.info('Loaded audit issues for the report', { month: monthLabel, issueCount: data.length });

  if (data.length === 0) {
    console.log(`No audit issues found for ${monthLabel}. Skipping email.`);
    cronLog.skip('no_audit_issues');
    return false;
  }

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Audit Issues Report');

  worksheet.columns = [
    { header: 'Store/Site', key: 'site', width: 15 },
    { header: 'Item Name', key: 'itemName', width: 30 },
    { header: 'Frequency', key: 'frequency', width: 12 },
    { header: 'Period', key: 'displayPeriod', width: 25 },
    { header: 'Category', key: 'category', width: 20 },
    { header: 'Assigned To', key: 'assignedTo', width: 20 },
    { header: 'Current Status', key: 'currentStatus', width: 15 },
    { header: 'Raised At (Created)', key: 'raisedAt', width: 22 },
    { header: 'In Progress At', key: 'inProgressAt', width: 22 },
    { header: 'Resolved At', key: 'resolvedAt', width: 22 },
    { header: 'Comments', key: 'originalComment', width: 40 },
  ];

  const dateStyle = { numFmt: 'yyyy-mm-dd hh:mm:ss' };
  ['raisedAt', 'inProgressAt', 'resolvedAt'].forEach(colKey => {
    worksheet.getColumn(colKey).style = dateStyle;
  });

  worksheet.addRows(data);
  worksheet.getRow(1).font = { bold: true };

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `Audit_Issues_Report_${monthLabel.replace(' ', '_')}.xlsx`;
  cronLog.info('Generated audit issue workbook', { month: monthLabel });

  if (process.env.HOST === "VPS") {
    const emailJob = await emailQueue.add("sendAuditIssueReport", {
      to: "ana@gen7fuel.com",
      cc: ["daksh@gen7fuel.com"],
      subject: `Monthly Audit Issues & Resolutions - ${monthLabel}`,
      text: `Attached is the comprehensive audit issue report for ${monthLabel}.`,
      html: `<p>Please find attached the audit issue report for <b>${monthLabel}</b>, containing all raised and resolved issues from store audits.</p>`,
      attachments: [
        {
          filename: fileName,
          content: buffer.toString('base64'),
          encoding: 'base64'
        }
      ]
    });
    cronLog.info('Queued audit issue report email', { month: monthLabel, queueJobId: emailJob?.id });
  } else {
    console.log("Skipping email - not running on VPS host.");
    cronLog.skip('email_disabled_on_host');
  }

  return true;
}

// Runs at 06:00 AM America/Toronto time on the 1st day of every month
cron.schedule("0 6 1 * *", () => {
  console.log("Triggering Monthly Audit Issue Report...");
  return processAndSendReport();
}, {
  scheduled: true,
  timezone: "America/Toronto"
});

module.exports = { processAndSendReport };

