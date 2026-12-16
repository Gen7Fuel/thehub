import { createRequire } from 'node:module';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const FleetCustomer = require('../models/FleetCustomer');
const { getPermissionMap } = require('../utils/permissionStore');
const router = require('../routes/fleetCustomerRoutes');

const permission = 'fleetCardAssignment';
const permissionId = 42;
const path = '/api/fleet-customers';
const customer = {
  _id: '507f1f77bcf86cd799439011',
  name: 'Example Fleet',
  email: 'fleet@example.invalid',
  username: 'example-fleet',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

describe('Fleet Customers directory', () => {
  let server, base, user;

  beforeEach(async () => {
    getPermissionMap().set(permission, permissionId);
    user = { role: { permissionsArray: [{ permId: permissionId, value: true }] } };
    const app = express();
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use(path, router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}${path}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    getPermissionMap().delete(permission);
    vi.restoreAllMocks();
  });

  it('returns a sorted, safe field projection in the array Desk expects', async () => {
    const lean = vi.fn().mockResolvedValue([{ ...customer, password: 'mock hash', extra: 'private' }]);
    const sort = vi.fn().mockReturnValue({ lean });
    const select = vi.fn().mockReturnValue({ sort });
    vi.spyOn(FleetCustomer, 'find').mockReturnValue({ select });

    const response = await fetch(base);

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual([customer]);
    expect(select).toHaveBeenCalledWith('_id name email username createdAt updatedAt');
    expect(sort).toHaveBeenCalledWith({ name: 1 });
  });

  it('denies an unauthorized user and honors an explicit user override', async () => {
    const find = vi.spyOn(FleetCustomer, 'find');
    user.customPermissionsArray = [{ permId: permissionId, value: false }];
    expect((await fetch(base)).status).toBe(403);
    user = { role: { permissionsArray: [] } };
    expect((await fetch(base)).status).toBe(403);
    expect(find).not.toHaveBeenCalled();
  });

  it('leaves retired customer management and credential routes unavailable', async () => {
    const id = customer._id;
    expect((await fetch(base, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${base}/${id}`, { method: 'PUT' })).status).toBe(404);
    expect((await fetch(`${base}/${id}/credentials`, { method: 'PATCH' })).status).toBe(404);
    expect((await fetch(`${base}/${id}/revoke-credentials`, { method: 'PATCH' })).status).toBe(404);
  });
});
