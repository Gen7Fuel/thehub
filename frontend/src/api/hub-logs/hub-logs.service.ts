import { actionOptions } from '@/api/resources/action-options'
import { isApiError } from '@/api/core/errors'
import { hubLogsApi } from './hub-logs.api'
import type { HubLogFilterOptionsQuery, HubLogHistoryQuery, HubLogQuery, HubLogType } from './hub-logs.types'

const logLabel = (type: HubLogType) => type === 'access' ? 'Access Logs' : 'Change Logs'

function readOptions(type: HubLogType, message: string, signal?: AbortSignal) {
  return { ...actionOptions('settings.hubLogs', 'settings.hubLogs', 'read', `${type}-log`, message), signal }
}

export function hubLogErrorMessage(error: unknown) {
  if (isApiError(error)) {
    if (error.status === 401) return 'Your session has expired. Sign in again to view Hub Logs.'
    if (error.status === 403) return 'You don’t have permission to view Hub Logs.'
    if (error.status && [400, 413, 422, 429, 502, 503].includes(error.status)) return error.message
  }
  return 'Unable to load the logs. Try again in a moment.'
}

export const hubLogsService = {
  list(type: HubLogType, query: HubLogQuery, signal?: AbortSignal) {
    return hubLogsApi.list(type, query, readOptions(type, `${logLabel(type)} viewed in Hub Logs`, signal))
  },

  listFilterOptions(type: HubLogType, query: HubLogFilterOptionsQuery, signal?: AbortSignal, history = false) {
    const label = history ? `archived ${logLabel(type)}` : logLabel(type)
    return hubLogsApi.listFilterOptions(type, query, readOptions(type, `Filter options viewed for ${label}`, signal), history)
  },

  range(type: HubLogType, signal?: AbortSignal) {
    return hubLogsApi.range(type, readOptions(type, `Live date range checked for ${logLabel(type)}`, signal))
  },

  history(type: HubLogType, query: HubLogHistoryQuery, signal?: AbortSignal) {
    return hubLogsApi.history(type, query, readOptions(type, `Archived ${logLabel(type)} viewed for ${query.from} to ${query.to} UTC`, signal))
  },
}
