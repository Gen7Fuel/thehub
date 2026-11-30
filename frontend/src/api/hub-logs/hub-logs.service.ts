import { actionOptions } from '@/api/resources/action-options'
import { hubLogsApi } from './hub-logs.api'
import type { HubLogFilterOptionsQuery, HubLogQuery, HubLogType } from './hub-logs.types'

export const hubLogsService = {
  list(type: HubLogType, query: HubLogQuery, signal?: AbortSignal) {
    const message = type === 'access' ? 'Access logs viewed in Hub Logs' : 'Change logs viewed in Hub Logs'
    return hubLogsApi.list(type, query, {
      ...actionOptions('settings.hubLogs', 'settings.hubLogs', 'read', `${type}-log`, message),
      signal,
    })
  },

  listFilterOptions(type: HubLogType, query: HubLogFilterOptionsQuery, signal?: AbortSignal) {
    const label = type === 'access' ? 'Access Logs' : 'Change Logs'
    return hubLogsApi.listFilterOptions(type, query, {
      ...actionOptions('settings.hubLogs', 'settings.hubLogs', 'read', `${type}-log`, `Filter options viewed for ${label}`),
      signal,
    })
  },
}
