const cron = require('node-cron');
const { parseExpression } = require('cron-parser');
const { DateTime } = require('luxon');
const crypto = require('node:crypto');
const { runsSchedules } = require('./role');
const { getDefinition } = require('./cronRegistry');
const tasks = new Map();
const definitions = new Map();
const active = new Set();
const LEASE = 'gen7hub:runtime:scheduler:leader:v1';
const TTL = 30000;
const token = crypto.randomUUID();
let redis, owned = false, expiresAt = 0, timer, closing = false, recoveryTimer;

function isLeader() { return owned && !closing && Date.now() < expiresAt - 1000; }
async function startLease(connection, onLost) {
  redis = connection;
  while (!(await redis.set(LEASE, token, 'PX', TTL, 'NX'))) {
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  owned = true; expiresAt = Date.now() + TTL;
  let renewing = false;
  timer = setInterval(async () => {
    if (renewing || !owned) return;
    renewing = true;
    let timeout;
    try {
      const result = await Promise.race([
        redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end", 1, LEASE, token, TTL),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Scheduler renewal timed out')), 5000); }),
      ]);
      if (result !== 1) throw new Error('Scheduler leadership lost');
      expiresAt = Date.now() + TTL;
    } catch (error) { owned = false; onLost(error); }
    finally { clearTimeout(timeout); renewing = false; }
  }, 8000);
}

function nextCatalogRun(task, { expression, timezone }) {
  const fields = expression.trim().split(/\s+/);
  // node-cron 4.2.1 can jump years when looking ahead to a weekday. Its
  // day-of-month + weekday matching differs from cron-parser's, so leave
  // expressions constrained on both fields with node-cron.
  if (fields.at(-1) === '*' || fields.at(-3) !== '*') return task.getNextRun();

  try {
    const dates = parseExpression(expression, { currentDate: new Date(), tz: timezone });
    const { hour, minute, second } = dates.fields;
    for (;;) {
      const next = dates.next().toDate();
      const local = DateTime.fromJSDate(next, { zone: timezone });
      // Skip times the parser rolled forward across a daylight-saving gap.
      if (hour.includes(local.hour) && minute.includes(local.minute) && second.includes(local.second)) return next;
    }
  } catch (error) {
    console.warn('[cron tracker] Could not calculate next weekday occurrence', expression, timezone, error.name);
    return task.getNextRun();
  }
}

function forModule(name) {
  let index = 0;
  return { schedule(expression, callback, options = {}) {
    const ordinal = index++;
    const id = name + ':' + ordinal;
    if (!runsSchedules()) return null;
    if (tasks.has(id)) return tasks.get(id);
    const definition = getDefinition(name, ordinal, expression,
      options.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const task = cron.schedule(expression, async context => {
      if (!isLeader()) return;
      const date = new Date(context?.date || Date.now());
      const slot = 'gen7hub:runtime:scheduler:slot:' + id + ':' + date.toISOString();
      try {
        if (!(await redis.set(slot, token, 'EX', 7 * 24 * 60 * 60, 'NX')) || !isLeader()) return;
        const execution = Promise.resolve().then(() => {
          if (!definition?.trackingEnabled) return callback(context);
          return require('./cronRuns').trackScheduledRun(definition, date, () => callback(context));
        });
        const nextOccurrence = definition && require('../models/CronJob').updateOne({ _id: definition.key },
          { $set: { nextRunAt: nextCatalogRun(task, definition) } }).catch(error => {
          console.error('[cron tracker] Could not update next occurrence', definition.key, error.code || error.name);
        });
        const run = Promise.allSettled([execution, nextOccurrence]);
        active.add(run);
        try {
          const [outcome] = await run;
          if (outcome.status === 'rejected') throw outcome.reason;
        } finally { active.delete(run); }
      } catch (error) { console.error('[scheduler] Task failed', id, error.code || error.name); }
    }, options);
    tasks.set(id, task);
    if (definition) definitions.set(id, definition);
    return task;
  } };
}

function prepareCatalog() {
  return Promise.all([require('../models/CronJob').init(), require('../models/CronJobRun').init()]);
}

async function initializeCatalog() {
  const CronJob = require('../models/CronJob');
  const keys = [];
  const operations = [...definitions].map(([id, { key, ...definition }]) => {
    keys.push(key);
    return { updateOne: { filter: { _id: key }, upsert: true,
      update: { $set: { ...definition, nextRunAt: nextCatalogRun(tasks.get(id), definition) } },
    } };
  });
  if (operations.length) await CronJob.bulkWrite(operations);
  await CronJob.updateMany({ _id: { $nin: keys }, registered: true },
    { $set: { registered: false, manualEnabled: false, trackingEnabled: false, nextRunAt: null } });

  let recovery;
  const recover = () => {
    if (!isLeader() || recovery) return;
    const run = Promise.allSettled([
      require('./cronRuns').interruptStaleRuns(),
      require('./cronManualQueue').reconcileManualDispatch(),
    ]).then(results => {
      for (const result of results) {
        if (result.status === 'rejected') console.error('[cron tracker] Recovery failed', result.reason.code || result.reason.name);
      }
    });
    recovery = run;
    active.add(run);
    run.finally(() => { active.delete(run); recovery = null; });
  };
  recover();
  recoveryTimer = setInterval(recover, 60 * 1000);
  recoveryTimer.unref();
}

async function closeScheduler() {
  closing = true;
  clearInterval(recoveryTimer);
  await Promise.all([...tasks.values()].map(task => Promise.resolve(task.stop())));
  await Promise.allSettled([...active]);
  clearInterval(timer);
  if (redis) await redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, LEASE, token);
  owned = false;
}
const snapshot = () => ({ leader: isLeader(), schedules: [...tasks.keys()].sort(), activeTasks: active.size });
module.exports = { forModule, startLease, prepareCatalog, initializeCatalog, closeScheduler, snapshot, isLeader };
