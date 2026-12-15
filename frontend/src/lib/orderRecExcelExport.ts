import ExcelJS from 'exceljs'

interface ExportItem {
  gtin?: string
  vin?: string
  itemName: string
  strainName?: string
  size?: string
  onHandQty?: number
  forecast?: number
  minStock?: number
  unitInCase?: number
  casesToOrder?: number
}

interface ExportCategory {
  number: string | number
  name: string
  items: ExportItem[]
}

interface ExportOrder {
  _id?: string
  site?: string
  vendor?: string
  categories: ExportCategory[]
}

export interface ExportVendor {
  _id: string
  location?: string
  site?: string
  station_supplies?: Array<{ upc?: string; vin?: string }>
}

export interface ReportingVendorVins {
  vendorId: string
  vins: Record<string, string>
}

function barcodeKey(value?: string): string | undefined {
  const digits = value?.replace(/[\s-]/g, '')
  if (digits && /^\d{6,14}$/.test(digits) && /[1-9]/.test(digits)) {
    return digits.padStart(14, '0')
  }
}

async function loadVendorVins(
  order: ExportOrder,
  items: ExportItem[],
  getVendor: (id: string) => Promise<ExportVendor>,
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

export async function createOrderRecExportWorkbook(
  order: ExportOrder,
  getVendor: (id: string) => Promise<ExportVendor>,
  getReportingVins?: (id: string) => Promise<ReportingVendorVins>,
) {
  const orderedCategories = order.categories.map(category => ({
    ...category,
    items: category.items.filter(item => Number.isFinite(Number(item.casesToOrder)) && Number(item.casesToOrder) > 0),
  }))
  const orderedItems = orderedCategories.flatMap(category => category.items)
  const vins = await loadVendorVins(order, orderedItems, getVendor, getReportingVins)
  const hasStrain = orderedItems.some(item => item.strainName)

  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Order Reconciliation')
  const headers = [
    'VIN', 'Item Name', ...(hasStrain ? ['Strain'] : []), 'Size',
    'On Hand Qty', 'Forecast', 'Min Stock', 'Units per Case', 'Quantity (Each)', 'Notes',
  ]
  const header = sheet.addRow(headers)
  header.eachCell(cell => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } }
  })
  sheet.columns.forEach(column => { column.width = 18 })
  sheet.getColumn(2).width = 32
  sheet.getColumn(headers.length).width = 48

  for (const category of orderedCategories) {
    const categoryRow = sheet.addRow([`${category.number} | ${category.name}`])
    sheet.mergeCells(categoryRow.number, 1, categoryRow.number, headers.length)
    categoryRow.getCell(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    categoryRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }

    for (const item of category.items) {
      const key = barcodeKey(item.gtin)
      const vin = item.vin?.trim() || (key ? vins.get(key) : null) || ''
      const cases = Number(item.casesToOrder)
      const unitsPerCase = Number(item.unitInCase)
      const hasPackSize = Number.isSafeInteger(unitsPerCase) && unitsPerCase > 0
      const each = cases * unitsPerCase
      const quantity = hasPackSize && Number.isSafeInteger(each) ? each : null
      const notes: string[] = []
      if (!vin) notes.push(key && vins.get(key) === null ? 'Conflicting vendor VINs' : 'VIN missing')
      if (quantity === null) {
        const reason = hasPackSize ? 'Invalid each quantity' : 'Pack size missing or invalid'
        notes.push(`${reason} (${cases} ${cases === 1 ? 'case' : 'cases'} ordered)`)
      }

      const row = sheet.addRow([
        vin, item.itemName, ...(hasStrain ? [item.strainName ?? ''] : []), item.size,
        item.onHandQty, item.forecast, item.minStock, hasPackSize ? unitsPerCase : null, quantity, notes.join('. '),
      ])
      row.height = 22.5
      row.eachCell(cell => { cell.alignment = { vertical: 'middle' } })
      row.getCell(1).numFmt = '@'
      for (let index = headers.indexOf('On Hand Qty') + 1; index < headers.length; index++) {
        row.getCell(index).numFmt = '#,##0'
      }
    }
    sheet.addRow([])
  }

  return workbook
}
