export type HubLogType = 'access' | 'change'
export type HubLogSort = 'asc' | 'desc'
export type HubLogFilterField = 'sites' | 'usernames' | 'actions' | 'sources' | 'resourceTypes' | 'statusCodes'
export const HUB_LOG_FILTER_SELECTION_LIMIT = 20

export interface HubLogDateRange {
  from?: string
  to?: string
}

export interface HubLogFilters extends Partial<Record<HubLogFilterField, string[]>> {
  message?: string
  success?: boolean
}

export interface HubLogQuery extends HubLogFilters, HubLogDateRange {
  sort: HubLogSort
  requestId?: string
  resourceId?: string
  resourceType?: string
  cursor?: string
  limit: number
}

export type HubLogRelatedFilter = Pick<HubLogQuery, 'requestId' | 'resourceId' | 'resourceType'>

export interface HubLogHistorySearch extends HubLogDateRange {
  tab?: 'history'
  logType?: HubLogType
  sort?: HubLogSort
}

export interface HubLogRange {
  liveFrom: string | null
  liveTo: string | null
  historicalThrough: string
}

export interface HubLogHistoryQuery extends HubLogQuery {
  from: string
  to: string
}

export interface HubLogFilterOptionsQuery extends HubLogDateRange {
  field: HubLogFilterField
  after?: string
}

export interface HubLogFilterOptionsPage {
  values: string[]
  nextCursor: string | null
}

export interface HubLogEntry {
  _id: string
  createdAt: string
  eventId?: string
  userId?: string
  username?: string
  role?: string
  locationName?: string
  site?: string
  action: string
  resourceType: string
  resourceId?: string | number
  resourceIds?: (string | number)[]
  resourceStore?: string
  success: boolean
  statusCode?: number
  message?: string
  source?: string
  method?: string
  path?: string
  ip?: string
  userAgent?: string
  requestId?: string
  correlationId?: string
  changes?: unknown
  changeSummary?: unknown
  changesTruncated?: boolean
  bulk?: unknown
}

export interface HubLogPage {
  logs: HubLogEntry[]
  nextCursor: string | null
}

export interface HubLogHistoryPage extends HubLogPage {
  availableDays: string[]
  liveRanges: Record<HubLogType, HubLogRange>
}
