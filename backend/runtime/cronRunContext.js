const { AsyncLocalStorage } = require('node:async_hooks');

const runContext = new AsyncLocalStorage();
const MAX_ENTRIES = 350;
const MAX_BYTES = 192 * 1024;
const outcomePriority = { succeeded: 0, skipped: 1, partial: 2, failed: 3 };

function createRunContext(runId) {
  const state = { runId: String(runId), status: 'succeeded', reason: null, logs: [], droppedLogs: 0 };
  let sequence = 0;
  let bytes = 0;

  function append(level, message, context) {
    const entry = { seq: ++sequence, at: new Date(), level, message: String(message).slice(0, 500) };
    if (context) {
      const fields = Object.entries(context).filter(([key, value]) =>
        /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) &&
        (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)));
      entry.context = Object.fromEntries(fields.slice(0, 12).map(([key, value]) =>
        [key, typeof value === 'string' ? value.slice(0, 160) : value]));
    }
    const size = Buffer.byteLength(JSON.stringify(entry));
    if (state.logs.length >= MAX_ENTRIES || bytes + size > MAX_BYTES) {
      state.droppedLogs++;
      return;
    }
    bytes += size;
    state.logs.push(entry);
  }

  function outcome(status, reason) {
    if (outcomePriority[status] >= outcomePriority[state.status]) {
      state.status = status;
      state.reason = reason;
    }
  }

  return Object.assign(state, { append, outcome });
}

const cronLog = {
  runId: () => runContext.getStore()?.runId,
  info: (message, context) => runContext.getStore()?.append('info', message, context),
  warn: (message, context) => runContext.getStore()?.append('warn', message, context),
  error: (message, context) => runContext.getStore()?.append('error', message, context),
  skip: reason => runContext.getStore()?.outcome('skipped', reason),
  partial: reason => runContext.getStore()?.outcome('partial', reason),
  fail: reason => runContext.getStore()?.outcome('failed', reason),
};

module.exports = { cronLog, createRunContext, runContext };
