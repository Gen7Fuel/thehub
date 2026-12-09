import type { FuelTickerGrade } from '@/api/fuel-pricing/fuel-pricing.types'

export function compareFuelTickerGrades(a: FuelTickerGrade, b: FuelTickerGrade) {
  return (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
    || a.grade.localeCompare(b.grade)
    || (a.gradeId ?? '').localeCompare(b.gradeId ?? '')
}
