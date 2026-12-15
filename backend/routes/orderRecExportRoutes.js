const express = require('express');
const { isValidObjectId } = require('mongoose');
const { requireOrderRecPermission, requireStoreAccess } = require('../services/orderRecScanner');

function barcodeKey(value) {
  const digits = String(value ?? '').replace(/[\s-]/g, '');
  return /^\d{6,14}$/.test(digits) && /[1-9]/.test(digits) ? digits.padStart(14, '0') : null;
}

function getMissingVinGtins(categories) {
  return [...new Set((categories || [])
    .flatMap(category => category.items || [])
    .filter(item => Number(item.casesToOrder) > 0 && !String(item.vin ?? '').trim())
    .map(item => barcodeKey(item.gtin))
    .filter(Boolean))];
}

function createOrderRecExportRouter({ OrderRec, Vendor, Location, getPermissionMap, getOrderRecExportVins }) {
  const router = express.Router();

  router.get('/:id/export-vins', async (req, res) => {
    try {
      const permissions = getPermissionMap();
      requireOrderRecPermission(req.user, permissions, 'orderRec.id');
      if (!isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid order rec ID.' });
      const order = await OrderRec.findById(req.params.id)
        .select('site vendor categories.items.gtin categories.items.casesToOrder categories.items.vin').lean();
      if (!order) return res.status(404).json({ message: 'Order rec not found.' });
      requireStoreAccess(req.user, order.site, permissions, 'orderRec.id');
      const { site_access: siteAccess } = req.user;
      const siteGrant = siteAccess instanceof Map ? siteAccess.get(order.site) : siteAccess?.[order.site];
      if (siteGrant === false) return res.status(403).json({ message: 'Access denied for this site.' });

      res.set('Cache-Control', 'private, no-store');
      const vendorId = String(order.vendor || '');
      const gtins = getMissingVinGtins(order.categories);
      if (!isValidObjectId(vendorId) || !gtins.length) return res.json({ vendorId, vins: {} });

      const [vendor, location] = await Promise.all([
        Vendor.findOne({ _id: vendorId, location: order.site }).select('name').lean(),
        Location.findOne({ $or: [{ site: order.site }, { stationName: order.site }] }).select('csoCode').lean(),
      ]);
      if (!vendor?.name?.trim() || !location?.csoCode) return res.json({ vendorId, vins: {} });

      const vins = await getOrderRecExportVins(location.csoCode, vendor.name, gtins);
      return res.json({ vendorId, vins });
    } catch (error) {
      if (!error.status) console.error('Order rec export VIN lookup failed:', error.code || error.name);
      return res.status(error.status || 500).json({
        message: error.status ? error.message : 'Unable to load vendor item numbers for this order.',
      });
    }
  });

  return router;
}

module.exports = { createOrderRecExportRouter };
