import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { createCardCreateService, runCardCreateJob, markCardCreateJobFailed } = require('../utils/gvmCardCreateJob.js')

// ---- tiny in-memory stand-ins for the two Mongoose models ----
const matches = (doc, filter) =>
  Object.entries(filter).every(([key, want]) => {
    const have = doc[key]
    if (want && typeof want === 'object' && !(want instanceof Date)) {
      if ('$in' in want) return want.$in.includes(have)
    }
    return want === null ? have == null : have === want
  })

function memoryModel(docs = []) {
  const find = (filter) => docs.find((d) => matches(d, filter))
  const leanable = (value) => ({ lean: async () => (value ? { ...value } : null), select() { return this } })
  return {
    docs,
    create: async (data) => { const doc = { ...data, _id: `id${docs.length + 1}`, writeAttemptedAt: null, queuedAt: new Date(), state: 'queued', message: '' }; docs.push(doc); return { toObject: () => ({ ...doc }) } },
    exists: async (filter) => (find(filter) ? { _id: 1 } : null),
    findOne: (filter) => leanable(find(filter)),
    findOneAndUpdate: (filter, update) => { const doc = find(filter); if (doc) Object.assign(doc, update.$set); return leanable(doc) },
    updateOne: async (filter, update, options = {}) => {
      let doc = find(filter)
      if (!doc && options.upsert) { doc = { ...filter, _id: `id${docs.length + 1}` }; Object.assign(doc, update.$setOnInsert); docs.push(doc); return { matchedCount: 0, upsertedCount: 1 } }
      if (!doc) return { matchedCount: 0 }
      if (update.$set) Object.assign(doc, update.$set)
      return { matchedCount: 1 }
    },
  }
}

const NUMBER = '1234567812345678'
const input = (over = {}) => ({ fleetCardNumber: '1234 5678 1234 5678', accountName: 'Example Haulage Ltd', driverName: 'Jane Driver', vehicleMakeModel: 'Ford F-150', numberPlate: 'ABC123', notes: 'Hello', ...over })

let fleet, requests, queue, service
beforeEach(() => {
  fleet = memoryModel()
  requests = memoryModel()
  queue = { add: vi.fn().mockResolvedValue({}), getJob: vi.fn().mockResolvedValue({}) }
  service = createCardCreateService(queue, { FleetModel: fleet, RequestModel: requests })
})

const run = (payload, adapter) => runCardCreateJob(payload, { FleetModel: fleet, RequestModel: requests, adapter })
const payloadOf = () => queue.add.mock.calls.at(-1)[1]

describe('requesting a card', () => {
  it('queues one job and creates nothing in Hub yet', async () => {
    const result = await service.request(input(), 'user1')
    expect(result.state).toBe('queued')
    expect(result.cardEnding).toBe('5678')
    expect(queue.add).toHaveBeenCalledOnce()
    expect(fleet.docs).toHaveLength(0)
    expect(requests.docs[0].fleetCardNumber).toBe(NUMBER)
  })

  it.each([
    [{ fleetCardNumber: '123' }, /16 digits/],
    [{ accountName: ' ' }, /Account name/],
    [{ driverName: '' }, /Driver name/],
    [{ cardStatus: 'lost' }, /active or inactive/],
  ])('rejects bad input %j', async (over, message) => {
    await expect(service.request(input(over), 'u')).rejects.toMatchObject({ status: 400, message: expect.stringMatching(message) })
    expect(queue.add).not.toHaveBeenCalled()
  })

  it('refuses a number Hub already has', async () => {
    fleet.docs.push({ fleetCardNumber: NUMBER })
    await expect(service.request(input(), 'u')).rejects.toMatchObject({ status: 409 })
    expect(queue.add).not.toHaveBeenCalled()
  })

  it('follows the request already running for the same card instead of queuing another', async () => {
    const first = await service.request(input(), 'u')
    const second = await service.request(input(), 'u')
    expect(second.requestId).toBe(first.requestId)
    expect(queue.add).toHaveBeenCalledOnce()
  })

  it('refuses while an earlier request for the card needs checking', async () => {
    await service.request(input(), 'u')
    requests.docs[0].state = 'needs_verification'
    await expect(service.request(input(), 'u')).rejects.toMatchObject({ status: 409 })
  })

  it('flags the request instead of replaying it when queuing cannot be confirmed', async () => {
    queue.add.mockRejectedValue(new Error('redis down'))
    await expect(service.request(input(), 'u')).rejects.toMatchObject({ status: 503 })
    expect(requests.docs[0].state).toBe('needs_verification')
  })
})

describe('running the job', () => {
  const seen = (over = {}) => ({ exists: true, accountName: 'Example Haulage Ltd', fullName: 'Jane Driver', active: true, ...over })

  it('creates the Hub card the way the sync does, only after GVM shows the card', async () => {
    await service.request(input(), 'u')
    const adapter = {
      createGvmCard: vi.fn().mockImplementation(async (_i, { beforeSave }) => { await beforeSave(); return seen() }),
      readGvmCard: vi.fn(),
    }
    await run(payloadOf(), adapter)
    expect(fleet.docs).toHaveLength(1)
    expect(fleet.docs[0]).toMatchObject({
      fleetCardNumber: NUMBER, customerName: 'Example Haulage Ltd', driverName: 'Jane Driver', status: 'active', site: '',
      vehicleMakeModel: 'Ford F-150', numberPlate: 'ABC123', notes: 'Hello',
    })
    expect(requests.docs[0]).toMatchObject({ state: 'verified' })
    expect(requests.docs[0].fleetId).toBeTruthy()
    expect(adapter.createGvmCard).toHaveBeenCalledWith(
      { fleetCardNumber: NUMBER, accountName: 'Example Haulage Ltd', driverName: 'Jane Driver', active: true },
      expect.any(Object),
    )
  })

  it('takes name and status from what GVM shows, not from what was typed', async () => {
    await service.request(input({ cardStatus: 'active' }), 'u')
    const adapter = { createGvmCard: vi.fn().mockResolvedValue(seen({ fullName: 'Jane  D.', active: false })) }
    await run(payloadOf(), adapter)
    expect(fleet.docs[0]).toMatchObject({ driverName: 'Jane  D.', status: 'inactive' })
  })

  it('creates nothing and says why when GVM has no such account', async () => {
    await service.request(input(), 'u')
    const adapter = { createGvmCard: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'GVM_ACCOUNT_NOT_FOUND' })) }
    await run(payloadOf(), adapter)
    expect(fleet.docs).toHaveLength(0)
    expect(requests.docs[0].state).toBe('failed')
    expect(requests.docs[0].message).toMatch(/no account with that name/)
  })

  it('fails safely, creating nothing, when GVM breaks before Save was attempted', async () => {
    await service.request(input(), 'u')
    await run(payloadOf(), { createGvmCard: vi.fn().mockRejectedValue(new Error('page timeout')) })
    expect(requests.docs[0].state).toBe('failed')
    expect(fleet.docs).toHaveLength(0)
  })

  it('needs verification, with no Hub card, when something breaks after Save was attempted', async () => {
    await service.request(input(), 'u')
    const adapter = { createGvmCard: vi.fn().mockImplementation(async (_i, { beforeSave }) => { await beforeSave(); throw new Error('lost connection') }) }
    await run(payloadOf(), adapter)
    expect(requests.docs[0].state).toBe('needs_verification')
    expect(requests.docs[0].writeAttemptedAt).toBeTruthy()
    expect(fleet.docs).toHaveLength(0)
  })

  it('needs verification when the card is not shown yet right after Save', async () => {
    await service.request(input(), 'u')
    const adapter = { createGvmCard: vi.fn().mockImplementation(async (_i, { beforeSave }) => { await beforeSave(); return { exists: false } }) }
    await run(payloadOf(), adapter)
    expect(requests.docs[0].state).toBe('needs_verification')
    expect(fleet.docs).toHaveLength(0)
  })

  it('keeps the card in GVM and asks for a retry when saving in Hub fails', async () => {
    await service.request(input(), 'u')
    fleet.updateOne = vi.fn().mockRejectedValue(new Error('db down'))
    await run(payloadOf(), { createGvmCard: vi.fn().mockResolvedValue(seen()) })
    expect(requests.docs[0].state).toBe('needs_verification')
    expect(requests.docs[0].message).toMatch(/in GVM but could not be saved in Hub/)
  })

  it('does not run a job that is not waiting any more', async () => {
    await service.request(input(), 'u')
    requests.docs[0].state = 'verified'
    const adapter = { createGvmCard: vi.fn() }
    await run(payloadOf(), adapter)
    expect(adapter.createGvmCard).not.toHaveBeenCalled()
  })
})

describe('verifying', () => {
  async function needsVerification() {
    await service.request(input(), 'u')
    const adapter = { createGvmCard: vi.fn().mockImplementation(async (_i, { beforeSave }) => { await beforeSave(); return { exists: false } }) }
    await run(payloadOf(), adapter)
  }

  it('only reads GVM, never saves again, and finishes the request when the card is there', async () => {
    await needsVerification()
    await service.verify(requests.docs[0].requestId)
    const adapter = { createGvmCard: vi.fn(), readGvmCard: vi.fn().mockResolvedValue({ exists: true, accountName: 'Example Haulage Ltd', fullName: 'Jane Driver', active: true }) }
    await run(payloadOf(), adapter)
    expect(adapter.createGvmCard).not.toHaveBeenCalled()
    expect(requests.docs[0].state).toBe('verified')
    expect(fleet.docs).toHaveLength(1)
  })

  it('fails the request, creating nothing, when a recheck still does not show the card', async () => {
    await needsVerification()
    await service.verify(requests.docs[0].requestId)
    await run(payloadOf(), { readGvmCard: vi.fn().mockResolvedValue({ exists: false }) })
    expect(requests.docs[0].state).toBe('failed')
    expect(fleet.docs).toHaveLength(0)
  })

  it('only reads, never saves, when a request that already attempted Save is picked up again', async () => {
    await service.request(input(), 'u')
    requests.docs[0].writeAttemptedAt = new Date()
    const adapter = { createGvmCard: vi.fn(), readGvmCard: vi.fn().mockResolvedValue({ exists: false }) }
    await run(payloadOf(), adapter)
    expect(adapter.createGvmCard).not.toHaveBeenCalled()
    expect(requests.docs[0].state).toBe('needs_verification')
  })

  it('refuses to verify a request that does not need it', async () => {
    await service.request(input(), 'u')
    await expect(service.verify(requests.docs[0].requestId)).rejects.toMatchObject({ status: 409 })
  })
})

describe('a stopped worker', () => {
  it('marks a stopped job as needing verification', async () => {
    await service.request(input(), 'u')
    await markCardCreateJobFailed(payloadOf(), requests)
    expect(requests.docs[0].state).toBe('needs_verification')
  })

  it('flags a queued request whose job went missing, without replaying it', async () => {
    const result = await service.request(input(), 'u')
    requests.docs[0].queuedAt = new Date(Date.now() - 5 * 60_000)
    queue.getJob.mockResolvedValue(undefined)
    const after = await service.get(result.requestId)
    expect(after.state).toBe('needs_verification')
  })

  it('leaves a request pending when the queue cannot be asked', async () => {
    const result = await service.request(input(), 'u')
    requests.docs[0].queuedAt = new Date(Date.now() - 5 * 60_000)
    queue.getJob.mockRejectedValue(new Error('redis'))
    expect((await service.get(result.requestId)).state).toBe('queued')
  })
})
