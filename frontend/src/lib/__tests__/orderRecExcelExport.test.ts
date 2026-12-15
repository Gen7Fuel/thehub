import { describe, expect, it, vi } from 'vitest'
import { createOrderRecExportWorkbook } from '../orderRecExcelExport'

const item = {
  gtin: '00049000028911',
  vin: '',
  itemName: 'Example item',
  unitInCase: 12,
  casesToOrder: 3,
  itemsToOrder: 12, // Stored before the case quantity changed.
}

function order(items: Array<typeof item & { strainName?: string }> = [item]) {
  return {
    _id: 'example-order',
    site: 'Example Store',
    vendor: 'example-vendor',
    categories: [{ number: '10', name: 'Examples', items }],
  }
}

const vendor = {
  _id: 'example-vendor',
  location: 'Example Store',
  station_supplies: [{ upc: '0490-0002 8911', vin: '00045' }],
}

describe('standard Order Rec Excel export', () => {
  it('fills VIN from the selected vendor and converts current cases to each', async () => {
    const getVendor = vi.fn().mockResolvedValue(vendor)
    const workbook = await createOrderRecExportWorkbook(order([
      { ...item, strainName: 'Example strain' },
      { ...item, itemName: 'Unordered row', casesToOrder: 0 },
    ]), getVendor)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    const headers = (sheet.getRow(1).values as string[]).slice(1)
    expect(headers).toEqual([
      'VIN', 'Item Name', 'Strain', 'Size', 'On Hand Qty', 'Forecast', 'Min Stock',
      'Units per Case', 'Quantity (Each)', 'Notes',
    ])
    expect(sheet.getCell('A2').value).toBe('10 | Examples')
    expect(sheet.getCell('A3').value).toBe('00045')
    expect(sheet.getCell('A3').numFmt).toBe('@')
    expect(sheet.getCell('C3').value).toBe('Example strain')
    expect(sheet.getCell('I3').value).toBe(36)
    expect(sheet.getCell('B4').value).toBeNull()
    expect(getVendor).toHaveBeenCalledExactlyOnceWith('example-vendor')
  })

  it('preserves a saved VIN and retains rows with an unknown pack size', async () => {
    const getVendor = vi.fn()
    const workbook = await createOrderRecExportWorkbook(order([
      { ...item, vin: '00999', unitInCase: 0 },
    ]), getVendor)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    expect(sheet.getCell('A3').value).toBe('00999')
    expect(sheet.getCell('H3').value).toBeNull()
    expect(sheet.getCell('I3').value).toBe('Pack size missing or invalid (3 cases ordered)')
    expect(getVendor).not.toHaveBeenCalled()
  })

  it('leaves the VIN blank when the selected vendor has conflicting matches', async () => {
    const getVendor = vi.fn().mockResolvedValue({
      ...vendor,
      station_supplies: [...vendor.station_supplies, { upc: item.gtin, vin: '00999' }],
    })
    const workbook = await createOrderRecExportWorkbook(order(), getVendor)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    expect(sheet.getCell('A3').value).toBe('')
    expect(sheet.getCell('H3').value).toBe(36)
    expect(sheet.getCell('I3').value).toBe('Conflicting vendor VINs')
  })

  it.each([
    ['another site', vi.fn().mockResolvedValue({ ...vendor, location: 'Wrong Store', site: 'Example Store' })],
    ['another vendor', vi.fn().mockResolvedValue({ ...vendor, _id: 'wrong-vendor' })],
    ['a failed lookup', vi.fn().mockRejectedValue(new Error('Offline'))],
  ])('keeps the row and flags missing VINs after %s', async (_scenario, getVendor) => {
    const workbook = await createOrderRecExportWorkbook(order(), getVendor)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    expect(sheet.getCell('A3').value).toBe('')
    expect(sheet.getCell('H3').value).toBe(36)
    expect(sheet.getCell('I3').value).toBe('VIN missing')
  })

  it('exports a previously scanned order that has no assigned vendor', async () => {
    const getVendor = vi.fn()
    const workbook = await createOrderRecExportWorkbook({ ...order(), vendor: '' }, getVendor)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    expect(sheet.getCell('A3').value).toBe('')
    expect(sheet.getCell('I3').value).toBe('VIN missing')
    expect(getVendor).not.toHaveBeenCalled()
  })

  it('fills a scanned item from SQL after its selected vendor has no supply match', async () => {
    const getVendor = vi.fn().mockResolvedValue({ ...vendor, station_supplies: [] })
    const getReportingVins = vi.fn().mockResolvedValue({
      vendorId: vendor._id, vins: { [item.gtin]: '00067' },
    })
    const workbook = await createOrderRecExportWorkbook(order(), getVendor, getReportingVins)
    expect(workbook.getWorksheet('Order Reconciliation')!.getCell('A3').value).toBe('00067')
    expect(getReportingVins).toHaveBeenCalledExactlyOnceWith('example-order')
  })

  it('ignores a SQL result for a vendor changed since the order was loaded', async () => {
    const getVendor = vi.fn().mockRejectedValue(new Error('Offline'))
    const getReportingVins = vi.fn().mockResolvedValue({
      vendorId: 'another-vendor', vins: { [item.gtin]: '00067' },
    })
    const workbook = await createOrderRecExportWorkbook(order(), getVendor, getReportingVins)
    const sheet = workbook.getWorksheet('Order Reconciliation')!
    expect(sheet.getCell('A3').value).toBe('')
    expect(sheet.getCell('I3').value).toBe('VIN missing')
  })
})
