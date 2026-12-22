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
 * One row per candidate. The quantity stays in cases and the UOM comes from the price book, raised to the price
 * book's minimum (the each minimum when the UOM is EA, otherwise the case minimum). A case that holds only 1 unit
 * is not really a case, so it is always exported as EA with the each minimum. No price book match leaves the UOM
 * blank and enforces no minimum.
 * SKU is the saved VIN, else Core-Mark's SKU from the price book, else the vendor's VIN for that barcode.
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

    // No match in the price book: include the item, but leave UOM blank and don't enforce a minimum.
    if (!match) return [sku, upc, '', cases, 0].join('\t')

    const isSingleUnitCase = Number(item.unitInCase) === 1
    const uom = isSingleUnitCase ? 'EA' : match.uom
    const moq = isSingleUnitCase || match.uom === 'EA' ? match.eachMoq : match.caseMoq
    return [sku, upc, uom, Math.max(cases, Number(moq) || 0), 0].join('\t')
  })

  return [['SKU', 'UPC', 'UOM', 'Quantity', 'Shelf Tags'].join('\t'), ...rows].join('\r\n')
}
