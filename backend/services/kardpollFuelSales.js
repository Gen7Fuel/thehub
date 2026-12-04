const { KardpollReport } = require('../models/CashRec')
const FuelGrade = require('../models/fuel/FuelGrade')

function resolveKardpollGrades(rows, gradeByAlias, regularGrade) {
  const volumes = new Map()
  let hasSales = false
  const addVolume = (grade, liters) => {
    volumes.set(grade, (volumes.get(grade) ?? 0) + liters)
  }

  for (const row of rows) {
    const liters = Number.isFinite(row?.litersSold) ? row.litersSold : 0
    if (liters !== 0 || (Number.isFinite(row?.salesDollar) && row.salesDollar !== 0)) {
      hasSales = true
    }
    if (liters === 0) continue

    const alias = row.grade?.trim().toLowerCase()
    if (alias === 'plus') {
      addVolume(regularGrade, liters / 2)
      addVolume('Premium', liters / 2)
      continue
    }
    const grade = gradeByAlias.get(alias)
    if (grade) addVolume(grade === 'Regular' ? regularGrade : grade, liters)
  }
  return { volumes, hasSales }
}

async function createKardpollSalesResolver(station, regularGrade) {
  const site = station?.site || station?.stationName
  const csoCode = station?.csoCode
  const stationFilters = []
  if (csoCode) stationFilters.push({ csoCode })
  if (site) {
    stationFilters.push(csoCode
      ? { site, csoCode: { $in: [null, ''] } }
      : { site })
  }

  const grades = stationFilters.length
    ? await FuelGrade.find({}, 'key kardpollGrades').lean()
    : []
  const gradeByAlias = new Map(grades.flatMap(({ key, kardpollGrades }) =>
    (kardpollGrades ?? []).map(alias => [alias.trim().toLowerCase(), key]),
  ))
  const results = new Map()

  return async function getSalesByDate(dates) {
    const missingDates = [...new Set(dates)].filter(date => !results.has(date))
    if (missingDates.length && stationFilters.length) {
      const reports = await KardpollReport.find({
        date: { $in: missingDates },
        $or: stationFilters,
      }).select('date csoCode gradeClassification').sort({ updatedAt: -1, _id: -1 }).lean()

      // Prefer a coded report over a legacy site match. Use one report per date.
      for (const report of reports) {
        const sales = resolveKardpollGrades(report.gradeClassification ?? [], gradeByAlias, regularGrade)
        if (!sales.hasSales) continue
        const priority = csoCode && report.csoCode === csoCode ? 2 : 1
        if ((results.get(report.date)?.priority ?? 0) < priority) {
          results.set(report.date, { ...sales, priority })
        }
      }
    }
    for (const date of missingDates) {
      if (!results.has(date)) results.set(date, { volumes: new Map(), hasSales: false })
    }
    return results
  }
}

module.exports = { createKardpollSalesResolver, resolveKardpollGrades }
