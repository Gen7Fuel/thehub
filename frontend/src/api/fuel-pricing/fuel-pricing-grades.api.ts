import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { RequestOptions } from '@/api/core/types'
import type { PricingGrade, PricingGradeInput, PricingGradeStore } from './fuel-pricing.types'

const url = '/fuel-pricing-grades'
export const fuelPricingGradesApi = {
  async list(options: RequestOptions): Promise<PricingGrade[]> {
    return (await apiClient.get(url, requestConfig(options))).data
  },
  async create(input: PricingGradeInput, options: RequestOptions): Promise<PricingGrade> {
    return (await apiClient.post(url, input, requestConfig(options))).data
  },
  async update(gradeId: string, input: PricingGradeInput, options: RequestOptions): Promise<PricingGrade> {
    return (await apiClient.patch(`${url}/${encodeURIComponent(gradeId)}`, input, requestConfig(options))).data
  },
  async reorder(gradeIds: string[], options: RequestOptions): Promise<PricingGrade[]> {
    return (await apiClient.put(`${url}/order`, { gradeIds }, requestConfig(options))).data
  },
  async stores(options: RequestOptions): Promise<PricingGradeStore[]> {
    return (await apiClient.get(`${url}/stores`, requestConfig(options))).data
  },
  async setAssignment(locationId: string, gradeId: string, linked: boolean, options: RequestOptions): Promise<PricingGradeStore> {
    const path = `${url}/stores/${encodeURIComponent(locationId)}/grades/${encodeURIComponent(gradeId)}`
    return (await apiClient.put(path, { linked }, requestConfig(options))).data
  },
}
