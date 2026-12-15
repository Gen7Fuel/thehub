import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import { createServer } from 'node:http'
import knex from 'knex'
import { createOrderRecScanRouter } from '../routes/orderRecScanRoutes.js'
import { validateBarcode, validateScanLines, buildScanCategories, requireStoreAccess, lookupScanItem, ensureVendorAssigned, computeScanMetrics, computeSuggestedLimit, withScanMetrics, validateScanSetup, SCAN_CATEGORIES } from '../services/orderRecScanner.js'
import OrderRec from '../models/OrderRec.js'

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
  const supply = { asOfDate: '20261210', avgDailySales: '33.357', daysOfSupply: '15.469' }
  const base = { packsPerCarton: 6, cartonsPerCase: 4, master, supply, today }

  it('takes days on hand and the sales rate from the view, rounded for display', () => {
    expect(computeScanMetrics(base)).toMatchObject({ daysOnHand: 15.5, avgDailySales: 33.36, noRecentSales: false, salesAsOf: '2026-12-10' })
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
    expect(computeScanMetrics({ ...base, supply: { ...supply, daysOfSupply: null } }).daysOnHand).toBeNull()
    expect(computeScanMetrics({ ...base, supply: null })).toMatchObject({ daysOnHand: null, avgDailySales: null, noRecentSales: false })
  })
  it('reports no recent sales when the view has a zero sales rate', () => {
    expect(computeScanMetrics({ ...base, supply: { avgDailySales: 0, daysOfSupply: 0 } })).toMatchObject({ daysOnHand: null, avgDailySales: 0, noRecentSales: true })
  })
  it('shows negative days of supply as zero', () => {
    expect(computeScanMetrics({ ...base, supply: { ...supply, daysOfSupply: -3 } }).daysOnHand).toBe(0)
  })
  it('never blocks a scan when the reporting database fails, is slow, or the store has no code', async () => {
    const item = { id: 7, upc: '12345678905', onHandQty: 12.5, packsPerCarton: 6, cartonsPerCase: 4 }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed = await withScanMetrics(item, { stationSk: '30900', getMetrics: async () => { throw new Error('SQL down') } })
    expect(failed).toMatchObject({ id: 7, metricsAvailable: false, daysOnHand: null, unitCost: null, caseQuantity: 24 })
    const slow = await withScanMetrics(item, { stationSk: '30900', timeoutMs: 20, getMetrics: () => new Promise(() => {}) })
    expect(slow.metricsAvailable).toBe(false)
    expect((await withScanMetrics(item, { stationSk: '', getMetrics: vi.fn() })).metricsAvailable).toBe(false)
    const ok = await withScanMetrics(item, { stationSk: 30900, getMetrics: async (station, upc) => { expect([station, upc]).toEqual(['30900', '12345678905']); return { master, supply } }, today })
    expect(ok).toMatchObject({ metricsAvailable: true, daysOnHand: 15.5, caseQuantity: 24 })
    quiet.mockRestore()
  })
})

describe('suggested ordering limit', () => {
  // Rankin, UPC 10000090026: the view's quantity is in units, 50 to a case.
  const row = { limitUnits: 584.782, targetDays: 28, leadTimeDays: 5 }
  const suggest = (over = {}, caseQuantity = 50) => computeSuggestedLimit({ caseQuantity, supply: { ...row, ...over } })

  it('converts the view units to whole cases, rounding down', () => {
    expect(suggest()).toEqual({ maxCases: 11, targetDays: 28, leadTimeDays: 5 })
    expect(suggest({ limitUnits: '600.0000' }).maxCases).toBe(12)
  })
  it('returns zero when the quantity is negative or smaller than one case', () => {
    expect(suggest({ limitUnits: -40 }).maxCases).toBe(0)
    expect(suggest({ limitUnits: 49.9 }).maxCases).toBe(0)
  })
  it('keeps the quantity when target or lead days are missing', () => {
    expect(suggest({ targetDays: null, leadTimeDays: null })).toEqual({ maxCases: 11, targetDays: null, leadTimeDays: null })
  })
  it('reports the suggestion unavailable without a quantity or case size', () => {
    expect(computeSuggestedLimit({ caseQuantity: 50, supply: null })).toBeNull()
    expect(suggest({ limitUnits: null })).toBeNull()
    expect(suggest({}, null)).toBeNull()
  })
  it('takes the quantity from the view without needing a sales rate', () => {
    const base = { packsPerCarton: 5, cartonsPerCase: 10 }
    expect(computeScanMetrics({ ...base, supply: row }).suggestedLimit.maxCases).toBe(11)
    expect(computeScanMetrics(base).suggestedLimit).toBeNull()
  })
})

describe('scan endpoints (HTTP, isolated database dependencies)', () => {
  let server, baseUrl, currentUser, rows, location, lookupFailed, db, createOrderRec, getScanItemMetrics, vendors, vendorFilters
  beforeEach(async () => {
    currentUser = user()
    rows = [row]
    location = { _id: 'location-1', csoCode: '30900' }
    lookupFailed = false
    vendorFilters = []
    vendors = [
      { _id: '507f1f77bcf86cd799439011', name: 'Core-Mark', location: 'Rankin', category: 'Convenience' },
      { _id: '507f1f77bcf86cd799439012', name: 'Acme Snacks', location: 'Rankin', category: 'Convenience' },
      { _id: '507f1f77bcf86cd799439013', name: 'Smoke Co', location: 'Rankin', category: 'Vape' },
      { _id: '507f1f77bcf86cd799439014', name: 'Other Store Vendor', location: 'Other store', category: 'Convenience' },
    ]
    // The view suggests 57.5 units in cases of 24, which is 2 whole cases
    getScanItemMetrics = vi.fn(async () => ({
      master: { cost: '2.00', negotiatedCost: null, unitsInCase: '24' },
      supply: { asOfDate: '20261210', avgDailySales: 2.5, daysOfSupply: 5, limitUnits: 57.5, targetDays: 24, leadTimeDays: 4 },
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
      Vendor: {
        find: filter => {
          vendorFilters.push(filter)
          const found = vendors.filter(v => v.location === filter.location && v.category === filter.category)
          return { select: () => ({ sort: () => ({ lean: async () => [...found].sort((a, b) => a.name.localeCompare(b.name)) }) }) }
        },
        findOne: filter => ({ select: () => ({ lean: async () => vendors.find(v => v._id === filter._id && v.location === filter.location && v.category === filter.category) || null }) }),
      },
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
    getScanItemMetrics.mockResolvedValue({ master: null, supply: null })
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
  describe('category and vendor setup', () => {
    const convenience = { ...{ site: 'Rankin', items: [{ id: 7, quantity: 2 }] }, category: 'Convenience', vendorId: '507f1f77bcf86cd799439011' }
    it('lists only this store\'s Convenience vendors, by id and name', async () => {
      const response = await fetch(`${baseUrl}/vendors?site=Rankin`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([{ id: '507f1f77bcf86cd799439012', name: 'Acme Snacks' }, { id: '507f1f77bcf86cd799439011', name: 'Core-Mark' }])
      expect(vendorFilters).toEqual([{ location: 'Rankin', category: 'Convenience' }])
    })
    it('requires scan permission and store access to list vendors', async () => {
      expect((await fetch(`${baseUrl}/vendors?site=Other%20store`)).status).toBe(403)
      expect((await fetch(`${baseUrl}/vendors`)).status).toBe(400)
      currentUser = { ...user(), role: { permissionsArray: [{ permId: 42, value: true }] } }
      expect((await fetch(`${baseUrl}/vendors?site=Rankin`)).status).toBe(403)
      currentUser = null
      expect((await fetch(`${baseUrl}/vendors?site=Rankin`)).status).toBe(401)
      expect(vendorFilters).toEqual([])
    })
    it('saves a Convenience order with its vendor and category', async () => {
      const response = await post(convenience)
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({ source: 'scanner', vendor: '507f1f77bcf86cd799439011', scanCategory: 'Convenience' })
    })
    it.each(['Vapes', 'Cannabis', 'GRE', 'FN', 'Quota'])('saves %s with the category and no vendor', async category => {
      const response = await post({ ...payload(), category })
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({ vendor: '', scanCategory: category })
    })
    it.each([
      ['Cigarettes', {}], ['convenience', {}], [['Vapes'], {}], [{ $ne: '' }, {}],
      ['Convenience', {}],
      ['Convenience', { vendorId: 'not-an-id' }],
      ['Convenience', { vendorId: { $ne: null } }],
      ['Vapes', { vendorId: '507f1f77bcf86cd799439011' }],
      [undefined, { vendorId: '507f1f77bcf86cd799439011' }],
    ])('rejects category %j with %j', async (category, extra) => {
      const response = await post({ ...payload(), category, ...extra })
      expect(response.status).toBe(400)
      expect(createOrderRec).not.toHaveBeenCalled()
    })
    it('rejects a vendor from another store or a non-Convenience category', async () => {
      for (const vendorId of ['507f1f77bcf86cd799439014', '507f1f77bcf86cd799439013', '507f1f77bcf86cd799439099']) {
        const response = await post({ ...convenience, vendorId })
        expect(response.status).toBe(400)
        expect((await response.json()).message).toMatch(/not available for this store/)
      }
      expect(createOrderRec).not.toHaveBeenCalled()
    })
    it('still accepts a request from a browser that predates categories', async () => {
      const response = await post(payload())
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({ vendor: '', scanCategory: '' })
    })
  })
  it('rejects removed items', async () => {
    rows = []
    expect((await post(payload())).status).toBe(409)
    expect(createOrderRec).not.toHaveBeenCalled()
  })
})

describe('scan setup validation', () => {
  it('keeps the category list identical to the OrderRec model enum', () => {
    expect(OrderRec.schema.path('scanCategory').enumValues.filter(Boolean).sort()).toEqual([...SCAN_CATEGORIES].sort())
    expect(SCAN_CATEGORIES).not.toContain('Cigarettes')
  })
  it('only the model allows its own categories', () => {
    expect(new OrderRec({ site: 'Rankin', source: 'scanner', scanCategory: 'Cigarettes' }).validateSync()?.errors.scanCategory).toBeTruthy()
    expect(new OrderRec({ site: 'Rankin', source: 'scanner', scanCategory: 'Quota' }).validateSync()).toBeUndefined()
    expect(new OrderRec({ site: 'Rankin', source: 'upload', vendor: 'v' }).scanCategory).toBe('')
  })
  it('returns the cleaned setup', () => {
    expect(validateScanSetup({})).toEqual({ category: '', vendorId: '' })
    expect(validateScanSetup({ category: 'FN' })).toEqual({ category: 'FN', vendorId: '' })
    expect(validateScanSetup({ category: 'Convenience', vendorId: '507f1f77bcf86cd799439011' })).toEqual({ category: 'Convenience', vendorId: '507f1f77bcf86cd799439011' })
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
