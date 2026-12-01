import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import express from 'express';
import { createCronJobRouter } from '../routes/cronJobRoutes.js';

const jobKey = 'dashboard-cache';
const requesterId = '507f1f77bcf86cd799439011';
const firstRun = {
  _id: '507f1f77bcf86cd799439013',
  jobKey,
  status: 'succeeded',
  trigger: 'scheduled',
  requestedAt: new Date('2026-12-01T15:42:01.000Z'),
};
const secondRun = { ...firstRun, _id: '507f1f77bcf86cd799439012' };
const permissionMap = new Map([['settings.cronJobs.view', 41], ['settings.cronJobs.run', 42]]);
const userWith = (...permIds) => ({
  _id: requesterId,
  role: { permissionsArray: permIds.map(permId => ({ permId, value: true })) },
});

function makeQuery(result) {
  const query = { lean: vi.fn().mockResolvedValue(result) };
  for (const method of ['select', 'sort', 'limit', 'maxTimeMS']) {
    query[method] = vi.fn().mockReturnValue(query);
  }
  return query;
}

describe('Cron Jobs routes', () => {
  let server, baseUrl, user, enqueue, audit, jobs, runs, historyQuery, detailQuery;

  beforeEach(async () => {
    user = userWith(41, 42);
    enqueue = vi.fn().mockResolvedValue({ runId: firstRun._id, requestedAt: firstRun.requestedAt });
    audit = vi.fn().mockResolvedValue(undefined);
    historyQuery = makeQuery([firstRun, secondRun]);
    detailQuery = makeQuery({ ...firstRun, logs: [{ seq: 1, level: 'info', message: 'Cached one store' }] });
    jobs = {
      find: vi.fn().mockReturnValue(makeQuery([{ _id: jobKey, name: 'Dashboard cache refresh', trackingEnabled: true }])),
      exists: vi.fn().mockReturnValue({ maxTimeMS: vi.fn().mockResolvedValue({ _id: jobKey }) }),
    };
    runs = { find: vi.fn().mockReturnValue(historyQuery), findOne: vi.fn().mockReturnValue(detailQuery) };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use('/api/cron-jobs', createCronJobRouter({ jobs, runs, enqueue, audit, readPermissionMap: () => permissionMap }));
    server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/cron-jobs`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  const post = (url, body = {}) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  it('enforces independent server permissions with user overrides', async () => {
    user = undefined;
    expect((await fetch(baseUrl)).status).toBe(401);
    user = userWith(42);
    expect((await fetch(baseUrl, { headers: { 'X-Required-Permission': 'settings.cronJobs.view' } })).status).toBe(403);
    user = userWith(41);
    expect((await post(`${baseUrl}/${jobKey}/runs`)).status).toBe(403);
    user = { ...userWith(41), customPermissionsArray: [{ permId: 41, value: false }] };
    expect((await fetch(`${baseUrl}/${jobKey}/runs/${firstRun._id}`)).status).toBe(403);
    expect(jobs.find).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('uses both the timestamp and ID to paginate runs with identical timestamps', async () => {
    const response = await fetch(`${baseUrl}/${jobKey}/runs?limit=1`);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const page = await response.json();
    expect(page.runs.map(run => run.id)).toEqual([firstRun._id]);
    expect(historyQuery.limit).toHaveBeenCalledWith(2);
    expect(historyQuery.select.mock.calls[0][0]).not.toContain('logs');

    historyQuery.lean.mockResolvedValueOnce([secondRun]);
    const secondPage = await fetch(`${baseUrl}/${jobKey}/runs?limit=1&cursor=${page.nextCursor}`);
    expect((await secondPage.json()).runs.map(run => run.id)).toEqual([secondRun._id]);
    const query = runs.find.mock.calls[1][0];
    expect(query.jobKey).toBe(jobKey);
    expect(query.$or).toEqual([
      { requestedAt: { $lt: firstRun.requestedAt } },
      { requestedAt: firstRun.requestedAt, _id: { $lt: expect.anything() } },
    ]);
    expect(String(query.$or[1]._id.$lt)).toBe(firstRun._id);
    expect((await fetch(`${baseUrl}/${jobKey}/runs?cursor=invalid!`)).status).toBe(400);
  });

  it('only includes logs on a job-scoped run detail lookup', async () => {
    const response = await fetch(`${baseUrl}/${jobKey}/runs/${firstRun._id}`);
    expect((await response.json()).run.logs[0].message).toBe('Cached one store');
    const filter = runs.findOne.mock.calls[0][0];
    expect(filter.jobKey).toBe(jobKey);
    expect(String(filter._id)).toBe(firstRun._id);
    expect((await fetch(`${baseUrl}/${jobKey}/runs/bad-id`)).status).toBe(404);
  });

  it('only accepts an allowlisted argument-free manual run and reports conflicts', async () => {
    expect((await post(`${baseUrl}/notification-cleanup/runs`)).status).toBe(404);
    expect((await post(`${baseUrl}/${jobKey}/runs`, { command: 'anything' })).status).toBe(400);
    expect(enqueue).not.toHaveBeenCalled();

    const accepted = await post(`${baseUrl}/${jobKey}/runs`);
    expect(accepted.status).toBe(202);
    expect((await accepted.json()).run).toMatchObject({ id: firstRun._id, jobKey, status: 'queued', trigger: 'manual-ui' });
    expect(enqueue).toHaveBeenCalledWith({ requestedBy: requesterId });
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ resourceId: firstRun._id, statusCode: 202 }));

    enqueue.mockRejectedValueOnce({ status: 409, runId: firstRun._id });
    const conflict = await post(`${baseUrl}/${jobKey}/runs`);
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).runId).toBe(firstRun._id);

    enqueue.mockRejectedValueOnce({ status: 503, runId: firstRun._id });
    const unconfirmed = await post(`${baseUrl}/${jobKey}/runs`);
    expect(unconfirmed.status).toBe(503);
    expect((await unconfirmed.json()).runId).toBe(firstRun._id);
  });
});
