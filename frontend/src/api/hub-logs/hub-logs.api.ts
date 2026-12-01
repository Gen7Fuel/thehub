import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { RequestOptions } from '@/api/core/types'
import type { HubLogFilterOptionsPage, HubLogFilterOptionsQuery, HubLogHistoryPage, HubLogHistoryQuery, HubLogPage, HubLogQuery, HubLogRange, HubLogType } from './hub-logs.types'

export const hubLogsApi = {
  async list(type: HubLogType, params: HubLogQuery, options: RequestOptions): Promise<HubLogPage> {
    const response = await apiClient.get<HubLogPage>(`/hub-logs/${type}`, {
      ...requestConfig(options),
      params,
      paramsSerializer: { indexes: null },
    })
    return response.data
  },

  async listFilterOptions(type: HubLogType, params: HubLogFilterOptionsQuery, options: RequestOptions, history = false): Promise<HubLogFilterOptionsPage> {
    const base = history ? `/hub-logs/${type}/history` : `/hub-logs/${type}`
    const response = await apiClient.get<HubLogFilterOptionsPage>(`${base}/filter-options`, {
      ...requestConfig(options),
      params,
    })
    return response.data
  },

  async range(type: HubLogType, options: RequestOptions): Promise<HubLogRange> {
    const response = await apiClient.get<HubLogRange>(`/hub-logs/${type}/range`, requestConfig(options))
    return response.data
  },

  async history(type: HubLogType, params: HubLogHistoryQuery, options: RequestOptions): Promise<HubLogHistoryPage> {
    const response = await apiClient.get<HubLogHistoryPage>(`/hub-logs/${type}/history`, {
      ...requestConfig(options),
      params,
      paramsSerializer: { indexes: null },
    })
    return response.data
  },
}
