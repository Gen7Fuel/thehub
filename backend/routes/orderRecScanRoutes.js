const express = require('express');
const { requireStoreAccess, lookupScanItem, withScanMetrics, validateBarcode, validateScanLines, buildScanCategories, validateScanSetup, VENDOR_SCAN_CATEGORY } = require('../services/orderRecScanner');

const BACKGROUND_METRICS_TIMEOUT_MS = 25000;

// Dependencies are passed in so endpoint behavior can be verified without live databases.
function createOrderRecScanRouter({ getPg, Location, Vendor, getPermissionMap, createOrderRec, getScanItemMetrics }) {
  const router = express.Router();

  router.get('/item', async (req, res) => {
    try {
      const { site, upc, metrics } = req.query;
      requireStoreAccess(req.user, site, getPermissionMap());
      validateBarcode(upc);
      const location = await Location.findOne({ site }).lean();
      if (!location) return res.status(404).json({ message: 'Store not found.' });
      const item = await lookupScanItem(getPg(), location._id, upc);
      if (metrics === 'deferred') {
        const { itemBookUpc, ...visibleItem } = item;
        return res.json({ ...visibleItem, metricsPending: true });
      }
      return res.json(await withScanMetrics(item, {
        stationSk: location.csoCode,
        getMetrics: getScanItemMetrics,
        timeoutMs: metrics === 'background' ? BACKGROUND_METRICS_TIMEOUT_MS : undefined,
      }));
    } catch (err) {
      if (!err.status) console.error('Order rec barcode lookup failed:', err);
      return res.status(err.status || 500).json({ message: err.status ? err.message : 'Unable to look up this item. Please try again.' });
    }
  });

  // Vendors a store may pick for a Convenience order: this site's Convenience vendors only.
  router.get('/vendors', async (req, res) => {
    try {
      const { site } = req.query;
      requireStoreAccess(req.user, site, getPermissionMap());
      const vendors = await Vendor.find({ location: site, category: VENDOR_SCAN_CATEGORY }).select('name').sort({ name: 1 }).lean();
      return res.json(vendors.map(vendor => ({ id: String(vendor._id), name: vendor.name })));
    } catch (err) {
      if (!err.status) console.error('Order rec vendor list failed:', err);
      return res.status(err.status || 500).json({ message: err.status ? err.message : 'Unable to load vendors. Please try again.' });
    }
  });

  router.post('/', async (req, res) => {
    try {
      const { site, items } = req.body;
      requireStoreAccess(req.user, site, getPermissionMap());
      validateScanLines(items);
      const { category, vendorId } = validateScanSetup(req.body);
      const location = await Location.findOne({ site }).lean();
      if (!location) return res.status(404).json({ message: 'Store not found.' });
      if (vendorId) {
        // Checked again here: the client's list may be stale or tampered with.
        const vendor = await Vendor.findOne({ _id: vendorId, location: site, category: VENDOR_SCAN_CATEGORY }).select('_id').lean();
        if (!vendor) return res.status(400).json({ message: 'That vendor is not available for this store. Choose another vendor.' });
      }
      const rows = await getPg()('item_bk').where({ site: String(location._id) })
        .whereIn('id', items.map(item => item.id)).select('*');
      const categories = buildScanCategories(rows, items);

      req.body = {
        site, vendor: vendorId, scanCategory: category, email: req.user.email, source: 'scanner',
        categories,
      };
      req.orderRecSource = 'scanner';
      return createOrderRec(req, res);
    } catch (err) {
      if (!err.status) console.error('Creating scanned order rec failed:', err);
      return res.status(err.status || 500).json({ message: err.status ? err.message : 'Unable to create this order. Your items have been kept; please try again.' });
    }
  });

  return router;
}

module.exports = { createOrderRecScanRouter };
