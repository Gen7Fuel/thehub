import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import express from 'express';
import { createHubLogRouter } from '../routes/hubLogRoutes.js';

const { HubLogArchiveError } = createRequire(import.meta.url)('../services/hubLogArchiveReader');

const log = {
  _id: '507f1f77bcf86cd799439012',
  createdAt: new Date('2026-11-29T15:42:01.000Z'),
  action: 'update',
  resourceType: 'location',
};
const grantedUser = () => ({ role: { permissionsArray: [{ permId: 42, value: true }] } });

function mockModel() {
  const query = { lean: vi.fn().mockResolvedValue([log]) };
  for (const method of ['select', 'sort', 'limit', 'maxTimeMS']) {
    query[method] = vi.fn().mockReturnValue(query);
  }
  const aggregateQuery = { option: vi.fn().mockResolvedValue([]) };
  const edgeQuery = { lean: vi.fn().mockResolvedValue({ createdAt: log.createdAt }) };
  for (const method of ['select', 'sort', 'maxTimeMS']) {
    edgeQuery[method] = vi.fn().mockReturnValue(edgeQuery);
  }
  return {
    find: vi.fn().mockReturnValue(query), query,
    findOne: vi.fn().mockReturnValue(edgeQuery), edgeQuery,
    aggregate: vi.fn().mockReturnValue(aggregateQuery), aggregateQuery,
  };
}

describe('Hub Logs read-only routes', () => {
  let server, baseUrl, user, accessLog, changeLog, permissionMap, readArchive;

  beforeEach(async () => {
    user = grantedUser();
    accessLog = mockModel();
    changeLog = mockModel();
    permissionMap = new Map([['settings.hubLogs', 42]]);
    readArchive = vi.fn().mockResolvedValue({ availableDays: [] });
    const app = express();
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use('/api/hub-logs', createHubLogRouter({
      accessLog,
      changeLog,
      readPermissionMap: () => permissionMap,
      readArchive,
      now: () => new Date('2026-12-01T12:00:00Z'),
    }));
    server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/hub-logs`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  const get = (path, options) => fetch(`${baseUrl}/${path}`, options);

  it('requires a real permission grant for both collections and honors user overrides', async () => {
    user = undefined;
    expect((await get('access')).status).toBe(401);
    user = { role: { permissionsArray: [] } };
    const fakeGrant = { headers: { 'X-Required-Permission': 'settings.hubLogs' } };
    expect((await get('access', fakeGrant)).status).toBe(403);
    expect((await get('change', fakeGrant)).status).toBe(403);
    user = { ...grantedUser(), customPermissionsArray: [{ permId: 42, value: false }] };
    expect((await get('change')).status).toBe(403);
    expect(accessLog.find).not.toHaveBeenCalled();
    expect(changeLog.find).not.toHaveBeenCalled();

    user = { customPermissionsArray: [{ permId: 42, value: true }] };
    expect((await get('change')).status).toBe(200);
    permissionMap.clear();
    expect((await get('change')).status).toBe(403);
  });

  it('queries the selected model with combined filters, a UTC date range and a bounded page size', async () => {
    const params = new URLSearchParams({
      q: '[.+]', site: 'Rankin', action: 'read', source: 'settings.users', resourceType: 'user',
      statusCode: '403', success: 'false', from: '2026-11-29', to: '2026-11-30',
      requestId: 'request-1', limit: '200',
    });
    const response = await get(`access?${params}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      logs: [{ ...log, createdAt: log.createdAt.toISOString() }],
      nextCursor: null,
    });
    expect(changeLog.find).not.toHaveBeenCalled();
    const [filter] = accessLog.find.mock.calls[0];
    expect(filter).toMatchObject({
      action: 'read',
      source: 'settings.users',
      resourceType: 'user',
      statusCode: 403,
      success: false,
      requestId: 'request-1',
      createdAt: { $gte: new Date('2026-11-29T00:00:00Z'), $lt: new Date('2026-12-01T00:00:00Z') },
    });
    expect(filter.$and[0]).toEqual({ $or: [{ site: 'Rankin' }, { locationName: 'Rankin' }] });
    const search = filter.$and[1].$or;
    expect(search.map(Object.keys)).toEqual([['username'], ['message'], ['path']]);
    expect(search[0].username.test('Viewed [.+]')).toBe(true);
    expect(search[0].username.test('Viewed .')).toBe(false);
    expect(search[2].path.test('/api/locations/[.+]')).toBe(true);
    expect(search[2].path.test('/api/locations?token=[.+]')).toBe(false);
    expect(accessLog.query.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(accessLog.query.limit).toHaveBeenCalledWith(101);
    expect(accessLog.query.maxTimeMS).toHaveBeenCalledWith(5000);
  });

  it('continues a page using the last returned date and ID even if entries share a timestamp', async () => {
    const following = { ...log, _id: '507f1f77bcf86cd799439011' };
    accessLog.query.lean.mockResolvedValueOnce([log, following]).mockResolvedValueOnce([following]);
    const first = await (await get('access?limit=1')).json();
    expect(first.logs.map(item => item._id)).toEqual([log._id]);
    expect(first.nextCursor).toBeTruthy();
    const second = await (await get(`access?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    expect(second.logs.map(item => item._id)).toEqual([following._id]);
    expect(second.nextCursor).toBeNull();
    const [filter] = accessLog.find.mock.calls[1];
    const [older, tie] = filter.$and[0].$or;
    expect(older).toEqual({ createdAt: { $lt: log.createdAt } });
    expect(tie.createdAt).toEqual(log.createdAt);
    expect(tie._id.$lt.toString()).toBe(log._id);
  });

  it('sorts oldest first and continues after the timestamp and ID in ascending order', async () => {
    const following = { ...log, _id: '507f1f77bcf86cd799439013' };
    changeLog.query.lean.mockResolvedValueOnce([log, following]).mockResolvedValueOnce([following]);
    const first = await (await get('change?sort=asc&limit=1')).json();
    expect(first.logs.map(item => item._id)).toEqual([log._id]);
    expect(first.nextCursor).toBeTruthy();

    const second = await (await get(`change?sort=asc&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    expect(second.logs.map(item => item._id)).toEqual([following._id]);
    expect(second.nextCursor).toBeNull();
    expect(changeLog.query.sort.mock.calls).toEqual([[{ createdAt: 1, _id: 1 }], [{ createdAt: 1, _id: 1 }]]);
    const [filter] = changeLog.find.mock.calls[1];
    const [newer, tie] = filter.$and[0].$or;
    expect(newer).toEqual({ createdAt: { $gt: log.createdAt } });
    expect(tie.createdAt).toEqual(log.createdAt);
    expect(tie._id.$gt.toString()).toBe(log._id);
  });

  it('combines exact multi-select values and searches only the message', async () => {
    const params = new URLSearchParams([
      ['sites', 'Rankin'], ['sites', 'Sarnia'],
      ['usernames', 'first@example.com'], ['usernames', 'second@example.com'],
      ['actions', 'update'], ['sources', 'settings.sites'], ['resourceTypes', 'location'],
      ['statusCodes', '200'], ['statusCodes', '304'], ['success', 'true'],
      ['message', '[literal]'],
    ]);
    expect((await get(`access?${params}`)).status).toBe(200);
    const [filter] = accessLog.find.mock.calls[0];
    expect(filter).toEqual({
      success: true,
      message: /\[literal\]/i,
      $and: [
        { $or: [{ site: { $in: ['Rankin', 'Sarnia'] } }, { locationName: { $in: ['Rankin', 'Sarnia'] } }] },
        { username: { $in: ['first@example.com', 'second@example.com'] } },
        { action: { $in: ['update'] } },
        { source: { $in: ['settings.sites'] } },
        { resourceType: { $in: ['location'] } },
        { statusCode: { $in: [200, 304] } },
      ],
    });
  });

  it('matches a resource ID in its stored types and includes bulk change records', async () => {
    const objectId = '507f1f77bcf86cd799439012';
    expect((await get(`access?resourceId=${objectId}`)).status).toBe(200);
    const [accessFilter] = accessLog.find.mock.calls[0];
    expect(accessFilter.$and[0].resourceId.toHexString()).toBe(objectId);

    expect((await get(`change?resourceId=${objectId}`)).status).toBe(200);
    const [objectFilter] = changeLog.find.mock.calls[0];
    const [single, bulk] = objectFilter.$and[0].$or;
    expect(single.resourceId.$in.map(String)).toEqual([objectId, objectId]);
    expect(single.resourceId.$in[1].toHexString()).toBe(objectId);
    expect(bulk.resourceIds.$in).toEqual(single.resourceId.$in);

    expect((await get('change?resourceId=103&resourceType=location')).status).toBe(200);
    const [numericFilter] = changeLog.find.mock.calls[1];
    expect(numericFilter).toEqual({
      resourceType: 'location',
      $and: [{ $or: [{ resourceId: { $in: ['103', 103] } }, { resourceIds: { $in: ['103', 103] } }] }],
    });
  });

  it('requires a Hub Logs grant to look up filter options', async () => {
    user = undefined;
    expect((await get('access/filter-options?field=sites')).status).toBe(401);
    user = { role: { permissionsArray: [] } };
    expect((await get('access/filter-options?field=sites')).status).toBe(403);
    expect(accessLog.aggregate).not.toHaveBeenCalled();
  });

  it('deduplicates options from both site fields over the selected UTC dates', async () => {
    changeLog.aggregateQuery.option.mockResolvedValue([{ _id: 'Rankin' }, { _id: 'Sarnia' }]);
    const response = await get('change/filter-options?field=sites&from=2026-11-29&to=2026-11-30');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ values: ['Rankin', 'Sarnia'], nextCursor: null });
    expect(accessLog.aggregate).not.toHaveBeenCalled();
    expect(changeLog.find).not.toHaveBeenCalled();
    const [pipeline] = changeLog.aggregate.mock.calls[0];
    expect(pipeline).toEqual([
      { $match: { createdAt: { $gte: new Date('2026-11-29T00:00:00Z'), $lt: new Date('2026-12-01T00:00:00Z') } } },
      { $project: { value: ['$site', '$locationName'] } },
      { $unwind: '$value' },
      { $match: { value: { $type: 'string', $regex: expect.any(RegExp) } } },
      { $group: { _id: '$value' } },
      { $sort: { _id: 1 } },
      { $limit: 51 },
    ]);
    expect(changeLog.aggregateQuery.option).toHaveBeenCalledWith({ maxTimeMS: 5000 });
  });

  it('continues an options page after the last returned value and rejects an unrelated cursor', async () => {
    const entries = Array.from({ length: 51 }, (_, index) => ({ _id: `user-${String(index).padStart(2, '0')}` }));
    accessLog.aggregateQuery.option.mockResolvedValueOnce(entries).mockResolvedValueOnce([entries.at(-1)]);
    const first = await (await get('access/filter-options?field=usernames')).json();
    expect(first.values).toEqual(entries.slice(0, 50).map(({ _id }) => _id));
    expect(first.nextCursor).toBeTruthy();

    const next = await (await get(`access/filter-options?field=usernames&after=${first.nextCursor}`)).json();
    expect(next).toEqual({ values: ['user-50'], nextCursor: null });
    const [pipeline] = accessLog.aggregate.mock.calls[1];
    expect(pipeline[2].$match.value.$gt).toBe('user-49');

    expect((await get(`access/filter-options?field=sources&after=${first.nextCursor}`)).status).toBe(400);
    expect(accessLog.aggregate).toHaveBeenCalledTimes(2);
  });

  it('returns numeric HTTP status values as selectable strings', async () => {
    accessLog.aggregateQuery.option.mockResolvedValue([{ _id: 200 }, { _id: 304 }]);
    const response = await get('access/filter-options?field=statusCodes');
    expect(await response.json()).toEqual({ values: ['200', '304'], nextCursor: null });
    const [pipeline] = accessLog.aggregate.mock.calls[0];
    expect(pipeline[1]).toEqual({ $project: { value: '$statusCode' } });
    expect(pipeline[2].$match.value).toMatchObject({ $type: 'number', $gte: 100, $lte: 599 });
  });

  it.each(['field=__proto__', 'field=userId', 'field=sites&after=junk', 'field=sites&from=2026-02-31'])(
    'rejects invalid option fields, cursors and dates before querying MongoDB (%s)', async (query) => {
      expect((await get(`change/filter-options?${query}`)).status).toBe(400);
      expect(changeLog.aggregate).not.toHaveBeenCalled();
    },
  );

  it('retains the change diff, redacts credentials and omits raw snapshots', async () => {
    changeLog.query.lean.mockResolvedValue([{
      ...log,
      changes: [
        { operation: 'replace', path: 'stationName', before: 'Before', after: 'After' },
        { operation: 'replace', path: 'credentials.password', before: 'old hash', after: 'new hash' },
        { operation: 'add', path: 'store', after: { name: 'A', managerCode: '1201' } },
      ],
      path: '/api/locations?token=sensitive',
    }]);
    const response = await (await get('change')).json();
    expect(accessLog.find).not.toHaveBeenCalled();
    const [projection] = changeLog.query.select.mock.calls[0];
    expect(projection).toContain('changes changeSummary changesTruncated bulk');
    expect(projection).not.toMatch(/beforeSnapshot|afterSnapshot/);
    expect(response.logs[0]).toMatchObject({
      path: '/api/locations',
      changes: [
        { operation: 'replace', path: 'stationName', before: 'Before', after: 'After' },
        { operation: 'replace', path: 'credentials.password', before: '[REDACTED]', after: '[REDACTED]' },
        { operation: 'add', path: 'store', after: { name: 'A', managerCode: '[REDACTED]' } },
      ],
    });
  });

  it.each([
    'site[$ne]=Rankin', 'q=a&q=b', 'from=2026-02-31', 'from=2026-11-30&to=2026-11-29',
    'success=yes', 'statusCode=99', 'cursor=junk', 'limit=0', 'statusCodes=4999',
    'usernames[$ne]=other', 'message=a&message=b', 'resourceId=not-an-object-id',
    'sort=newest', 'sort=asc&sort=desc',
    Array.from({ length: 21 }, (_, index) => `usernames=user-${index}`).join('&'),
  ])('rejects bad filters before querying MongoDB (%s)', async (query) => {
    const response = await get(`access?${query}`);
    expect(response.status).toBe(400);
    expect(accessLog.find).not.toHaveBeenCalled();
  });

  it('exposes only the two log types and supports no writes', async () => {
    expect((await get('archive')).status).toBe(404);
    expect((await get('access', { method: 'DELETE' })).status).toBe(404);
    expect(accessLog.find).not.toHaveBeenCalled();
    expect(changeLog.find).not.toHaveBeenCalled();
  });

  it('returns UTC live range boundaries and keeps Historical Logs before the earliest live day', async () => {
    accessLog.edgeQuery.lean
      .mockResolvedValueOnce({ createdAt: new Date('2026-11-27T23:59:59.999Z') })
      .mockResolvedValueOnce({ createdAt: new Date('2026-12-01T00:00:00.000Z') });
    const response = await get('access/range');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      liveFrom: '2026-11-27', liveTo: '2026-12-01', historicalThrough: '2026-11-26',
    });
    expect(accessLog.edgeQuery.sort.mock.calls).toEqual([[{ createdAt: 1, _id: 1 }], [{ createdAt: -1, _id: -1 }]]);
    expect(changeLog.findOne).not.toHaveBeenCalled();
    expect(readArchive).not.toHaveBeenCalled();
  });

  it.each([
    { oldest: null, liveDay: null },
    { oldest: { createdAt: new Date('2026-12-02T00:00:00Z') }, liveDay: '2026-12-02' },
  ])('caps Historical Logs at yesterday when the live range is empty or future-only (%j)', async ({ oldest, liveDay }) => {
    changeLog.edgeQuery.lean.mockResolvedValue(oldest);
    const response = await get('change/range');
    expect(await response.json()).toEqual({
      liveFrom: liveDay, liveTo: liveDay, historicalThrough: '2026-11-30',
    });
  });

  it('checks permission before reading historical ranges, files, or options', async () => {
    user = undefined;
    expect((await get('access/range')).status).toBe(401);
    user = { role: { permissionsArray: [] } };
    expect((await get('access/range')).status).toBe(403);
    expect((await get('access/history?from=2026-11-28&to=2026-11-28')).status).toBe(403);
    expect((await get('change/history/filter-options?from=2026-11-28&to=2026-11-28&field=sites')).status).toBe(403);
    expect(accessLog.findOne).not.toHaveBeenCalled();
    expect(changeLog.findOne).not.toHaveBeenCalled();
    expect(readArchive).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'from=2026-11-28',
    'from=2026-11-29&to=2026-11-28',
    'from=2026-11-21&to=2026-11-28',
    'from=2026-11-25&to=2026-11-29',
    'from=2026-11-25&to=2026-11-25&cursor=junk',
  ])('rejects ineligible historical windows or invalid filters before opening archives (%s)', async (params) => {
    expect((await get(`access/history?${params}`)).status).toBe(400);
    expect(readArchive).not.toHaveBeenCalled();
  });

  it('accepts an inclusive seven-day archive range and reports coverage when filters find nothing', async () => {
    accessLog.edgeQuery.lean
      .mockResolvedValueOnce({ createdAt: new Date('2026-11-29T15:42:01Z') })
      .mockResolvedValueOnce({ createdAt: new Date('2026-12-01T12:00:00Z') });
    changeLog.edgeQuery.lean.mockResolvedValue(null);
    readArchive.mockResolvedValueOnce({ availableDays: ['2026-11-22', '2026-11-28'] });
    const response = await get('access/history?from=2026-11-22&to=2026-11-28&usernames=somebody');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      logs: [], nextCursor: null, availableDays: ['2026-11-22', '2026-11-28'],
      liveRanges: {
        access: { liveFrom: '2026-11-29', liveTo: '2026-12-01', historicalThrough: '2026-11-28' },
        change: { liveFrom: null, liveTo: null, historicalThrough: '2026-11-30' },
      },
    });
    expect(accessLog.edgeQuery.sort.mock.calls).toEqual([[{ createdAt: 1, _id: 1 }], [{ createdAt: -1, _id: -1 }]]);
    expect(changeLog.edgeQuery.sort.mock.calls).toEqual([[{ createdAt: 1, _id: 1 }], [{ createdAt: -1, _id: -1 }]]);
    expect(readArchive).toHaveBeenCalledWith({
      type: 'access', from: new Date('2026-11-22T00:00:00Z'), to: new Date('2026-11-28T00:00:00Z'),
      signal: expect.any(AbortSignal), onRecord: expect.any(Function),
    });
  });

  it.each(['asc', 'desc'])('sorts, filters and paginates historical changes in %s order', async (sort) => {
    const base = {
      createdAt: '2026-11-28T15:00:00.000Z',
      resourceIds: [103],
      message: 'Changed [Site] record', action: 'update', success: true, statusCode: 200,
      locationName: 'Rankin', resourceType: 'location', requestId: 'request-1',
      path: '/api/locations?token=sensitive',
      changes: [{ operation: 'add', path: 'site.managerCode', after: '1201' }],
    };
    const id = '507f1f77bcf86cd79943901';
    const records = [
      { ...base, _id: `${id}2`, arbitraryProperty: 'ignored' },
      { ...base, _id: `${id}1`, beforeSnapshot: { site: 'secret' } },
      { ...base, _id: `${id}3`, requestId: 'different request' },
      { ...base, _id: `${id}4`, success: false },
      { ...base, _id: `${id}5`, resourceIds: [1] },
      { ...base, _id: `${id}6`, message: 'Changed Site record' },
      { ...base, _id: `${id}7`, locationName: 'Sarnia' },
    ];
    readArchive.mockImplementation(async ({ onRecord }) => {
      for (const entry of records) onRecord(entry);
      return { availableDays: ['2026-11-28'] };
    });
    const query = `from=2026-11-28&to=2026-11-28&sort=${sort}&limit=1&resourceId=103&sites=Rankin&actions=update&statusCodes=200&success=true&message=%5Bsite%5D&resourceType=location&requestId=request-1`;
    const first = await (await get(`change/history?${query}`)).json();
    const expected = sort === 'asc' ? [`${id}1`, `${id}2`] : [`${id}2`, `${id}1`];
    expect(first.logs).toEqual([{
      ...base, _id: expected[0], path: '/api/locations',
      changes: [{ operation: 'add', path: 'site.managerCode', after: '[REDACTED]' }],
    }]);
    expect(first.availableDays).toEqual(['2026-11-28']);
    expect(first.nextCursor).toBeTruthy();

    const second = await (await get(`change/history?${query}&cursor=${first.nextCursor}`)).json();
    expect(second.logs.map(entry => entry._id)).toEqual([expected[1]]);
    expect(second.availableDays).toEqual(first.availableDays);
    expect(second.nextCursor).toBeNull();
    expect(changeLog.find).not.toHaveBeenCalled();
  });

  it('continues pagination when large archived entries fill the response before the row limit', async () => {
    const largeValue = 'a'.repeat(3 * 1024 * 1024);
    const records = [10, 11, 12].map(hour => ({
      ...log,
      _id: `507f1f77bcf86cd7994390${hour}`,
      createdAt: `2026-11-28T${hour}:00:00.000Z`,
      changes: [{ operation: 'add', path: 'description', after: largeValue }],
    }));
    readArchive.mockImplementation(async ({ onRecord }) => {
      records.forEach(onRecord);
      return { availableDays: ['2026-11-28'] };
    });
    const path = 'change/history?from=2026-11-28&to=2026-11-28';
    const first = await (await get(path)).json();
    expect(first.logs.map(entry => entry._id)).toEqual([records[2]._id, records[1]._id]);
    expect(first.nextCursor).toBeTruthy();
    const next = await (await get(`${path}&cursor=${first.nextCursor}`)).json();
    expect(next.logs.map(entry => entry._id)).toEqual([records[0]._id]);
    expect(next.nextCursor).toBeNull();
  });

  it('builds distinct, paginated historical options from archived entries only', async () => {
    const sites = Array.from({ length: 51 }, (_, index) => `Site ${String(index).padStart(2, '0')}`);
    readArchive.mockImplementation(async ({ onRecord }) => {
      for (const site of sites.toReversed()) onRecord({ site, locationName: site, statusCode: 304 });
      onRecord({ site: '', locationName: 'Site 00', statusCode: 200 });
      return { availableDays: ['2026-11-28'] };
    });
    const range = 'from=2026-11-28&to=2026-11-28';
    const request = `change/history/filter-options?${range}&field=sites`;
    const first = await (await get(request)).json();
    expect(first.values).toEqual(sites.slice(0, 50));
    expect(first.nextCursor).toBeTruthy();
    expect(await (await get(`${request}&after=${first.nextCursor}`)).json()).toEqual({ values: ['Site 50'], nextCursor: null });
    expect(await (await get(`change/history/filter-options?${range}&field=statusCodes`)).json()).toEqual({
      values: ['200', '304'], nextCursor: null,
    });
    expect((await get(`change/history/filter-options?${range}&field=sources&after=${first.nextCursor}`)).status).toBe(400);
    expect(changeLog.aggregate).not.toHaveBeenCalled();
    expect(accessLog.findOne).not.toHaveBeenCalled();
    expect(changeLog.edgeQuery.sort.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ createdAt: 1, _id: 1 }]));
    expect(readArchive).toHaveBeenCalledTimes(3);
  });

  it('returns controlled archive errors without returning a partially read page', async () => {
    readArchive.mockImplementationOnce(async ({ onRecord }) => {
      onRecord({ ...log, createdAt: '2026-11-28T15:00:00.000Z' });
      throw new HubLogArchiveError(502, 'Archive is unavailable.');
    });
    const response = await get('change/history?from=2026-11-28&to=2026-11-28');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ message: 'Archive is unavailable.' });
  });

  it('aborts archive reading when the response connection closes', async () => {
    const client = new AbortController();
    const started = Promise.withResolvers();
    const stopped = Promise.withResolvers();
    readArchive.mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        stopped.resolve();
        reject(signal.reason);
      }, { once: true });
      started.resolve();
    }));

    const result = get('change/history?from=2026-11-28&to=2026-11-28', { signal: client.signal }).catch(error => error);
    await started.promise;
    client.abort();
    expect((await result).name).toBe('AbortError');
    await stopped.promise;
  });
});
