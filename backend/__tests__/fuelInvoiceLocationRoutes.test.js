import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const require = createRequire(import.meta.url);
const Location = require('../models/Location');
const User = require('../models/User');
const Maintenance = require('../models/Maintenance');
const { auth } = require('../middleware/authMiddleware');
const { getPermissionMap } = require('../utils/permissionStore');
const logChange = vi.fn();
const loggerPath = require.resolve('../middleware/changeLogger');
const cachedLogger = require.cache[loggerPath];
require.cache[loggerPath] = { exports: { logChange } };
const router = require('../routes/location');
if (cachedLogger) require.cache[loggerPath] = cachedLogger;
else delete require.cache[loggerPath];

const testSecret = 'fuel-invoice-settings-test';
const locationId = '507f1f77bcf86cd799439011';
const settingsPermission = 123;
const mapping = { fuelInvoiceShipToName: 'Example Gen7', fuelInvoiceCustomerId: 'C00001' };

function handlers(method, path) {
  const routeHandlers = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method])
    .route.stack.map(layer => layer.handle);
  return method === 'put' ? [auth, ...routeHandlers] : routeHandlers;
}

async function runRoute(routeHandlers, { role, body, override } = {}) {
  const req = {
    body,
    params: { id: locationId },
    originalUrl: '/api/locations',
    header: name => name === 'Authorization' && role
      ? `Bearer ${jwt.sign({ id: locationId }, testSecret)}`
      : undefined,
  };
  if (role) {
    const user = { _id: locationId, role: {
      permissionsArray: [{ permId: settingsPermission, value: role === 'settings' }],
    } };
    if (override !== undefined) user.customPermissionsArray = [{ permId: settingsPermission, value: override }];
    vi.spyOn(User, 'findById').mockReturnValue({
      populate: () => ({ select: () => ({ lean: async () => user }) }),
    });
  }
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    set: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  async function runHandler(index) {
    const handle = routeHandlers[index];
    if (!handle) return;
    let continuation;
    await handle(req, res, () => { continuation = runHandler(index + 1); });
    await continuation;
  }
  await runHandler(0);
  return res;
}

describe('Fuel invoice locations contract', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', testSecret);
    getPermissionMap().set('settings', settingsPermission);
    vi.spyOn(Maintenance, 'findOne').mockReturnValue({ lean: async () => null });
    logChange.mockClear();
  });

  afterEach(() => {
    getPermissionMap().delete('settings');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('requires a Hub session and exposes only the configured mapping fields', async () => {
    const projection = vi.fn().mockReturnValue({ lean: async () => [
      { ...mapping, stationName: 'Example Location', managerCode: 1234 },
    ] });
    const find = vi.spyOn(Location, 'find').mockReturnValue({ select: projection });
    const path = '/fuel-invoice-customers';
    expect((await runRoute(handlers('get', path))).statusCode).toBe(401);
    expect(find).not.toHaveBeenCalled();
    const response = await runRoute(handlers('get', path), { role: 'operator' });
    expect(response.statusCode).toBe(200);
    expect(response.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(projection).toHaveBeenCalledWith({
      fuelInvoiceShipToName: 1, fuelInvoiceCustomerId: 1, _id: 0,
    });
    expect(response.json).toHaveBeenCalledWith({
      mappings: [{ shipToName: 'Example Gen7', customerId: 'C00001' }],
    });
  });

  it('requires the Settings permission even without a permission header', async () => {
    const update = vi.spyOn(Location, 'findByIdAndUpdate');
    const response = await runRoute(handlers('put', '/:id'), { role: 'operator', body: mapping });
    expect(response.statusCode).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects a partial mapping and saves an authorized edit as a pair', async () => {
    const before = new Location({ _id: locationId, stationName: 'Example' });
    const after = new Location({ ...before.toObject(), ...mapping });
    const locationQuery = doc => Object.assign(Promise.resolve(doc), { select: vi.fn() });
    const find = vi.spyOn(Location, 'findById').mockReturnValue(locationQuery(before));
    const update = vi.spyOn(Location, 'findByIdAndUpdate').mockReturnValue(locationQuery(after));
    const incomplete = await runRoute(handlers('put', '/:id'), {
      role: 'settings', body: { fuelInvoiceShipToName: 'Example Gen7' },
    });
    expect(incomplete.statusCode).toBe(400);
    expect(find).not.toHaveBeenCalled();
    const saved = await runRoute(handlers('put', '/:id'), {
      role: 'settings', body: { fuelInvoiceShipToName: ' Example   Gen7 ', fuelInvoiceCustomerId: ' C00001 ' },
    });
    expect(saved.statusCode).toBe(200);
    expect(update).toHaveBeenCalledWith(locationId, { $set: mapping }, { new: true, runValidators: true });
    expect(logChange).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      source: 'settings.sites', after: expect.objectContaining(mapping),
    }));
  });

  it.each([{ sageEntityId: 'G230' }, { sageEntityKey: '152' }])(
    'requires the Settings permission for a Sage entity field', async body => {
      const update = vi.spyOn(Location, 'findByIdAndUpdate');
      expect((await runRoute(handlers('put', '/:id'), { role: 'operator', body })).statusCode).toBe(403);
      expect(update).not.toHaveBeenCalled();
    }
  );

  it('selects the optional Sage entity ID only for users with Settings access', async () => {
    const listQuery = Object.assign(Promise.resolve([]), { select: vi.fn() });
    const detailQuery = Object.assign(Promise.resolve(new Location({ _id: locationId })), { select: vi.fn() });
    detailQuery.select.mockReturnValue(detailQuery);
    vi.spyOn(Location, 'find').mockReturnValue(listQuery);
    vi.spyOn(Location, 'findById').mockReturnValue(detailQuery);
    for (const [path, projection] of [['/settings', listQuery.select], ['/settings/:id', detailQuery.select]]) {
      expect((await runRoute(handlers('get', path), { role: 'operator' })).statusCode).toBe(200);
      expect((await runRoute(handlers('get', path), { role: 'settings', override: false })).statusCode).toBe(200);
      expect(projection).not.toHaveBeenCalledWith('+sageEntityId');
      expect((await runRoute(handlers('get', path), { role: 'settings' })).statusCode).toBe(200);
      expect(projection).toHaveBeenCalledWith('+sageEntityId');
    }
    expect(Location.schema.path('sageEntityId').options.select).toBe(false);
    expect(Location.schema.path('sageEntityKey').options.select).toBeUndefined();
  });

  it('validates and audits Sage entity edits independently of the fuel invoice mapping', async () => {
    const before = new Location({ _id: locationId, sageEntityKey: '152' });
    const after = new Location({ ...before.toObject(), sageEntityId: 'G230' });
    const locationQuery = doc => Object.assign(Promise.resolve(doc), { select: vi.fn() });
    vi.spyOn(Location, 'findById').mockReturnValue(locationQuery(before));
    const update = vi.spyOn(Location, 'findByIdAndUpdate').mockReturnValue(locationQuery(after));
    const submit = body => runRoute(handlers('put', '/:id'), { role: 'settings', body });
    expect((await submit({ 'sageEntityId.invalid': 'G230' })).statusCode).toBe(400);
    expect((await submit({ sageEntityKey: 152 })).statusCode).toBe(400);
    expect((await submit({ sageEntityId: 'G'.repeat(65) })).statusCode).toBe(400);
    expect(update).not.toHaveBeenCalled();

    expect((await submit({ sageEntityId: ' G230 ' })).statusCode).toBe(200);
    expect(update).toHaveBeenLastCalledWith(locationId, { $set: { sageEntityId: 'G230' } }, { new: true, runValidators: true });
    expect(logChange).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      source: 'settings.sites', after: expect.objectContaining({ sageEntityId: 'G230', sageEntityKey: '152' }),
    }));
    expect((await submit({ sageEntityKey: ' ' })).statusCode).toBe(200);
    expect(update).toHaveBeenLastCalledWith(locationId, { $set: { sageEntityKey: '' } }, { new: true, runValidators: true });
  });
});
