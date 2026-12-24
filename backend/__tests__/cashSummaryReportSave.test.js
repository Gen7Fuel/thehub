import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { CashSummaryReport } = require('../models/CashSummaryNew');
const loggerPath = require.resolve('../middleware/changeLogger');
const cachedLogger = require.cache[loggerPath];
require.cache[loggerPath] = { exports: { logChange: vi.fn() } };
const router = require('../routes/cashSummaryNewRoutes');
if (cachedLogger) require.cache[loggerPath] = cachedLogger;
else delete require.cache[loggerPath];

async function put(path, body) {
  const [{ handle }] = router.stack.find(layer => layer.route?.path === path && layer.route.methods.put).route.stack;
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  await handle({ body: { site: 'Rankin', date: '2026-03-10', ...body } }, res);
  return res;
}

function stubReport() {
  vi.spyOn(CashSummaryReport, 'findOne').mockReturnValue({ lean: async () => null });
  return vi.spyOn(CashSummaryReport, 'findOneAndUpdate')
    .mockImplementation((_filter, update) => ({ lean: async () => ({ _id: '1', ...update.$set }) }));
}

afterEach(() => vi.restoreAllMocks());

describe('cash summary report saves', () => {
  it.each([
    ['/report/handheld-debit', 'handheldDebit'],
    ['/report/unsettled-prepays', 'unsettledPrepays'],
    ['/report', 'handheldDebit'],
  ])('PUT %s saves %s as a number', async (path, field) => {
    const update = stubReport();
    const res = await put(path, { [field]: '12.50' });
    expect(res.statusCode).toBe(200);
    expect(update.mock.calls[0][1].$set[field]).toBe(12.5);
  });

  it('rejects a non-numeric handheld debit without writing', async () => {
    const update = stubReport();
    const res = await put('/report/handheld-debit', { handheldDebit: 'abc' });
    expect(res.statusCode).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
