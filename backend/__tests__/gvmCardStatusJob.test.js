import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import service from '../utils/gvmCardStatusJob';

const { CARD_STATUS_JOB, createCardStatusService, runCardStatusJob } = service;
const fleetId = '507f1f77bcf86cd799439011';
const cardNumber = '1234567812345678';

function fixture(status = 'active') {
  const card = { _id: fleetId, fleetCardNumber: cardNumber, status };
  const at = path => path.split('.').reduce((object, key) => object?.[key], card);
  const matches = filter => Object.entries(filter).every(([path, expected]) => {
    const value = at(path);
    if (expected?.$in) return expected.$in.includes(value);
    if (expected?.$nin) return !expected.$nin.includes(value);
    if (expected?.$exists !== undefined) return (value !== undefined) === expected.$exists;
    return value === expected;
  });
  function update(filter, { $set }) {
    if (!matches(filter)) return { matchedCount: 0 };
    for (const [path, value] of Object.entries($set)) {
      const fields = path.split('.');
      const field = fields.pop();
      const parent = fields.reduce((object, key) => object[key], card);
      parent[field] = structuredClone(value);
    }
    return { matchedCount: 1 };
  }
  const result = value => ({ select: () => ({ lean: async () => structuredClone(value) }) });
  const FleetModel = {
    findById: vi.fn(id => result(id === fleetId ? card : null)),
    updateOne: vi.fn(async (...args) => update(...args)),
    findOneAndUpdate: vi.fn((...args) => result(update(...args).matchedCount ? card : null)),
  };
  const queue = { add: vi.fn(async () => ({})) };
  const api = createCardStatusService(queue, FleetModel);
  return { card, FleetModel, queue, api };
}

describe('fleet card status requests', () => {
  it('keeps status unchanged until readback and omits the card number from job payloads', async () => {
    const { card, FleetModel, queue, api } = fixture();
    const request = await api.request(fleetId, 'inactive', 'worker-123');
    expect(request).toMatchObject({ requestedStatus: 'inactive', state: 'queued' });
    expect(request).not.toHaveProperty('requestedBy');
    expect(card.status).toBe('active');
    const [type, payload] = queue.add.mock.calls[0];
    expect(type).toBe(CARD_STATUS_JOB);
    expect(JSON.stringify(payload)).not.toContain(cardNumber);
    expect(payload).toMatchObject({ requestId: request.requestId, fleetId });

    const adapter = { setGvmCardStatus: vi.fn(async (_number, _status, { beforeSave }) => {
      await beforeSave();
      expect(card.gvmStatusChange.writeAttemptedAt).toBeInstanceOf(Date);
      expect(card.status).toBe('active');
      return 'inactive';
    }) };
    await runCardStatusJob(payload, { FleetModel, adapter });
    expect(card.status).toBe('inactive');
    expect(await api.get(fleetId)).toMatchObject({
      state: 'verified', observedStatus: 'inactive', verifiedAt: expect.any(Date),
    });
  });

  it('deduplicates concurrent intentions and protects lost cards', async () => {
    const { api, queue } = fixture();
    const first = await api.request(fleetId, 'inactive', 'worker-1');
    const repeated = await api.request(fleetId, 'inactive', 'worker-2');
    expect(repeated.requestId).toBe(first.requestId);
    expect(queue.add).toHaveBeenCalledTimes(1);
    await expect(api.request(fleetId, 'active', 'worker-2')).rejects.toMatchObject({ status: 409 });
    await expect(fixture('lost').api.request(fleetId, 'active', 'worker-1')).rejects.toMatchObject({ status: 409 });
  });

  it('stores an uncertain result and rechecks without writing to GVM', async () => {
    const { card, FleetModel, queue, api } = fixture();
    const request = await api.request(fleetId, 'inactive', 'worker-1');
    const adapter = {
      setGvmCardStatus: vi.fn(async (_number, _status, { beforeSave }) => {
        await beforeSave();
        throw new Error('Connection lost');
      }),
      readGvmCardStatus: vi.fn(async () => 'inactive'),
    };
    await runCardStatusJob(queue.add.mock.calls[0][1], { FleetModel, adapter });
    expect((await api.get(fleetId)).state).toBe('needs_verification');
    const recheck = await api.verify(fleetId);
    expect(recheck.requestId).toBe(request.requestId);
    const payload = queue.add.mock.calls[1][1];
    expect(payload.verifyOnly).toBe(true);
    await runCardStatusJob(payload, { FleetModel, adapter });
    expect(adapter.setGvmCardStatus).toHaveBeenCalledTimes(1);
    expect(adapter.readGvmCardStatus).toHaveBeenCalledWith(cardNumber);
    expect(card.status).toBe('inactive');
    expect((await api.get(fleetId)).state).toBe('verified');
  });

  it('reads after a stalled Save and preserves a newer protected local status', async () => {
    const { card, FleetModel, queue, api } = fixture();
    await api.request(fleetId, 'inactive', 'worker-1');
    card.gvmStatusChange.state = 'running';
    card.gvmStatusChange.writeAttemptedAt = new Date();
    card.status = 'stolen';
    const adapter = { readGvmCardStatus: vi.fn(async () => 'inactive'), setGvmCardStatus: vi.fn() };
    await runCardStatusJob(queue.add.mock.calls[0][1], { FleetModel, adapter });
    expect(adapter.setGvmCardStatus).not.toHaveBeenCalled();
    expect(card.status).toBe('stolen');
    expect(await api.get(fleetId)).toMatchObject({
      state: 'verified', observedStatus: 'inactive', message: expect.stringContaining('protected'),
    });
  });

  it.each(['queued', 'running'])('releases a %s request whose job no longer exists for a read-only recheck', async state => {
    const { card, queue, api } = fixture();
    await api.request(fleetId, 'inactive', 'worker-1');
    Object.assign(card.gvmStatusChange, { state, queuedAt: new Date(Date.now() - 120_000) });
    queue.getJob = vi.fn(async () => undefined); // what BullMQ returns for a missing job
    expect((await api.get(fleetId)).state).toBe('needs_verification');
    await api.verify(fleetId);
    expect(queue.add.mock.calls[1][1].verifyOnly).toBe(true);
  });

  it.each([
    ['the job still exists', async () => ({ id: 'still-here' })],
    ['Redis cannot be reached', async () => { throw new Error('ECONNREFUSED'); }],
  ])('leaves an old request pending when %s', async (_name, getJob) => {
    const { card, queue, api } = fixture();
    await api.request(fleetId, 'inactive', 'worker-1');
    card.gvmStatusChange.queuedAt = new Date(Date.now() - 120_000);
    queue.getJob = vi.fn(getJob);
    expect((await api.get(fleetId)).state).toBe('queued');
  });

  it('treats a mismatch after Save as uncertain, then settles it with a read-only recheck', async () => {
    const { card, FleetModel, queue, api } = fixture();
    await api.request(fleetId, 'inactive', 'worker-1');
    const adapter = {
      setGvmCardStatus: vi.fn(async (_number, _status, { beforeSave }) => {
        await beforeSave();
        return 'active'; // read back before a slow Save has landed
      }),
      readGvmCardStatus: vi.fn(async () => 'active'),
    };
    await runCardStatusJob(queue.add.mock.calls[0][1], { FleetModel, adapter });
    expect(await api.get(fleetId)).toMatchObject({ state: 'needs_verification', observedStatus: 'active' });
    expect(card.status).toBe('active');
    await api.verify(fleetId);
    await runCardStatusJob(queue.add.mock.calls[1][1], { FleetModel, adapter });
    expect((await api.get(fleetId)).state).toBe('failed');
    expect(adapter.setGvmCardStatus).toHaveBeenCalledTimes(1);
  });

  it('refuses to check a replacement card number', async () => {
    const { card, FleetModel, queue, api } = fixture();
    await api.request(fleetId, 'inactive', 'worker-1');
    expect(card.gvmStatusChange.cardHash).toBe(createHash('sha256').update(cardNumber).digest('hex'));
    card.fleetCardNumber = '9999999999999999';
    const adapter = { readGvmCardStatus: vi.fn(), setGvmCardStatus: vi.fn() };
    await runCardStatusJob(queue.add.mock.calls[0][1], { FleetModel, adapter });
    expect(adapter.setGvmCardStatus).not.toHaveBeenCalled();
    expect(adapter.readGvmCardStatus).not.toHaveBeenCalled();
    expect((await api.get(fleetId)).state).toBe('failed');
  });
});
