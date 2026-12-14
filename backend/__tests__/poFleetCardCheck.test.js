import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import express from 'express';
import { createPoFleetCardCheckRouter } from '../routes/poFleetCardCheck.js';
import { dispatchPoFleetCardCheckNotifications } from '../services/poFleetCardCheckNotifications.js';

const operatorId = '507f1f77bcf86cd799439011';
const fleetId = '507f1f77bcf86cd799439012';
const eventId = '507f1f77bcf86cd799439013';
const secondEventId = '507f1f77bcf86cd799439014';
const checkedAt = new Date('2026-08-01T17:14:15.000Z');
const permissionMap = new Map([['po', 1], ['po.cardCheckLog', 2]]);
const cardNumber = '1234567890123456';
const checkId = 'b19395be-8ea3-45bf-af38-4915915f9244';
const payload = { cardNumber, checkId, stationName: 'Sample Site' };
const fleetCard = { _id: fleetId, status: 'lost', customerName: 'Sample Fleet', numberPlate: 'private', fleetCardNumber: cardNumber };
const event = {
  _id: eventId, site: 'Sample Site', checkedAt, cardLast4: '3456', status: 'lost', hubAccount: 'employee@example.invalid',
  fleetCustomerName: 'Sample Fleet', notificationStatus: 'pending', timezone: 'America/Toronto',
};

function query(result) {
  const builder = { lean: vi.fn().mockResolvedValue(result) };
  for (const method of ['select', 'sort', 'limit']) builder[method] = vi.fn().mockReturnValue(builder);
  return builder;
}

describe('PO fleet card checks and report', () => {
  let server, base, user, fleet, locations, events, listQuery, logger;
  const check = (body = payload) => fetch(base + '/fleet-card-check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const list = (suffix = '') => fetch(base + '/fleet-card-check-log' + suffix);

  beforeEach(async () => {
    user = {
      _id: operatorId, email: 'employee@example.invalid', stationName: 'Sample Site',
      site_access: { 'Other Allowed Site': true, 'Restricted Site': false },
      role: { permissionsArray: [{ permId: 1, value: true }, { permId: 2, value: true }] },
    };
    listQuery = query([event, { ...event, _id: secondEventId }]);
    fleet = { findOne: vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue(fleetCard) }) };
    locations = { findOne: vi.fn().mockReturnValue(query({ timezone: 'America/Toronto' })) };
    events = { find: vi.fn().mockReturnValue(listQuery), updateOne: vi.fn().mockResolvedValue({ acknowledged: true }) };
    logger = { error: vi.fn() };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use(createPoFleetCardCheckRouter({
      fleet, locations, events, logger, readPermissionMap: () => permissionMap,
      now: () => checkedAt, eventKeySecret: () => 'fixture secret',
    }));
    server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  it('enforces separate fixed permissions and site denials before querying card or log data', async () => {
    user.customPermissionsArray = [{ permId: 1, value: false }];
    expect((await check()).status).toBe(403);
    expect((await list()).status).toBe(200);
    user.customPermissionsArray = [{ permId: 2, value: false }];
    expect((await list()).status).toBe(403);
    user.customPermissionsArray = [];
    user.site_access['Sample Site'] = false;
    expect((await check()).status).toBe(403);
    expect((await list('?site=Sample%20Site')).status).toBe(403);
    user = undefined;
    expect((await list()).status).toBe(401);
    expect(fleet.findOne).not.toHaveBeenCalled();
    expect(events.find).toHaveBeenCalledTimes(1);
  });

  it('uses a stable retry key and persists a masked, attributed exception for email', async () => {
    const response = await check();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ valid: false, status: 'lost', reason: 'lost' });
    const [key, update, options] = events.updateOne.mock.calls[0];
    expect(update.$setOnInsert).toMatchObject({
      site: event.site, cardLast4: '3456', status: 'lost', checkedAt, hubAccount: event.hubAccount,
      fleetId, operatorId, fleetCustomerName: 'Sample Fleet', notificationStatus: 'pending',
    });
    expect(JSON.stringify(update)).not.toContain(cardNumber);
    expect(options).toMatchObject({ upsert: true });
    await check();
    expect(events.updateOne.mock.calls[1][0]).toEqual(key);
    await check({ ...payload, cardNumber: '2234567890123456' });
    expect(events.updateOne.mock.calls[2][0]).not.toEqual(key);
  });

  it('skips active cards and records not-found without changing the verification result on a storage error', async () => {
    const select = vi.fn();
    fleet.findOne.mockReturnValue({ select });
    select.mockResolvedValueOnce({ ...fleetCard, status: 'active' }).mockResolvedValueOnce(null);
    expect(await (await check()).json()).toEqual({ valid: true, status: 'active', reason: 'active' });
    expect(events.updateOne).not.toHaveBeenCalled();
    events.updateOne.mockRejectedValueOnce(new Error('storage unavailable'));
    expect(await (await check()).json()).toEqual({ valid: false, reason: 'not_found' });
    expect(events.updateOne.mock.calls[0][1].$setOnInsert).toMatchObject({ cardLast4: '3456', status: 'not_found' });
    expect(logger.error).toHaveBeenCalledWith('[PO card check] Exception event could not be recorded.');
  });

  it('filters and paginates only authorized sites without exposing internal data', async () => {
    const result = await (await list('?limit=1&status=lost&from=2026-08-01T00:00:00Z&to=2026-08-02T00:00:00Z')).json();
    expect(result.sites).toEqual(['Other Allowed Site', 'Sample Site']);
    expect(result.events).toEqual([{
      id: eventId, site: event.site, checkedAt: checkedAt.toISOString(), cardLast4: '3456', status: 'lost',
      hubAccount: event.hubAccount, fleetCustomerName: 'Sample Fleet', notificationStatus: 'pending',
    }]);
    expect(events.find.mock.calls[0][0]).toMatchObject({
      site: { $in: result.sites }, status: 'lost',
      checkedAt: { $gte: new Date('2026-08-01T00:00:00Z'), $lt: new Date('2026-08-02T00:00:00Z') },
    });
    expect(listQuery.limit).toHaveBeenCalledWith(2);
    expect((await list(`?cursor=${result.nextCursor}`)).status).toBe(200);
    expect(events.find.mock.calls[1][0].$or[0]).toEqual({ checkedAt: { $lt: checkedAt } });
    expect((await list('?cursor=bad&limit=1000')).status).toBe(400);
  });
});

describe('PO card-check notification dispatch', () => {
  it('retries an uncertain enqueue with the same queue ID and sends only masked details', async () => {
    const events = { find: vi.fn().mockReturnValue(query([event])), updateOne: vi.fn().mockResolvedValue({}) };
    const queue = { add: vi.fn().mockRejectedValueOnce(new Error('queue unavailable')).mockResolvedValue({}) };
    const logger = { error: vi.fn(), warn: vi.fn() };
    expect(await dispatchPoFleetCardCheckNotifications({ events, queue, now: checkedAt, logger }))
      .toEqual({ queued: 0, deferred: 1 });
    expect(events.updateOne.mock.calls[0][1]).toEqual({ $set: { notificationAvailableAt: new Date('2026-08-01T17:19:15.000Z') } });
    expect(await dispatchPoFleetCardCheckNotifications({ events, queue, now: new Date('2026-08-01T17:20:15.000Z'), logger }))
      .toEqual({ queued: 1, deferred: 0 });
    const [, mail, options] = queue.add.mock.calls[1];
    expect(queue.add.mock.calls[0][2].jobId).toBe(options.jobId);
    expect(mail).toMatchObject({ to: 'mohammad@gen7fuel.com', poFleetCardCheckEventId: eventId });
    expect(mail.text).toContain('Card ending in: 3456');
    expect(mail.text).toContain('EDT');
    expect(mail.text).not.toContain(cardNumber);
    expect(events.updateOne.mock.calls[1]).toEqual([
      { _id: eventId, notificationStatus: 'pending' },
      { $set: { notificationStatus: 'queued' } },
    ]);
  });
});

describe('PO card-check email worker outcome', () => {
  function workerFixture() {
    const send = vi.fn();
    const actualRequire = createRequire(import.meta.url);
    const filename = actualRequire.resolve('../queues/emailQueue');
    const module = { exports: {} };
    class UnrecoverableError extends Error {
      constructor(message) {
        super(message);
        this.name = 'UnrecoverableError';
      }
    }
    const load = runInNewContext(`(function(require, module) { ${readFileSync(filename, 'utf8')}\n})`, {
      AbortSignal,
      console: { error: vi.fn() },
      fetch: send,
      process: { env: { EMAIL_SERVICE_URL: 'http://mock-relay', EMAIL_SERVICE_API_KEY: 'mock-key' } },
    });
    load(name => ({
      bullmq: { Queue: class {}, UnrecoverableError },
      '../runtime/workers': { createWorker: () => null },
      '../utils/redisClient': {},
    })[name] || actualRequire(name), module);
    const recordCardDelivery = vi.fn().mockResolvedValue(undefined);
    const job = {
      id: 'first-job',
      timestamp: 100,
      data: { to: 'owner@example.invalid', subject: 'Card check', text: 'Fixture', poFleetCardCheckEventId: eventId },
      attemptsMade: 0,
      opts: { attempts: 5 },
    };
    return {
      send, job, recordCardDelivery,
      process: (value = job) => module.exports.processEmailJob(value, { recordCardDelivery }),
    };
  }

  it('replays a confirmed send with the same relay key if recording delivery failed', async () => {
    const fixture = workerFixture();
    fixture.send.mockResolvedValue({ ok: true });
    fixture.recordCardDelivery.mockRejectedValueOnce(new Error('Mongo unavailable'));
    await expect(fixture.process()).rejects.toThrow('Could not record confirmed PO fleet card alert delivery.');
    await fixture.process({ ...fixture.job, id: 'recreated-job', timestamp: 200 });
    const requests = fixture.send.mock.calls.map(([, request]) => request);
    expect(requests.map(request => request.headers['Idempotency-Key'])).toEqual([
      `poFleetCardCheck:${eventId}`, `poFleetCardCheck:${eventId}`,
    ]);
    expect(JSON.parse(requests[0].body)).not.toHaveProperty('poFleetCardCheckEventId');
    expect(fixture.recordCardDelivery).toHaveBeenLastCalledWith(eventId, 'sent');
  });

  it('only retries confirmed temporary failures and marks ambiguous delivery for review', async () => {
    const fixture = workerFixture();
    fixture.send
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ retryable: true }) })
      .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: 'ambiguous_delivery' }) })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ retryable: false }) });
    await expect(fixture.process()).rejects.toThrow('temporarily unavailable');
    expect(fixture.recordCardDelivery).not.toHaveBeenCalled();
    await expect(fixture.process()).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(fixture.recordCardDelivery).toHaveBeenLastCalledWith(eventId, 'unknown');
    await expect(fixture.process()).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(fixture.recordCardDelivery).toHaveBeenLastCalledWith(eventId, 'failed');
  });
});
