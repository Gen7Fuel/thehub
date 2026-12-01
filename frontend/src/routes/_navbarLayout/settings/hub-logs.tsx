import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { RefreshCw, X } from 'lucide-react'
import { hubLogErrorMessage, hubLogsService } from '@/api/hub-logs/hub-logs.service'
import type { HubLogDateRange, HubLogFilters, HubLogHistorySearch, HubLogQuery, HubLogRelatedFilter, HubLogSort, HubLogType } from '@/api/hub-logs/hub-logs.types'
import { HubLogFilterDialog } from '@/components/custom/HubLogFilterDialog'
import { HubLogHistory } from '@/components/custom/HubLogHistory'
import { HubLogPagination, HubLogTable } from '@/components/custom/HubLogTable'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/settings/hub-logs')({
  component: HubLogsRoute,
  validateSearch: (search: Record<string, unknown>): HubLogHistorySearch => ({
    tab: search.tab === 'history' ? 'history' : undefined,
    logType: search.logType === 'access' || search.logType === 'change' ? search.logType : undefined,
    from: historyDate(search.from),
    to: historyDate(search.to),
    sort: search.sort === 'asc' || search.sort === 'desc' ? search.sort : undefined,
  }),
})

const PAGE_SIZE = 50

function historyDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined
}

function defaultDateRange(): HubLogDateRange {
  const today = new Date()
  const start = new Date(today)
  start.setUTCDate(start.getUTCDate() - 6)
  return {
    from: start.toISOString().slice(0, 10), to: today.toISOString().slice(0, 10),
  }
}

function HubLogsRoute() {
  const { user } = useAuth()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  return (
    <section className="w-full space-y-5 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-bold">Hub Logs</h1>
        <p className="text-sm text-muted-foreground">Review recent requests and recorded changes.</p>
      </div>
      {user?.access?.settings?.hubLogs === true
        ? <HubLogsBrowser key={user.id ?? user.email} userKey={user.id ?? user.email}
            historySearch={search}
            onHistorySearchChange={(next) => void navigate({ search: next, replace: true, resetScroll: false })} />
        : <p role="alert" className="rounded-md border p-4 text-sm">You don’t have permission to view Hub Logs.</p>}
    </section>
  )
}

function HubLogsBrowser({ userKey, historySearch, onHistorySearchChange }: {
  userKey?: string
  historySearch: HubLogHistorySearch
  onHistorySearchChange: (search: HubLogHistorySearch) => void
}) {
  const [type, setType] = useState<HubLogType>('access')
  const [sort, setSort] = useState<HubLogSort>('desc')
  const [dates, setDates] = useState(defaultDateRange)
  const [filtersByType, setFiltersByType] = useState<Record<HubLogType, HubLogFilters>>({ access: {}, change: {} })
  const [related, setRelated] = useState<HubLogRelatedFilter>()
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors[cursors.length - 1]
  const filters = filtersByType[type]
  const isHistory = historySearch.tab === 'history'
  const validDateRange = !dates.from || !dates.to || dates.from <= dates.to
  const params: HubLogQuery = { ...dates, ...filters, ...related, sort, cursor, limit: PAGE_SIZE }
  const query = useQuery({
    queryKey: ['hub-logs', userKey, type, params],
    queryFn: ({ signal }) => hubLogsService.list(type, params, signal),
    enabled: !isHistory && validDateRange,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  function applyFilters(nextFilters: HubLogFilters) {
    setFiltersByType((old) => ({ ...old, [type]: nextFilters }))
    setCursors([])
  }

  function changeType(nextType: string) {
    if (nextType === 'history') {
      if (!isHistory) onHistorySearchChange({ ...historySearch, tab: 'history', logType: historySearch.logType ?? type })
      return
    }
    if (nextType !== 'access' && nextType !== 'change') return
    if (isHistory) onHistorySearchChange({ ...historySearch, tab: undefined })
    if (nextType === type) return
    setType(nextType)
    setRelated(undefined)
    setCursors([])
  }

  function openLiveRelated(nextType: HubLogType, filter: HubLogRelatedFilter, day?: string) {
    if (isHistory) onHistorySearchChange({ ...historySearch, tab: undefined })
    setType(nextType)
    setDates(day && !filter.requestId ? { from: day, to: day } : {})
    setFiltersByType((old) => ({ ...old, [nextType]: {} }))
    setRelated(filter)
    setCursors([])
  }

  function updateDate(field: keyof HubLogDateRange, value: string) {
    setDates((old) => ({ ...old, [field]: value || undefined }))
    setCursors([])
  }

  function toggleSort() {
    setSort((current) => current === 'desc' ? 'asc' : 'desc')
    setCursors([])
  }

  const nextCursor = query.data?.nextCursor

  return (
    <Tabs value={isHistory ? 'history' : type} onValueChange={changeType} className="gap-4">
      <TabsList aria-label="Log type">
        <TabsTrigger value="access">Access Logs</TabsTrigger>
        <TabsTrigger value="change">Change Logs</TabsTrigger>
        <TabsTrigger value="history">Historical Logs</TabsTrigger>
      </TabsList>
      <TabsContent value={type} className="space-y-4">
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2" aria-label="Log controls" role="group">
          <div className="space-y-1.5">
            <Label htmlFor="hub-log-from">From (UTC)</Label>
            <Input id="hub-log-from" type="date" max={dates.to} value={dates.from ?? ''}
              onChange={(event) => updateDate('from', event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hub-log-to">To (UTC)</Label>
            <Input id="hub-log-to" type="date" min={dates.from} value={dates.to ?? ''}
              onChange={(event) => updateDate('to', event.target.value)} />
          </div>
          <fieldset disabled={!validDateRange}>
            <HubLogFilterDialog type={type} dates={dates} filters={filters} userKey={userKey} onApply={applyFilters} />
          </fieldset>
          <Button type="button" variant="outline" disabled={!validDateRange || query.isFetching}
            onClick={() => void query.refetch()}>
            <RefreshCw aria-hidden="true" className={query.isRefetching ? 'animate-spin' : undefined} /> Refresh
          </Button>
        </div>

        {related && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{related.requestId ? 'Related request' : 'Related resource'}</span>
            <code className="break-all rounded bg-muted px-2 py-1 text-xs">{related.requestId || related.resourceId}</code>
            <Button size="sm" variant="ghost" onClick={() => { setRelated(undefined); setCursors([]) }}>
              <X aria-hidden="true" /> Clear related filter
            </Button>
          </div>
        )}

        {!validDateRange && <p role="alert" className="text-sm text-destructive">From must be on or before To.</p>}
        {query.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border p-4 text-sm">
            <span>{hubLogErrorMessage(query.error)}</span>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>
          </div>
        )}
        {validDateRange && (
          <HubLogTable logs={query.isSuccess ? query.data.logs : []} type={type} sort={sort}
            onToggleSort={toggleSort} onOpenRelated={(filter) => openLiveRelated(type === 'access' ? 'change' : 'access', filter)}
            loading={query.isPending} showEmpty={query.isSuccess} />
        )}
        {query.isSuccess && (
          <HubLogPagination page={cursors.length + 1} canGoBack={!!cursor} canGoNext={!!nextCursor} disabled={query.isFetching}
            onPrevious={() => setCursors((old) => old.slice(0, -1))}
            onNext={() => nextCursor && setCursors((old) => [...old, nextCursor])} />
        )}
      </TabsContent>
      <TabsContent value="history">
        <HubLogHistory userKey={userKey} search={historySearch} onSearchChange={onHistorySearchChange}
          onOpenLiveRelated={openLiveRelated} />
      </TabsContent>
    </Tabs>
  )
}
