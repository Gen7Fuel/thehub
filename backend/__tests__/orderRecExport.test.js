import { createServer } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrderRecExportRouter } from '../routes/orderRecExportRoutes.js';

const orderId = '507f1f77bcf86cd799439012';
const vendorId = '507f1f77bcf86cd799439011';
const site = 'Example Store';
const queryResult = value => ({ select: () => ({ lean: async () => value }) });
const getPermissionMap = () => new Map([['orderRec', 42], ['orderRec.id', 44]]);

describe('order rec export VIN lookup', () => {
  let server, url, order, user, OrderRec, Vendor, Location, getOrderRecExportVins;

  beforeEach(async () => {
    user = {
      stationName: site,
      role: { permissionsArray: [{ permId: 42, value: true }, { permId: 44, value: true }] },
    };
    order = {
      site, vendor: vendorId,
      categories: [{ items: [
        { gtin: '123-456789012', casesToOrder: 2 },
        { gtin: '00123456789012', casesToOrder: 1, vin: '' },
        { gtin: '111111111111', casesToOrder: 1, vin: 'Saved VIN' },
        { gtin: '222222222222', casesToOrder: 0 },
        { gtin: 'ABC-123456789012', casesToOrder: 1 },
      ] }],
    };
    OrderRec = { findById: vi.fn(() => queryResult(order)) };
    Vendor = { findOne: vi.fn(() => queryResult({ name: 'Example Vendor' })) };
    Location = { findOne: vi.fn(() => queryResult({ csoCode: '00010' })) };
    getOrderRecExportVins = vi.fn().mockResolvedValue({ '00123456789012': '000501' });
    const app = express();
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use('/api/order-rec', createOrderRecExportRouter({ OrderRec, Vendor, Location, getPermissionMap, getOrderRecExportVins }));
    server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}/api/order-rec/${orderId}/export-vins`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  it('uses the stored site and vendor and looks up only valid ordered lines with missing VINs', async () => {
    const response = await fetch(url + '?site=Other&vendor=Other');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ vendorId, vins: { '00123456789012': '000501' } });
    expect(OrderRec.findById).toHaveBeenCalledWith(orderId);
    expect(Vendor.findOne).toHaveBeenCalledWith({ _id: vendorId, location: site });
    expect(Location.findOne).toHaveBeenCalledWith({ $or: [{ site }, { stationName: site }] });
    expect(getOrderRecExportVins).toHaveBeenCalledWith('00010', 'Example Vendor', ['00123456789012']);
  });

  it('denies users without the order detail permission or access to the stored site', async () => {
    user.customPermissionsArray = [{ permId: 44, value: false }];
    expect((await fetch(url, { headers: { 'X-Required-Permission': 'orderRec.id' } })).status).toBe(403);
    expect(OrderRec.findById).not.toHaveBeenCalled();

    user.customPermissionsArray = [];
    user.site_access = new Map([[site, false]]);
    expect((await fetch(url)).status).toBe(403);
    expect(Vendor.findOne).not.toHaveBeenCalled();
    expect(getOrderRecExportVins).not.toHaveBeenCalled();
  });

  it('returns an empty result without querying SQL when the vendor is missing or no longer belongs to the site', async () => {
    order.vendor = '';
    expect(await (await fetch(url)).json()).toEqual({ vendorId: '', vins: {} });
    expect(Vendor.findOne).not.toHaveBeenCalled();

    order.vendor = vendorId;
    Vendor.findOne.mockReturnValueOnce(queryResult(null));
    expect(await (await fetch(url)).json()).toEqual({ vendorId, vins: {} });
    expect(getOrderRecExportVins).not.toHaveBeenCalled();
  });

  it('returns a generic error so the export can fall back when the SQL lookup fails', async () => {
    getOrderRecExportVins.mockRejectedValueOnce(Object.assign(new Error('driver details'), { code: 'ETIMEOUT' }));
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await fetch(url);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ message: 'Unable to load vendor item numbers for this order.' });
      expect(logger).toHaveBeenCalledWith('Order rec export VIN lookup failed:', 'ETIMEOUT');
    } finally {
      logger.mockRestore();
    }
  });
});
