import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import { createServer } from 'node:http'
import knex from 'knex'
import { createOrderRecScanRouter } from '../routes/orderRecScanRoutes.js'
import { validateBarcode, validateScanLines, buildScanCategories, requireStoreAccess, lookupScanItem, ensureVendorAssigned, computeScanMetrics, computeSuggestedLimit, withScanMetrics } from '../services/orderRecScanner.js'

const permissionMap = new Map([['orderRec', 42], ['orderRec.scanToOrder', 43], ['orderRec.workflow', 44]])
const user = () => ({ stationName: 'Rankin', email: 'store@example.com', role: { permissionsArray: [{ permId: 42, value: true }, { permId: 43, value: true }] } })
const row = { id: 7, gtin: '00012345678905', upc: '12345678905', upc_barcode: '012345678905',
  description: 'Coffee', category_id: 100, on_hand_qty: '12.5000', pk_in_crt: 6, crt_in_case: 4, active: true, last_inv_date: '2026-10-26' }

describe('scanned order validation', () => {
  it('binds store and normalized barcode parameters across all three code columns', async () => {
    const db = knex({ client: 'pg' })
    let query
    db.client.runner = builder => ({ run: async () => { query = builder.toSQL(); return [row] } })
    expect(await lookupScanItem(db, 'location-1', '00012345678905')).toMatchObject({ id: 7 })
    expect(query.sql).toContain('ltrim(upc_barcode')
    expect(query.sql).toContain('ltrim(upc,')
    expect(query.sql).toContain('ltrim(gtin,')
    expect(query.bindings).toEqual(['location-1', '12345678905', '12345678905', '12345678905', 2])
    await db.destroy()
  })
  it.each(['012345678905', '00012345678905', ' 012345678905 '])('normalizes %s without dropping the check digit', code => {
    expect(validateBarcode(code)).toBe('12345678905')
  })
  it.each(['123', '00000000', '123456789012345', 'ABC012345678905', ['012345678905'], null])('rejects malformed barcode %s', code => {
    expect(() => validateBarcode(code)).toThrow()
  })
  it.each([[], [{ id: 7, quantity: 0 }], [{ id: 7, quantity: 1.5 }], [{ id: '7', quantity: 1 }],
    [{ id: 7, quantity: 100000 }], [{ id: 7, quantity: 1 }, { id: 7, quantity: 2 }]])('rejects invalid lines %j', lines => {
    expect(() => validateScanLines(lines)).toThrow()
  })
  it('builds case quantities and inventory snapshots from server rows', () => {
    const [category] = buildScanCategories([row], [{ id: 7, quantity: 3 }])
    expect(category.number).toBe('100')
    expect(category.items[0]).toMatchObject({ itemName: 'Coffee', onHandQty: 12.5, casesToOrder: 3, unitInCase: 24, itemsToOrder: 72, inventoryUpdatedAt: '2026-10-26' })
  })
  it('preserves unavailable inventory and does not invent packing data', () => {
    const [category] = buildScanCategories([{ ...row, on_hand_qty: null, pk_in_crt: null }], [{ id: 7, quantity: 2 }])
    expect(category.items[0]).toMatchObject({ onHandQty: null, casesToOrder: 2, unitInCase: 0 })
  })
  it('rejects items removed from the store and duplicate canonical codes', () => {
    expect(() => buildScanCategories([], [{ id: 7, quantity: 1 }])).toThrow(/no longer/)
    expect(() => buildScanCategories([row, { ...row, id: 8 }], [{ id: 7, quantity: 1 }, { id: 8, quantity: 1 }])).toThrow(/duplicate/)
  })
  it('honors user overrides and site access', () => {
    expect(() => requireStoreAccess({ ...user(), customPermissionsArray: [{ permId: 42, value: false }] }, 'Rankin', permissionMap)).toThrow(/Access denied/)
    expect(() => requireStoreAccess(user(), 'Other store', permissionMap)).toThrow(/site/)
    expect(() => requireStoreAccess({ ...user(), site_access: { 'Other store': true } }, 'Other store', permissionMap)).not.toThrow()
  })
  it('requires the dedicated permission even with access to the parent module', () => {
    const parentOnly = { ...user(), role: { permissionsArray: [{ permId: 42, value: true }] } }
    expect(() => requireStoreAccess(parentOnly, 'Rankin', permissionMap)).toThrow(/orderRec.scanToOrder/)
    expect(() => requireStoreAccess(user(), 'Rankin', new Map([['orderRec', 42]]))).toThrow(/orderRec.scanToOrder/)
  })
  it('honors an explicit scanner deny or grant over the role default', () => {
    expect(() => requireStoreAccess({ ...user(), customPermissionsArray: [{ permId: 43, value: false }] }, 'Rankin', permissionMap)).toThrow(/orderRec.scanToOrder/)
    const granted = { ...user(), role: { permissionsArray: [{ permId: 42, value: true }, { permId: 43, value: false }] }, customPermissionsArray: [{ permId: 43, value: true }] }
    expect(() => requireStoreAccess(granted, 'Rankin', permissionMap)).not.toThrow()
  })
})

describe('scan screen figures: case quantity, cost and days on hand', () => {
  const today = new Date('2026-12-01T15:00:00Z')
  const master = { cost: '1.8333', negotiatedCost: null, negotiatedFrom: '0000-00-00', negotiatedTo: '0000-00-00', unitsInCase: '6' }
  const sales = { asOfDate: '20261130', totalSoldQty: 22.1666662, dayDuration: 7 }
  const base = { onHandQty: 119, packsPerCarton: 6, cartonsPerCase: 4, master, sales, today }

  it('divides the on-hand snapshot by Last7 average daily sales and rounds to one decimal', () => {
    expect(computeScanMetrics(base)).toMatchObject({ daysOnHand: 37.6, avgDailySales: 3.17, noRecentSales: false, salesAsOf: '2026-11-30' })
  })
  it('uses the item book packing for the case quantity and the reporting database only as a fallback', () => {
    expect(computeScanMetrics(base).caseQuantity).toBe(24)
    expect(computeScanMetrics({ ...base, packsPerCarton: null }).caseQuantity).toBe(6)
    expect(computeScanMetrics({ ...base, packsPerCarton: null, master: { ...master, unitsInCase: '0' } }).caseQuantity).toBeNull()
  })
  it('shows unit cost and case cost, rounded for money', () => {
    expect(computeScanMetrics(base)).toMatchObject({ unitCost: 1.8333, caseCost: 44 })
    expect(computeScanMetrics({ ...base, master: { ...master, cost: '7.5', unitsInCase: '50' }, packsPerCarton: null })).toMatchObject({ unitCost: 7.5, caseCost: 375 })
  })
  it('applies a negotiated cost only inside its valid date window', () => {
    const negotiated = { ...master, negotiatedCost: '1.50', negotiatedFrom: '2026-11-01', negotiatedTo: '2026-12-31' }
    expect(computeScanMetrics({ ...base, master: negotiated }).unitCost).toBe(1.5)
    expect(computeScanMetrics({ ...base, master: { ...negotiated, negotiatedTo: '2026-11-15' } }).unitCost).toBe(1.8333)
    expect(computeScanMetrics({ ...base, master: { ...negotiated, negotiatedFrom: '0000-00-00', negotiatedTo: '0000-00-00' } }).unitCost).toBe(1.8333)
  })
  it('does not invent a cost, and does not turn missing figures into zero', () => {
    expect(computeScanMetrics({ ...base, master: { ...master, cost: null } })).toMatchObject({ unitCost: null, caseCost: null })
    expect(computeScanMetrics({ ...base, master: { ...master, cost: '0' } }).unitCost).toBeNull()
    expect(computeScanMetrics({ ...base, onHandQty: null }).daysOnHand).toBeNull()
    expect(computeScanMetrics({ ...base, sales: { asOfDate: '20261130', totalSoldQty: null, dayDuration: 7 } })).toMatchObject({ daysOnHand: null, avgDailySales: null, noRecentSales: false })
  })
  it('reports no recent sales instead of an infinite number of days', () => {
    expect(computeScanMetrics({ ...base, sales: { asOfDate: '20261130', totalSoldQty: 0, dayDuration: 7 } })).toMatchObject({ daysOnHand: null, avgDailySales: 0, noRecentSales: true })
    expect(computeScanMetrics({ ...base, sales: { totalSoldQty: 0, dayDuration: 0 } })).toMatchObject({ daysOnHand: null, avgDailySales: null, noRecentSales: false })
    expect(computeScanMetrics({ ...base, sales: null })).toMatchObject({ daysOnHand: null, noRecentSales: false })
  })
  it('shows zero days when nothing is on hand', () => {
    expect(computeScanMetrics({ ...base, onHandQty: 0 }).daysOnHand).toBe(0)
    expect(computeScanMetrics({ ...base, onHandQty: -3 }).daysOnHand).toBe(0)
  })
  it('never blocks a scan when the reporting database fails, is slow, or the store has no code', async () => {
    const item = { id: 7, upc: '12345678905', onHandQty: 12.5, packsPerCarton: 6, cartonsPerCase: 4 }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed = await withScanMetrics(item, { stationSk: '30900', getMetrics: async () => { throw new Error('SQL down') } })
    expect(failed).toMatchObject({ id: 7, metricsAvailable: false, daysOnHand: null, unitCost: null, caseQuantity: 24 })
    const slow = await withScanMetrics(item, { stationSk: '30900', timeoutMs: 20, getMetrics: () => new Promise(() => {}) })
    expect(slow.metricsAvailable).toBe(false)
    expect((await withScanMetrics(item, { stationSk: '', getMetrics: vi.fn() })).metricsAvailable).toBe(false)
    const ok = await withScanMetrics(item, { stationSk: 30900, getMetrics: async (station, upc) => { expect([station, upc]).toEqual(['30900', '12345678905']); return { master, sales } }, today })
    expect(ok).toMatchObject({ metricsAvailable: true, daysOnHand: 3.9, caseQuantity: 24 })
    quiet.mockRestore()
  })
})

describe('suggested ordering limit', () => {
  const suggestion = (over = {}) => computeSuggestedLimit({
    onHandQty: 30,
    caseQuantity: 24,
    avgDailySales: 3,
    classification: { targetDays: 28, leadTimeDays: 6 },
    ...over,
  })

  it('subtracts on-hand units from target and lead-time demand, then rounds down to whole cases', () => {
    // (3 units/day ? (28 + 6) days - 30 on hand) ? 24 = 3 cases
    expect(suggestion()).toEqual({ maxCases: 3, targetDays: 28, leadTimeDays: 6 })
    expect(suggestion({ onHandQty: '31.0000' }).maxCases).toBe(2)
    expect(suggestion({ onHandQty: -18 }).maxCases).toBe(5)
  })
  it('retains exact whole-case suggestions when floating-point arithmetic rounds down slightly', () => {
    expect(suggestion({ avgDailySales: 0.7, caseQuantity: 1, onHandQty: 0, classification: { targetDays: 90, leadTimeDays: 0 } }).maxCases).toBe(63)
  })
  it('returns zero when the requirement is negative or smaller than one case', () => {
    expect(suggestion({ onHandQty: 110 }).maxCases).toBe(0)
    expect(suggestion({ caseQuantity: 100 }).maxCases).toBe(0)
    expect(suggestion({ classification: { targetDays: 0, leadTimeDays: 0 } }).maxCases).toBe(0)
  })
  it.each([
    ['no classification', { classification: null }],
    ['missing target days', { classification: { targetDays: null, leadTimeDays: 6 } }],
    ['missing lead time', { classification: { targetDays: 28, leadTimeDays: '' } }],
    ['negative lead time', { classification: { targetDays: 28, leadTimeDays: -1 } }],
    ['missing sales', { avgDailySales: null }],
    ['zero sales', { avgDailySales: 0 }],
    ['negative sales', { avgDailySales: -1 }],
    ['unknown on hand', { onHandQty: null }],
    ['unknown case size', { caseQuantity: null }],
  ])('reports the suggestion unavailable with %s', (_name, over) => {
    expect(suggestion(over)).toBeNull()
  })
  it('uses unrounded Last7 average sales for the suggestion and Days on Hand', () => {
    const base = { onHandQty: 0, packsPerCarton: 1, cartonsPerCase: 1, sales: { totalSoldQty: 1, dayDuration: 7 } }
    const figures = computeScanMetrics({ ...base, classification: { targetDays: 7, leadTimeDays: 0 } })
    expect(figures).toMatchObject({ avgDailySales: 0.14, daysOnHand: 0, suggestedLimit: { maxCases: 1, targetDays: 7, leadTimeDays: 0 } })
    expect(computeScanMetrics(base).suggestedLimit).toBeNull()
  })
})

describe('scan endpoints (HTTP, isolated database dependencies)', () => {
  let server, baseUrl, currentUser, rows, location, lookupFailed, db, createOrderRec, getScanItemMetrics
  beforeEach(async () => {
    currentUser = user()
    rows = [row]
    location = { _id: 'location-1', csoCode: '30900' }
    lookupFailed = false
    const today = () => new Date().toISOString().slice(0, 10).replaceAll('-', '')
    // 2.5 a day, 24 target days plus 4 lead days, 12.5 on hand, cases of 24: (70 - 12.5) / 24 ? 2.4 -> suggest 2 cases
    getScanItemMetrics = vi.fn(async () => ({
      master: { cost: '2.00', negotiatedCost: null, unitsInCase: '24' },
      sales: { asOfDate: today(), totalSoldQty: 17.5, dayDuration: 7 },
      classification: { targetDays: 24, leadTimeDays: 4 },
    }))
    db = vi.fn(() => {
      const builder = {
        where: vi.fn().mockReturnThis(),
        andWhere: vi.fn(function (callback) {
          callback.call({ whereRaw: vi.fn().mockReturnThis(), orWhereRaw: vi.fn().mockReturnThis() })
          return this
        }),
        whereIn: vi.fn().mockReturnThis(),
        select: vi.fn(() => ({
          limit: async () => { if (lookupFailed) throw new Error('DB unavailable'); return rows },
          then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
        })),
      }
      return builder
    })
    createOrderRec = vi.fn((req, res) => res.status(201).json({ _id: 'order-1', ...req.body }))
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => { req.user = currentUser; next() })
    app.use('/api/order-rec/scan', createOrderRecScanRouter({
      getPg: () => db,
      Location: { findOne: () => ({ lean: async () => location }) },
      getPermissionMap: () => permissionMap,
      createOrderRec,
      getScanItemMetrics,
    }))
    server = createServer(app)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}/api/order-rec/scan`
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const payload = () => ({ site: 'Rankin', items: [{ id: 7, quantity: 2 }] })
  const post = (body) => fetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  it('returns the selected store inventory and scopes the query to its location ID', async () => {
    const response = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: 7, itemName: 'Coffee', onHandQty: 12.5 })
    expect(db.mock.results[0].value.where).toHaveBeenCalledWith({ site: 'location-1' })
  })
  it('adds days on hand, case quantity and cost for the store by its CSO code', async () => {
    const response = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)
    expect(await response.json()).toMatchObject({ metricsAvailable: true, caseQuantity: 24, unitCost: 2, caseCost: 48, daysOnHand: 5, avgDailySales: 2.5 })
    // the item book key (upc), not the barcode shown on screen (upc_barcode)
    expect(getScanItemMetrics).toHaveBeenCalledWith('30900', '12345678905')
    expect(await (await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)).json()).not.toHaveProperty('itemBookUpc')
  })
  it('returns the item without touching reporting when metrics are deferred', async () => {
    const response = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905&metrics=deferred`)
    expect(response.status).toBe(200)
    const item = await response.json()
    expect(item).toMatchObject({ id: 7, itemName: 'Coffee', onHandQty: 12.5, metricsPending: true })
    expect(item).not.toHaveProperty('itemBookUpc')
    expect(item).not.toHaveProperty('metricsAvailable')
    expect(item).not.toHaveProperty('unitCost')
    expect(getScanItemMetrics).not.toHaveBeenCalled()
  })
  it.each([
    { elapsed: 10000, available: true },
    { elapsed: 25000, available: false },
  ])('handles a background lookup after $elapsed ms (available: $available)', async ({ elapsed, available }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const originalLookup = getScanItemMetrics.getMockImplementation()
      let completeLookup
      const pendingLookup = new Promise(resolve => { completeLookup = resolve })
      let startLookup
      const lookupStarted = new Promise(resolve => { startLookup = resolve })
      getScanItemMetrics.mockImplementation(async (...args) => {
        startLookup()
        await pendingLookup
        return originalLookup(...args)
      })
      const response = fetch(`${baseUrl}/item?site=Rankin&upc=012345678905&metrics=background`)
      await lookupStarted
      await vi.advanceTimersByTimeAsync(elapsed)
      completeLookup()
      const item = await (await response).json()
      expect(item).toMatchObject({ id: 7, metricsAvailable: available, caseQuantity: 24, unitCost: available ? 2 : null, daysOnHand: available ? 5 : null })
      expect(item).not.toHaveProperty('metricsPending')
      expect(item).not.toHaveProperty('itemBookUpc')
      expect(getScanItemMetrics).toHaveBeenCalledExactlyOnceWith('30900', '12345678905')
    } finally {
      quiet.mockRestore()
      vi.useRealTimers()
    }
  })
  it('returns the advisory suggestion when available', async () => {
    const body = await (await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)).json()
    expect(body.suggestedLimit).toEqual({ maxCases: 2, targetDays: 24, leadTimeDays: 4 })
    expect(body.orderLimit).toBeUndefined()
    getScanItemMetrics.mockResolvedValue({ master: null, sales: null, classification: null })
    expect((await (await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)).json()).suggestedLimit).toBeNull()
  })
  it('saves the full quantity entered by store staff above the suggestion', async () => {
    const response = await post({ site: 'Rankin', items: [{ id: 7, quantity: 5 }] })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ categories: [{ items: [{ casesToOrder: 5 }] }] })
  })
  it('saves above the suggestion even when reporting data is unavailable', async () => {
    getScanItemMetrics.mockRejectedValue(new Error('SQL down'))
    const response = await post({ site: 'Rankin', items: [{ id: 7, quantity: 50 }] })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ categories: [{ items: [{ casesToOrder: 50 }] }] })
    expect(getScanItemMetrics).not.toHaveBeenCalled()
  })
  it('still returns the item, with the new figures unavailable, when the reporting database fails', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    getScanItemMetrics.mockRejectedValue(new Error('SQL down'))
    const response = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: 7, itemName: 'Coffee', onHandQty: 12.5, metricsAvailable: false, daysOnHand: null, unitCost: null, caseQuantity: 24 })
    quiet.mockRestore()
  })
  it.each(['', '&metrics=deferred', '&metrics=background'])('does not ask the reporting database for another store or an unknown barcode (%s)', async (mode) => {
    rows = []
    expect((await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905${mode}`)).status).toBe(404)
    expect((await fetch(`${baseUrl}/item?site=Other%20store&upc=012345678905${mode}`)).status).toBe(403)
    expect(getScanItemMetrics).not.toHaveBeenCalled()
  })
  it('returns 404 for an unknown barcode and 409 for an ambiguous barcode', async () => {
    rows = []
    expect((await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)).status).toBe(404)
    rows = [row, { ...row, id: 8 }]
    expect((await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)).status).toBe(409)
  })
  it('fails lookup without claiming missing inventory when the database is unavailable', async () => {
    lookupFailed = true
    const response = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`)
    expect(response.status).toBe(500)
    expect((await response.json()).message).toMatch(/try again/)
  })
  it('requires authentication, order rec permission, and store access without trusting a header', async () => {
    currentUser = null
    expect((await post(payload())).status).toBe(401)
    currentUser = { ...user(), role: { permissionsArray: [] } }
    expect((await post(payload())).status).toBe(403)
    currentUser = { ...user(), stationName: 'Other store' }
    expect((await post(payload())).status).toBe(403)
    expect(db).not.toHaveBeenCalled()
  })
  it('denies both scanner endpoints when only the parent module is granted', async () => {
    currentUser = { ...user(), role: { permissionsArray: [{ permId: 42, value: true }] } }
    const lookup = await fetch(`${baseUrl}/item?site=Rankin&upc=012345678905`, { headers: { 'X-Required-Permission': 'orderRec' } })
    expect(lookup.status).toBe(403)
    expect((await lookup.json()).message).toContain('orderRec.scanToOrder')
    expect((await post(payload())).status).toBe(403)
    expect(db).not.toHaveBeenCalled()
    expect(createOrderRec).not.toHaveBeenCalled()
  })
  it('creates an order through the existing workflow with canonical data and authenticated email', async () => {
    const response = await post({ ...payload(), email: 'spoof@example.com', categories: [{ number: '999' }], onHandQty: 999 })
    expect(response.status).toBe(201)
    const order = await response.json()
    expect(order).toMatchObject({ source: 'scanner', vendor: '', email: 'store@example.com', categories: [{ number: '100', items: [{ onHandQty: 12.5, casesToOrder: 2 }] }] })
    expect(createOrderRec.mock.calls[0][0].orderRecSource).toBe('scanner')
    expect(createOrderRec).toHaveBeenCalledOnce()
    expect(db.mock.results[0].value.whereIn).toHaveBeenCalledWith('id', [7])
  })
  it('leaves vendor pending even if a store submits one', async () => {
    const response = await post({ ...payload(), vendor: '507f1f77bcf86cd799439011' })
    expect(response.status).toBe(201)
    expect((await response.json()).vendor).toBe('')
  })
  it('rejects removed items', async () => {
    rows = []
    expect((await post(payload())).status).toBe(409)
    expect(createOrderRec).not.toHaveBeenCalled()
  })
})

describe('pending vendor placement guard', () => {
  it.each([{ status: 'Placed' }, { status: 'Delivered' }, { status: 'Invoice Received' }, { orderPlaced: true }, { delivered: true }])('blocks fulfillment %j before vendor assignment', updates => {
    expect(() => ensureVendorAssigned({ source: 'scanner', vendor: '' }, updates)).toThrow(/assign a vendor/)
  })
  it('allows review completion before assignment and placement after assignment', () => {
    expect(() => ensureVendorAssigned({ source: 'scanner', vendor: '' }, { status: 'Completed' })).not.toThrow()
    expect(() => ensureVendorAssigned({ source: 'scanner', vendor: 'vendor-1' }, { status: 'Placed' })).not.toThrow()
    expect(() => ensureVendorAssigned({ source: 'upload', vendor: 'vendor-1' }, { orderPlaced: true })).not.toThrow()
  })
})
