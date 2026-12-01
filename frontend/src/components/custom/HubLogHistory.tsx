import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { hubLogErrorMessage, hubLogsService } from '@/api/hub-logs/hub-logs.service'
import type {
  HubLogFilters, HubLogHistorySearch, HubLogRange, HubLogRelatedFilter, HubLogSort, HubLogType,
} from '@/api/hub-logs/hub-logs.types'
import { HubLogFilterDialog } from '@/components/custom/HubLogFilterDialog'
import { HubLogPagination, HubLogTable } from '@/components/custom/HubLogTable'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const DAY_MS = 24 * 60 * 60 * 1_000
const MAX_DAYS = 7
const PAGE_SIZE = 50
const queryOptions = {
  gcTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
}

type DateDraft = { from: string; to: string }

interface HistoryView {
  scope: string
  filters: HubLogFilters
  related?: HubLogRelatedFilter
  cursorSort: HubLogSort
  cursors: string[]
}

interface HubLogHistoryProps {
  userKey?: string
  search: HubLogHistorySearch
  onSearchChange: (search: HubLogHistorySearch) => void
  onOpenLiveRelated: (type: HubLogType, filter: HubLogRelatedFilter, day?: string) => void
}

function utcDateValue(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN
}

function utcDayFromTimestamp(value: unknown) {
  if (typeof value !== 'string') return undefined
  const hasTimeZone = /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
  if (!hasTimeZone || !Number.isFinite(utcDateValue(value.slice(0, 10)))) return undefined
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return undefined
  const day = new Date(timestamp).toISOString().slice(0, 10)
  return Number.isFinite(utcDateValue(day)) ? day : undefined
}

function isArchiveDay(day: string, range: HubLogRange | undefined) {
  if (!range || !Number.isFinite(utcDateValue(range.historicalThrough)) || day > range.historicalThrough) return false
  const { liveFrom, liveTo } = range
  if (liveFrom === null && liveTo === null) return true
  if (!liveFrom || !liveTo || !Number.isFinite(utcDateValue(liveFrom)) || !Number.isFinite(utcDateValue(liveTo))) return false
  return liveFrom <= liveTo && range.historicalThrough < liveFrom && day < liveFrom
}

function validateRange(dates: DateDraft, historicalThrough: string) {
  if (!dates.from || !dates.to) return 'Select both a From and a To date.'
  const from = utcDateValue(dates.from)
  const to = utcDateValue(dates.to)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'Enter valid UTC dates.'
  if (from > to) return 'From must be on or before To.'
  if ((to - from) / DAY_MS + 1 > MAX_DAYS) return `Select up to ${MAX_DAYS} calendar days, including From and To.`
  if (dates.to > historicalThrough) return `Historical dates must be on or before ${historicalThrough} UTC for this log type.`
}

function archiveScope(type: HubLogType, { from, to }: DateDraft) {
  return `${type}/${from}/${to}`
}

function emptyView(scope: string, sort: HubLogSort): HistoryView {
  return { scope, filters: {}, cursorSort: sort, cursors: [] }
}

export function HubLogHistory({ userKey, search, onSearchChange, onOpenLiveRelated }: HubLogHistoryProps) {
  const type = search.logType ?? 'access'
  const sort = search.sort ?? 'desc'
  const dates = { from: search.from ?? '', to: search.to ?? '' }
  const scope = archiveScope(type, dates)
  const [dateEdit, setDateEdit] = useState<{ scope: string; dates: DateDraft }>()
  const [submitError, setSubmitError] = useState<string>()
  const [savedView, setSavedView] = useState<HistoryView>()
  const draft = dateEdit?.scope === scope ? dateEdit.dates : dates
  const view = savedView?.scope === scope ? savedView : emptyView(scope, sort)
  const cursors = view.cursorSort === sort ? view.cursors : []
  const cursor = cursors.at(-1)

  const rangeQuery = useQuery({
    ...queryOptions,
    queryKey: ['hub-logs', 'range', userKey, type],
    queryFn: ({ signal }) => hubLogsService.range(type, signal),
  })
  const range = rangeQuery.data
  const hasCommittedDates = Boolean(dates.from || dates.to)
  const committedError = hasCommittedDates && range ? validateRange(dates, range.historicalThrough) : undefined
  const canLoad = hasCommittedDates && Boolean(range) && !committedError
  const params = { ...dates, ...view.filters, ...view.related, sort, cursor, limit: PAGE_SIZE }
  const logsQuery = useQuery({
    ...queryOptions,
    queryKey: ['hub-logs', 'history', userKey, type, params],
    queryFn: ({ signal }) => hubLogsService.history(type, params, signal),
    enabled: canLoad,
  })

  function changeType(nextType: HubLogType) {
    if (nextType === type) return
    setSubmitError(undefined)
    setSavedView(undefined)
    setDateEdit({ scope: archiveScope(nextType, { from: '', to: '' }), dates: draft })
    onSearchChange({ tab: 'history', logType: nextType, sort })
  }

  function updateDate(field: keyof DateDraft, value: string) {
    setDateEdit({ scope, dates: { ...draft, [field]: value } })
    setSubmitError(undefined)
  }

  function getLogs(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!range) return
    const error = validateRange(draft, range.historicalThrough)
    setSubmitError(error)
    if (error) return

    const sameDates = scope === archiveScope(type, draft)
    setDateEdit(undefined)
    setSavedView(sameDates ? { ...view, cursorSort: sort, cursors: [] } : undefined)
    if (sameDates && !cursor) {
      void logsQuery.refetch()
    } else if (!sameDates) {
      onSearchChange({ tab: 'history', logType: type, ...draft, sort })
    }
  }

  function toggleSort() {
    const nextSort = sort === 'desc' ? 'asc' : 'desc'
    setSavedView({ ...view, cursorSort: nextSort, cursors: [] })
    onSearchChange({ tab: 'history', logType: type, ...dates, sort: nextSort })
  }

  function openRelated(related: HubLogRelatedFilter, createdAt: string) {
    const nextType = type === 'access' ? 'change' : 'access'
    const day = utcDayFromTimestamp(createdAt)
    if (!day || !isArchiveDay(day, logsQuery.data?.liveRanges?.[nextType])) {
      onOpenLiveRelated(nextType, related, day)
      return
    }

    const relatedDates = { from: day, to: day }
    setSubmitError(undefined)
    setDateEdit(undefined)
    setSavedView({ ...emptyView(archiveScope(nextType, relatedDates), sort), related })
    onSearchChange({ tab: 'history', logType: nextType, ...relatedDates, sort })
  }

  const nextCursor = logsQuery.data?.nextCursor
  const dateError = submitError || committedError

  return (
    <div className="space-y-4">
      <form noValidate onSubmit={getLogs} className="space-y-4 rounded-lg border bg-card p-4" aria-label="Historical log dates">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="hub-log-history-type">Log type</Label>
            <select id="hub-log-history-type" value={type}
              onChange={(event) => changeType(event.target.value === 'change' ? 'change' : 'access')}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm">
              <option value="access">Access Logs</option>
              <option value="change">Change Logs</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hub-log-history-from">From (UTC)</Label>
            <Input id="hub-log-history-from" type="date" required max={range?.historicalThrough}
              value={draft.from} onChange={(event) => updateDate('from', event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hub-log-history-to">To (UTC)</Label>
            <Input id="hub-log-history-to" type="date" required max={range?.historicalThrough}
              value={draft.to} onChange={(event) => updateDate('to', event.target.value)} />
          </div>
          <Button type="submit" disabled={!range || rangeQuery.isFetching || logsQuery.isFetching}>
            <Search aria-hidden="true" /> Get logs
          </Button>
        </div>
        {rangeQuery.isPending && <p role="status" className="text-sm text-muted-foreground">Checking live log dates…</p>}
        {rangeQuery.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <span>{hubLogErrorMessage(rangeQuery.error)}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void rangeQuery.refetch()}>Try again</Button>
          </div>
        )}
        {range && (
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>{range.liveFrom && range.liveTo
              ? <>Live database dates (UTC) <strong>{range.liveFrom}</strong> to <strong>{range.liveTo}</strong></>
              : 'No entries of this type are in the live database.'}</p>
            <p>Latest eligible historical date (UTC) <strong>{range.historicalThrough}</strong>. Select up to {MAX_DAYS} days.</p>
          </div>
        )}
        {dateError && <p role="alert" className="text-sm text-destructive">{dateError}</p>}
      </form>

      {canLoad && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium">Selected archive dates (UTC)</h2>
              <p className="text-sm text-muted-foreground">{dates.from === dates.to ? dates.from : `${dates.from} to ${dates.to}`}</p>
            </div>
            <HubLogFilterDialog history type={type} dates={dates} filters={view.filters} userKey={userKey}
              onApply={(filters) => setSavedView({ ...view, filters, cursorSort: sort, cursors: [] })} />
          </div>

          {view.related && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{view.related.requestId ? 'Related request' : 'Related resource'}</span>
              <code className="break-all rounded bg-muted px-2 py-1 text-xs">{view.related.requestId || view.related.resourceId}</code>
              <Button size="sm" variant="ghost" onClick={() => setSavedView({ ...view, related: undefined, cursorSort: sort, cursors: [] })}>
                <X aria-hidden="true" /> Clear related filter
              </Button>
            </div>
          )}

          {logsQuery.isError && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border p-4 text-sm">
              <span>{hubLogErrorMessage(logsQuery.error)}</span>
              <Button size="sm" variant="outline" onClick={() => void logsQuery.refetch()}>Try again</Button>
            </div>
          )}
          {logsQuery.isSuccess && <ArchiveCoverage dates={dates} availableDays={logsQuery.data.availableDays} />}
          <HubLogTable logs={logsQuery.isSuccess ? logsQuery.data.logs : []} type={type} sort={sort}
            onToggleSort={toggleSort} onOpenRelated={openRelated} loading={logsQuery.isPending} showEmpty={logsQuery.isSuccess} />
          <HubLogPagination page={cursors.length + 1} canGoBack={Boolean(cursor)} canGoNext={Boolean(nextCursor)}
            disabled={logsQuery.isFetching}
            onPrevious={() => setSavedView({ ...view, cursorSort: sort, cursors: cursors.slice(0, -1) })}
            onNext={() => nextCursor && setSavedView({ ...view, cursorSort: sort, cursors: [...cursors, nextCursor] })} />
        </div>
      )}
    </div>
  )
}

function ArchiveCoverage({ dates, availableDays }: { dates: DateDraft; availableDays: string[] }) {
  const available = new Set(availableDays)
  const missing = []
  const end = utcDateValue(dates.to)
  for (let day = utcDateValue(dates.from); day <= end; day += DAY_MS) {
    const date = new Date(day).toISOString().slice(0, 10)
    if (!available.has(date)) missing.push(date)
  }

  if (!available.size) return <p role="status" className="text-sm text-muted-foreground">No archives were found for the selected dates.</p>
  return (
    <div role="status" className="space-y-1 text-sm text-muted-foreground">
      <p>Archives found for {available.size} of {available.size + missing.length} selected days.</p>
      {missing.length > 0 && <p>Dates without an archive (UTC) {missing.join(', ')}.</p>}
    </div>
  )
}
