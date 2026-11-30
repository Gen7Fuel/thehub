import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { RequestOptions } from '@/api/core/types'
import type { HubLogFilterOptionsPage, HubLogFilterOptionsQuery, HubLogPage, HubLogQuery, HubLogType } from './hub-logs.types'

export const hubLogsApi = {
  async list(type: HubLogType, params: HubLogQuery, options: RequestOptions): Promise<HubLogPage> {
    const response = await apiClient.get<HubLogPage>(`/hub-logs/${type}`, {
      ...requestConfig(options),
      params,
      paramsSerializer: { indexes: null },
    })
    return response.data
  },

  async listFilterOptions(type: HubLogType, params: HubLogFilterOptionsQuery, options: RequestOptions): Promise<HubLogFilterOptionsPage> {
    const response = await apiClient.get<HubLogFilterOptionsPage>(`/hub-logs/${type}/filter-options`, {
      ...requestConfig(options),
      params,
    })
    return response.data
  },
}
