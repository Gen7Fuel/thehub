const express = require('express');
const { requireStoreAccess, lookupScanItem, withScanMetrics, validateBarcode, validateScanLines, buildScanCategories,
  canOverrideOrderLimit, findOrderLimitViolations } = require('../services/orderRecScanner');

const BACKGROUND_METRICS_TIMEOUT_MS = 25000;
const LIMIT_CHECK_TIMEOUT_MS = 8000;

// Dependencies are passed in so endpoint behavior can be verified without live databases.
function createOrderRecScanRouter({ getPg, Location, getPermissionMap, createOrderRec, getScanItemMetrics, getScanItemMetricsBatch }) {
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

  router.post('/', async (req, res) => {
    try {
      const { site, items } = req.body;
      requireStoreAccess(req.user, site, getPermissionMap());
      validateScanLines(items);
      const location = await Location.findOne({ site }).lean();
      if (!location) return res.status(404).json({ message: 'Store not found.' });
      const rows = await getPg()('item_bk').where({ site: String(location._id) })
        .whereIn('id', items.map(item => item.id)).select('*');
      const categories = buildScanCategories(rows, items);

      // Re-check each quantity against its ordering limit from server data; the screen's cap is only a convenience.
      // If the reporting database cannot be read the limit cannot be checked, so the order is allowed and logged.
      let metrics = null;
      if (location.csoCode && typeof getScanItemMetricsBatch === 'function') {
        let timer;
        try {
          metrics = await Promise.race([
            getScanItemMetricsBatch(String(location.csoCode), rows.map(row => row.upc)),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), LIMIT_CHECK_TIMEOUT_MS); }),
          ]);
        } catch (limitErr) {
          console.error('Order limit check skipped (reporting database unavailable):', limitErr.message);
        } finally {
          clearTimeout(timer);
        }
      }
      const violations = findOrderLimitViolations(rows, items, metrics);
      if (violations.length) {
        if (!canOverrideOrderLimit(req.user, getPermissionMap())) {
          const list = violations.slice(0, 5).map(v => `${v.itemName} (maximum ${v.maxCases} ${v.maxCases === 1 ? 'case' : 'cases'}, you entered ${v.quantity})`).join('; ');
          throw Object.assign(new Error(`Over the ordering limit: ${list}${violations.length > 5 ? `; and ${violations.length - 5} more` : ''}. Lower the quantities, or ask head office to place this order.`), { status: 409 });
        }
        req.orderRecLimitOverrides = violations;
      }

      req.body = {
        site, vendor: '', email: req.user.email, source: 'scanner',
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
