import { describe, expect, it, vi } from 'vitest'
import { findMissingVinItems, resolveVinUpdates, vinKey } from '../services/orderRecVins.js'

const order = () => ({
  site: 'Rankin',
  categories: [
    { number: '100', items: [
      { gtin: '123456789012', vin: '', casesToOrder: 1 },
      { gtin: '00123456789029', vin: 'KEEP', casesToOrder: 1 },
    ] },
    { number: '200', items: [{ gtin: '555555', vin: '  ', casesToOrder: 2 }, { gtin: 'not-a-code', vin: '' }] },
  ],
})
const location = csoCode => ({ findOne: () => ({ select: () => ({ lean: async () => (csoCode ? { csoCode } : null) }) }) })
const quiet = { error: vi.fn() }

describe('order rec VIN resolution', () => {
  it('normalises barcodes to 14 digits and rejects unusable ones', () => {
    expect(vinKey('123456789012')).toBe('00123456789012')
    expect(vinKey('0000000000000')).toBeNull()
    expect(vinKey('abc')).toBeNull()
    expect(vinKey('12345')).toBeNull()
  })

  it('finds only items with a usable barcode and no VIN', () => {
    expect(findMissingVinItems(order().categories).map(m => `${m.categoryIndex}.${m.itemIndex}`)).toEqual(['0.0', '1.0'])
  })

  it('prefers the vendor station supplies, then the reporting database for the rest', async () => {
    const getVins = vi.fn().mockResolvedValue({ '00000000555555': 'R-9' })
    const updates = await resolveVinUpdates({
      order: order(),
      vendorDoc: { name: 'Acme', station_supplies: [{ upc: '123456789012', vin: 'S-1' }] },
      Location: location('00010'), getOrderRecExportVins: getVins, logger: quiet,
    })
    expect(updates).toEqual({ 'categories.0.items.0.vin': 'S-1', 'categories.1.items.0.vin': 'R-9' })
    expect(getVins).toHaveBeenCalledWith('00010', 'Acme', ['00000000555555'])
  })

  it('skips barcodes whose station supplies disagree', async () => {
    const getVins = vi.fn().mockResolvedValue({})
    const updates = await resolveVinUpdates({
      order: order(),
      vendorDoc: { name: 'Acme', station_supplies: [{ upc: '123456789012', vin: 'A' }, { upc: '00123456789012', vin: 'B' }] },
      Location: location('00010'), getOrderRecExportVins: getVins, logger: quiet,
    })
    expect(updates).toEqual({})
  })

  it('returns what it has when the reporting lookup fails', async () => {
    const updates = await resolveVinUpdates({
      order: order(),
      vendorDoc: { name: 'Acme', station_supplies: [{ upc: '123456789012', vin: 'S-1' }] },
      Location: location('00010'), getOrderRecExportVins: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ETIMEOUT' })), logger: quiet,
    })
    expect(updates).toEqual({ 'categories.0.items.0.vin': 'S-1' })
    expect(quiet.error).toHaveBeenCalledWith('Order rec VIN lookup failed:', 'ETIMEOUT')
  })

  it('does nothing without a vendor or without missing VINs', async () => {
    expect(await resolveVinUpdates({ order: order(), vendorDoc: null })).toEqual({})
    expect(await resolveVinUpdates({ order: { site: 'Rankin', categories: [] }, vendorDoc: { name: 'Acme' } })).toEqual({})
  })
})
