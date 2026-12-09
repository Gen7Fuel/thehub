import type { FuelPriceVerificationGrade, FuelPriceVerificationPayload } from '@/api/fuel-pricing/fuel-pricing.types'

export function hydrateFuelPriceGradeColors(
  event: FuelPriceVerificationPayload,
  pending: FuelPriceVerificationPayload,
): FuelPriceVerificationPayload {
  if (event.locationId !== pending.locationId) return event

  const catalog = new Map<string, FuelPriceVerificationGrade>()
  for (const grade of [...pending.changedGrades, ...pending.unchangedGrades]) {
    if (!grade.color) continue
    catalog.set(grade.gradeId, grade)
    if (grade.legacyCode) catalog.set(grade.legacyCode, grade)
  }

  const hydrate = (grade: FuelPriceVerificationGrade) => {
    const match = catalog.get(grade.gradeId)
    return !grade.color && match ? { ...grade, label: match.label, color: match.color } : grade
  }

  return {
    ...event,
    changedGrades: event.changedGrades.map(hydrate),
    unchangedGrades: event.unchangedGrades.map(hydrate),
  }
}
