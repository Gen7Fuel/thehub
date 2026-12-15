// Fills in the Vendor Item Number (VIN) on order rec items that were saved without one.
// Scan-to-order items come from the store item book, which has no vendor-specific VIN, so
// the VIN can only be resolved once head office assigns a vendor.

// 14-digit canonical barcode, or null when the value is not a usable barcode.
function vinKey(value) {
  const digits = String(value ?? '').replace(/[\s-]/g, '');
  return /^\d{6,14}$/.test(digits) && /[1-9]/.test(digits) ? digits.padStart(14, '0') : null;
}

function findMissingVinItems(categories) {
  const missing = [];
  (categories || []).forEach((category, categoryIndex) => {
    (category.items || []).forEach((item, itemIndex) => {
      const key = vinKey(item.gtin);
      if (key && !String(item.vin ?? '').trim()) missing.push({ categoryIndex, itemIndex, key });
    });
  });
  return missing;
}

/**
 * Resolves VINs for a list of 14-digit barcodes in one store and vendor.
 * Looks in the vendor's station supplies first, then the reporting database
 * (same store + same vendor name). A barcode with conflicting VINs is skipped.
 * Never throws for lookup problems: it returns what it could resolve, so a reporting
 * outage cannot block vendor assignment or a template export.
 * @returns {Promise<Map<string, string>>} barcode key -> VIN
 */
async function resolveVinsByKey({ site, keys, vendorDoc, Location, getOrderRecExportVins, logger = console }) {
  const vins = new Map();
  if (!keys.length || !vendorDoc) return new Map();
  for (const supply of vendorDoc.station_supplies ?? []) {
    const key = vinKey(supply.upc);
    const vin = String(supply.vin ?? '').trim();
    if (!key || !vin) continue;
    const existing = vins.get(key);
    vins.set(key, existing === undefined || existing === vin ? vin : null);
  }

  const unmatched = [...new Set(keys.filter(key => !vins.has(key)))];
  if (unmatched.length && vendorDoc.name?.trim() && Location && getOrderRecExportVins) {
    try {
      const location = await Location.findOne({ $or: [{ site }, { stationName: site }] }).select('csoCode').lean();
      if (location?.csoCode) {
        const found = await getOrderRecExportVins(location.csoCode, vendorDoc.name, unmatched);
        for (const [key, vin] of Object.entries(found || {})) {
          if (typeof vin === 'string' && vin.trim()) vins.set(key, vin.trim());
        }
      }
    } catch (error) {
      logger.error('Order rec VIN lookup failed:', error.code || error.name);
    }
  }
  return new Map([...vins].filter(([, vin]) => vin));
}

/**
 * Same lookup for every blank item of an order.
 * @returns {Promise<Record<string, string>>} `categories.<i>.items.<j>.vin` -> VIN, ready for a Mongo $set
 */
async function resolveVinUpdates({ order, vendorDoc, ...deps }) {
  const missing = findMissingVinItems(order.categories);
  const vins = await resolveVinsByKey({ site: order.site, keys: missing.map(m => m.key), vendorDoc, ...deps });
  const updates = {};
  for (const { categoryIndex, itemIndex, key } of missing) {
    if (vins.has(key)) updates[`categories.${categoryIndex}.items.${itemIndex}.vin`] = vins.get(key);
  }
  return updates;
}

module.exports = { vinKey, findMissingVinItems, resolveVinsByKey, resolveVinUpdates };
