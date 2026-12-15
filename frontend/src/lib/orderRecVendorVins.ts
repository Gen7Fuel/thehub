// Vendor item numbers (VINs) for order rec items that were saved without one. Used by the Core-Mark template.

export interface VinItem {
  gtin?: string
  vin?: string
}

export interface VinOrder {
  _id?: string
  site?: string
  vendor?: string
}

export interface VinVendor {
  _id: string
  location?: string
  site?: string
  station_supplies?: Array<{ upc?: string; vin?: string }>
}

export interface ReportingVendorVins {
  vendorId: string
  vins: Record<string, string>
}

export function barcodeKey(value?: string): string | undefined {
  const digits = value?.replace(/[\s-]/g, '')
  if (digits && /^\d{6,14}$/.test(digits) && /[1-9]/.test(digits)) {
    return digits.padStart(14, '0')
  }
}

/**
 * Looks up a VIN for each item that has none, keyed by 14-digit barcode. The selected vendor's station
 * supplies are tried first, then the reporting database. A key mapped to null had conflicting VINs.
 * Lookup failures are not errors: the affected items just get no VIN.
 */
export async function loadVendorVins(
  order: VinOrder,
  items: VinItem[],
  getVendor: (id: string) => Promise<VinVendor>,
  getReportingVins?: (id: string) => Promise<ReportingVendorVins>,
) {
  const vins = new Map<string, string | null>()
  const missingKeys = items.flatMap(item => {
    const key = barcodeKey(item.gtin)
    return key && !item.vin?.trim() ? [key] : []
  })
  if (!order.site || !order.vendor || !missingKeys.length) return vins

  const vendor = await getVendor(order.vendor).catch(() => null)
  if (vendor?._id === order.vendor && (vendor.location || vendor.site) === order.site) {
    for (const supply of vendor.station_supplies ?? []) {
      const key = barcodeKey(supply.upc)
      const vin = supply.vin?.trim()
      if (!key || !vin) continue
      const existing = vins.get(key)
      vins.set(key, existing === undefined || existing === vin ? vin : null)
    }
  }

  const unmatched = missingKeys.filter(key => !vins.has(key))
  if (unmatched.length && order._id && getReportingVins) {
    const reporting = await getReportingVins(order._id).catch(() => null)
    if (reporting?.vendorId === order.vendor) {
      for (const key of unmatched) {
        const vin = reporting.vins?.[key]
        if (typeof vin === 'string' && vin.trim()) vins.set(key, vin.trim())
      }
    }
  }
  return vins
}
