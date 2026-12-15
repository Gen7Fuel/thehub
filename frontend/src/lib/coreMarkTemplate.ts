// The Core-Mark order template: a tab-separated file saved with an .xls extension so Excel opens it directly.

// sku is Core-Mark's own item number for the barcode.
export interface PriceBookEntry { sku?: string; uom: string; caseMoq: number; eachMoq: number }
export type PriceBook = Record<string, PriceBookEntry>

export interface TemplateItem {
  gtin?: string
  vin?: string
  casesToOrder?: number
  unitInCase?: number
}

export interface TemplateCandidate<T extends TemplateItem = TemplateItem> { item: T; upc: string }

// Left-pad a cleaned GTIN to a 14-character UPC. Null when the value is missing or non-numeric.
export function toUpc14(raw?: string): string | null {
  const cleaned = (raw ?? '').replace(/\s+/g, '')
  if (!/^\d+$/.test(cleaned)) return null
  return cleaned.length < 14 ? cleaned.padStart(14, '0') : cleaned
}

// Excel reads this file as ANSI text (no BOM), so a UTF-8 non-breaking space renders as a stray "A".
export const cleanText = (raw?: string): string => (raw ?? '').replace(/[ ​-‍﻿]/g, '').trim()

// Items to order (casesToOrder > 0) that have a usable GTIN, in category order.
export function templateCandidates<T extends TemplateItem>(categories: Array<{ items: T[] }>): TemplateCandidate<T>[] {
  return categories.flatMap(category => category.items
    .filter(item => Number(item.casesToOrder) > 0)
    .flatMap(item => {
      const upc = toUpc14(item.gtin)
      return upc === null ? [] : [{ item, upc }]
    }))
}

/**
 * One row per candidate. Quantity is in each (cases x units per case) with UOM EA, raised to the price book's
 * each minimum. SKU is the saved VIN, else Core-Mark's SKU from the price book, else the vendor's VIN for that barcode.
 * A row with no usable pack size cannot be converted, so it keeps the older case-based quantity and UOM rather
 * than labelling a case count as EA.
 */
export function buildCoreMarkTemplate(
  candidates: TemplateCandidate[],
  priceBook: PriceBook,
  vins: ReadonlyMap<string, string | null> = new Map(),
): string {
  const rows = candidates.map(({ item, upc }) => {
    const match = priceBook[upc]
    const sku = cleanText(item.vin) || cleanText(match?.sku) || cleanText(vins.get(upc) ?? '')
    const cases = Number(item.casesToOrder) || 0
    const unitsPerCase = Number(item.unitInCase)
    const each = cases * unitsPerCase

    if (Number.isSafeInteger(unitsPerCase) && unitsPerCase > 0 && Number.isSafeInteger(each)) {
      // With no price book match there is no minimum to enforce.
      const quantity = match ? Math.max(each, Number(match.eachMoq) || 0) : each
      return [sku, upc, 'EA', quantity, 0].join('\t')
    }

    // No pack size: the quantity stays in cases, as before.
    if (!match) return [sku, upc, '', cases, 0].join('\t')
    const uom = match.uom
    const moq = match.uom === 'EA' ? match.eachMoq : match.caseMoq
    return [sku, upc, uom, Math.max(cases, moq), 0].join('\t')
  })

  return [['SKU', 'UPC', 'UOM', 'Quantity', 'Shelf Tags'].join('\t'), ...rows].join('\r\n')
}
