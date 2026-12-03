// Store-created orders use the same site item book as cycle count inventory.
const barcodeKey = value => String(value ?? '').replace(/^0+/, '');

function validateBarcode(value) {
  if (typeof value !== 'string' || !/^\d{6,14}$/.test(value.trim()) || !barcodeKey(value.trim())) {
    throw Object.assign(new Error('Enter a barcode containing 6 to 14 digits.'), { status: 400 });
  }
  return barcodeKey(value.trim());
}

function requireOrderRecPermission(user, permissionMap, requiredPermission) {
  if (!user) throw Object.assign(new Error('Authentication required.'), { status: 401 });
  for (const permission of ['orderRec', requiredPermission]) {
    const permId = permissionMap.get(permission);
    const override = user.customPermissionsArray?.find(p => p.permId === permId);
    const allowed = permId != null && (override?.value ?? user.role?.permissionsArray?.find(p => p.permId === permId)?.value);
    if (allowed !== true) throw Object.assign(new Error(`Access denied for ${permission}.`), { status: 403 });
  }
}

function requireStoreAccess(user, site, permissionMap, requiredPermission = 'orderRec.scanToOrder') {
  requireOrderRecPermission(user, permissionMap, requiredPermission);
  if (typeof site !== 'string' || !site.trim()) {
    throw Object.assign(new Error('Site is required.'), { status: 400 });
  }
  const siteAccess = user.site_access instanceof Map ? user.site_access.get(site) : user.site_access?.[site];
  if (site !== user.stationName && site !== user.site && siteAccess !== true) {
    throw Object.assign(new Error('Access denied for this site.'), { status: 403 });
  }
}

function scanItem(row) {
  const nullableNumber = value => value == null || value === '' ? null : Number(value);
  return {
    id: row.id,
    gtin: row.gtin || row.upc_barcode || row.upc,
    upc: row.upc_barcode || row.upc || row.gtin,
    itemBookUpc: row.upc, // key used by the reporting tables; stripped before it reaches the client
    itemName: row.description || 'Unnamed item',
    categoryNumber: String(row.category_id ?? '0'),
    onHandQty: nullableNumber(row.on_hand_qty),
    packsPerCarton: nullableNumber(row.pk_in_crt),
    cartonsPerCase: nullableNumber(row.crt_in_case),
    lastInventoryDate: row.last_inv_date,
    imageUrl: row.image_url || null,
    active: row.active,
  };
}

async function lookupScanItem(db, siteId, barcode) {
  const key = validateBarcode(barcode);
  const matches = await db('item_bk').where({ site: String(siteId) })
    .andWhere(function () {
      this.whereRaw("ltrim(upc_barcode, '0') = ?", [key])
        .orWhereRaw("ltrim(upc, '0') = ?", [key])
        .orWhereRaw("ltrim(gtin, '0') = ?", [key]);
    }).select('*').limit(2);
  if (!matches.length) throw Object.assign(new Error('No item found for this barcode at this store.'), { status: 404 });
  if (matches.length > 1) throw Object.assign(new Error('This barcode matches more than one item. Please ask an administrator to check the item book.'), { status: 409 });
  return scanItem(matches[0]);
}

// ── Scan-screen figures: case quantity, cost and days on hand ────────────────
// Days on hand uses the item-book snapshot and average daily sales from the Last7 reporting row.
const numeric = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const positive = value => {
  const number = numeric(value);
  return number > 0 ? number : null;
};
const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const toDate = value => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value ?? '').trim();
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text) || /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!compact || compact[1] === '0000' || compact[2] === '00' || compact[3] === '00') return null;
  const date = new Date(Date.UTC(Number(compact[1]), Number(compact[2]) - 1, Number(compact[3])));
  return Number.isNaN(date.getTime()) ? null : date;
};

function effectiveUnitCost(master, today) {
  const negotiated = positive(master?.negotiatedCost);
  const from = toDate(master?.negotiatedFrom);
  const to = toDate(master?.negotiatedTo);
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (negotiated && from && to && from.getTime() <= now && now <= to.getTime()) return negotiated;
  return positive(master?.cost);
}

function computeSuggestedLimit({ onHandQty, caseQuantity, avgDailySales, classification }) {
  const targetDays = numeric(classification?.targetDays);
  const leadTimeDays = numeric(classification?.leadTimeDays);
  const onHand = numeric(onHandQty);
  if (targetDays == null || targetDays < 0 || leadTimeDays == null || leadTimeDays < 0 ||
      onHand == null || !positive(caseQuantity) || !positive(avgDailySales)) return null;

  // ADS * (TS - DOS + LT) = ADS * (TS + LT) - on hand, before rounding to cases.
  const cases = (avgDailySales * (targetDays + leadTimeDays) - onHand) / caseQuantity;
  if (!Number.isFinite(cases)) return null;
  // Correct small floating-point rounding errors at whole-case boundaries.
  const maxCases = Math.max(0, Math.floor(cases + Math.abs(cases) * Number.EPSILON));
  return { maxCases, targetDays, leadTimeDays };
}

function computeScanMetrics({ onHandQty, packsPerCarton, cartonsPerCase, master, sales, classification, today = new Date() }) {
  const packed = positive(packsPerCarton) && positive(cartonsPerCase) ? Number(packsPerCarton) * Number(cartonsPerCase) : null;
  const caseQuantity = packed ?? positive(master?.unitsInCase);
  const unitCost = effectiveUnitCost(master, today);

  const soldQty = numeric(sales?.totalSoldQty);
  const dayDuration = positive(sales?.dayDuration);
  const avgDailySales = soldQty != null && soldQty >= 0 && dayDuration != null
    ? numeric(soldQty / dayDuration) : null;
  const asOf = toDate(sales?.asOfDate);
  const onHand = numeric(onHandQty);
  const daysOnHand = onHand != null && avgDailySales > 0 ? round(Math.max(0, onHand) / avgDailySales, 1) : null;
  return {
    caseQuantity,
    unitCost: unitCost == null ? null : round(unitCost, 4),
    caseCost: unitCost != null && caseQuantity ? round(unitCost * caseQuantity, 2) : null,
    daysOnHand,
    avgDailySales: avgDailySales == null ? null : round(avgDailySales, 2),
    noRecentSales: avgDailySales === 0,
    salesAsOf: asOf ? asOf.toISOString().slice(0, 10) : null,
    suggestedLimit: computeSuggestedLimit({ onHandQty, caseQuantity, avgDailySales, classification }),
  };
}

// Reporting-database trouble must never stop a scan: the figures just show as unavailable.
async function withScanMetrics(scanned, { stationSk, getMetrics, timeoutMs = 4000, today = new Date() }) {
  const { itemBookUpc, ...item } = scanned;
  const unavailable = { ...computeScanMetrics({ ...item, master: null, sales: undefined, today }), metricsAvailable: false };
  if (!stationSk || typeof getMetrics !== 'function') return { ...item, ...unavailable };
  let timer;
  try {
    const { master, sales, classification } = await Promise.race([
      getMetrics(String(stationSk), String(itemBookUpc ?? item.upc)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Scan metrics timed out')), timeoutMs); }),
    ]);
    return { ...item, ...computeScanMetrics({ ...item, master, sales, classification, today }), metricsAvailable: true };
  } catch (err) {
    console.error('Order rec scan metrics unavailable:', err.message);
    return { ...item, ...unavailable };
  } finally {
    clearTimeout(timer);
  }
}

function validateScanLines(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 500) {
    throw Object.assign(new Error('An order must contain between 1 and 500 items.'), { status: 400 });
  }
  const ids = new Set();
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.id) || item.id < 1 ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99999 || ids.has(item.id)) {
      throw Object.assign(new Error('Each item must have a unique item ID and a whole quantity from 1 to 99999.'), { status: 400 });
    }
    ids.add(item.id);
  }
}

function buildScanCategories(rows, lines) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const categories = new Map();
  const gtins = new Set();
  for (const line of lines) {
    const row = byId.get(line.id);
    if (!row) throw Object.assign(new Error('An item is no longer in this store’s item book. Remove it and scan again.'), { status: 409 });
    const item = scanItem(row);
    if (!item.gtin || gtins.has(barcodeKey(item.gtin))) {
      throw Object.assign(new Error('Items have missing or duplicate product codes. Please check the item book.'), { status: 409 });
    }
    gtins.add(barcodeKey(item.gtin));
    const unitsPerCase = row.pk_in_crt > 0 && row.crt_in_case > 0 ? Number(row.pk_in_crt) * Number(row.crt_in_case) : 0;
    if (!categories.has(item.categoryNumber)) {
      categories.set(item.categoryNumber, { number: item.categoryNumber, name: 'Uncategorized', items: [] });
    }
    categories.get(item.categoryNumber).items.push({
      gtin: item.gtin,
      itemName: item.itemName,
      onHandQty: item.onHandQty,
      inventoryUpdatedAt: item.lastInventoryDate,
      unitInCase: unitsPerCase,
      itemsToOrder: unitsPerCase * line.quantity,
      casesToOrder: line.quantity,
    });
  }
  return [...categories.values()];
}

function ensureVendorAssigned(orderRec, updates) {
  if (orderRec.source === 'scanner' && !orderRec.vendor &&
      (updates.orderPlaced || updates.delivered || ['Placed', 'Delivered', 'Invoice Received'].includes(updates.status))) {
    throw Object.assign(new Error('Head office must assign a vendor before this order can be placed or received.'), { status: 409 });
  }
}

module.exports = { barcodeKey, validateBarcode, requireOrderRecPermission, requireStoreAccess, scanItem, lookupScanItem, computeScanMetrics, computeSuggestedLimit, withScanMetrics, validateScanLines, buildScanCategories, ensureVendorAssigned };
