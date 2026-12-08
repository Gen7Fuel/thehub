import { expect, it } from 'vitest'
import type { FuelPriceVerificationPayload } from '@/api/fuel-pricing/fuel-pricing.types'
import { hydrateFuelPriceGradeColors } from '../fuelPriceVerification'

it('adds the catalog color to a legacy socket grade without changing the submitted prices', () => {
  const event: FuelPriceVerificationPayload = {
    stationName: 'Test Lab', locationId: 'test-site', hasStructuralChanges: true,
    changedGrades: [{ gradeId: 'MID', label: 'Mid Grade', oldPrice: 1.635, newPrice: 1.632 }],
    unchangedGrades: [{ gradeId: 'REG', label: 'Regular', oldPrice: 1.589, newPrice: 1.589 }],
  }
  const pending: FuelPriceVerificationPayload = {
    ...event,
    changedGrades: [{
      gradeId: 'GENERATED-MID', legacyCode: 'MID', label: 'Mid Grade',
      color: '#60a5fa', oldPrice: 1.6, newPrice: 1.7,
    }],
    unchangedGrades: [],
  }

  expect(hydrateFuelPriceGradeColors(event, pending).changedGrades[0]).toEqual({
    ...event.changedGrades[0], color: '#60a5fa',
  })
  expect(hydrateFuelPriceGradeColors(event, pending).unchangedGrades).toEqual(event.unchangedGrades)
  expect(hydrateFuelPriceGradeColors(event, { ...pending, locationId: 'other-site' })).toBe(event)
})
