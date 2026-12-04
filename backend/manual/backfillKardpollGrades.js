const { isDeepStrictEqual } = require('node:util')
const { BlobServiceClient } = require('@azure/storage-blob')
const { DateTime } = require('luxon')
const mongoose = require('mongoose')
const XLSX = require('xlsx')
const { KardpollReport } = require('../models/CashRec')
const Location = require('../models/Location')

const START_DATE = '2026-11-02'
const END_DATE = '2026-12-03'
const BLOB_ROOT = 'cardlock_cso_fuel/gvm/'
const HEADERS = ['Station_SK', 'Date_SK', 'Product', 'Volume', 'Total Sales']

async function readGradesForDay(container, dateKey) {
  const prefix = `${BLOB_ROOT}${dateKey}/`
  const workbookName = new RegExp(`^${dateKey}(?:_[^/]+)?\\.xlsx$`, 'i')
  const gradesByCode = new Map()
  let files = 0

  for await (const blob of container.listBlobsFlat({ prefix })) {
    if (!workbookName.test(blob.name.slice(prefix.length))) continue
    files += 1

    const data = await container.getBlobClient(blob.name).downloadToBuffer()
    const sheet = XLSX.read(data, { type: 'buffer' }).Sheets['By Product']
    if (!sheet) throw new Error(`${blob.name} is missing the By Product sheet`)

    const [header = [], ...rows] = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false })
    const columns = HEADERS.map((name) => header.indexOf(name))
    if (columns.includes(-1)) throw new Error(`${blob.name} is missing a required By Product column`)

    for (const row of rows) {
      const [station, date, product, volume, sales] = columns.map((index) => row[index])
      const code = String(station ?? '').trim()
      const grade = String(product ?? '').trim()

      if (!code || String(date).trim() !== dateKey || !grade ||
          !Number.isFinite(volume) || !Number.isFinite(sales)) {
        throw new Error(`${blob.name} contains an invalid By Product row: ${JSON.stringify(row)}`)
      }

      if (!gradesByCode.has(code)) gradesByCode.set(code, new Map())
      const grades = gradesByCode.get(code)
      const totals = grades.get(grade) ?? { grade, litersSold: 0, salesDollar: 0 }
      totals.litersSold += volume
      totals.salesDollar += sales
      grades.set(grade, totals)
    }
  }

  return { files, gradesByCode }
}

async function run(apply) {
  require('dotenv').config({ quiet: true })
  const { MONGO_URI, AZURE_STORAGE_CONNECTION_STRING } = process.env
  if (!MONGO_URI || !AZURE_STORAGE_CONNECTION_STRING) {
    throw new Error('MONGO_URI and AZURE_STORAGE_CONNECTION_STRING are required')
  }

  const container = BlobServiceClient.fromConnectionString(AZURE_STORAGE_CONNECTION_STRING)
    .getContainerClient('gen7fuel')
  await mongoose.connect(MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15000 })

  const locations = await Location.find().select('site csoCode').lean()
  const codeBySite = new Map()
  for (const { site, csoCode } of locations) {
    if (!site || !csoCode?.trim()) continue
    const code = csoCode.trim()
    if (codeBySite.has(site) && codeBySite.get(site) !== code) {
      throw new Error(`Multiple CSO codes are configured for site ${site}`)
    }
    codeBySite.set(site, code)
  }

  const summary = { workbooks: 0, missingDates: 0, scanned: 0, changes: 0, unmatchedSites: 0, withoutGrades: 0 }
  const updates = []
  const end = DateTime.fromISO(END_DATE, { zone: 'utc' })
  for (let day = DateTime.fromISO(START_DATE, { zone: 'utc' }); day <= end; day = day.plus({ days: 1 })) {
    const date = day.toISODate()
    const dateKey = day.toFormat('yyyyMMdd')
    const { files, gradesByCode } = await readGradesForDay(container, dateKey)
    summary.workbooks += files
    if (!files) {
      console.warn(`${date}: no workbooks found`)
      summary.missingDates += 1
    }

    const reports = await KardpollReport.find({ date }).select('site csoCode gradeClassification').lean()
    for (const report of reports) {
      summary.scanned += 1
      const csoCode = codeBySite.get(report.site)
      if (!csoCode) {
        console.warn(`${date} ${report.site}: no Location CSO code`)
        summary.unmatchedSites += 1
        continue
      }

      const changes = {}
      if (report.csoCode !== csoCode) changes.csoCode = csoCode
      const grades = gradesByCode.get(csoCode)
      if (grades) {
        const gradeClassification = [...grades.values()].sort((a, b) => a.grade.localeCompare(b.grade))
        if (!isDeepStrictEqual(report.gradeClassification, gradeClassification)) {
          changes.gradeClassification = gradeClassification
        }
      } else {
        console.warn(`${date} ${report.site} (${csoCode}): no grade rows`)
        summary.withoutGrades += 1
      }

      if (!Object.keys(changes).length) continue
      console.log(`${date} ${report.site} (${csoCode}): ${JSON.stringify(changes)}`)
      updates.push({ updateOne: { filter: { _id: report._id }, update: { $set: changes } } })
    }
  }

  summary.changes = updates.length
  if (apply && updates.length) {
    const result = await KardpollReport.bulkWrite(updates)
    summary.modified = result.modifiedCount
  }
  console.log(apply ? 'Backfill complete' : 'Dry run complete', summary)
}

if (require.main === module) {
  const args = process.argv.slice(2)
  if (args.some((arg) => arg !== '--apply')) {
    console.error('Usage: node manual/backfillKardpollGrades.js [--apply]')
    process.exitCode = 1
  } else {
    run(args.includes('--apply'))
      .finally(() => mongoose.disconnect())
      .catch((error) => {
        console.error(error.message)
        process.exitCode = 1
      })
  }
}

module.exports = { readGradesForDay }
