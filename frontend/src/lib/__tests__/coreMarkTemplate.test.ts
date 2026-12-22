import { describe, expect, it } from 'vitest'
import { buildCoreMarkTemplate, cleanText, templateCandidates, toUpc14 } from '../coreMarkTemplate'
import type { PriceBook, TemplateItem } from '../coreMarkTemplate'

const UPC = '00049000028911'
const base: TemplateItem = { gtin: '49000028911', vin: '00045', unitInCase: 12, casesToOrder: 3 }
const book: PriceBook = { [UPC]: { uom: 'CS', caseMoq: 2, eachMoq: 6 } }

const rows = (content: string) => content.split('\r\n').slice(1).map(line => line.split('\t'))
const build = (item: TemplateItem, priceBook: PriceBook = book, vins = new Map<string, string | null>()) =>
  rows(buildCoreMarkTemplate(templateCandidates([{ items: [item] }]), priceBook, vins))

describe('Core-Mark template', () => {
  it('writes the header and one tab-separated row per item', () => {
    const content = buildCoreMarkTemplate(templateCandidates([{ items: [base] }]), book)
    expect(content.split('\r\n')[0]).toBe('SKU\tUPC\tUOM\tQuantity\tShelf Tags')
    expect(content.split('\r\n')).toHaveLength(2)
  })

  it('keeps the quantity in cases with the price book UOM, whatever the pack size', () => {
    expect(build(base)).toEqual([['00045', UPC, 'CS', '3', '0']])
    expect(build({ ...base, unitInCase: 24 })).toEqual([['00045', UPC, 'CS', '3', '0']])
    expect(build({ ...base, unitInCase: undefined })).toEqual([['00045', UPC, 'CS', '3', '0']])
  })

  it('raises the quantity to the case minimum when the UOM is a case', () => {
    expect(build({ ...base, casesToOrder: 1 })).toEqual([['00045', UPC, 'CS', '2', '0']])
  })

  it('uses the each minimum when the price book UOM is EA', () => {
    expect(build(base, { [UPC]: { uom: 'EA', caseMoq: 2, eachMoq: 6 } })).toEqual([['00045', UPC, 'EA', '6', '0']])
  })

  it('exports a case that holds one unit as EA with the each minimum', () => {
    expect(build({ ...base, unitInCase: 1, casesToOrder: 4 })).toEqual([['00045', UPC, 'EA', '6', '0']])
    expect(build({ ...base, unitInCase: 1, casesToOrder: 4 }, { [UPC]: { uom: 'CS', caseMoq: 50, eachMoq: 1 } }))
      .toEqual([['00045', UPC, 'EA', '4', '0']])
  })

  it('leaves the UOM blank and enforces no minimum when the price book has no match', () => {
    expect(build(base, {})).toEqual([['00045', UPC, '', '3', '0']])
    expect(build({ ...base, unitInCase: 1 }, {})).toEqual([['00045', UPC, '', '3', '0']])
  })

  it('treats a missing minimum as none', () => {
    expect(build(base, { [UPC]: { uom: 'EA' } as never })).toEqual([['00045', UPC, 'EA', '3', '0']])
    expect(build(base, { [UPC]: { uom: 'CS' } as never })).toEqual([['00045', UPC, 'CS', '3', '0']])
  })

  it('fills a missing SKU from the vendor VIN and keeps a saved one', () => {
    const vins = new Map<string, string | null>([[UPC, '00077']])
    expect(build({ ...base, vin: '' }, book, vins)[0][0]).toBe('00077')
    expect(build({ ...base, vin: '00045' }, book, vins)[0][0]).toBe('00045')
  })

  it('uses the Core-Mark price-book SKU when no VIN is saved, ahead of the vendor VIN', () => {
    const withSku: PriceBook = { [UPC]: { ...book[UPC], sku: ' 23185 ' } }
    const vins = new Map<string, string | null>([[UPC, '00077']])
    expect(build({ ...base, vin: '' }, withSku, vins)[0][0]).toBe('23185')
    expect(build({ ...base, vin: '' }, withSku)[0][0]).toBe('23185')
    expect(build({ ...base, vin: '00045' }, withSku, vins)[0][0]).toBe('00045')
    expect(build({ ...base, vin: '' }, { [UPC]: { ...book[UPC], sku: '' } }, vins)[0][0]).toBe('00077')
  })
  it('leaves the SKU blank when the VIN is unknown or conflicting, and keeps the row', () => {
    expect(build({ ...base, vin: '' })[0]).toEqual(['', UPC, 'CS', '3', '0'])
    expect(build({ ...base, vin: '' }, book, new Map([[UPC, null]]))[0]).toEqual(['', UPC, 'CS', '3', '0'])
  })

  it('skips items with nothing to order or no usable barcode', () => {
    const items = [{ ...base, casesToOrder: 0 }, { ...base, gtin: 'n/a' }, { ...base, gtin: '' }, base]
    expect(templateCandidates([{ items }])).toHaveLength(1)
  })

  it('pads barcodes to 14 digits and strips invisible characters from the SKU', () => {
    expect(toUpc14(' 4900 0028 911 ')).toBe(UPC)
    expect(toUpc14('abc')).toBeNull()
    expect(cleanText(' 00​045 ')).toBe('00045')
    expect(build({ ...base, vin: ' 00045' })[0][0]).toBe('00045')
  })
})
