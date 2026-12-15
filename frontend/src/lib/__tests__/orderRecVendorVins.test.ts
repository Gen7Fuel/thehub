import { describe, expect, it, vi } from 'vitest'
import { loadVendorVins } from '../orderRecVendorVins'

const KEY = '00049000028911'
const item = { gtin: KEY, vin: '' }
const order = { _id: 'example-order', site: 'Example Store', vendor: 'example-vendor' }
const vendor = {
  _id: 'example-vendor',
  location: 'Example Store',
  station_supplies: [{ upc: '0490-0002 8911', vin: '00045' }],
}

describe('vendor item number lookup', () => {
  it("fills a missing VIN from the selected vendor's supplies, keyed by 14-digit barcode", async () => {
    const getVendor = vi.fn().mockResolvedValue(vendor)
    const vins = await loadVendorVins(order, [item], getVendor)
    expect(vins.get(KEY)).toBe('00045')
    expect(getVendor).toHaveBeenCalledExactlyOnceWith('example-vendor')
  })

  it('does not look anything up when every item already has a VIN', async () => {
    const getVendor = vi.fn()
    const getReportingVins = vi.fn()
    const vins = await loadVendorVins(order, [{ ...item, vin: '00999' }], getVendor, getReportingVins)
    expect(vins.size).toBe(0)
    expect(getVendor).not.toHaveBeenCalled()
    expect(getReportingVins).not.toHaveBeenCalled()
  })

  it('marks a barcode with conflicting vendor VINs as null', async () => {
    const getVendor = vi.fn().mockResolvedValue({
      ...vendor,
      station_supplies: [...vendor.station_supplies, { upc: KEY, vin: '00999' }],
    })
    const vins = await loadVendorVins(order, [item], getVendor)
    expect(vins.has(KEY)).toBe(true)
    expect(vins.get(KEY)).toBeNull()
  })

  it.each([
    ['another site', vi.fn().mockResolvedValue({ ...vendor, location: 'Wrong Store', site: 'Example Store' })],
    ['another vendor', vi.fn().mockResolvedValue({ ...vendor, _id: 'wrong-vendor' })],
    ['a failed lookup', vi.fn().mockRejectedValue(new Error('Offline'))],
  ])('finds no VIN after %s', async (_scenario, getVendor) => {
    expect((await loadVendorVins(order, [item], getVendor)).size).toBe(0)
  })

  it('skips the lookup for an order with no assigned vendor', async () => {
    const getVendor = vi.fn()
    expect((await loadVendorVins({ ...order, vendor: '' }, [item], getVendor)).size).toBe(0)
    expect(getVendor).not.toHaveBeenCalled()
  })

  it('falls back to the reporting database when the vendor has no supply match', async () => {
    const getVendor = vi.fn().mockResolvedValue({ ...vendor, station_supplies: [] })
    const getReportingVins = vi.fn().mockResolvedValue({ vendorId: vendor._id, vins: { [KEY]: '00067' } })
    const vins = await loadVendorVins(order, [item], getVendor, getReportingVins)
    expect(vins.get(KEY)).toBe('00067')
    expect(getReportingVins).toHaveBeenCalledExactlyOnceWith('example-order')
  })

  it('ignores a reporting result for a vendor changed since the order was loaded', async () => {
    const getVendor = vi.fn().mockRejectedValue(new Error('Offline'))
    const getReportingVins = vi.fn().mockResolvedValue({ vendorId: 'another-vendor', vins: { [KEY]: '00067' } })
    expect((await loadVendorVins(order, [item], getVendor, getReportingVins)).size).toBe(0)
  })
})
