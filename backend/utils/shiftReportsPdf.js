const React = require('react')
const { pdf, Document, Page, Text, StyleSheet } = require('@react-pdf/renderer')
const CashSummary = require('../models/CashSummaryNew')
const { readShiftFile } = require('../services/shiftSftp')

async function getShiftNumbersForDate(site, dateYmd) {
  const businessDate = String(dateYmd)
  const docs = await CashSummary.find({ site, businessDate }, { shift_number: 1 }).lean()
  return Array.from(new Set(docs.map(d => String(d.shift_number)))).sort((a,b)=>Number(a)-Number(b))
}

async function fetchShiftReportContent(site, shift) {
  const data = await readShiftFile(site, shift)
  const content = String(data?.content || '').replace(/^\uFEFF/, '')
  return content || null
}

const styles = StyleSheet.create({
  page: { padding: 24, fontSize: 9, fontFamily: 'Courier' },
  header: { fontSize: 12, marginBottom: 8 },
  sub: { fontSize: 9, color: '#6b7280', marginBottom: 8 },
  pre: { fontSize: 9, lineHeight: 1.2 },
})

function ReportsDoc({ site, date, reports }) {
  const h = React.createElement
  return h(
    Document,
    null,
    ...reports.map((r, i) =>
      h(
        Page,
        { size: 'A4', style: styles.page, key: `${r.shift}-${i}` },
        h(Text, { style: styles.header }, `Shift Report – ${r.shift}`),
        h(Text, { style: styles.sub }, `${site} — ${date}`),
        h(Text, { style: styles.pre }, r.content || 'No content')
      )
    )
  )
}

async function generateShiftReportsPdf({ site, date }) {
  const shifts = await getShiftNumbersForDate(site, date)
  console.log('ShiftReports: shifts', shifts)
  if (!shifts.length) return null

  const reports = []
  for (const shift of shifts) {
    try {
      const content = await fetchShiftReportContent(site, shift)
      if (content) reports.push({ shift, content })
    } catch (e) {
      console.warn('Shift report fetch error', shift, e.message)
    }
  }
  if (!reports.length) {
    console.log('ShiftReports: no report contents gathered')
    return null
  }

  const instance = pdf(React.createElement(ReportsDoc, { site, date, reports }))
  return await instance.toBuffer()
}

module.exports = { generateShiftReportsPdf }
