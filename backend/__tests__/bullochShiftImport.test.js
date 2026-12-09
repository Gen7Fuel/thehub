import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const sourceUrl = new URL('../services/bullochShiftImport.js', import.meta.url);
const requireService = createRequire(sourceUrl);
const source = readFileSync(sourceUrl, 'utf8');
const timezone = 'America/Toronto';

function setup(existing = []) {
  const model = {
    find: vi.fn(() => ({ lean: async () => existing })),
    create: vi.fn(),
    updateOne: vi.fn(async () => ({ matchedCount: 1 })),
  };
  const redis = { set: vi.fn(async () => 'OK'), eval: vi.fn(async () => 1) };
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    require(name) {
      if (name === '../models/CashSummaryNew') return { CashSummary: model };
      if (name === '../utils/redisClient') return redis;
      return requireService(name);
    },
  });
  const service = module.exports;
  const identity = service.getSftFileIdentity('SFT 202612091530 00000000000 0000021678.sft', timezone);
  const parsed = service.parseBullochShift('\uFEFFStart: 2026-12-08 22:00\nTotal Sales 125.50', 'Rankin', identity);
  return { ...service, model, redis, parsed };
}

describe('shared Bulloch shift import', () => {
  it('keeps the shift number and derives the store-local business date from the filename', async () => {
    const { importBullochShift, model, parsed } = setup();
    expect(parsed).toMatchObject({
      shift_number: '0000021678',
      businessDate: '2026-12-09',
      stationStart: '2026-12-08 22:00',
      totalSales: 125.50,
    });
    expect(parsed.date.toISOString()).toBe('2026-12-09T05:00:00.000Z');
    await expect(importBullochShift(parsed, { timezone })).resolves.toMatchObject({ status: 'created' });
    expect(model.create).toHaveBeenCalledWith({ ...parsed, reviewed: false });
  });

  it('requires confirmation and updates only parsed fields on the matching legacy record', async () => {
    const existing = { _id: 'existing', shift_number: '0000021678', date: new Date('2026-12-09T06:00:00Z'), reviewed: true };
    const { importBullochShift, model, parsed } = setup([existing]);
    const unpadded = { ...parsed, shift_number: '21678' };
    await expect(importBullochShift(unpadded, { timezone })).resolves.toEqual({
      status: 'confirm',
      confirmationId: 'existing',
    });
    expect(model.updateOne).not.toHaveBeenCalled();

    expect(model.find.mock.calls[0][0].shift_number.test(existing.shift_number)).toBe(true);
    await expect(importBullochShift(unpadded, { timezone, confirmedId: 'existing' }))
      .resolves.toMatchObject({ status: 'updated' });
    const [query, update] = model.updateOne.mock.calls[0];
    expect(query).toMatchObject({ _id: existing._id, shift_number: existing.shift_number, date: existing.date });
    expect(update.$set).toMatchObject({ totalSales: 125.50, businessDate: '2026-12-09' });
    for (const field of ['date', 'reviewed', 'canadian_cash_collected', 'pinpadPhoto', 'stationEnd']) {
      expect(update.$set).not.toHaveProperty(field);
    }
    expect(model.create).not.toHaveBeenCalled();
  });

  it('blocks a different business date even when an existing record was confirmed', async () => {
    const { importBullochShift, model, parsed } = setup([
      { _id: 'same', date: new Date('2026-12-09T05:00:00Z') },
      { _id: 'other', date: new Date('2026-12-08T05:00:00Z'), businessDate: '2026-12-08' },
    ]);
    await expect(importBullochShift(parsed, { timezone, confirmedId: 'same' })).resolves.toEqual({
      status: 'different-date',
      existingDate: '2026-12-08',
    });
    expect(model.create).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('keeps the cron skip behavior and defers when another import holds the lock', async () => {
    const { importBullochShift, model, parsed, redis } = setup([
      { _id: 'existing', date: new Date('2026-12-09T05:00:00Z') },
    ]);
    await expect(importBullochShift(parsed, { timezone, scheduled: true })).resolves.toEqual({ status: 'existing' });
    redis.set.mockResolvedValueOnce(null);
    await expect(importBullochShift(parsed, { timezone })).resolves.toEqual({ status: 'busy' });
    expect(model.find).toHaveBeenCalledOnce();
    expect(model.updateOne).not.toHaveBeenCalled();
  });
});
