import { describe, it, expect, vi } from 'vitest'
import { planCardSync, toBulkOperations, resolveAccountNames } from '../utils/gvmCardSync.js'
import { runGvmCardSync, REPORT_TO } from '../utils/gvmCardSyncRunner.js'
import { hasFleetCardPermission } from '../utils/requireFleetCardPermission.js'

const number = (n) => `777689000000${String(n).padStart(4, '0')}`
const gvm = (n, over = {}) => ({ cardNumber: number(n), accountName: 'Acme Paving', fullName: 'Pat Driver', type: 'Single', status: 'Active', ...over })
const hub = (n, over = {}) => ({ fleetCardNumber: number(n), customerName: 'Acme Paving', driverName: 'Existing Driver', status: 'active', ...over })
const fillers = (from, count) => Array.from({ length: count }, (_, i) => [gvm(from + i), hub(from + i)])
const reasons = (plan) => plan.review.map((r) => r.kind)

describe('planCardSync — status', () => {
  it('deactivates and reactivates to follow GVM', () => {
    const plan = planCardSync([gvm(1, { status: 'Not Active' }), gvm(2)], [hub(1), hub(2, { status: 'inactive' })])
    expect(plan.updates).toEqual([
      { fleetCardNumber: number(1), field: 'status', from: 'active', to: 'inactive' },
      { fleetCardNumber: number(2), field: 'status', from: 'inactive', to: 'active' },
    ])
  })

  it.each(['cancelled', 'lost', 'stolen'])('never revives a %s card, and lists it', (status) => {
    const plan = planCardSync([gvm(1)], [hub(1, { status })])
    expect(plan.updates).toEqual([])
    expect(reasons(plan)).toEqual(['blocked-but-active'])
  })

  it('leaves a blocked card alone without noise when GVM also says Not Active', () => {
    const plan = planCardSync([gvm(1, { status: 'Not Active' })], [hub(1, { status: 'cancelled' })])
    expect(plan.updates).toEqual([])
    expect(plan.review).toEqual([])
  })

  it('skips a status it does not understand', () => {
    const plan = planCardSync([gvm(1, { status: 'Suspended' })], [hub(1)])
    expect(plan.updates).toEqual([])
    expect(reasons(plan)).toContain('unknown-status')
  })
})

describe('planCardSync — names and new cards', () => {
  it('keeps the Hub customer name and lists a different GVM account, ignoring case and punctuation', () => {
    const same = planCardSync([gvm(1, { accountName: 'ACME  paving.' })], [hub(1)])
    expect(same.review).toEqual([])
    const different = planCardSync([gvm(1, { accountName: 'Acme Paving Ltd' })], [hub(1)])
    expect(different.updates).toEqual([])
    expect(reasons(different)).toEqual(['account-differs'])
  })

  it('replaces the Unassigned placeholder with the full GVM account, guarded by the old value', () => {
    const plan = planCardSync([gvm(1, { accountName: 'Shilo Delivery' })], [hub(1, { customerName: 'Unassigned' })])
    expect(plan.updates).toEqual([{ fleetCardNumber: number(1), field: 'customerName', from: 'Unassigned', to: 'Shilo Delivery' }])
    expect(plan.review).toEqual([])
    expect(toBulkOperations(plan)[0].updateOne.filter).toEqual({ fleetCardNumber: number(1), customerName: 'Unassigned' })
  })

  it('does not replace the placeholder with a cut-off name or with another placeholder', () => {
    const cut = planCardSync([gvm(1, { accountName: 'Shilo Deli...' })], [hub(1, { customerName: 'Unassigned' })])
    expect(cut.updates).toEqual([])
    expect(reasons(cut)).toEqual(['account-differs'])
    const same = planCardSync([gvm(1, { accountName: 'UNASSIGNED' })], [hub(1, { customerName: 'Unassigned' })])
    expect(same.updates).toEqual([])
    expect(same.review).toEqual([])
  })

  it('fills only an empty driver name', () => {
    const plan = planCardSync([gvm(1), gvm(2)], [hub(1, { driverName: '' }), hub(2)])
    expect(plan.updates).toEqual([{ fleetCardNumber: number(1), field: 'driverName', from: '', to: 'Pat Driver' }])
  })

  it('creates new cards with the account as customer and the full name as driver', () => {
    const plan = planCardSync([gvm(1), gvm(9, { fullName: '2015 Western Star', status: 'Not Active' })], [hub(1)])
    expect(plan.creates).toEqual([{ fleetCardNumber: number(9), customerName: 'Acme Paving', driverName: '2015 Western Star', status: 'inactive' }])
  })

  it('skips bad numbers, duplicates and new cards with no account', () => {
    const plan = planCardSync(
      [gvm(1), gvm(2, { cardNumber: '123' }), gvm(3), gvm(3), gvm(4, { accountName: ' ' })], [hub(1)])
    expect(plan.creates).toEqual([])
    expect(reasons(plan).sort()).toEqual(['bad-number', 'duplicate-in-gvm', 'no-account'])
  })

  it('never deletes: a Hub card missing from GVM is only listed, with the number masked', () => {
    const plan = planCardSync([gvm(1)], [hub(1), hub(2)])
    expect(plan.updates).toEqual([])
    expect(plan.review).toEqual([expect.objectContaining({ kind: 'not-in-gvm', card: '…0002' })])
    expect(JSON.stringify(plan.review)).not.toContain(number(2))
  })
})

describe('cut-off account names', () => {
  it('uses the full name only when exactly one account starts that way', () => {
    const cards = [gvm(1, { accountName: 'Alpine (North) Co...' }), gvm(2, { accountName: 'Notte Constructio…' }), gvm(3, { accountName: 'Unknown Bu...' })]
    const names = ['Alpine (North) Construction Inc.', 'Notte Construction Ltd', 'Notte Construction West', 'Other']
    expect(resolveAccountNames(cards, names).map((c) => c.accountName))
      .toEqual(['Alpine (North) Construction Inc.', 'Notte Constructio…', 'Unknown Bu...'])
  })

  it('never creates a card with a cut-off name', () => {
    const plan = planCardSync([gvm(1), gvm(9, { accountName: '2675003 Ontario I...' })], [hub(1)])
    expect(plan.creates).toEqual([])
    expect(reasons(plan)).toEqual(['account-name-cut'])
  })

  it('does not report a difference when the visible part matches the Hub name', () => {
    const same = planCardSync([gvm(1, { accountName: 'Acme Pav...' })], [hub(1)])
    expect(same.review).toEqual([])
    const other = planCardSync([gvm(1, { accountName: 'Acme Roof...' })], [hub(1)])
    expect(reasons(other)).toEqual(['account-differs'])
  })
})

describe('planCardSync — safety blockers', () => {
  it('refuses an empty read', () => {
    expect(planCardSync([], [hub(1)]).blockers).toContain('GVM returned no cards')
  })

  it('refuses when most Hub cards are missing from the read', () => {
    expect(planCardSync([gvm(1)], [hub(1), hub(2), hub(3)]).blockers[0]).toMatch(/only 1 of 3/)
  })

  it('refuses a mass deactivation but allows a few', () => {
    const pairs = fillers(1, 100)
    const hubCards = pairs.map((p) => p[1])
    const some = pairs.map((p, i) => (i < 20 ? { ...p[0], status: 'Not Active' } : p[0]))
    const many = pairs.map((p, i) => (i < 21 ? { ...p[0], status: 'Not Active' } : p[0]))
    expect(planCardSync(some, hubCards).blockers).toEqual([])
    expect(planCardSync(many, hubCards).blockers[0]).toMatch(/would be deactivated/)
  })
})

describe('toBulkOperations', () => {
  it('guards each update with the old value and never overwrites an existing card on insert', () => {
    const plan = planCardSync([gvm(1, { status: 'Not Active' }), gvm(2), gvm(3)], [hub(1), hub(2, { driverName: '' })])
    const operations = toBulkOperations(plan)
    expect(operations[0].updateOne.upsert).toBe(true)
    expect(operations[0].updateOne.update).toHaveProperty('$setOnInsert')
    expect(operations[0].updateOne.update).not.toHaveProperty('$set')
    expect(operations[1].updateOne.filter).toEqual({ fleetCardNumber: number(1), status: { $in: ['active', null] } })
    expect(operations[2].updateOne.filter).toEqual({ fleetCardNumber: number(2), driverName: { $in: ['', '', null] } })
    expect(operations.every((op) => Object.keys(op)[0] === 'updateOne')).toBe(true)
  })
})

describe('runGvmCardSync', () => {
  const dependencies = (cards, hubCards, store = new Map()) => ({
    readGvmCards: vi.fn(async () => ({ cards, total: cards.length, pages: 1 })),
    Fleet: { find: vi.fn(() => ({ lean: async () => hubCards })), bulkWrite: vi.fn(async () => ({ upsertedCount: 1, modifiedCount: 1 })) },
    emailQueue: { add: vi.fn() },
    redis: { get: async (k) => store.get(k) ?? null, set: async (k, v) => store.set(k, v) },
  })

  it('writes nothing and mails nothing on a dry run', async () => {
    const deps = dependencies([gvm(1, { status: 'Not Active' }), gvm(2)], [hub(1)])
    const result = await runGvmCardSync({ dryRun: true }, deps)
    expect(result.planned).toEqual({ creates: 1, statusChanges: 1, driverNames: 0, customerNames: 0 })
    expect(deps.Fleet.bulkWrite).not.toHaveBeenCalled()
    expect(deps.emailQueue.add).not.toHaveBeenCalled()
  })

  it('applies the plan and stays silent when nothing needs review', async () => {
    const deps = dependencies([gvm(1, { status: 'Not Active' }), gvm(2)], [hub(1)])
    const result = await runGvmCardSync({}, deps)
    expect(deps.Fleet.bulkWrite).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ created: 1, updated: 1 })
    expect(deps.emailQueue.add).not.toHaveBeenCalled()
  })

  it('mails a review list to the owner once, and again only when it changes', async () => {
    const store = new Map()
    const first = dependencies([gvm(1)], [hub(1), hub(2)], store)
    await runGvmCardSync({}, first)
    expect(first.emailQueue.add).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ to: REPORT_TO }))
    expect(REPORT_TO).toBe('mohammad@gen7fuel.com')
    expect(first.emailQueue.add.mock.calls[0][1].html).not.toContain(number(2))
    const same = dependencies([gvm(1)], [hub(1), hub(2)], store)
    await runGvmCardSync({}, same)
    expect(same.emailQueue.add).not.toHaveBeenCalled()
    const changed = dependencies([gvm(1)], [hub(1), hub(2), hub(3)], store)
    changed.readGvmCards = async () => ({ cards: [gvm(1), gvm(2)], pages: 1 })
    await runGvmCardSync({}, changed)
    expect(changed.emailQueue.add).toHaveBeenCalledTimes(1)
  })

  it('changes nothing and mails the failure when a blocker applies', async () => {
    const deps = dependencies([gvm(1)], [hub(1), hub(2), hub(3)])
    await expect(runGvmCardSync({}, deps)).rejects.toThrow(/SYNC_REFUSED/)
    expect(deps.Fleet.bulkWrite).not.toHaveBeenCalled()
    expect(deps.emailQueue.add.mock.calls[0][1].subject).toBe('GVM fleet card sync failed')
  })

  it('mails the failure when GVM cannot be read', async () => {
    const deps = dependencies([], [])
    deps.readGvmCards = async () => { throw new Error('GVM_READ_INCOMPLETE: read 200 of 463 cards.\nstack') }
    await expect(runGvmCardSync({}, deps)).rejects.toThrow(/INCOMPLETE/)
    expect(deps.Fleet.bulkWrite).not.toHaveBeenCalled()
    expect(deps.emailQueue.add.mock.calls[0][1].html).toContain('200 of 463')
    expect(deps.emailQueue.add.mock.calls[0][1].html).not.toContain('stack')
  })
})

describe('hasFleetCardPermission', () => {
  const map = new Map([['fleetCardAssignment', 40000]])
  const role = (value) => ({ permissionsArray: [{ permId: 40000, value }] })

  it('follows the role, lets a user override win, and denies by default', () => {
    expect(hasFleetCardPermission({ role: role(true) }, map)).toBe(true)
    expect(hasFleetCardPermission({ role: role(false) }, map)).toBe(false)
    expect(hasFleetCardPermission({ role: role(true), customPermissionsArray: [{ permId: 40000, value: false }] }, map)).toBe(false)
    expect(hasFleetCardPermission({ role: role(false), customPermissionsArray: [{ permId: 40000, value: true }] }, map)).toBe(true)
    expect(hasFleetCardPermission({}, map)).toBe(false)
    expect(hasFleetCardPermission(undefined, map)).toBe(false)
    expect(hasFleetCardPermission({ role: role(true) }, new Map())).toBe(false)
  })
})
