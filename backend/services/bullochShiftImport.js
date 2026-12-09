const moment = require("moment-timezone");
const { randomUUID } = require("node:crypto");
const { CashSummary } = require("../models/CashSummaryNew");
const { parseSftReport } = require("../utils/parseSftReport");

function getSftFileIdentity(filename, timezone) {
  if (typeof filename !== "string") return null;
  const timestamp = filename.match(/\s(\d{12})\s/)?.[1];
  const shiftNumber = filename.match(/(\d+)\.sft$/i)?.[1];
  if (!timestamp || !shiftNumber) return null;
  // Keep the scheduled import's filename date conversion for existing shifts.
  const fileDate = moment(timestamp, "YYYYMMDDHHmm", true).tz(timezone);
  return fileDate.isValid() ? { shiftNumber, fileDate } : null;
}

/** Helper to convert empty string or invalid numbers to undefined */
function norm(v) {
  if (v === "" || v == null) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

function parseBullochShift(content, site, { shiftNumber: shiftNumStr, fileDate }) {
  content = content.replace(/^\uFEFF/, "");
  // Parse SFT report content using utility
  const parsed = parseSftReport(content, site);

  // --- EMPTY SHIFT CHECK ---
  // Calculate AR paid total
  const arTotal = Array.isArray(parsed.arCustomers)
    ? parsed.arCustomers.reduce((sum, c) => sum + (norm(c.paid) || 0), 0)
    : 0;
  const salesTotal = norm(parsed.totalSales) || 0;
  const payoutsTotal = norm(parsed.payouts) || 0;

  if (arTotal === 0 && salesTotal === 0 && payoutsTotal === 0) return null;

  const shiftDate = fileDate.clone().startOf("day").toDate();
  const businessDate = fileDate.format("YYYY-MM-DD");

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
  return Object.fromEntries(
    Object.entries(rawUpdate).filter(([_, v]) => v !== undefined && v !== null)
  );
}

async function importBullochShift(parsed, { timezone, confirmedId, scheduled = false }) {
  const { site, shift_number: shiftNumber, date, businessDate, totalSales } = parsed;
  // SFTP filenames can pad shift numbers that manual exports leave unpadded.
  const unpaddedShift = shiftNumber.replace(/^0+(?=\d)/, "");
  const identity = { site, shift_number: new RegExp(`^0*${unpaddedShift}$`) };
  // The collection is unique by site, shift and date. Serialize SFT writers
  // by site and shift so uploads for different dates cannot both insert.
  const redis = require("../utils/redisClient");
  const key = `bulloch-shift-import:${JSON.stringify([site, unpaddedShift])}`;
  const token = randomUUID();
  if (await redis.set(key, token, "PX", 60000, "NX") !== "OK") {
    return { status: "busy" };
  }

  try {
    const existing = await CashSummary.find(identity, "shift_number date businessDate").lean();
    if (scheduled && existing.length) return { status: "existing" };

    const getBusinessDate = shift => shift.businessDate || moment(shift.date).tz(timezone).format("YYYY-MM-DD");
    const otherDate = existing.find(shift => getBusinessDate(shift) !== businessDate);
    if (otherDate) {
      return {
        status: "different-date",
        existingDate: getBusinessDate(otherDate),
      };
    }

    const match = existing.find(shift => shift.date.getTime() === date.getTime()) || existing[0];
    if (match && String(match._id) !== confirmedId) {
      return { status: "confirm", confirmationId: String(match._id) };
    }

    if (confirmedId && !match) return { status: "missing" };

    if (match) {
      // Keep the stored identity for legacy rows using a different UTC instant.
      const { date: _date, site: _site, shift_number: _shift, ...fields } = parsed;
      const result = await CashSummary.updateOne(
        { site, shift_number: match.shift_number, _id: match._id, date: match.date },
        { $set: fields },
        { runValidators: true }
      );
      if (!result.matchedCount) return { status: "missing" };
    } else {
      await CashSummary.create({ ...parsed, reviewed: false });
    }

    return { status: match ? "updated" : "created", site, shiftNumber, businessDate, totalSales };
  } finally {
    await redis.eval(
      "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
      1, key, token
    ).catch(error => console.error("Could not release Bulloch shift import lock", error));
  }
}

module.exports = { getSftFileIdentity, parseBullochShift, importBullochShift };
