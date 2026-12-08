import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { ActionType } from '@/api/core/types'
import { actionOptions } from '@/api/resources/action-options'

export interface PricingGradeInput {
  name: string
  shortName: string
  color: string
  active: boolean
  dashboardVisibility: boolean
}

export interface PricingGrade extends PricingGradeInput {
  gradeId: string
  marketGradeCode: string | null
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface PricingGradeStore {
  _id: string
  stationName: string
  site?: string
  availableGradeIds?: string[]
}

const url = '/fuel-pricing-grades'
const config = (action: ActionType, message: string) => requestConfig(
  actionOptions('fuelPricing.manageFuelGrade', 'fuel-pricing.manage-grades', action, 'fuel-pricing-grade', message),
)

export const fuelPricingGradesApi = {
  async listForPricing(): Promise<PricingGrade[]> {
    const options = actionOptions('fuelPricing.setFuelPrice', 'fuel-pricing', 'read', 'fuel-pricing-grade', 'List fuel pricing grades')
    return (await apiClient.get(url, requestConfig(options))).data
  },
  async list(): Promise<PricingGrade[]> {
    return (await apiClient.get(url, config('read', 'List fuel pricing grades'))).data
  },
  async create(input: PricingGradeInput): Promise<PricingGrade> {
    return (await apiClient.post(url, input, config('create', 'Create a fuel pricing grade'))).data
  },
  async update(gradeId: string, input: PricingGradeInput): Promise<PricingGrade> {
    return (await apiClient.patch(`${url}/${encodeURIComponent(gradeId)}`, input, config('update', 'Update a fuel pricing grade'))).data
  },
  async reorder(gradeIds: string[]): Promise<PricingGrade[]> {
    return (await apiClient.put(`${url}/order`, { gradeIds }, config('update', 'Reorder fuel pricing grades'))).data
  },
  async stores(): Promise<PricingGradeStore[]> {
    return (await apiClient.get(`${url}/stores`, config('read', 'List stores in fuel pricing grade scope'))).data
  },
  async setAssignment(locationId: string, gradeId: string, linked: boolean): Promise<PricingGradeStore> {
    const path = `${url}/stores/${encodeURIComponent(locationId)}/grades/${encodeURIComponent(gradeId)}`
    return (await apiClient.put(path, { linked }, config('update', 'Update a store fuel pricing grade assignment'))).data
  },
}
