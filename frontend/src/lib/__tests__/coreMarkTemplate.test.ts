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

  it('orders in each: cases x units per case, with UOM EA even when the price book says case', () => {
    expect(build(base)).toEqual([['00045', UPC, 'EA', '36', '0']])
  })

  it('raises the quantity to the each minimum, never the case minimum', () => {
    expect(build({ ...base, unitInCase: 2, casesToOrder: 1 })).toEqual([['00045', UPC, 'EA', '6', '0']])
    expect(build({ ...base, unitInCase: 1, casesToOrder: 4 }, { [UPC]: { uom: 'CS', caseMoq: 50, eachMoq: 1 } }))
      .toEqual([['00045', UPC, 'EA', '4', '0']])
  })

  it('still orders in each when the price book has no match, with no minimum', () => {
    expect(build(base, {})).toEqual([['00045', UPC, 'EA', '36', '0']])
  })

  it('treats a missing each minimum as none', () => {
    expect(build(base, { [UPC]: { uom: 'EA' } as never })).toEqual([['00045', UPC, 'EA', '36', '0']])
  })

  it.each([0, undefined, -3, 1.5])('keeps the case quantity and price-book UOM when the pack size is %s', unitInCase => {
    expect(build({ ...base, unitInCase })).toEqual([['00045', UPC, 'CS', '3', '0']])
    expect(build({ ...base, unitInCase, casesToOrder: 1 })).toEqual([['00045', UPC, 'CS', '2', '0']]) // case minimum applies
    expect(build({ ...base, unitInCase }, {})).toEqual([['00045', UPC, '', '3', '0']])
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
    expect(build({ ...base, vin: '' })[0]).toEqual(['', UPC, 'EA', '36', '0'])
    expect(build({ ...base, vin: '' }, book, new Map([[UPC, null]]))[0]).toEqual(['', UPC, 'EA', '36', '0'])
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
