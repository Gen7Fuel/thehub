const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
function load(file, mocks = {}, globals = {}) {
  const filename = path.resolve(__dirname, '../runtime', file);
  const actual = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext('(function(require,module,exports){' + fs.readFileSync(filename, 'utf8') + '\n})',
    { console, process, Buffer, setTimeout, clearTimeout, setInterval, clearInterval, ...globals }, { filename })(
    name => Object.hasOwn(mocks, name) ? mocks[name] : actual(name), module, module.exports);
  return module.exports;
}
test('role validation and explicit entry point conflicts fail closed', () => {
  const env = {};
  const role = load('role.js', {}, { process: { env } });
  assert.equal(role.getRole(), 'all');
  role.selectRole('api');
  assert.equal(role.runsWorkers(), false);
  assert.equal(role.runsSchedules(), false);
  assert.throws(() => role.selectRole('worker'));
  env.HUB_PROCESS_ROLE = 'typo';
  assert.throws(() => role.getRole());
});
test('API and scheduler imports cannot construct BullMQ consumers', () => {
  for (const role of ['api', 'scheduler']) {
    const runtime = load('workers.js', { './role': { runsWorkers: () => false }, bullmq: { Worker: class { constructor() { assert.fail(role + ' constructed a worker'); } } } });
    assert.equal(runtime.createWorker('emailQueue', () => {}, {}), null);
  }
});
test('worker starts explicitly, imports are idempotent, shutdown awaits processing', async () => {
  let instances = 0, started = 0, closed = 0;
  class Worker extends EventEmitter {
    constructor(name, processor, options) { super(); instances++; assert.equal(options.autorun, false); }
    run() { started++; this.running = true; return new Promise(resolve => { this.done = resolve; }); }
    isRunning() { return this.running; }
    async waitUntilReady() {}
    async close() { closed++; this.running = false; this.done(); }
  }
  const runtime = load('workers.js', { './role': { runsWorkers: () => true }, bullmq: { Worker } });
  assert.equal(runtime.createWorker('emailQueue', () => {}, {}), runtime.createWorker('emailQueue', () => {}, {}));
  assert.equal(instances, 1); assert.equal(started, 0);
  await runtime.startWorkers(assert.fail);
  assert.equal(runtime.snapshot().running, true);
  await runtime.closeWorkers(); assert.equal(closed, 1); assert.equal(runtime.snapshot().running, false);
});
function schedulerFixture(enabled = true, currentTime = Date.now()) {
  const callbacks = [], values = new Map(); let renew;
  const catalogWrites = new Map();
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [currentTime])); }
    static now() { return currentTime; }
  }
  const redis = {
    async set(key, value, ...args) { if (args.includes('NX') && values.has(key)) return null; values.set(key, value); return 'OK'; },
    async eval(script, n, key, value) { if (values.get(key) !== value) return 0; if (script.includes("'del'")) values.delete(key); return 1; },
  };
  const runtime = load('scheduler.js', {
    './role': { runsSchedules: () => enabled },
    '../models/CronJob': {
      async updateOne({ _id }, { $set }) { catalogWrites.set(_id, $set.nextRunAt); },
      async bulkWrite(operations) {
        for (const { updateOne: { filter, update } } of operations) catalogWrites.set(filter._id, update.$set.nextRunAt);
      },
      async updateMany() {},
    },
    './cronRuns': {
      async trackScheduledRun(definition, date, handler) {
        tracked.push({ definition, date });
        return handler();
      },
      async interruptStaleRuns() {},
    },
    './cronManualQueue': { async reconcileManualDispatch() {} },
    'node-cron': { schedule(expression, callback) { callbacks.push(callback); return { stop() {}, getNextRun: () => null }; } },
  }, { Date: FixedDate, setInterval(callback) { renew ??= callback; return { unref() {} }; }, clearInterval() {} });
  const tracked = [];
  return { runtime, redis, callbacks, values, tracked, catalogWrites, renew: () => renew() };
}
test('API and worker do not register cron timers, including manual report imports', () => {
  const f = schedulerFixture(false);
  assert.equal(f.runtime.forModule('manual-report').schedule('* * * * *', assert.fail), null);
  assert.equal(f.callbacks.length, 0);
});
test('scheduler requires leadership, deduplicates one tick, and stops after lease loss', async () => {
  const f = schedulerFixture(); let calls = 0, lost = 0;
  const module = f.runtime.forModule('report');
  module.schedule('* * * * *', () => { calls++; });
  const tick = { date: new Date('2026-11-18T15:00:00Z') };
  await f.callbacks[0](tick); assert.equal(calls, 0);
  await f.runtime.startLease(f.redis, () => { lost++; });
  await f.callbacks[0](tick); await f.callbacks[0](tick); assert.equal(calls, 1);
  f.values.clear(); await f.renew(); assert.equal(lost, 1);
  await f.callbacks[0]({ date: new Date('2026-11-18T15:01:00Z') }); assert.equal(calls, 1);
  await f.runtime.closeScheduler();
});
test('scheduler shutdown drains an active callback before releasing its lease', async () => {
  const f = schedulerFixture(); let finish;
  await f.runtime.startLease(f.redis, assert.fail);
  f.runtime.forModule('report').schedule('* * * * *', () => new Promise(resolve => { finish = resolve; }));
  const run = f.callbacks[0]({ date: new Date() });
  await new Promise(resolve => setImmediate(resolve));
  let closed = false; const stop = f.runtime.closeScheduler().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false); assert.equal(f.values.has('gen7hub:runtime:scheduler:leader:v1'), true);
  finish(); await run; await stop;
  assert.equal(f.values.has('gen7hub:runtime:scheduler:leader:v1'), false);
});
test('scheduler tracks the supported tick under its stable key and runs legacy callbacks as before', async () => {
  const f = schedulerFixture();
  const calls = [];
  f.runtime.forModule('dashboardCacheCron').schedule('0 8 * * *', () => calls.push('dashboard'), { timezone: 'America/Toronto' });
  f.runtime.forModule('archiveOldNotification').schedule('0 0 * * 0', () => calls.push('notifications'));
  f.runtime.forModule('fuelInventoryReportCron').schedule('0 5 * * *', () => calls.push('inventory'));
  await f.runtime.startLease(f.redis, assert.fail);
  const date = new Date('2026-12-01T13:00:00Z');
  for (const callback of f.callbacks) await callback({ date });
  assert.deepEqual(calls, ['dashboard', 'notifications', 'inventory']);
  assert.equal(f.tracked.length, 1);
  assert.equal(f.tracked[0].definition.key, 'dashboard-cache');
  assert.equal(f.tracked[0].definition.timezone, 'America/Toronto');
  assert.equal(f.tracked[0].date.toISOString(), date.toISOString());
  await f.runtime.closeScheduler();
});
test('catalog calculates the next weekly date at startup and after a tick', async () => {
  const f = schedulerFixture(true, Date.parse('2026-12-02T10:00:00Z'));
  f.runtime.forModule('archiveOldNotification').schedule('0 0 * * 0', () => {}, { timezone: 'UTC' });
  f.runtime.forModule('itemBkSanitizationCron').schedule('0 6 * * 6', () => {}, { timezone: 'America/Toronto' });
  await f.runtime.startLease(f.redis, assert.fail);
  await f.runtime.initializeCatalog();
  assert.equal(f.catalogWrites.get('notification-cleanup').toISOString(), '2026-12-06T00:00:00.000Z');
  assert.equal(f.catalogWrites.get('item-book-sanitization').toISOString(), '2026-12-05T11:00:00.000Z');

  f.catalogWrites.clear();
  await f.callbacks[0]({ date: new Date('2026-11-29T00:00:00Z') });
  assert.equal(f.catalogWrites.get('notification-cleanup').toISOString(), '2026-12-06T00:00:00.000Z');
  await f.runtime.closeScheduler();
});
test('catalog skips a weekly wall time missing during the spring clock change', async () => {
  const f = schedulerFixture(true, Date.parse('2027-03-13T10:00:00Z'));
  f.runtime.forModule('cycleCountWeeklyInstanceCron').schedule('0 2 * * 0', assert.fail, { timezone: 'America/Toronto' });
  await f.runtime.startLease(f.redis, assert.fail);
  await f.runtime.initializeCatalog();
  assert.equal(f.catalogWrites.get('cycle-count-weekly').toISOString(), '2027-03-21T06:00:00.000Z');
  await f.runtime.closeScheduler();
});
test('queue worker claims a run once and persists the awaited result and its scoped logs', async () => {
  const { cronLog } = require('../runtime/cronRunContext');
  const row = { _id: 'a', jobKey: 'dashboard-cache', trigger: 'manual-ui', status: 'queued' };
  const runs = {
    async findOneAndUpdate(query, { $set }) {
      if (row.status !== query.status) return null;
      return Object.assign(row, $set);
    },
    async updateOne(query, { $set }) {
      if (row.status === query.status) Object.assign(row, $set);
    },
  };
  const runtime = load('cronRuns.js', { '../models/CronJobRun': runs, '../models/CronJob': {} }, { performance });
  let resolveWork;
  const work = runtime.executeQueuedRun(row._id, row.jobKey, async () => {
    await new Promise(resolve => { resolveWork = resolve; });
    cronLog.warn('One site kept its cache', { site: 'Test site' });
    cronLog.partial('site_degraded');
    return 2;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(row.status, 'running');
  assert.ok(row.startedAt);
  assert.equal(row.finishedAt, undefined);
  assert.equal(await runtime.executeQueuedRun(row._id, row.jobKey, assert.fail), undefined);
  resolveWork();
  assert.equal(await work, 2);
  assert.equal(row.status, 'partial');
  assert.equal(row.reason, 'site_degraded');
  assert.ok(row.finishedAt);
  assert.equal(row.exclusive, false);
  assert.equal(row.logs[1].context.site, 'Test site');
});
test('a scheduled cache refresh records a skipped run when a manual run holds the lock', async () => {
  const attempted = [];
  const runs = { async create(fields) {
    attempted.push(fields);
    if (fields.exclusive) throw Object.assign(new Error('duplicate'), { code: 11000 });
    return fields;
  } };
  const runtime = load('cronRuns.js', { '../models/CronJobRun': runs, '../models/CronJob': {} });
  const scheduledFor = new Date('2026-12-01T13:00:00Z');
  await runtime.trackScheduledRun({ key: 'dashboard-cache', timezone: 'America/Toronto' }, scheduledFor, assert.fail);
  assert.equal(attempted.length, 2);
  assert.equal(attempted[1].scheduledFor, scheduledFor);
  assert.equal(attempted[1].status, 'skipped');
  assert.equal(attempted[1].reason, 'already_running');
  assert.equal(attempted[1].startedAt, undefined);
});
test('scheduled work continues when Mongo rejects its tracking record', async () => {
  const errors = [];
  const runtime = load('cronRuns.js', {
    '../models/CronJob': {},
    '../models/CronJobRun': { async create() { throw Object.assign(new Error('Write failed'), { code: 121 }); } },
  }, { console: { error: (...args) => errors.push(args) } });
  let calls = 0;
  for (const key of ['dashboard-cache', 'gvm-card-sync']) {
    await runtime.trackScheduledRun({ key }, new Date(), () => { calls++; });
  }
  assert.equal(calls, 2);
  assert.equal(errors.length, 2);
});
test('manual dispatch accepts registered and tracked jobs even with an older catalog flag', async () => {
  const legacyRow = { _id: 'smart-fuel-sync', registered: true, trackingEnabled: true,
    manualEnabled: false, expression: '10 22 * * *', timezone: 'America/Toronto' };
  const reserved = [];
  const runtime = load('cronRuns.js', {
    '../models/CronJob': { findOne(filter) {
      return { async lean() { return Object.entries(filter).every(([key, value]) => legacyRow[key] === value) ? legacyRow : null; } };
    } },
    '../models/CronJobRun': { async create(fields) { reserved.push(fields); return fields; } },
  });
  const run = await runtime.reserveManualRun({ jobKey: legacyRow._id, queued: true, params: { attempt: 3 } });
  assert.equal(run.status, 'queued');
  assert.equal(run.timezone, legacyRow.timezone);
  legacyRow.trackingEnabled = false;
  await assert.rejects(runtime.reserveManualRun({ jobKey: legacyRow._id }), error => error.status === 503);
  legacyRow.trackingEnabled = true;
  legacyRow.registered = false;
  await assert.rejects(runtime.reserveManualRun({ jobKey: legacyRow._id }), error => error.status === 503);
  await assert.rejects(runtime.reserveManualRun({ jobKey: 'notification-cleanup' }), error => error.status === 404);
  assert.equal(reserved.length, 1);
});
test('manual actions cover active runner-backed modules and use their own worker handlers', async () => {
  const { CRON_MODULES } = require('../runtime/background');
  const { getDefinition } = require('../runtime/cronRegistry');
  const { getManualAction } = require('../runtime/cronManualActions');
  const operations = require('../runtime/cronManualHandlers/operations');
  const reports = require('../runtime/cronManualHandlers/reports');
  const keys = [...CRON_MODULES, 'cycleCountWeeklyInstanceCron'].map(name => getDefinition(name, 0, '* * * * *', 'UTC'));
  const enabled = keys.filter(definition => definition.manualEnabled).map(definition => definition.key).sort();
  assert.deepEqual(enabled, [...Object.keys(operations), ...Object.keys(reports), 'dashboard-cache', 'gvm-card-sync'].sort());
  assert.equal(getManualAction('notification-cleanup'), null);
  assert.equal(getManualAction('cycle-count-cso'), null);
  assert.equal(getManualAction('fuel-inventory-current'), null);

  const genericDispatches = [], gvmDispatches = [], reserved = [], calls = [];
  const runId = 'abcdefabcdefabcdefabcdef';
  const io = {};
  let processor;
  const runtime = load('cronManualQueue.js', {
    bullmq: { Queue: class { async add(...args) { genericDispatches.push(args); } } },
    '../models/CronJobRun': {},
    '../utils/redisClient': { status: 'ready' },
    '../queues/gvmQueue': { gvmQueue: { async getJobs() { return []; } } },
    '../cron_jobs/gvmCardSyncCron': { async enqueueGvmCardSync(options) { gvmDispatches.push(options); } },
    './workers': { createWorker(_name, worker) { processor = worker; } },
    './cronManualHandlers/operations': { 'cycle-count-weekly': (params, dependencies) => calls.push({ params, dependencies }) },
    './cronRuns': {
      dispatchError: status => Object.assign(new Error('dispatch error'), { status }),
      async reserveManualRun(options) {
        reserved.push(options);
        return { _id: runId, queueJobId: `${options.jobKey}-${runId}` };
      },
      async executeQueuedRun(_id, key, handler) {
        return handler(reserved.find(run => run.jobKey === key));
      },
    },
  });
  runtime.initCronManualWorker(io);
  await assert.rejects(runtime.enqueueManualCron({ jobKey: 'notification-cleanup' }), error => error.status === 404);
  await runtime.enqueueManualCron({ jobKey: 'cycle-count-weekly', params: { startDate: '2026-12-07' } });
  await processor({ name: 'cycle-count-weekly', data: { runId } });
  assert.equal(genericDispatches[0][0], 'cycle-count-weekly');
  assert.equal(genericDispatches[0][1].runId, runId);
  assert.equal(calls[0].params.startDate, '2026-12-07');
  assert.equal(calls[0].dependencies.io, io);

  await runtime.enqueueManualCron({ jobKey: 'gvm-card-sync', requestedBy: 'operator', trigger: 'manual-api' });
  assert.equal(genericDispatches.length, 1);
  assert.equal(gvmDispatches[0].cronRunId, runId);
  assert.equal(gvmDispatches[0].jobId, `gvm-card-sync-${runId}`);
  assert.equal(reserved[1].trigger, 'manual-api');
  assert.throws(() => processor({ name: 'gvm-card-sync', data: { runId } }), /Unknown manual cron job/);
});

test('manual fuel sales estimates require an ordered inclusive date range', () => {
  const { getManualAction, parseManualParams } = require('../runtime/cronManualActions');
  const action = getManualAction('fuel-sales-estimates');
  const oneDay = { fromDate: '2027-01-04', toDate: '2027-01-04' };
  assert.deepEqual(parseManualParams(action, oneDay), oneDay);
  assert.throws(() => parseManualParams(action, { fromDate: oneDay.fromDate }), /To date is required/);
  assert.throws(() => parseManualParams(action, { ...oneDay, toDate: '2027-02-30' }), /valid date/);
  assert.throws(() => parseManualParams(action, { ...oneDay, toDate: '2027-01-03' }), /on or before/);
});
test('socket bridge preserves private room routing and rejects unexpected events', async () => {
  const subscriber = new EventEmitter(); subscriber.subscribe = async () => {}; subscriber.quit = async () => {};
  const seen = []; const redis = { duplicate: () => subscriber, publish: async (channel, body) => subscriber.emit('message', channel, body) };
  const io = { to: rooms => ({ emit: (event, ...args) => seen.push({ rooms: [...rooms], event, args }) }), emit() { assert.fail('private event broadcast'); } };
  const bridge = load('socketBridge.js');
  const subscription = await bridge.subscribe(io, redis);
  bridge.createPublisher(redis).to('user-a').emit('new-notification', { fixture: true });
  await bridge.flush(); assert.equal(seen.length, 1); assert.equal(seen[0].rooms[0], 'user-a');
  subscriber.emit('message', bridge.CHANNEL, JSON.stringify({ version: 1, rooms: ['user-b'], event: 'unexpected', args: [] }));
  assert.equal(seen.length, 1);
  assert.throws(() => bridge.createPublisher(redis).emit('unexpected'));
  assert.throws(() => bridge.createPublisher(redis).emit('new-notification', 'x'.repeat(600000)));
  subscriber.emit('close'); assert.equal(subscription.isReady(), false); await subscription.close();
});
// Keep the archive policy on Toronto calendar dates, including DST days.
test('documentation archive cleanup uses the previous calendar half-month and inclusive manual dates', () => {
  const { archiveWindow } = require('../services/documentationArchiveCleanup');
  const first = archiveWindow({}, new Date('2027-01-01T08:00:00Z'));
  const middle = archiveWindow({}, new Date('2027-01-15T08:00:00Z'));
  assert.equal(first.start.toISOString(), '2026-12-01T05:00:00.000Z');
  assert.equal(first.end.toISOString(), '2026-12-15T05:00:00.000Z');
  assert.equal(middle.start.toISOString(), first.end.toISOString());
  assert.equal(middle.end.toISOString(), '2027-01-01T05:00:00.000Z');
  assert.equal(archiveWindow({}, new Date('2027-01-14T08:00:00Z')), null);
  const manual = archiveWindow({ startDate: '2027-03-14', endDate: '2027-03-14' });
  assert.equal(manual.start.toISOString(), '2027-03-14T05:00:00.000Z');
  assert.equal(manual.end.toISOString(), '2027-03-15T04:00:00.000Z');
  assert.throws(() => archiveWindow({ startDate: '2027-03-15', endDate: '2027-03-14' }), /valid archive date range/);
});
