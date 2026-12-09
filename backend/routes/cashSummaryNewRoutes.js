const { cdnServiceBaseUrl } = require('../utils/cdnService');
const express = require('express')
const mongoose = require('mongoose')
const { CashSummary, CashSummaryReport } = require('../models/CashSummaryNew')
const {
  isValidAttributeName,
  buildReservedAttributeNames,
  castAttributeValue,
} = require('../utils/shiftAttributes')
const Safesheet = require('../models/Safesheet')
const LotteryModule = require('../models/Lottery')
const Location = require('../models/Location')
const Payable = require('../models/Payables');
const Transactions = require('../models/Transactions');
const Lottery = LotteryModule?.Lottery || LotteryModule?.default || LotteryModule
const { DateTime } = require('luxon')
const { parseSftReport } = require('../utils/parseSftReport')
const { dateFromYMDLocal } = require('../utils/dateUtils')
const { emailQueue } = require('../queues/emailQueue')
const { generateCashSummaryPdf } = require('../utils/cashSummaryPdf')
const { usesLotteryAdjustedTotals } = require('../utils/cashSummaryLotteryAdjustments')
const { generateEodReportPdf } = require('../utils/eodReport');
const { generateChickenDelightEodReportPdf } = require('../utils/eodCDReportWavers');
const { logChange } = require('../middleware/changeLogger')
const { generateShiftReportsPdf } = require('../utils/shiftReportsPdf')
const { generateLotteryImagesPdf } = require('../utils/lotteryImagesPdf')
const { getRefundTransactions, getShiftEmployees } = require('../services/sqlService');
const {
  buildArPaidReport,
  AR_PAID_REPORT_SITES,
  MIN_MONTH,
  MONTH_RE,
  monthWindowUtc,
} = require('../utils/arPaidReport');

const path = require('path')

const router = express.Router()

const CDN_BASE_URL = cdnServiceBaseUrl(process.env.CDN_BASE_URL || process.env.PUBLIC_CDN_BASE_URL || undefined)
// const OFFICE_SFTP_API_BASE = 'http://24.50.55.130:5000' // Old direct SFTP proxy (deprecated)
const OFFICE_SFTP_API_BASE = 'http://24.50.55.130:5000'
const CASH_SUMMARY_EMAILS = (process.env.CASH_SUMMARY_EMAILS || 'reports@bosservicesltd.com')
  .split(',')
  .map(e => e.trim())
  .filter(Boolean)
// const CASH_SUMMARY_EMAILS = ('daksh@gen7fuel.com')
//   .split(',')
//   .map(e => e.trim())
//   .filter(Boolean)

async function fetchWithTimeout(url, opts = {}, ms = 15000) {
  const controller = new AbortController()
  const t = setTimeout(() => controller.abort(), ms)
  try {
    const _fetch = typeof fetch !== 'undefined' ? fetch : (await import('node-fetch')).default
    return await _fetch(url, { ...opts, signal: controller.signal })
  } finally {
    clearTimeout(t)
  }
}

async function getDepositSlipAttachment(req, site, start, end) {
  try {
    const sheet = await Safesheet.findOne({ site }).lean()
    if (!sheet || !Array.isArray(sheet.entries)) return null

    const sameDay = (d) => {
      const x = new Date(d)
      return x >= start && x < end
    }

    // Find the most recent entry on that date with a non-zero bank deposit and a photo
    const candidate = [...sheet.entries]
      .filter((e) => sameDay(e.date) && e.photo && Number(e.cashDepositBank || 0) > 0)
      .sort((a, b) => +new Date(b.updatedAt || b.date) - +new Date(a.updatedAt || a.date))[0]

    if (!candidate) return null

    const photoName = path.basename(String(candidate.photo))
    const origin = (CDN_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
    console.log('Origin', origin)
    const url = `${origin}/cdn/download/${encodeURIComponent(photoName)}`

    const resp = await fetchWithTimeout(url, {}, 15000)
    if (!resp.ok) return null

    let buffer
    if (typeof resp.arrayBuffer === 'function') buffer = Buffer.from(await resp.arrayBuffer())
    else if (typeof resp.buffer === 'function') buffer = await resp.buffer()
    else buffer = Buffer.from(await resp.text(), 'binary')

    const contentType = resp.headers.get('content-type') || 'application/octet-stream'
    let ext = path.extname(photoName)
    if (!ext) {
      if (contentType.includes('png')) ext = '.png'
      else if (contentType.includes('jpeg') || contentType.includes('jpg')) ext = '.jpg'
      else if (contentType.includes('pdf')) ext = '.pdf'
    }

    return {
      filename: `Bank-Deposit-Slip-${site}-${start.toISOString().slice(0, 10)}${ext || ''}`,
      content: buffer,
      contentType,
    }
  } catch (e) {
    console.warn('Deposit slip fetch failed:', e?.message || e)
    return null
  }
}

async function upsertDailyDepositForSiteDate(site, dateInput) {
  try {
    if (!site || !dateInput) return null
    const d = new Date(dateInput)
    if (Number.isNaN(d.getTime())) return null

    const y = d.getFullYear()
    const m = d.getMonth()
    const day = d.getDate()
    const start = new Date(y, m, day, 0, 0, 0, 0)
    const end = new Date(y, m, day + 1, 0, 0, 0, 0)

    // Aggregate total canadian_cash_collected for the site/day
    const agg = await CashSummary.aggregate([
      { $match: { site, date: { $gte: start, $lt: end } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$canadian_cash_collected', 0] } } } },
    ])
    const total = Number(agg[0]?.total || 0)
    const roundedTotal = Math.round(total * 100) / 100

    // Find or create Safesheet
    let sheet = await Safesheet.findOne({ site })
    if (!sheet) sheet = await Safesheet.create({ site, initialBalance: 0, entries: [] })

    const sameDay = (dt) => dt >= start && dt < end

    // Prefer the most recent "Daily Deposit" on that date
    let idx = -1
    for (let j = sheet.entries.length - 1; j >= 0; j--) {
      const e = sheet.entries[j]
      if (sameDay(new Date(e.date)) && e.description === 'Daily Deposit') { idx = j; break }
    }

    const ymd = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const entryDate = dateFromYMDLocal(ymd)

    if (idx >= 0) {
      sheet.entries[idx].date = entryDate
      sheet.entries[idx].description = 'Daily Deposit'
      sheet.entries[idx].cashIn = roundedTotal
      sheet.entries[idx].updatedAt = new Date()
    } else {
      sheet.entries.push({ date: entryDate, description: 'Daily Deposit', cashIn: roundedTotal })
    }

    await sheet.save()
    return idx >= 0 ? sheet.entries[idx]._id : sheet.entries[sheet.entries.length - 1]._id
  } catch (e) {
    console.warn('Safesheet upsert failed:', e?.message || e)
    return null
  }
}

router.get('/tax-exempt-report', async (req, res) => {
  try {
    const { site, from, to } = req.query;
    if (!site || !from || !to) {
      return res.status(400).json({ error: 'site, from, and to dates are required' });
    }

    const fromBusinessDate = String(from);
    const toBusinessDate = String(to);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromBusinessDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toBusinessDate)) {
      return res.status(400).json({ error: 'from and to must use YYYY-MM-DD format' });
    }

    // 1. Fetch all shifts in range
    const shifts = await CashSummary.find({
      site,
      businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate }
    }).sort({ businessDate: 1 }).lean();

    // 2. Fetch submission status from CashSummaryReport
    const reports = await CashSummaryReport.find({
      site,
      businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate }
    }).lean();

    const reportMap = reports.reduce((acc, r) => {
      const dateKey = r.businessDate;
      acc[dateKey] = r.submitted;
      return acc;
    }, {});

    // 3. Aggregate Shifts by Date
    const dailyData = {};

    shifts.forEach(shift => {
      const dateKey = shift.businessDate;
      if (!dateKey) return;

      if (!dailyData[dateKey]) {
        dailyData[dateKey] = {
          date: dateKey,
          totalExemptedTax: 0,
          totalItemSales: 0,
          totalCplBulloch: 0,
          shiftNumbers: [],
          isSubmitted: !!reportMap[dateKey]
        };
      }

      dailyData[dateKey].totalExemptedTax += (shift.exempted_tax || 0);
      dailyData[dateKey].totalItemSales += (shift.item_sales || 0);
      dailyData[dateKey].totalCplBulloch += (shift.dealGroupCplDiscounts || 0);
      if (shift.shift_number) {
        dailyData[dateKey].shiftNumbers.push(shift.shift_number);
      }
    });

    // 4. Ensure every date in the range exists in the response
    const results = [];
    let current = DateTime.fromISO(fromBusinessDate, { zone: 'UTC' }).startOf('day');
    const last = DateTime.fromISO(toBusinessDate, { zone: 'UTC' }).startOf('day');
    while (current <= last) {
      const key = current.toFormat('yyyy-MM-dd');
      if (dailyData[key]) {
        results.push(dailyData[key]);
      } else {
        // Entry for days with no shift data yet
        results.push({
          date: key,
          totalExemptedTax: 0,
          totalItemSales: 0,
          totalCplBulloch: 0,
          shiftNumbers: [],
          isSubmitted: !!reportMap[key]
        });
      }
      current = current.plus({ days: 1 });
    }

    res.json(results);
  } catch (err) {
    console.error('Tax Exempt Report Error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/voided-transactions-details', async (req, res) => {
  try {
    const { site, date } = req.query;

    if (!site || !date) {
      return res.status(400).json({ error: 'Site and Date are required' });
    }

    const location = await Location.findOne({ site });
    if (!location || !location.csoCode) {
      return res.status(404).json({ error: 'Location or CSO Code not found' });
    }

    // Grouping logic: Transform rows into a nested structure
    const rawRows = await getRefundTransactions(location.csoCode, date);

    const groupedTransactions = rawRows.reduce((acc, row) => {
      const txId = row['Transaction ID'];
      // Ensure we work with positive numbers for display
      const absAmount = Math.abs(row['Actual Sales Amount'] || 0);

      if (!acc[txId]) {
        acc[txId] = {
          transactionId: txId,
          eventStartTime: row['Event Start Time'],
          totalAmount: 0,
          items: []
        };
      }

      acc[txId].items.push({
        // transactionLine: row['Transaction Line'],
        gtin: row['GTIN'],
        upc: row['UPC'],
        category: row['Category'],
        itemName: row['Item Name'],
        amount: absAmount // Store as positive
      });

      acc[txId].totalAmount += absAmount;

      return acc;
    }, {});

    return res.json(Object.values(groupedTransactions));
  } catch (err) {
    console.error('Error fetching voided details:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/over-short', async (req, res) => {
  try {
    // const { site } = req.query;
    const { site, from, to } = req.query; // Extract from/to for date range filtering
    if (!site) return res.status(400).json({ error: 'site is required' });

    const location = await Location.findOne({ site }).lean();
    const useLotteryAdjustment = usesLotteryAdjustedTotals(site);
    const csoCode = location?.csoCode;

    // const end = new Date();
    // end.setHours(0, 0, 0, 0);
    // const start = new Date(end);
    // start.setDate(start.getDate() - 20);
    // 2️⃣ Date range setup uses business-date strings for Mongo queries.
    const ymdPattern = /^\d{4}-\d{2}-\d{2}$/;
    let fromBusinessDate = String(from || '');
    let toBusinessDate = String(to || '');
    if (!ymdPattern.test(fromBusinessDate) || !ymdPattern.test(toBusinessDate)) {
      const dashboardTimezone = location?.timezone || 'America/Toronto';
      const endDate = DateTime.now().setZone(dashboardTimezone).minus({ days: 1 });
      toBusinessDate = endDate.toFormat('yyyy-MM-dd');
      fromBusinessDate = endDate.minus({ days: 20 }).toFormat('yyyy-MM-dd');
    }

    // SQL employee data still requires Date bounds; these are only transport
    // bounds and are not used to classify CashSummary shifts.
    const start = new Date(`${fromBusinessDate}T00:00:00.000Z`);
    const end = new Date(`${toBusinessDate}T23:59:59.999Z`);

    // 1. Parallel Fetch: Mongo Data + SQL Employee Data
    const [reports, shifts, employeeRecords] = await Promise.all([
      CashSummaryReport.find({
        site,
        submitted: true,
        businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate },
      }).sort({ businessDate: 1 }).lean(),
      CashSummary.find({
        site,
        businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate },
      }).lean(),
      csoCode ? getShiftEmployees(csoCode, start, end) : Promise.resolve([])
    ]);

    if (!reports.length) return res.json([]);

    // 2. Map Employees to Dates
    // A shift can span multiple days, so we check each day in the range
    const employeesByDate = {};
    employeeRecords.forEach(emp => {
      // Use the raw date from SQL to determine which days the shift spans
      const shiftStart = new Date(emp.startDate);
      const shiftEnd = new Date(emp.endDate);

      let current = new Date(shiftStart);
      // Ensure we don't get stuck in an infinite loop if dates are invalid
      while (current <= shiftEnd) {
        const dateKey = current.toISOString().split('T')[0];
        if (!employeesByDate[dateKey]) employeesByDate[dateKey] = new Map();

        // Map uses employeeId as key to keep them unique per day
        employeesByDate[dateKey].set(emp.employeeId, {
          id: emp.employeeId,
          name: `${emp.firstName} ${emp.lastName}`,
          // Pass the raw strings directly to avoid JS Date timezone shifting
          startDate: emp.startDate,
          endDate: emp.endDate
        });

        current.setDate(current.getDate() + 1);
        // Break if the shift somehow spans more than 2 days (sanity check)
        if (current.getDate() > shiftStart.getDate() + 2) break;
      }
    });

    // 5️⃣ Fetch Lottery docs if applicable
    let lotteryMap = {};
    if (useLotteryAdjustment) {
      const lotteryDocs = await Lottery.find({
        site,
        date: {
          $gte: fromBusinessDate,
          $lte: toBusinessDate
        }
      }).lean();
      lotteryMap = lotteryDocs.reduce((acc, curr) => {
        acc[curr.date] = curr;
        return acc;
      }, {});
    }

    // 6️⃣ Group Shift Totals by Date (Chicken Delight shifts are excluded)
    const byDate = {};
    for (const shift of shifts) {
      if (shift.isChickenDelight) continue
      const key = shift.businessDate;

      if (!byDate[key]) {
        byDate[key] = {
          canadian_cash_collected: 0,
          chequesCashedOut: 0,
          report_canadian_cash: 0,
          shiftOnlineTotal: 0,
          shiftInstantTotal: 0,
          shifts: 0,
        };
      }

      byDate[key].canadian_cash_collected += shift.canadian_cash_collected || 0;
      byDate[key].chequesCashedOut += shift.chequesCashedOut || 0;
      byDate[key].report_canadian_cash += shift.report_canadian_cash || 0;
      byDate[key].shiftOnlineTotal += shift.onlineLottoTotal || 0;
      byDate[key].shiftInstantTotal += shift.instantLottTotal || 0;
      byDate[key].shifts += 1;
    }

    // 7️⃣ Final Calculation logic
    const data = reports.map(r => {
      const dateStr = r.businessDate;
      const totals = byDate[dateStr] || {
        canadian_cash_collected: 0,
        chequesCashedOut: 0,
        report_canadian_cash: 0,
        shiftOnlineTotal: 0,
        shiftInstantTotal: 0,
        shifts: 0
      };

      // A. Calculate Adjusted Collected Cash (Actual)
      // We add manual adjustments from the report to the physical cash collected in shifts
      const adjustedCollected =
        totals.canadian_cash_collected +
        totals.chequesCashedOut +
        (r.unsettledPrepays || 0) +
        (r.handheldDebit || 0);

      // B. Calculate Adjusted Reported Cash (Expected)
      let adjustedReported = totals.report_canadian_cash;

      if (lotteryMap[dateStr]) {
        const lotto = lotteryMap[dateStr];

        const onlineOverShort = (totals.shiftOnlineTotal || 0) - (
          (lotto.onlineLottoTotal ?? 0) -
          (lotto.onlineCancellations || 0) -
          (lotto.onlineDiscounts || 0)
        );

        const scratchOverShort = (totals.shiftInstantTotal || 0) - (
          (lotto.instantLottTotal ?? 0) +
          (lotto.scratchFreeTickets ?? 0) +
          (lotto.oldScratchTickets ?? 0)
        );

        adjustedReported = totals.report_canadian_cash + onlineOverShort + scratchOverShort;
      }

      return {
        date: dateStr,
        // Calculation: (Physical Cash + Manual Adjustments) - (System Reported + Lottery Variances)
        overShort: adjustedCollected - adjustedReported,
        canadian_cash_collected: adjustedCollected,
        report_canadian_cash: adjustedReported,
        shifts: totals.shifts,
        notes: r.notes || '',
        employees: Array.from(employeesByDate[dateStr]?.values() || [])
      };
    });

    res.json(data);
  } catch (err) {
    console.error('Over/Short report error:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// // for payout comparision on dashboard
// router.get('/payables-comparison', async (req, res) => {
//   try {
//     const { site } = req.query
//     if (!site) {
//       return res.status(400).json({ error: 'site is required' })
//     }

//     // 1️⃣ Date range: past 10 days (normalized)
//     const end = new Date()
//     end.setHours(0, 0, 0, 0)

//     const start = new Date(end)
//     start.setDate(start.getDate() - 20)

//     // 2️⃣ Fetch submitted reports for site
//     const reports = await CashSummaryReport.find({
//       site,
//       submitted: true,
//       date: { $gte: start, $lte: end },
//     })
//       .sort({ date: 1 })
//       .lean()

//     if (!reports.length) {
//       return res.json([])
//     }

//     // 3️⃣ Build day ranges for querying shifts & payables
//     const dayRanges = reports.map(r => ({
//       start: r.date,
//       end: new Date(r.date.getTime() + 24 * 60 * 60 * 1000),
//     }))

//     // 4️⃣ Fetch POS shifts (CashSummary)
//     const shifts = await CashSummary.find({
//       site,
//       $or: dayRanges.map(r => ({
//         date: { $gte: r.start, $lt: r.end },
//       })),
//     }).lean()

//     // 5️⃣ Fetch internal payables
//     // 1️⃣ Get location for site (1:1 mapping)
//     const location = await Location.findOne({ stationName: site }, { _id: 1 }).lean()
//     if (!location) {
//       return res.json([]) // or throw error if this should never happen
//     }

//     // 2️⃣ Fetch internal till payables for that location
//     const payables = await Payable.find({
//       location: location._id,
//       paymentMethod: 'till',
//       createdAt: {
//         $gte: start,
//         $lt: new Date(end.getTime() + 24 * 60 * 60 * 1000),
//       },
//     }).lean()


//     // 6️⃣ Aggregate POS payouts by date
//     const posByDate = {}
//     for (const shift of shifts) {
//       const d = new Date(shift.date)
//       d.setHours(0, 0, 0, 0)
//       const key = d.toISOString()

//       if (!posByDate[key]) posByDate[key] = 0
//       posByDate[key] += shift.payouts || 0
//     }

//     // 7️⃣ Aggregate internal payables by date (TILL ONLY)
//     const internalByDate = {}

//     for (const p of payables) {
//       if (p.paymentMethod !== 'till') continue

//       const d = new Date(p.createdAt)
//       d.setHours(0, 0, 0, 0)
//       const key = d.toISOString()

//       if (!internalByDate[key]) {
//         internalByDate[key] = 0
//       }

//       internalByDate[key] += p.amount || 0
//     }

//     // 8️⃣ Build final chart data
//     const data = reports.map(r => {
//       const key = r.date.toISOString()

//       const posPayout = posByDate[key] || 0
//       const internalPayout = internalByDate[key] || 0

//       return {
//         date: r.date.toISOString().slice(0, 10), // YYYY-MM-DD
//         posPayout,
//         internalPayout,
//         difference: internalPayout - posPayout,
//       }
//     })
//     res.json(data)
//   } catch (err) {
//     console.error('Payables comparison error:', err)
//     res.status(500).json({ error: 'Failed to fetch payables comparison data' })
//   }
// })

router.get('/payables-comparison', async (req, res) => {
  try {
    const { site } = req.query;
    if (!site) return res.status(400).json({ error: 'site is required' });

    const locationInfo = await Location.findOne({ site }).lean();
    const sellsLottery = locationInfo?.sellsLottery || false;

    const timezone = locationInfo?.timezone || 'America/Toronto';
    const endBusinessDate = DateTime.now().setZone(timezone).minus({ days: 1 }).toFormat('yyyy-MM-dd');
    const startBusinessDate = DateTime.fromISO(endBusinessDate, { zone: timezone })
      .minus({ days: 20 })
      .toFormat('yyyy-MM-dd');

    const reports = await CashSummaryReport.find({
      site,
      submitted: true,
      businessDate: { $gte: startBusinessDate, $lte: endBusinessDate },
    }).sort({ businessDate: 1 }).lean();

    if (!reports.length) return res.json([]);

    const shifts = await CashSummary.find({
      site,
      businessDate: { $gte: startBusinessDate, $lte: endBusinessDate },
    }).lean();

    const payables = await Payable.find({
      location: locationInfo?._id,
      paymentMethod: 'till',
      date: { $gte: startBusinessDate, $lte: endBusinessDate },
    }).lean();

    let lotteryMap = {};
    if (sellsLottery) {
      const lotteryDocs = await Lottery.find({
        site,
        date: {
          $gte: startBusinessDate,
          $lte: endBusinessDate
        }
      }).lean();
      lotteryMap = lotteryDocs.reduce((acc, curr) => {
        acc[curr.date] = curr;
        return acc;
      }, {});
    }

    // 1️⃣ Aggregate Raw POS Payouts (Direct from shifts)
    const posByDate = {};
    for (const shift of shifts) {
      const key = shift.businessDate;
      if (!key) continue;

      // Use lottoPayout for sites that sell lottery, otherwise use payouts
      const payoutValue = sellsLottery 
        ? (shift.lottoPayout || 0) 
        : (shift.payouts || 0);

      posByDate[key] = (posByDate[key] || 0) + payoutValue;
    }

    // 2️⃣ Aggregate Payables Module entries
    const payablesModuleByDate = {};
    for (const p of payables) {
      if (!p.date) continue;
      payablesModuleByDate[p.date] = (payablesModuleByDate[p.date] || 0) + (p.amount || 0);
    }

    // 3️⃣ Build Final Data
    const data = reports.map(r => {
      const dateStr = r.businessDate;

      const rawPosPayout = posByDate[dateStr] || 0;
      let internalTotal = payablesModuleByDate[dateStr] || 0;

      // Add Lottery Actuals to the Internal side
      if (sellsLottery && lotteryMap[dateStr]) {
        const lotto = lotteryMap[dateStr];
        // Internal Records = (Payables Module) + (Lotto Payouts)
        internalTotal += (lotto.lottoPayout || 0);
      }

      return {
        date: dateStr,
        posPayout: rawPosPayout,
        internalPayout: internalTotal,
        difference: internalTotal - rawPosPayout,
      };
    });

    res.json(data);
  } catch (err) {
    console.error('Payables comparison error:', err);
    res.status(500).json({ error: 'Failed to fetch payables comparison data' });
  }
});

// 1. GET shifts by site & business date (YYYY-MM-DD)
router.get('/by-date', async (req, res) => {
  try {
    const { site, date } = req.query;
    if (!site || !date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'site and date parameters are required' });
    }

    const businessDate = String(date);

    // CashSummary.businessDate is the store-local calendar date. Query it
    // directly so this form does not depend on the browser or Linux UTC zone.
    const shifts = await CashSummary.find({
      site,
      businessDate,
    }).sort({ shift_number: 1 }).lean();

    // Check if Cash Summary Report is submitted for this business day.
    const report = await CashSummaryReport.findOne({ site, businessDate }).lean();

    const isSubmitted = !!(report && report.submitted);

    res.json({
      isSubmitted,
      shifts
    });
  } catch (err) {
    console.error('Fetch shifts by date error:', err);
    res.status(500).json({ error: 'Failed to fetch shifts for selected date' });
  }
});

// GET grouped daily cash summaries between 'from' and 'to' dates
router.get('/by-range', async (req, res) => {
  try {
    const { site, from, to } = req.query;
    if (!site || !from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
      return res.status(400).json({ error: 'site, from, and to parameters are required' });
    }

    const fromBusinessDate = String(from);
    const toBusinessDate = String(to);

    // 1. Fetch submitted CashSummaryReports by their explicit business date.
    const reports = await CashSummaryReport.find({
      site,
      businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate },
      submitted: true
    }).lean();

    const submittedDatesSet = new Set(
      reports.map(r => r.businessDate)
    );

    // 2. Fetch shifts by their explicit store-local business date
    const shifts = await CashSummary.find({
      site,
      businessDate: { $gte: fromBusinessDate, $lte: toBusinessDate }
    }).sort({ businessDate: -1, shift_number: 1 }).lean();

    // 3. Group shifts by their explicit business date
    const groupedMap = new Map();

    for (const shift of shifts) {
      const dateKey = shift.businessDate;

      if (!groupedMap.has(dateKey)) {
        groupedMap.set(dateKey, {
          date: dateKey,
          shift_numbers: [],
          canadian_cash_collected: 0,
          item_sales: 0,
          cash_back: 0,
          loyalty: 0,
          cpl_bulloch: 0,
          exempted_tax: 0,
          allReviewed: true,
          isSubmitted: submittedDatesSet.has(dateKey)
        });
      }

      const group = groupedMap.get(dateKey);
      group.shift_numbers.push(shift.shift_number);
      group.canadian_cash_collected += shift.canadian_cash_collected || 0;
      group.item_sales += shift.item_sales || 0;
      group.cash_back += shift.cash_back || 0;
      group.loyalty += shift.loyalty || 0;
      group.cpl_bulloch += shift.cpl_bulloch || 0;
      group.exempted_tax += shift.exempted_tax || 0;

      // Determine shift reviewed status:
      // Valid if explicitly marked reviewed OR if it contains legacy reported cash field
      const isShiftReviewed = Boolean(shift.reviewed) || shift.canadian_cash_collected !== undefined;

      if (!isShiftReviewed) {
        group.allReviewed = false;
      }
    }

    res.json(Array.from(groupedMap.values()));
  } catch (err) {
    console.error('Fetch shifts by range error:', err);
    res.status(500).json({ error: 'Failed to fetch shifts for date range' });
  }
});

// 2. BATCH POST/UPDATE route to handle whole day submission
// router.post('/batch', async (req, res) => {
//   try {
//     const { items } = req.body;
//     if (!Array.isArray(items) || items.length === 0) {
//       return res.status(400).json({ error: 'No shift data provided for submission' });
//     }

//     const bulkOperations = items.map((item) => {
//       const updatePayload = {
//         canadian_cash_collected: item.canadian_cash_collected ?? 0,
//         exempted_tax: item.exempted_tax ?? 0, // Always sets or defaults exempted_tax
//         reviewed: true
//       };

//       if (item.chequesCashedOut !== undefined) {
//         updatePayload.chequesCashedOut = item.chequesCashedOut;
//       }

//       if (item.isChickenDelight) {
//         updatePayload.tenders = item.tenders || [];
//         updatePayload.chickenDelightTips = item.chickenDelightTips ?? 0;
//         updatePayload.pinpadPhoto = item.pinpadPhoto || null;
//         updatePayload.isChickenDelight = true;
//       } else {
//         updatePayload.isChickenDelight = false;
//       }

//       return {
//         updateOne: {
//           filter: { _id: item._id },
//           update: { $set: updatePayload }
//         }
//       };
//     });

//     await CashSummary.bulkWrite(bulkOperations);
//     res.json({ success: true, count: items.length });
//   } catch (err) {
//     console.error('Batch update shifts error:', err);
//     res.status(500).json({ error: 'Failed to update daily cash summary shifts' });
//   }
// });
// 2. BATCH POST/UPDATE route to handle whole day submission & Safesheet integration
router.post('/batch', async (req, res) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'No shift data provided for submission' });
    }

    // Fetch existing documents from DB to access baseline values (like existing report_canadian_cash or raw canadianCash)
    const itemIds = items.map((i) => i._id).filter(Boolean);
    const existingDocs = await CashSummary.find({ _id: { $in: itemIds } }).lean();
    const existingDocsMap = new Map(existingDocs.map((doc) => [doc._id.toString(), doc]));

    // 1. Build bulk operations array with updated Chicken Delight logic
    const bulkOperations = items.map((item) => {
      const dbDoc = existingDocsMap.get(String(item._id)) || {};

      const updatePayload = {
        canadian_cash_collected: item.canadian_cash_collected ?? 0,
        exempted_tax: item.exempted_tax ?? 0,
        reviewed: true,
      };

      if (item.chequesCashedOut !== undefined) {
        updatePayload.chequesCashedOut = item.chequesCashedOut;
      }

      if (item.isChickenDelight) {
        const submittedTenders = Array.isArray(item.tenders) ? item.tenders : [];
        const tips = Number(item.chickenDelightTips) || 0;

        // Calculate sum of frontend tender values
        const frontendTendersSum = submittedTenders.reduce(
          (sum, t) => sum + (Number(t.value) || 0),
          0
        );

        // Determine baseline reported cash (prioritize raw canadianCash from SFT sync, fallback to DB report_canadian_cash)
        const baseCashReport =
          dbDoc.canadianCash ?? dbDoc.report_canadian_cash ?? item.report_canadian_cash ?? 0;

        // Formula: baseCashReport - (tendersSum - tips)
        const adjustedReportedCash = baseCashReport - (frontendTendersSum - tips);

        updatePayload.tenders = submittedTenders;
        updatePayload.chickenDelightTips = tips;
        updatePayload.pinpadPhoto = item.pinpadPhoto || null;
        updatePayload.isChickenDelight = true;
        updatePayload.report_canadian_cash = Math.round(adjustedReportedCash * 100) / 100;
      } else {
        updatePayload.isChickenDelight = false;
      }

      return {
        updateOne: {
          filter: { _id: item._id },
          update: { $set: updatePayload },
        },
      };
    });

    await CashSummary.bulkWrite(bulkOperations);
    const updatedDocs = await CashSummary.find({ _id: { $in: itemIds } }).lean();

    // 2. Resolve Site and Date context for Safesheet entry & CashSummaryReport
    let targetSite = items[0]?.site;
    let targetDateRaw = items[0]?.date;
    let targetBusinessDate = items[0]?.businessDate;

    if (!targetSite || !targetDateRaw || !targetBusinessDate) {
      const dbDoc = existingDocsMap.get(String(items[0]._id));
      if (dbDoc) {
        targetSite = targetSite || dbDoc.site;
        targetDateRaw = targetDateRaw || dbDoc.date;
        targetBusinessDate = targetBusinessDate || dbDoc.businessDate;
      }
    }

    if (targetSite && (targetBusinessDate || targetDateRaw)) {
      // Prefer the explicit store-local business date. The timestamp fallback
      // is retained only for pre-migration payloads that do not have it yet.
      let dateStr = typeof targetBusinessDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetBusinessDate)
        ? targetBusinessDate
        : '';
      if (!dateStr && typeof targetDateRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDateRaw)) {
        dateStr = targetDateRaw;
      } else {
        const d = dateStr ? null : new Date(targetDateRaw);
        if (d && Number.isNaN(d.getTime())) dateStr = '';
        if (d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        dateStr = `${y}-${m}-${day}`;
        }
      }

      const [yy, mm, dd] = dateStr.split('-').map(Number);
      
      // Normalized UTC start-of-day for index/query consistency across microservices
      const normalizedStart = new Date(Date.UTC(yy, mm - 1, dd));
      const start = new Date(yy, mm - 1, dd, 0, 0, 0, 0);
      const end = new Date(yy, mm - 1, dd + 1, 0, 0, 0, 0);

      // 3. Upsert CashSummaryReport document with default values
      await CashSummaryReport.findOneAndUpdate(
        { site: targetSite, businessDate: dateStr },
        {
          $setOnInsert: {
            site: targetSite,
            date: normalizedStart,
            businessDate: dateStr,
            submitted: false,
            notes: '',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );

      // 4. Aggregate total canadian_cash_collected for the entire site & day from DB
      const agg = await CashSummary.aggregate([
        { $match: { site: targetSite, businessDate: dateStr } },
        {
          $group: {
            _id: null,
            total: { $sum: { $ifNull: ['$canadian_cash_collected', 0] } },
          },
        },
      ]);

      const totalCanadianCashCollected =
        Math.round(Number(agg[0]?.total || 0) * 100) / 100;

      // 5. Find or create the Safesheet for this site
      let sheet = await Safesheet.findOne({ site: targetSite });
      if (!sheet) {
        sheet = await Safesheet.create({
          site: targetSite,
          initialBalance: 0,
          entries: [],
        });
      }

      const sameDay = (d) => d >= start && d < end;

      // Search for an existing "Daily Deposit" entry on that date
      const idx = (() => {
        for (let j = sheet.entries.length - 1; j >= 0; j--) {
          const e = sheet.entries[j];
          if (sameDay(new Date(e.date)) && e.description === 'Daily Deposit') {
            return j;
          }
        }
        return -1;
      })();

      const entryDate = dateFromYMDLocal(dateStr);

      if (idx >= 0) {
        // Update existing entry
        sheet.entries[idx].date = entryDate;
        sheet.entries[idx].description = 'Daily Deposit';
        sheet.entries[idx].cashIn = totalCanadianCashCollected;
        sheet.entries[idx].updatedAt = new Date();
      } else {
        // Add new entry
        sheet.entries.push({
          date: entryDate,
          description: 'Daily Deposit',
          cashIn: totalCanadianCashCollected,
        });
      }

      await sheet.save();
    }

    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-shift', success: true, statusCode: 200,
      source: 'cash-summary.form',
      message: `${updatedDocs.length} Cash Summary shifts updated${targetSite ? ` for ${targetSite}` : ''}${targetDateRaw ? ` on ${String(targetDateRaw).slice(0, 10)}` : ''}${targetSite && targetDateRaw ? '; daily Safesheet deposit synchronized' : ''}`,
      before: existingDocs, after: updatedDocs,
      bulk: { affectedCount: updatedDocs.length, truncated: updatedDocs.length > 25 },
      diffOptions: { maxChanges: 100, maxValueLength: 1500 },
    });

    res.json({ success: true, count: items.length });
  } catch (err) {
    console.error('Batch update shifts error:', err);
    res.status(500).json({ error: 'Failed to update daily cash summary shifts' });
  }
});

router.post('/', async (req, res) => {
  try {
    const userId = req.user._id;
    if (!userId) {
      return res.status(401).json({ error: 'User identification missing' });
    }

    const {
      site,
      shift_number,
      date,
      canadian_cash_collected,
      item_sales,
      cash_back,
      loyalty,
      cpl_bulloch,
      exempted_tax,
      payouts,
      chequesCashedOut,
      pinpadTotal,
      pinpadPhoto,
      isChickenDelight,
      chickenDelightTips, // 👈 Destructured frontend payload key
      tenders,          
    } = req.body || {}

    if (!shift_number) return res.status(400).json({ error: 'shift_number is required' })
    if (!date) return res.status(400).json({ error: 'date is required' })

    let values = {
      canadian_cash_collected: norm(canadian_cash_collected),
      item_sales: norm(item_sales),
      cash_back: norm(cash_back),
      loyalty: norm(loyalty),
      cpl_bulloch: norm(cpl_bulloch),
      report_canadian_cash: undefined,
      payouts: norm(payouts),
      chequesCashedOut: norm(chequesCashedOut),
    }

    let content = ''
    let parsed = {}

    // Enrich from Office SFTP API (HTTP proxy) instead of direct SFTP
    if (site && shift_number) {
      try {
        const url = new URL(`/api/sftp/receive/${encodeURIComponent(shift_number)}`, OFFICE_SFTP_API_BASE)
        url.searchParams.set('site', site)
        url.searchParams.set('type', 'sft')

        const resp = await fetchWithTimeout(url.toString())
        if (resp.ok) {
          const data = await resp.json()
          content = String(data?.content || '').replace(/^\uFEFF/, '')
          parsed = parseSftReport(content, site)

          values = {
            canadian_cash_collected: values.canadian_cash_collected, // keep user counted
            item_sales: parsed.itemSales ?? values.item_sales,
            cash_back: parsed.cashBack ?? values.cash_back,
            loyalty: parsed.couponsAccepted ?? values.loyalty,
            cpl_bulloch: parsed.dealGroupCplDiscounts ?? values.cpl_bulloch,
            report_canadian_cash: parsed.canadianCash ?? values.report_canadian_cash,
            payouts: parsed.payouts ?? values.payouts,
          }
        } else {
          const msg = await resp.text().catch(() => `HTTP ${resp.status}`)
          console.warn(`Office SFTP API returned ${resp.status}: ${msg}`)
        }
      } catch (e) {
        console.warn(`Office SFTP enrichment failed for site ${site}:`, e?.message || e)
      }
    } else {
      console.log("WARNING: Skipping Office SFTP enrichment due to missing site or shift_number")
    }

    // 💡 CHICKEN DELIGHT SPECIAL CALCULATIONS BLOCK
    let finalTenders = [
      { key: 'debit', value: norm(parsed.debit) },
      { key: 'visa', value: norm(parsed.visa) },
      { key: 'mastercard', value: norm(parsed.mastercard) },
      { key: 'amex', value: norm(parsed.amex) }
    ]

    const isCDShift = isChickenDelight === true

    if (isCDShift) {
      // 1. Map tenders array directly from frontend payload values using global norm helper
      if (Array.isArray(tenders)) {
        finalTenders = tenders.map(t => ({
          key: t.key,
          value: norm(t.value)
        }))
      }

      // 2. Calculate frontend tender sum
      const frontendTendersSum = finalTenders.reduce((sum, t) => sum + (t.value || 0), 0)
      
      // 3. Extract tips value safely
      const parsedTips = norm(chickenDelightTips) || 0

      // 4. Formula: baseCashReport - (tendersSum - tips)
      const baseCashReport = values.report_canadian_cash ?? 0
      values.report_canadian_cash = baseCashReport - (frontendTendersSum - parsedTips)
    }

    // Build the document USING enriched & adjusted values
    const doc = new CashSummary({
      site,
      shift_number: String(shift_number),
      date: new Date(date),
      createdBy: userId,
      isChickenDelight: isCDShift,
      chickenDelightTips: isCDShift ? norm(chickenDelightTips) : undefined, // 💾 Save tips value to DB
      pinpadTotal: isCDShift ? undefined : norm(pinpadTotal), 
      pinpadPhoto: typeof pinpadPhoto === 'string' ? pinpadPhoto : undefined,

      // existing primary fields (now enriched)
      canadian_cash_collected: values.canadian_cash_collected,
      item_sales: values.item_sales,
      cash_back: values.cash_back,
      loyalty: values.loyalty,
      cpl_bulloch: values.cpl_bulloch,
      report_canadian_cash: values.report_canadian_cash, 
      exempted_tax: isCDShift ? undefined : norm(exempted_tax), 
      payouts: norm(values.payouts),
      propaneSales: norm(parsed.propaneSales),
      bingoSales: norm(parsed.bingoSales),
      companyCoupon: norm(parsed.companyCoupon),

      // Updated dynamic array pairing mapping
      tenders: finalTenders,

      fuelGrades: parsed.fuelGrades
        ? Object.entries(parsed.fuelGrades).map(([gradeName, data]) => ({
          grade: gradeName,
          volume: norm(data.volume),
          amount: norm(data.amount)
        }))
        : [],

      arCustomers: Array.isArray(parsed.arCustomers)
        ? parsed.arCustomers.map((cust) => ({
          name: cust.name,
          incurred: norm(cust.incurred),
          paid: norm(cust.paid)
        }))
        : [],

      gst: norm(parsed.gst),
      pst: norm(parsed.pst),
      tobaccoCig: norm(parsed.tobaccoCig),
      tobaccoOthers: norm(parsed.tobaccoOthers),
      chequesCashedOut: isCDShift ? undefined : norm(chequesCashedOut), 

      // parsed SFT extras
      fuelSales: norm(parsed.fuelSales),
      dealGroupCplDiscounts: norm(parsed.dealGroupCplDiscounts),
      fuelPriceOverrides: norm(parsed.fuelPriceOverrides),
      parsedItemSales: norm(parsed.itemSales),
      depositTotal: norm(parsed.depositTotal),
      pennyRounding: norm(parsed.pennyRounding),
      totalSales: norm(parsed.totalSales),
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
      ...(typeof parsed.stationStart === 'string' ? { stationStart: parsed.stationStart } : {}),
      ...(typeof parsed.stationEnd === 'string' ? { stationEnd: parsed.stationEnd } : {}),
      lottoPayout: norm(parsed.lottoPayout),
      onlineLottoTotal: norm(parsed.onlineLottoTotal),
      instantLottTotal: norm(parsed.instantLottTotal),
      dataWave: norm(parsed.dataWave),
      feeDataWave: norm(parsed.feeDataWave),
      unsettledPrepays: norm(parsed.unsettledPrepays),
    })

    const saved = await doc.save()
    await upsertDailyDepositForSiteDate(site, date).catch(() => { })
    await logChange(req, {
      action: 'create', resourceType: 'cash-summary-shift', resourceId: saved._id,
      success: true, statusCode: 201, source: 'cash-summary.form',
      resourceLabel: `${saved.site} shift ${saved.shift_number} on ${new Date(saved.date).toISOString().slice(0, 10)}`,
      before: null, after: saved.toObject(),
      diffOptions: { maxChanges: 100, maxValueLength: 1500 },
    })
    res.status(201).json(saved)
  } catch (err) {
    console.error('CashSummary create error:', err)
    res.status(500).json({ error: err.message || 'Failed to save CashSummary' })
  }
})

function norm(v) {
  if (v === '' || v == null) return undefined
  const n = Number(v)
  return Number.isNaN(n) ? undefined : n
}

router.get('/', async (req, res) => {
  try {
    const { site } = req.query
    if (!site) {
      return res.status(400).json({ error: 'site query parameter is required' })
    }

    const docs = await CashSummary
      .find({ site })
      .sort({ date: -1, createdAt: -1 })
      .limit(80)
      .lean()

    res.json(docs)
  } catch (err) {
    console.error('CashSummary list error:', err)
    res.status(500).json({ error: 'Failed to fetch CashSummary list' })
  }
})

// Return lottery-specific sums for a given site + date (YYYY-MM-DD)
router.get('/lottery', async (req, res) => {
  try {
    const { site, date } = req.query || {}
    if (!site) return res.status(400).json({ error: 'site query parameter is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const businessDate = String(date)
    // Lottery and lottery-list both consume this endpoint. Use the explicit
    // store-local business date instead of reconstructing a server-local day.
    const csRows = await CashSummary.find({ site, businessDate }).lean()

    // Check for a user-saved Lottery entry for this site+date (YYYY-MM-DD)
    const ymdStr = String(date)
    let lotteryDoc = null
    try {
      lotteryDoc = await Lottery.findOne({ site, date: ymdStr }).lean()
    } catch (e) {
      // ignore lookup errors; we'll still return aggregated Bullock values
      console.warn('Lottery lookup failed', e?.message || e)
    }

    // Build response rows.
    // If a user-saved Lottery doc exists, prepend it (so frontend can populate saved values/images).
    // If no Lottery doc exists, remove lottery-related parsed fields from shift rows so the frontend
    // doesn't mistake parsed per-shift values for a saved lottery entry.
    let rows = []
    if (lotteryDoc) {
      rows.push({
        _id: lotteryDoc._id,
        site: lotteryDoc.site,
        date: lotteryDoc.date,
        lottoPayout: lotteryDoc.lottoPayout,
        onlineLottoTotal: lotteryDoc.onlineLottoTotal,
        onlineCancellations: lotteryDoc.onlineCancellations,
        onlineDiscounts: lotteryDoc.onlineDiscounts,
        instantLottTotal: lotteryDoc.instantLottTotal,
        scratchFreeTickets: lotteryDoc.scratchFreeTickets,
        oldScratchTickets: lotteryDoc.oldScratchTickets,
        dataWave: lotteryDoc.dataWave,
        feeDataWave: lotteryDoc.feeDataWave,
        onDemandFreeTickets: lotteryDoc.onDemandFreeTickets,
        onDemandCashPayout: lotteryDoc.onDemandCashPayout,
        scratchCashPayout: lotteryDoc.scratchCashPayout,
        vouchersRedeemed: lotteryDoc.vouchersRedeemed,
        images: Array.isArray(lotteryDoc.images) ? lotteryDoc.images : [],
        datawaveImages: Array.isArray(lotteryDoc.datawaveImages) ? lotteryDoc.datawaveImages : [],
      })
      // append raw CashSummary rows (they may include parsed lottery fields but frontend will prefer the saved lottery)
      rows.push(...csRows)
    } else {
      // strip lottery-specific keys from CashSummary rows to ensure frontend treats this as "no saved lottery"
      rows = csRows.map((r) => {
        const copy = { ...r }
        delete copy.lottoPayout
        delete copy.onlineLottoTotal
        delete copy.onlineCancellations
        delete copy.onlineDiscounts
        delete copy.instantLottTotal
        delete copy.scratchFreeTickets
        delete copy.oldScratchTickets
        delete copy.dataWave
        delete copy.feeDataWave
        delete copy.images
        delete copy.datawaveImages
        delete copy.onDemandFreeTickets
        delete copy.onDemandCashPayout
        delete copy.scratchCashPayout
        delete copy.vouchersRedeemed
        return copy
      })
    }

    const sum = (k) => csRows.reduce((a, r) => a + (typeof r[k] === 'number' ? r[k] : 0), 0)

    const totals = {
      count: csRows.length,
      onlineSales: sum('onlineLottoTotal'),
      scratchSales: sum('instantLottTotal'),
      // note: scratchFreeTickets is a user-entered field and not part of Bullock totals
      payouts: sum('lottoPayout'),
      dataWave: sum('dataWave'),
      feeDataWave: sum('feeDataWave'),
    }

    res.json({ site, date, rows, totals, lottery: lotteryDoc || null })
  } catch (err) {
    console.error('CashSummary lottery fetch error:', err)
    res.status(500).json({ error: 'Failed to fetch lottery totals' })
  }
})

// Create or update a saved Lottery entry for a site+date
router.post('/lottery', async (req, res) => {
  try {
    const { site, date, values, images, datawaveImages } = req.body || {}
    if (!site) return res.status(400).json({ error: 'site is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const payload = {
      site: String(site),
      date: String(date),
      lottoPayout: (values && typeof values.payouts === 'number') ? values.payouts : (values && typeof values.payout === 'number' ? values.payout : null),
      onlineLottoTotal: (values && typeof values.onlineSales === 'number') ? values.onlineSales : null,
      onlineCancellations: (values && typeof values.onlineCancellations === 'number') ? values.onlineCancellations : null,
      onlineDiscounts: (values && typeof values.onlineDiscounts === 'number') ? values.onlineDiscounts : null,
      vouchersRedeemed: (values && typeof values.vouchersRedeemed === 'number') ? values.vouchersRedeemed : null,
      instantLottTotal: (values && typeof values.scratchSales === 'number') ? values.scratchSales : null,
      scratchFreeTickets: (values && typeof values.scratchFreeTickets === 'number') ? values.scratchFreeTickets : null,
      oldScratchTickets: (values && typeof values.oldScratchTickets === 'number') ? values.oldScratchTickets : null,
      onDemandFreeTickets: (values && typeof values.onDemandFreeTickets === 'number') ? values.onDemandFreeTickets : null,
      onDemandCashPayout: (values && typeof values.onDemandCashPayout === 'number') ? values.onDemandCashPayout : null,
      scratchCashPayout: (values && typeof values.scratchCashPayout === 'number') ? values.scratchCashPayout : null,
      dataWave: (values && typeof values.dataWave === 'number') ? values.dataWave : null,
      feeDataWave: (values && typeof values.feeDataWave === 'number') ? values.feeDataWave : null,
      images: Array.isArray(images) ? images.map(String) : [],
      datawaveImages: Array.isArray(datawaveImages) ? datawaveImages.map(String) : [],
    }

    const before = await Lottery.findOne({ site: payload.site, date: payload.date }).lean()
    const updated = await Lottery.findOneAndUpdate(
      { site: payload.site, date: payload.date },
      { $set: payload },
      { upsert: true, new: true, runValidators: true }
    )

    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'lottery-summary', resourceId: updated._id,
      success: true, statusCode: 200, source: 'cash-summary.lottery',
      resourceLabel: `${payload.site} on ${payload.date}`, before, after: updated.toObject(),
      diffOptions: { maxChanges: 60, maxValueLength: 1500 },
    })
    res.status(200).json({ saved: true, lottery: updated })
  } catch (err) {
    console.error('Lottery save error:', err)
    res.status(500).json({ error: 'Failed to save lottery' })
  }
})

/* RETIRED: no local frontend caller. Kept commented for historical reference.
router.post('/submit/to/safesheet', async (req, res) => {
  try {
    const userId = req.user._id;
    if (!userId) {
      return res.status(401).json({ error: 'User identification missing' });
    }
    const { site, date } = req.body || {}
    if (!site) return res.status(400).json({ error: 'site is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const [yy, mm, dd] = String(date).split('-').map(Number)
    const start = new Date(yy, mm - 1, dd, 0, 0, 0, 0)
    const end = new Date(yy, mm - 1, dd + 1, 0, 0, 0, 0)

    // --- NEW: Lookup the site's province to determine if Manitoba ---
    let isManitoba = false;
    try {
      // Accessing your location database directly on the backend
      const loc = await Location.findOne({ site }).lean();
      isManitoba = loc?.province?.trim().toLowerCase() === 'manitoba';
    } catch (locErr) {
      console.error('Backend location lookup for province failed:', locErr?.message || locErr);
      isManitoba = false; // Fallback safely
    }

    // Aggregate total canadian_cash_collected for the site/day
    const agg = await CashSummary.aggregate([
      { $match: { site, date: { $gte: start, $lt: end } } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$canadian_cash_collected', 0] } } } },
    ])
    const totalCanadianCashCollected = Math.round(Number(agg[0]?.total || 0) * 100) / 100

    // Mark summaries as submitted (optional)
    await CashSummary.updateMany(
      { site, date: { $gte: start, $lt: end } },
      { $set: { submitted: true } }
    )

    // Find or create Safesheet for site
    let sheet = await Safesheet.findOne({ site })
    if (!sheet) {
      sheet = await Safesheet.create({ site, initialBalance: 0, entries: [] })
    }

    // Upsert a single entry for that calendar day, specifically "Daily Deposit"
    const sameDay = (d) => d >= start && d < end

    // Prefer the most recent "Daily Deposit" on that date
    const idx = (() => {
      for (let j = sheet.entries.length - 1; j >= 0; j--) {
        const e = sheet.entries[j]
        if (sameDay(new Date(e.date)) && e.description === 'Daily Deposit') return j
      }
      return -1
    })()

    const entryDate = dateFromYMDLocal(date)

    if (idx >= 0) {
      sheet.entries[idx].date = entryDate
      sheet.entries[idx].description = 'Daily Deposit'
      sheet.entries[idx].cashIn = totalCanadianCashCollected
      sheet.entries[idx].updatedAt = new Date()
    } else {
      sheet.entries.push({
        date: entryDate,
        description: 'Daily Deposit',
        cashIn: totalCanadianCashCollected,
      })
    }

    await sheet.save()

    await CashSummaryReport.findOneAndUpdate(
      { site, date: start }, // normalized day start
      { $set: { site, date: start, businessDate: String(date), submitted: true, submittedAt: new Date(), submittedBy: userId } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )

    // Respond to client first
    const entryId = idx >= 0 ? sheet.entries[idx]._id : sheet.entries[sheet.entries.length - 1]._id
    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-report',
      success: true, statusCode: 200, source: 'cash-summary.report',
      message: `Cash Summary for ${site} on ${date} submitted; Safesheet daily deposit set to ${totalCanadianCashCollected.toFixed(2)} and report delivery processing started`,
      changes: [
        { operation: 'replace', path: 'submitted', before: false, after: true },
        { operation: idx >= 0 ? 'replace' : 'add', path: 'safesheet.dailyDeposit', after: totalCanadianCashCollected },
        { operation: 'add', path: 'reportDelivery.status', after: 'processing-started' },
      ],
      changeSummary: { added: idx >= 0 ? 1 : 2, removed: 0, replaced: idx >= 0 ? 2 : 1, total: 3 },
      bulk: { affectedCount: 1, truncated: false },
    })
    res.json({ site, date, cashIn: totalCanadianCashCollected, entryId })

      // Background: generate PDFs and email them with optional deposit slip image
      ; (async () => {
        try {
          // Load notes for this site+day and pass into PDF
          const reportForPdf = await CashSummaryReport.findOne({ site, date: start }).lean()
          const notes = reportForPdf?.notes || ''

          // Cash Summary PDF
          const cashSummaryPdf = await generateCashSummaryPdf({ site, date, isManitoba })

          // Shift Reports PDF (all shifts for the date)
          const shiftReportsPdf = await generateShiftReportsPdf({ site, date })

          // Bank Deposit Slip image (for entries on that date with photo and cashDepositBank > 0)
          const depositSlip = await getDepositSlipAttachment(req, site, start, end)
          //Lottery images pdf
          const origin = (CDN_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')

          const lotteryImagesPdf = await generateLotteryImagesPdf({ site, date, origin })
          const attachments = [
            {
              filename: `Cash-Summary-${site}-${date}.pdf`,
              content: cashSummaryPdf,
              contentType: 'application/pdf',
            }
          ]

          if (lotteryImagesPdf) {
            attachments.push({
              filename: `Lottery-Datawave-Images-${site}-${date}.pdf`,
              content: lotteryImagesPdf,
              contentType: 'application/pdf',
            })
          }

          if (shiftReportsPdf) {
            attachments.push({
              filename: `Shift-Reports-${site}-${date}.pdf`,
              content: shiftReportsPdf,
              contentType: 'application/pdf',
            })
          }

          if (site === 'Wavers West' || site === 'Wavers East') {
            try {
              const eodWaversPdf = await generateEodReportPdf({ site, date, isManitoba });
              attachments.push({
                filename: `End-of-Day-Report-${site}-${date}.pdf`,
                content: eodWaversPdf,
                contentType: 'application/pdf',
              });
            } catch (eodErr) {
              console.error('Failed generating customized Wavers EOD report attachment:', eodErr.message);
            }
            // Chicken Delight EOD Report - ONLY for Wavers West
            if (site === 'Wavers West') {
              try {
                const eodChickenDelightPdf = await generateChickenDelightEodReportPdf({ site, date });
                attachments.push({
                  filename: `Chicken-Delight-End-of-Day-Report-${site}-${date}.pdf`,
                  content: eodChickenDelightPdf,
                  contentType: 'application/pdf',
                });
              } catch (cdErr) {
                console.error('Failed generating Chicken Delight EOD report attachment:', cdErr.message);
              }
            }
          }

          if (depositSlip) attachments.push(depositSlip)

          let cc = ['mohammad@gen7fuel.com', 'daksh@gen7fuel.com'];

          const SITE_CC_MAP = {
            Oliver: ['ZBaptiste@oib.ca'],
            Osoyoos: ['ZBaptiste@oib.ca'],
            'Wavers West': ['office@wavers.ca'],
            'Wavers East': ['manager@boncommunitystore.ca'],
          };

          if (SITE_CC_MAP[site]) {
            cc.push(...SITE_CC_MAP[site]);
          }
          const serializedAttachments = await Promise.all(
            attachments.map(async (att) => ({
              filename: att.filename,
              content: await attachmentContentToBase64(att.content),
              encoding: 'base64',
              contentType: att.contentType,
            }))
          )
          await emailQueue.add('sendCashSummaryEmail', {
            to: CASH_SUMMARY_EMAILS.join(','),
            cc,
            // to: 'daksh@gen7fuel.com',
            subject: `Daily Report – ${site} – ${date}`,
            text: `Attached are the Cash Summary${shiftReportsPdf ? ', Shift Reports' : ''}${depositSlip ? ' and Bank Deposit Slip' : ''} for ${site} on ${date}.`,
            attachments: serializedAttachments,
          })

          console.log(
            'Cash Summary email sent:',
            site,
            date,
            `[attachments: summary${shiftReportsPdf ? ', shifts' : ''}${depositSlip ? ', deposit-slip' : ''}]`
          )
        } catch (e) {
          console.error('Cash Summary email/PDF failed:', e?.message || e)
        }
      })()
  } catch (err) {
    console.error('CashSummary submit error:', err)
    return res.status(500).json({ error: 'Failed to submit' })
  }
})
*/

function startEndOfYmd(ymd) {
  const [yy, mm, dd] = String(ymd).split('-').map(Number)
  const start = new Date(yy, (mm || 1) - 1, dd || 1, 0, 0, 0, 0)
  const end = new Date(yy, (mm || 1) - 1, (dd || 1) + 1, 0, 0, 0, 0)
  return { start, end }
}

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = []
    stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}

async function attachmentContentToBase64(content) {
  if (Buffer.isBuffer(content)) return content.toString('base64')
  if (content && typeof content.pipe === 'function') {
    return (await streamToBuffer(content)).toString('base64')
  }
  return content
}

router.get('/report', async (req, res) => {
  try {
    const { site, date } = req.query
    if (!site) return res.status(400).json({ error: 'site is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const rows = await CashSummary.find({
      site,
      businessDate: String(date),
    })
      .sort({ shift_number: 1 })
      .lean()

    const regularRows = rows.filter(r => !r.isChickenDelight)
    const cdRows = rows.filter(r => r.isChickenDelight)

    const sum = (k, arr) => arr.reduce((a, r) => a + (typeof r[k] === 'number' ? r[k] : 0), 0)
    const totals = {
      count: regularRows.length,
      canadian_cash_collected: sum('canadian_cash_collected', regularRows),
      item_sales: sum('item_sales', regularRows),
      cash_back: sum('cash_back', regularRows),
      loyalty: sum('loyalty', regularRows),
      cpl_bulloch: sum('cpl_bulloch', regularRows),
      exempted_tax: sum('exempted_tax', regularRows),
      report_canadian_cash: sum('report_canadian_cash', regularRows),
      payouts: regularRows.reduce((a, r) => a + (r.payouts || 0), 0),
      chequesCashedOut: sum('chequesCashedOut', regularRows),
      voidedTransactionsAmount: sum('voidedTransactionsAmount', regularRows),
    }

    // 🌟 Updated to sum your explicit DB tips parameter directly
    const chickenDelightTip = cdRows.reduce(
      (acc, r) => acc + (r.chickenDelightTips ?? 0),
      0
    )

    const [location, lotteryDoc] = await Promise.all([
      Location.findOne({ $or: [{ stationName: site }, { site }] }, { sellsLottery: 1 }).lean(),
      Lottery.findOne({ site, date: String(date) }, { _id: 1 }).lean(),
    ])
    const missingCashRows = rows.filter((r) => typeof r.canadian_cash_collected !== 'number')
    const unreviewedRows = rows.filter((r) => !r.reviewed)
    const readiness = {
      canViewReport:
        rows.length > 0 &&
        missingCashRows.length === 0 &&
        unreviewedRows.length === 0 &&
        (!(location?.sellsLottery) || Boolean(lotteryDoc)),
      shiftIssues: {
        hasShifts: rows.length > 0,
        missingCashShiftNumbers: missingCashRows.map((r) => r.shift_number).filter(Boolean),
        unreviewedShiftNumbers: unreviewedRows.map((r) => r.shift_number).filter(Boolean),
      },
      lotteryIssue: {
        sellsLottery: Boolean(location?.sellsLottery),
        hasLottery: Boolean(lotteryDoc),
      },
    }

    // Fetch or create the single report for site+day (normalized date)
    const reportDoc = await CashSummaryReport.findOne({ site, businessDate: String(date) }).lean()

    res.json({
      site,
      date,
      rows,
      totals,
      chickenDelightTip,
      report: reportDoc || null, // contains notes + submitted
      readiness,
    })
  } catch (err) {
    console.error('CashSummary report error:', err)
    res.status(500).json({ error: 'Failed to fetch report' })
  }
})

async function saveCashSummaryReportFields({ site, date, fields }) {
  if (!site) {
    const err = new Error('site is required')
    err.status = 400
    throw err
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    const err = new Error('date (YYYY-MM-DD) is required')
    err.status = 400
    throw err
  }

  const { start } = startEndOfYmd(date)
  const businessDate = String(date)
  const before = await CashSummaryReport.findOne({ site, businessDate }).lean()
  const doc = await CashSummaryReport.findOneAndUpdate(
    { site, businessDate },
    { $set: { site, date: start, businessDate, ...fields } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean()
  return { before, doc }
}

router.put('/report/notes', async (req, res) => {
  try {
    const { site, date, notes = '' } = req.body || {}
    if (typeof notes !== 'string') return res.status(400).json({ error: 'notes must be a string' })
    const { before, doc } = await saveCashSummaryReportFields({ site, date, fields: { notes } })
    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'cash-summary-report', resourceId: doc._id,
      success: true, statusCode: 200, source: 'cash-summary.report',
      resourceLabel: `${site} on ${date}`, before, after: doc,
    })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary report notes save error:', err)
    res.status(err.status || 500).json({ error: err.message || 'Failed to save report notes' })
  }
})

router.put('/report/unsettled-prepays', async (req, res) => {
  try {
    const { site, date, unsettledPrepays } = req.body || {}
    const value = norm(unsettledPrepays)
    if (value === undefined) return res.status(400).json({ error: 'unsettledPrepays must be a number' })
    const { before, doc } = await saveCashSummaryReportFields({ site, date, fields: { unsettledPrepays: value } })
    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'cash-summary-report', resourceId: doc._id,
      success: true, statusCode: 200, source: 'cash-summary.report',
      resourceLabel: `${site} on ${date}`, before, after: doc,
    })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary report unsettled prepays save error:', err)
    res.status(err.status || 500).json({ error: err.message || 'Failed to save unsettled prepays' })
  }
})

router.put('/report/handheld-debit', async (req, res) => {
  try {
    const { site, date, handheldDebit } = req.body || {}
    const value = norm(handheldDebit)
    if (value === undefined) return res.status(400).json({ error: 'handheldDebit must be a number' })
    const { before, doc } = await saveCashSummaryReportFields({ site, date, fields: { handheldDebit: value } })
    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'cash-summary-report', resourceId: doc._id,
      success: true, statusCode: 200, source: 'cash-summary.report',
      resourceLabel: `${site} on ${date}`, before, after: doc,
    })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary report handheld debit save error:', err)
    res.status(err.status || 500).json({ error: err.message || 'Failed to save handheld debit' })
  }
})

router.put('/report/submitted', async (req, res) => {
  try {
    const { site, date, submitted } = req.body || {}

    if (typeof submitted !== 'boolean') {
      return res.status(400).json({ error: 'submitted must be a boolean' })
    }

    const { before, doc } = await saveCashSummaryReportFields({
      site,
      date,
      fields: { submitted }
    })

    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'cash-summary-report', resourceId: doc._id,
      success: true, statusCode: 200, source: 'cash-summary.report',
      message: `Cash Summary report for ${site} on ${date} ${submitted ? 'submitted' : 'unlocked'}`,
      before, after: doc,
    })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary report submitted update error:', err)
    res.status(err.status || 500).json({ error: err.message || 'Failed to update report submitted status' })
  }
})

router.put('/report', async (req, res) => {
  try {
    const { site, date, notes = '', submitted, unsettledPrepays, handheldDebit } = req.body || {}
    if (!site) return res.status(400).json({ error: 'site is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const { start } = startEndOfYmd(date)
    const before = await CashSummaryReport.findOne({ site, date: start }).lean()
    // Build $set payload only for provided fields
    const setPayload = { site, date: start, businessDate: String(date) }
    if (typeof notes === 'string') setPayload.notes = notes
    const prepayNum = norm(unsettledPrepays)
    if (prepayNum !== undefined) setPayload.unsettledPrepays = prepayNum
    const handheldNum = norm(handheldDebit)
    if (handheldNum !== undefined) setPayload.handheldDebit = handheldNum
    if (typeof submitted === 'boolean') {
      setPayload.submitted = submitted
      setPayload.submittedAt = submitted ? new Date() : undefined
    }

    const doc = await CashSummaryReport.findOneAndUpdate(
      { site, date: start },
      { $set: setPayload },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean()

    await logChange(req, {
      action: before ? 'update' : 'create', resourceType: 'cash-summary-report', resourceId: doc._id,
      success: true, statusCode: 200, source: 'cash-summary.report',
      resourceLabel: `${site} on ${date}`, before, after: doc,
    })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary report upsert error:', err)
    res.status(500).json({ error: 'Failed to save report notes' })
  }
})

/* RETIRED: no local frontend caller. Kept commented for historical reference.
router.post('/submit', async (req, res) => {
  try {
    const { site, date } = req.body || {}
    if (!site) return res.status(400).json({ error: 'site is required' })
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' })
    }

    const [yy, mm, dd] = String(date).split('-').map(Number)
    const start = new Date(yy, mm - 1, dd, 0, 0, 0, 0) // local midnight
    const end = new Date(yy, mm - 1, dd + 1, 0, 0, 0, 0)

    const result = await CashSummary.updateMany(
      { site, date: { $gte: start, $lt: end } },
      { $set: { submitted: true } }
    )

    const matched = result.matchedCount ?? result.n
    const modified = result.modifiedCount ?? result.nModified
    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-shift', success: true, statusCode: 200,
      source: 'cash-summary.report',
      message: `${modified || 0} of ${matched || 0} Cash Summary shifts submitted for ${site} on ${date}`,
      changes: [{ operation: 'replace', path: 'submitted', before: false, after: true }],
      changeSummary: { added: 0, removed: 0, replaced: 1, total: 1 },
      bulk: { affectedCount: modified || 0, truncated: true },
    })
    res.json({
      matched,
      modified,
    })
  } catch (err) {
    console.error('CashSummary submit error:', err)
    res.status(500).json({ error: 'Failed to submit' })
  }
})
*/

router.get('/payouts-check', async (req, res) => {
  const { site, date } = req.query
  if (!site || !date) return res.status(400).json({ error: 'site and date required' })

  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date must use YYYY-MM-DD format' })
    }
    const businessDate = String(date)

    const location = await Location.findOne({ site }).lean()

    const [shiftAgg] = await CashSummary.aggregate([
      { $match: { site, businessDate } },
      {
        $group: {
          _id: null,
          total: { $sum: { $ifNull: ['$payouts', 0] } },
          lotteryTotal: { $sum: { $ifNull: ['$lottoPayout', 0] } },
        },
      },
    ])

    let payablesTotal = 0
    if (location) {
      const [payableAgg] = await Payable.aggregate([
        { $match: { location: location._id, paymentMethod: 'till', date: date } },
        { $group: { _id: null, total: { $sum: { $ifNull: ['$amount', 0] } } } },
      ])
      payablesTotal = payableAgg?.total ?? 0
    }

    const lotteryPayouts = location?.sellsLottery ? (shiftAgg?.lotteryTotal ?? 0) : 0
    const shiftsPayoutsTotal = (shiftAgg?.total ?? 0) - lotteryPayouts
    const match = Math.round(shiftsPayoutsTotal * 100) === Math.round(payablesTotal * 100)

    res.json({ shiftsPayoutsTotal, payablesTotal, match })
  } catch (err) {
    console.error('Payouts check error:', err)
    res.status(500).json({ error: 'Failed to check payouts totals' })
  }
})

/* RETIRED: no local frontend caller. Kept commented for historical reference.
router.get('/ar-check-range', async (req, res) => {
  const { site, from, to } = req.query
  if (!site || !from || !to) return res.status(400).json({ error: 'site, from, and to are required' })

  try {
    const location = await Location.findOne({ site }, { timezone: 1 }).lean()
    const tz = location?.timezone || 'America/Toronto'

    const csStart = new Date(from); csStart.setUTCHours(0, 0, 0, 0)
    const csEnd = new Date(to); csEnd.setUTCHours(23, 59, 59, 999)
    const txStart = DateTime.fromISO(from, { zone: tz }).startOf('day').toJSDate()
    const txEnd = DateTime.fromISO(to, { zone: tz }).endOf('day').toJSDate()

    const [csRows, txRows] = await Promise.all([
      CashSummary.aggregate([
        { $match: { site, date: { $gte: csStart, $lte: csEnd } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'UTC' } },
            arIncurredTotal: { $sum: { $ifNull: ['$arIncurred', 0] } },
          },
        },
      ]),
      Transactions.aggregate([
        {
          $match: {
            stationName: site,
            deletedAt: null,
            $or: [
              { dateStr: { $gte: from, $lte: to } },
              { dateStr: { $exists: false }, date: { $gte: txStart, $lte: txEnd } },
            ],
          },
        },
        {
          $group: {
            _id: { $ifNull: ['$dateStr', { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: tz } }] },
            transactionsTotal: { $sum: { $ifNull: ['$amount', 0] } },
          },
        },
      ]),
    ])

    const csMap = Object.fromEntries(csRows.map((r) => [r._id, r.arIncurredTotal]))
    const txMap = Object.fromEntries(txRows.map((r) => [r._id, r.transactionsTotal]))

    const days = []
    let current = DateTime.fromISO(from, { zone: 'UTC' }).startOf('day')
    const last = DateTime.fromISO(to, { zone: 'UTC' }).startOf('day')
    while (current <= last) {
      const dateStr = current.toFormat('yyyy-MM-dd')
      const ar = Math.round((csMap[dateStr] ?? 0) * 100) / 100
      const tx = Math.round((txMap[dateStr] ?? 0) * 100) / 100
      const match = Math.round(ar * 100) === Math.round(tx * 100)
      const direction = match ? 'ok' : tx < ar ? 'hub' : 'bulloch'
      days.push({ date: dateStr, arIncurredTotal: ar, transactionsTotal: tx, match, direction })
      current = current.plus({ days: 1 })
    }

    res.json(days)
  } catch (err) {
    console.error('AR check range error:', err)
    res.status(500).json({ error: 'Failed to check AR totals' })
  }
})
*/

// router.get('/ar-check', async (req, res) => {
//   const { site, date } = req.query
//   if (!site || !date) return res.status(400).json({ error: 'site and date required' })

//   try {
//     const start = new Date(date); start.setUTCHours(0, 0, 0, 0)
//     const end = new Date(date); end.setUTCHours(23, 59, 59, 999)

//     const shiftRows = await CashSummary.aggregate([
//       { $match: { site, date: { $gte: start, $lte: end } } },
//       {
//         $group: {
//           _id: { $substr: [{ $ifNull: ['$shift_number', ''] }, 0, 1] },
//           total: { $sum: { $ifNull: ['$arIncurred', 0] } },
//         },
//       },
//     ])

//     // Transactions are stored as exact submission timestamps in UTC, so we must
//     // query using the site's local timezone day boundaries, not UTC midnight.
//     // Fallback branch covers PO docs (and all Kardpoll docs) that predate the
//     // dateStr migration and don't have a dateStr field yet.
//     const location = await Location.findOne({ site }, { timezone: 1 }).lean()
//     const tz = location?.timezone || 'America/Toronto'
//     const txStart = DateTime.fromISO(date, { zone: tz }).startOf('day').toJSDate()
//     const txEnd = DateTime.fromISO(date, { zone: tz }).endOf('day').toJSDate()

//     const transactionRows = await Transactions.aggregate([
//       {
//         $match: {
//           stationName: site,
//           deletedAt: null,
//           $or: [
//             { dateStr: date },
//             { dateStr: { $exists: false }, date: { $gte: txStart, $lte: txEnd } },
//           ],
//         },
//       },
//       {
//         $group: {
//           _id: { $toString: { $ifNull: ['$register', 'Unassigned'] } },
//           total: { $sum: { $ifNull: ['$amount', 0] } },
//         },
//       },
//     ])

//     const byRegisterMap = new Map()
//     for (const row of shiftRows) {
//       const register = /^[1-4]$/.test(String(row._id || '')) ? String(row._id) : 'Unassigned'
//       byRegisterMap.set(register, { register, arIncurredTotal: row.total ?? 0, transactionsTotal: 0 })
//     }
//     for (const row of transactionRows) {
//       const register = row._id && row._id !== '' ? String(row._id) : 'Unassigned'
//       const existing = byRegisterMap.get(register) || { register, arIncurredTotal: 0, transactionsTotal: 0 }
//       existing.transactionsTotal = row.total ?? 0
//       byRegisterMap.set(register, existing)
//     }

//     const byRegister = Array.from(byRegisterMap.values())
//       .map((r) => ({
//         register: r.register,
//         arIncurredTotal: Math.round((r.arIncurredTotal ?? 0) * 100) / 100,
//         transactionsTotal: Math.round((r.transactionsTotal ?? 0) * 100) / 100,
//         match: Math.round((r.arIncurredTotal ?? 0) * 100) === Math.round((r.transactionsTotal ?? 0) * 100),
//       }))
//       .sort((a, b) => a.register.localeCompare(b.register, undefined, { numeric: true }))

//     const arIncurredTotal = byRegister.reduce((sum, r) => sum + r.arIncurredTotal, 0)
//     const transactionsTotal = byRegister.reduce((sum, r) => sum + r.transactionsTotal, 0)
//     const match = Math.round(arIncurredTotal * 100) === Math.round(transactionsTotal * 100)

//     res.json({
//       arIncurredTotal: Math.round(arIncurredTotal * 100) / 100,
//       transactionsTotal: Math.round(transactionsTotal * 100) / 100,
//       match,
//       byRegister,
//     })
//   } catch (err) {
//     console.error('AR check error:', err)
//     res.status(500).json({ error: 'Failed to check AR totals' })
//   }
// })

// Monthly A/R paid report for the two Wavers sites — every A/R customer entry
// with a non-zero `paid` amount, grouped by site. Consumed by Desk's
// "A/R Paid Report" page, which renders the .docx client-side.
//
// MUST stay above router.get('/:id') below, or Express hands 'ar-paid-report'
// to findById and the request 500s on a CastError.
router.get('/ar-check', async (req, res) => {
  const { site, date } = req.query
  if (!site || !date) return res.status(400).json({ error: 'site and date required' })

  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'date must use YYYY-MM-DD format' })
    }

    // 1. Fetch POS Cash Summary documents
    const cashSummaries = await CashSummary.find(
      { site, businessDate: String(date) },
      { shift_number: 1, arCustomers: 1, arIncurred: 1 }
    ).lean()

    const extractRegister = (shiftStr) => {
      const s = String(shiftStr || '').trim()
      if (/^[1-4]/.test(s)) return s.charAt(0)
      return 'Unassigned'
    }

    const posEntries = []
    for (const doc of cashSummaries) {
      const register = extractRegister(doc.shift_number)
      if (Array.isArray(doc.arCustomers)) {
        for (const item of doc.arCustomers) {
          if (item && item.name && (item.incurred || 0) > 0) {
            posEntries.push({
              register,
              customerName: String(item.name).trim(),
              incurred: Number(item.incurred) || 0,
            })
          }
        }
      }
    }

    // 2. Fetch Hub Transactions
    const location = await Location.findOne({ site }, { timezone: 1 }).lean()
    const tz = location?.timezone || 'America/Toronto'
    const txStart = DateTime.fromISO(date, { zone: tz }).startOf('day').toJSDate()
    const txEnd = DateTime.fromISO(date, { zone: tz }).endOf('day').toJSDate()

    const hubEntries = await Transactions.aggregate([
      {
        $match: {
          stationName: site,
          deletedAt: null,
          $or: [
            { dateStr: date },
            { dateStr: { $exists: false }, date: { $gte: txStart, $lte: txEnd } },
          ],
        },
      },
      {
        $group: {
          _id: {
            register: { $toString: { $ifNull: ['$register', 'Unassigned'] } },
            customerName: { $trim: { input: { $ifNull: ['$customerName', 'Unknown'] } } },
          },
          total: { $sum: { $ifNull: ['$amount', 0] } },
        },
      },
    ])

    const normalize = (str) => str.toLowerCase().replace(/[^a-z0-9]/g, '')

    // 3. Build strict structure: Map<Register, Map<CustomerKey, Record>>
    const registerMap = new Map()

    const getOrCreateRegister = (reg) => {
      const regKey = reg && reg !== '' ? reg : 'Unassigned'
      if (!registerMap.has(regKey)) {
        registerMap.set(regKey, new Map())
      }
      return registerMap.get(regKey)
    }

    // Populate POS (Left Side) strictly in its own register map
    for (const item of posEntries) {
      const custMap = getOrCreateRegister(item.register)
      const normName = normalize(item.customerName)

      let existingKey = Array.from(custMap.keys()).find(
        (k) => k === normName || k.startsWith(normName) || normName.startsWith(k)
      )

      if (!existingKey) {
        existingKey = normName
        custMap.set(existingKey, {
          posCustomerName: item.customerName,
          hubCustomerName: null,
          arIncurredTotal: 0,
          transactionsTotal: 0,
        })
      }

      const record = custMap.get(existingKey)
      record.arIncurredTotal += item.incurred
    }

    // Populate Hub (Right Side) strictly in ITS specified register map
    for (const row of hubEntries) {
      const regKey = row._id.register && row._id.register !== '' ? String(row._id.register) : 'Unassigned'
      const custMap = getOrCreateRegister(regKey)
      const rawName = row._id.customerName || 'Unknown'
      const normName = normalize(rawName)

      // Search ONLY within this specific register
      let existingKey = Array.from(custMap.keys()).find(
        (k) => k === normName || k.startsWith(normName) || normName.startsWith(k)
      )

      if (!existingKey) {
        existingKey = normName
        custMap.set(existingKey, {
          posCustomerName: null,
          hubCustomerName: rawName,
          arIncurredTotal: 0,
          transactionsTotal: 0,
        })
      }

      const record = custMap.get(existingKey)
      if (!record.hubCustomerName) {
        record.hubCustomerName = rawName
      }
      record.transactionsTotal += row.total ?? 0
    }

    // 4. Transform output data
    const byRegister = Array.from(registerMap.entries()).map(([register, custMap]) => {
      const customers = Array.from(custMap.values()).map((c) => {
        const arIncurredTotal = Math.round((c.arIncurredTotal || 0) * 100) / 100
        const transactionsTotal = Math.round((c.transactionsTotal || 0) * 100) / 100
        const diff = Math.round((transactionsTotal - arIncurredTotal) * 100) / 100

        return {
          customerName: c.posCustomerName || c.hubCustomerName || 'Unknown',
          posCustomerName: c.posCustomerName || '—',
          hubCustomerName: c.hubCustomerName || '—',
          arIncurredTotal,
          transactionsTotal,
          diff,
          match: arIncurredTotal === transactionsTotal,
        }
      }).sort((a, b) => a.customerName.localeCompare(b.customerName))

      const regArIncurred = customers.reduce((sum, c) => sum + c.arIncurredTotal, 0)
      const regTxTotal = customers.reduce((sum, c) => sum + c.transactionsTotal, 0)

      return {
        register,
        arIncurredTotal: Math.round(regArIncurred * 100) / 100,
        transactionsTotal: Math.round(regTxTotal * 100) / 100,
        match: Math.round(regArIncurred * 100) === Math.round(regTxTotal * 100),
        customers,
      }
    }).sort((a, b) => a.register.localeCompare(b.register, undefined, { numeric: true }))

    const arIncurredTotal = byRegister.reduce((sum, r) => sum + r.arIncurredTotal, 0)
    const transactionsTotal = byRegister.reduce((sum, r) => sum + r.transactionsTotal, 0)
    const match = Math.round(arIncurredTotal * 100) === Math.round(transactionsTotal * 100)

    res.json({
      arIncurredTotal: Math.round(arIncurredTotal * 100) / 100,
      transactionsTotal: Math.round(transactionsTotal * 100) / 100,
      match,
      byRegister,
    })
  } catch (err) {
    console.error('AR check error:', err)
    res.status(500).json({ error: 'Failed to check AR totals' })
  }
})

/* RETIRED: no local frontend caller. Kept commented for historical reference.
router.get('/ar-paid-report', async (req, res) => {
  try {
    const month = String(req.query.month || '')

    if (!MONTH_RE.test(month)) {
      return res.status(400).json({ error: 'month must be YYYY-MM' })
    }
    // `paid` was first persisted 2026-07-03; earlier shifts have paid: null, so an
    // older month would report zero payments rather than the truth.
    if (month < MIN_MONTH) {
      return res
        .status(400)
        .json({ error: `Reports are only available from ${MIN_MONTH} onward` })
    }

    const { start, end } = monthWindowUtc(month)
    const sites = AR_PAID_REPORT_SITES.map((s) => s.site)

    // No isChickenDelight filter — a payment taken on a Chicken Delight shift is
    // still a payment, and the report's job is to find every one of them.
    const docs = await CashSummary.find(
      { site: { $in: sites }, date: { $gte: start, $lt: end } },
      { site: 1, shift_number: 1, date: 1, arCustomers: 1 },
    ).lean()

    const report = buildArPaidReport({
      month,
      siteConfigs: AR_PAID_REPORT_SITES,
      docs,
    })

    res.json({ ...report, generatedAt: new Date().toISOString() })
  } catch (err) {
    console.error('AR paid report error:', err)
    res.status(500).json({ error: 'Failed to build A/R paid report' })
  }
})
*/

router.get('/:id', async (req, res) => {
  try {
    const doc = await CashSummary.findById(req.params.id).lean()
    if (!doc) return res.status(404).json({ error: 'Not found' })
    res.json(doc)
  } catch (err) {
    console.error('CashSummary get error:', err)
    res.status(500).json({ error: 'Failed to fetch CashSummary' })
  }
})

router.put('/:id', async (req, res) => {
  try {
    const {
      site,
      shift_number,
      date,
      canadian_cash_collected,
      item_sales,
      cash_back,
      loyalty,
      cpl_bulloch,
      exempted_tax,
      report_canadian_cash,
      chequesCashedOut,
      pinpadTotal,
      pinpadPhoto,
      isChickenDelight,
      chickenDelightTips, // 👈 Extract the new tips field from payload
      tenders, 
    } = req.body || {}

    // 1️⃣ Load existing document
    const existing = await CashSummary.findById(req.params.id).lean()
    if (!existing) return res.status(404).json({ error: 'Not found' })

    const finalSite = site ?? existing.site
    const finalShiftNumber = shift_number ?? existing.shift_number
    const finalDate = date ?? existing.date

    if (!finalShiftNumber) return res.status(400).json({ error: 'shift_number is required' })
    if (!finalDate) return res.status(400).json({ error: 'date is required' })

    let enrichedValues = {}

    // 3️⃣ Call Office API
    if (site && shift_number) {
      try {
        const url = new URL(`/api/sftp/receive/${encodeURIComponent(finalShiftNumber)}`, OFFICE_SFTP_API_BASE)
        url.searchParams.set('site', finalSite)
        url.searchParams.set('type', 'sft')

        const resp = await fetchWithTimeout(url.toString())
        if (resp.ok) {
          const data = await resp.json()
          const content = String(data?.content || '').replace(/^\uFEFF/, '')
          const parsed = parseSftReport(content, finalSite)

          if (parsed) {
            enrichedValues = {
              item_sales: parsed.itemSales,
              cash_back: parsed.cashBack,
              loyalty: parsed.couponsAccepted,
              cpl_bulloch: parsed.dealGroupCplDiscounts,
              report_canadian_cash: parsed.canadianCash,
              stationStart: parsed.stationStart,
              stationEnd: parsed.stationEnd,
              gst: parsed.gst,
              pst: parsed.pst,
              propaneSales: parsed.propaneSales,
              bingoSales: parsed.bingoSales,
              companyCoupon: parsed.companyCoupon,

              tenders: [
                { key: 'debit', value: norm(parsed.debit) },
                { key: 'visa', value: norm(parsed.visa) },
                { key: 'mastercard', value: norm(parsed.mastercard) },
                { key: 'amex', value: norm(parsed.amex) }
              ],

              fuelGrades: parsed.fuelGrades
                ? Object.entries(parsed.fuelGrades).map(([gradeName, data]) => ({
                  grade: gradeName,
                  volume: norm(data.volume),
                  amount: norm(data.amount)
                }))
                : [],

              arCustomers: Array.isArray(parsed.arCustomers)
                ? parsed.arCustomers.map((cust) => ({
                  name: cust.name,
                  incurred: norm(cust.incurred),
                  paid: norm(cust.paid)
                }))
                : [],
              tobaccoCig: parsed.tobaccoCig,
              tobaccoOthers: parsed.tobaccoOthers,

              fuelSales: parsed.fuelSales,
              dealGroupCplDiscounts: parsed.dealGroupCplDiscounts,
              fuelPriceOverrides: parsed.fuelPriceOverrides,
              parsedItemSales: parsed.itemSales,
              depositTotal: parsed.depositTotal,
              pennyRounding: parsed.pennyRounding,
              totalSales: parsed.totalSales,
              afdCredit: parsed.afdCredit,
              afdDebit: parsed.afdDebit,
              kioskCredit: parsed.kioskCredit,
              kioskDebit: parsed.kioskDebit,
              afdGiftCard: parsed.afdGiftCard,
              kioskGiftCard: parsed.kioskGiftCard,
              totalPos: parsed.totalPos,
              arIncurred: parsed.arIncurred,
              grandTotal: parsed.grandTotal,
              missedCpl: parsed.missedCpl,
              couponsAccepted: parsed.couponsAccepted,
              giftCertificates: parsed.giftCertificates,
              cashOffCoupons: parsed.cashOffCoupons,
              gasolineCoupons: parsed.gasolineCoupons,
              otherCoupons: parsed.otherCoupons,
              canadianCash: (parsed.canadianCash || 0) + (parsed.usCash || 0),
              cashOnHand: parsed.cashOnHand,
              parsedCashBack: parsed.cashBack,
              parsedPayouts: parsed.payouts,
              payouts: parsed.payouts,
              safedropsCount: parsed.safedrops?.count,
              safedropsAmount: parsed.safedrops?.amount,
              lottoPayout: parsed.lottoPayout,
              onlineLottoTotal: parsed.onlineLottoTotal,
              instantLottTotal: parsed.instantLottTotal,
              dataWave: parsed.dataWave,
              feeDataWave: parsed.feeDataWave,
              voidedTransactionsAmount: parsed.voidedTransactionsAmount,
              voidedTransactionsCount: parsed.voidedTransactionsCount,
              unsettledPrepays: parsed.unsettledPrepays,
            }
          }
        } else {
          const msg = await resp.text().catch(() => `HTTP ${resp.status}`)
          console.warn(`Office SFTP API returned ${resp.status}: ${msg}`)
        }
      } catch (e) {
        console.warn(`Office SFTP enrichment failed for site ${site}:`, e?.message || e)
      }
    }

    // 4️⃣ Merge final values — SFTP-parsed values always win over existing values
    const ev = enrichedValues
    const isCDShift = isChickenDelight === true ? true : (req.body.isChickenDelight === true ? true : (existing.isChickenDelight ?? false))

    // Compute basic base values before processing any CD specific updates
    let baseReportCash = norm(ev.report_canadian_cash ?? report_canadian_cash ?? existing.report_canadian_cash)
    let finalTenders = ev.tenders ?? tenders ?? existing.tenders ?? []

    // 💡 CHICKEN DELIGHT SPECIAL CALCULATIONS BLOCK
    if (isCDShift) {
      if (Array.isArray(tenders)) {
        finalTenders = tenders.map(t => ({
          key: t.key,
          value: norm(t.value)
        }))
      }
      const frontendTendersSum = finalTenders.reduce((sum, t) => sum + (t.value || 0), 0)
      
      const parsedTips = norm(chickenDelightTips ?? existing.chickenDelightTips) || 0

      // ✅ FIX: Only subtract if we have a fresh raw value (from SFTP `ev` or explicit payload `report_canadian_cash`).
      // If falling back to `existing.report_canadian_cash`, it's ALREADY subtracted—do NOT subtract again!
      if (ev.report_canadian_cash !== undefined || report_canadian_cash !== undefined) {
        const rawCashTotal = norm(ev.report_canadian_cash ?? report_canadian_cash) ?? 0
        baseReportCash = rawCashTotal - (frontendTendersSum - parsedTips)
      } else {
        // Leave existing baseReportCash as-is when refetching without raw cash updates
        baseReportCash = existing.report_canadian_cash
      }
    }

    const finalValues = {
      site: finalSite,
      shift_number: String(finalShiftNumber),
      date: new Date(finalDate),
      isChickenDelight: isCDShift,
      chickenDelightTips: isCDShift ? norm(chickenDelightTips ?? existing.chickenDelightTips) : undefined, // 💾 Save tips value to DB
      pinpadTotal: isCDShift ? undefined : (norm(pinpadTotal) ?? existing.pinpadTotal),
      pinpadPhoto: typeof pinpadPhoto === 'string' ? pinpadPhoto : existing.pinpadPhoto,

      canadian_cash_collected: norm(canadian_cash_collected),

      stationStart: ev.stationStart ?? (typeof req.body.stationStart === 'string' ? req.body.stationStart : undefined) ?? existing.stationStart,
      stationEnd: ev.stationEnd ?? (typeof req.body.stationEnd === 'string' ? req.body.stationEnd : undefined) ?? existing.stationEnd,

      item_sales: norm(ev.item_sales ?? item_sales ?? existing.item_sales),
      cash_back: norm(ev.cash_back ?? cash_back ?? existing.cash_back),
      loyalty: norm(ev.loyalty ?? loyalty ?? existing.loyalty),
      cpl_bulloch: norm(ev.cpl_bulloch ?? cpl_bulloch ?? existing.cpl_bulloch),
      report_canadian_cash: baseReportCash, 
      chequesCashedOut: isCDShift ? undefined : (norm(chequesCashedOut) ?? existing.chequesCashedOut),
      exempted_tax: isCDShift ? undefined : (norm(exempted_tax) ?? existing.exempted_tax),

      tenders: finalTenders,
      fuelGrades: ev.fuelGrades ?? existing.fuelGrades ?? [],
      arCustomers: ev.arCustomers ?? existing.arCustomers ?? [],
      companyCoupon: norm(ev.companyCoupon ?? existing.companyCoupon),

      // All remaining SFTP-parsed fields
      fuelSales: norm(ev.fuelSales ?? existing.fuelSales),
      dealGroupCplDiscounts: norm(ev.dealGroupCplDiscounts ?? existing.dealGroupCplDiscounts),
      fuelPriceOverrides: norm(ev.fuelPriceOverrides ?? existing.fuelPriceOverrides),
      parsedItemSales: norm(ev.parsedItemSales ?? existing.parsedItemSales),
      depositTotal: norm(ev.depositTotal ?? existing.depositTotal),
      gst: norm(ev.gst ?? existing.gst),
      pst: norm(ev.pst ?? existing.pst),
      tobaccoCig: norm(ev.tobaccoCig ?? existing.tobaccoCig),
      tobaccoOthers: norm(ev.tobaccoOthers ?? existing.tobaccoOthers),
      propaneSales: norm(ev.propaneSales ?? existing.propaneSales),
      bingoSales: norm(ev.bingoSales ?? existing.bingoSales),
      pennyRounding: norm(ev.pennyRounding ?? existing.pennyRounding),
      totalSales: norm(ev.totalSales ?? existing.totalSales),
      afdCredit: norm(ev.afdCredit ?? existing.afdCredit),
      afdDebit: norm(ev.afdDebit ?? existing.afdDebit),
      kioskCredit: norm(ev.kioskCredit ?? existing.kioskCredit),
      kioskDebit: norm(ev.kioskDebit ?? existing.kioskDebit),
      afdGiftCard: norm(ev.afdGiftCard ?? existing.afdGiftCard),
      kioskGiftCard: norm(ev.kioskGiftCard ?? existing.kioskGiftCard),
      totalPos: norm(ev.totalPos ?? existing.totalPos),
      arIncurred: norm(ev.arIncurred ?? existing.arIncurred),
      grandTotal: norm(ev.grandTotal ?? existing.grandTotal),
      missedCpl: norm(ev.missedCpl ?? existing.missedCpl),
      couponsAccepted: norm(ev.couponsAccepted ?? existing.couponsAccepted),
      giftCertificates: norm(ev.giftCertificates ?? existing.giftCertificates),
      cashOffCoupons: norm(ev.cashOffCoupons ?? existing.cashOffCoupons),
      gasolineCoupons: norm(ev.gasolineCoupons ?? existing.gasolineCoupons),
      otherCoupons: norm(ev.otherCoupons ?? existing.otherCoupons),
      canadianCash: norm(ev.canadianCash ?? existing.canadianCash),
      cashOnHand: norm(ev.cashOnHand ?? existing.cashOnHand),
      parsedCashBack: norm(ev.parsedCashBack ?? existing.parsedCashBack),
      parsedPayouts: norm(ev.parsedPayouts ?? existing.parsedPayouts),
      payouts: norm(ev.payouts ?? existing.payouts),
      safedropsCount: norm(ev.safedropsCount ?? existing.safedropsCount),
      safedropsAmount: norm(ev.safedropsAmount ?? existing.safedropsAmount),
      lottoPayout: norm(ev.lottoPayout ?? req.body.lottoPayout ?? existing.lottoPayout),
      onlineLottoTotal: norm(ev.onlineLottoTotal ?? req.body.onlineLottoTotal ?? existing.onlineLottoTotal),
      instantLottTotal: norm(ev.instantLottTotal ?? req.body.instantLottTotal ?? existing.instantLottTotal),
      dataWave: norm(ev.dataWave ?? req.body.dataWave ?? existing.dataWave),
      feeDataWave: norm(ev.feeDataWave ?? req.body.feeDataWave ?? existing.feeDataWave),
      voidedTransactionsAmount: norm(ev.voidedTransactionsAmount ?? req.body.voidedTransactionsAmount ?? existing.voidedTransactionsAmount),
      voidedTransactionsCount: norm(ev.voidedTransactionsCount ?? req.body.voidedTransactionsCount ?? existing.voidedTransactionsCount),
      unsettledPrepays: norm(ev.unsettledPrepays ?? req.body.unsettledPrepays ?? existing.unsettledPrepays),
    }

    // 5️⃣ Update and return
    const updated = await CashSummary.findByIdAndUpdate(
      req.params.id,
      finalValues,
      { new: true, runValidators: true }
    ).lean()

    // Auto-update Safesheet for the new site/date
    const newSite = finalValues.site || existing.site
    const newDate = finalValues.date
    await upsertDailyDepositForSiteDate(newSite, newDate).catch(() => { })

    // If site or date changed, also refresh the old site/date
    const siteChanged = String(existing.site) !== String(newSite)
    const dateChanged = new Date(existing.date).toDateString() !== new Date(newDate).toDateString()
    if (siteChanged || dateChanged) {
      await upsertDailyDepositForSiteDate(existing.site, existing.date).catch(() => { })
    }

    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-shift', resourceId: updated._id,
      success: true, statusCode: 200, source: 'cash-summary.form',
      resourceLabel: `${updated.site} shift ${updated.shift_number} on ${new Date(updated.date).toISOString().slice(0, 10)}`,
      before: existing, after: updated,
      diffOptions: { maxChanges: 100, maxValueLength: 1500 },
    })
    res.json(updated)
  } catch (err) {
    console.error('CashSummary update error:', err)
    res.status(500).json({ error: 'Failed to update CashSummary' })
  }
})

router.delete('/:id', async (req, res) => {
  try {
    const existing = await CashSummary.findById(req.params.id).lean()
    if (!existing) return res.status(404).json({ error: 'Not found' })

    await CashSummary.findByIdAndDelete(req.params.id)

    // Refresh the daily deposit for the affected site/date
    await upsertDailyDepositForSiteDate(existing.site, existing.date).catch(() => { })

    await logChange(req, {
      action: 'delete', resourceType: 'cash-summary-shift', resourceId: existing._id,
      success: true, statusCode: 200, source: 'cash-summary.list',
      resourceLabel: `${existing.site} shift ${existing.shift_number} on ${new Date(existing.date).toISOString().slice(0, 10)}`,
      before: existing, after: null,
      diffOptions: { maxChanges: 100, maxValueLength: 1500 },
    })
    res.json({ success: true, _id: req.params.id })
  } catch (err) {
    console.error('CashSummary delete error:', err)
    res.status(500).json({ error: 'Failed to delete CashSummary' })
  }
})

// ─── Custom attributes ──────────────────────────────────────────────────────
// Lets a caller attach an ad-hoc, typed top-level field to a CashSummary doc
// (e.g. "posTotal" = 123.45 as a Double) without it being part of the fixed
// schema. Written via the raw driver collection (CashSummary.collection),
// bypassing Mongoose casting/strict-mode entirely, so the schema itself stays
// untouched and every other route's validation is unaffected. Name collisions
// with any real (current or historical) schema field are rejected outright —
// see utils/shiftAttributes.js for the validation/casting logic and why.

const RESERVED_ATTRIBUTE_NAMES = buildReservedAttributeNames(CashSummary)

router.put('/:id/attributes/:name', async (req, res) => {
  try {
    const { id, name } = req.params
    const { value, type } = req.body

    if (!isValidAttributeName(name)) {
      return res.status(400).json({
        error: 'Attribute name must start with a letter and contain only letters, numbers, and underscores.',
      })
    }
    if (RESERVED_ATTRIBUTE_NAMES.has(name)) {
      return res.status(400).json({
        error: `"${name}" is a reserved field name and can't be used as a custom attribute.`,
      })
    }
    if (value === undefined || value === null || value === '') {
      return res.status(400).json({ error: 'A value is required.' })
    }

    const cast = castAttributeValue(type, value)
    if (cast.error) return res.status(400).json({ error: cast.error })

    const before = await CashSummary.findById(id).lean()
    const result = await CashSummary.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $set: { [name]: cast.value } }
    )
    if (result.matchedCount === 0) return res.status(404).json({ error: 'Not found' })

    const updated = await CashSummary.findById(id).lean()
    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-shift', resourceId: updated._id,
      success: true, statusCode: 200, source: 'cash-summary.attributes',
      message: `Custom Cash Summary field ${name} updated for ${updated.site} shift ${updated.shift_number}`,
      before, after: updated,
    })
    res.json(updated)
  } catch (err) {
    console.error('CashSummary set attribute error:', err)
    res.status(500).json({ error: 'Failed to set attribute' })
  }
})

router.delete('/:id/attributes/:name', async (req, res) => {
  try {
    const { id, name } = req.params

    const before = await CashSummary.findById(id).lean()
    const result = await CashSummary.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $unset: { [name]: '' } }
    )
    if (result.matchedCount === 0) return res.status(404).json({ error: 'Not found' })

    const updated = await CashSummary.findById(id).lean()
    await logChange(req, {
      action: 'update', resourceType: 'cash-summary-shift', resourceId: updated._id,
      success: true, statusCode: 200, source: 'cash-summary.attributes',
      message: `Custom Cash Summary field ${name} removed from ${updated.site} shift ${updated.shift_number}`,
      before, after: updated,
    })
    res.json(updated)
  } catch (err) {
    console.error('CashSummary remove attribute error:', err)
    res.status(500).json({ error: 'Failed to remove attribute' })
  }
})

router.getDepositSlipAttachment = getDepositSlipAttachment;
router.attachmentContentToBase64 = attachmentContentToBase64;

module.exports = router;

