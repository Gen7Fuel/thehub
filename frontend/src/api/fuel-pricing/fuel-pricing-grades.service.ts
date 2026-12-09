import type { ActionType } from '@/api/core/types'
import { actionOptions } from '@/api/resources/action-options'
import { fuelPricingGradesApi } from './fuel-pricing-grades.api'
import type { PricingGradeInput } from './fuel-pricing.types'

const manageOptions = (action: ActionType, message: string) =>
  actionOptions('fuelPricing.manageFuelGrade', 'fuel-pricing.manage-grades', action, 'fuel-pricing-grade', message)

export const fuelPricingGradesService = {
  listForPricing: () => fuelPricingGradesApi.list(
    actionOptions('fuelPricing.setFuelPrice', 'fuel-pricing', 'read', 'fuel-pricing-grade', 'List fuel pricing grades'),
  ),
  list: () => fuelPricingGradesApi.list(manageOptions('read', 'List fuel pricing grades')),
  create: (input: PricingGradeInput) =>
    fuelPricingGradesApi.create(input, manageOptions('create', 'Create a fuel pricing grade')),
  update: (gradeId: string, input: PricingGradeInput) =>
    fuelPricingGradesApi.update(gradeId, input, manageOptions('update', 'Update a fuel pricing grade')),
  reorder: (gradeIds: string[]) =>
    fuelPricingGradesApi.reorder(gradeIds, manageOptions('update', 'Reorder fuel pricing grades')),
  stores: () => fuelPricingGradesApi.stores(manageOptions('read', 'List stores in fuel pricing grade scope')),
  setAssignment: (locationId: string, gradeId: string, linked: boolean) =>
    fuelPricingGradesApi.setAssignment(locationId, gradeId, linked, manageOptions('update', 'Update a store fuel pricing grade assignment')),
}
