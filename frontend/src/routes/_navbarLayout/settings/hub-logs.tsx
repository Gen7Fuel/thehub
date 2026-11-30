import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react'
import { isApiError } from '@/api/core/errors'
import { hubLogsService } from '@/api/hub-logs/hub-logs.service'
import type { HubLogDateRange, HubLogEntry, HubLogFilters, HubLogQuery, HubLogSort, HubLogType } from '@/api/hub-logs/hub-logs.types'
import { HubLogFilterDialog } from '@/components/custom/HubLogFilterDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/settings/hub-logs')({
  component: HubLogsRoute,
})

const PAGE_SIZE = 50
const logLabels = { access: 'Access Logs', change: 'Change Logs' }
const timestampFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' })

type RelatedLogFilter = Pick<HubLogQuery, 'requestId' | 'resourceId' | 'resourceType'>

function defaultDateRange(): HubLogDateRange {
  const today = new Date()
  const start = new Date(today)
  start.setUTCDate(start.getUTCDate() - 6)
  return {
    from: start.toISOString().slice(0, 10), to: today.toISOString().slice(0, 10),
  }
}

function relatedLogFilter(log: HubLogEntry, type: HubLogType): RelatedLogFilter | undefined {
  if (type === 'access' && log.action === 'read') return undefined
  if (log.requestId) return { requestId: log.requestId }
  if (type === 'access' && log.resourceId != null && log.resourceId !== '') {
    return { resourceId: String(log.resourceId), resourceType: log.resourceType }
  }
}

function HubLogsRoute() {
  const { user } = useAuth()

  return (
    <section className="w-full space-y-5 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-bold">Hub Logs</h1>
        <p className="text-sm text-muted-foreground">Review recent requests and recorded changes.</p>
      </div>
      {user?.access?.settings?.hubLogs === true
        ? <HubLogsBrowser key={user.id ?? user.email} userKey={user.id ?? user.email} />
        : <p role="alert" className="rounded-md border p-4 text-sm">You don’t have permission to view Hub Logs.</p>}
    </section>
  )
}

function HubLogsBrowser({ userKey }: { userKey?: string }) {
  const [type, setType] = useState<HubLogType>('access')
  const [sort, setSort] = useState<HubLogSort>('desc')
  const [dates, setDates] = useState(defaultDateRange)
  const [filtersByType, setFiltersByType] = useState<Record<HubLogType, HubLogFilters>>({ access: {}, change: {} })
  const [related, setRelated] = useState<RelatedLogFilter>()
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors[cursors.length - 1]
  const filters = filtersByType[type]
  const validDateRange = !dates.from || !dates.to || dates.from <= dates.to
  const params: HubLogQuery = { ...dates, ...filters, ...related, sort, cursor, limit: PAGE_SIZE }
  const query = useQuery({
    queryKey: ['hub-logs', userKey, type, params],
    queryFn: ({ signal }) => hubLogsService.list(type, params, signal),
    enabled: validDateRange,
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
    if ((nextType !== 'access' && nextType !== 'change') || nextType === type) return
    setType(nextType)
    setRelated(undefined)
    setCursors([])
  }

  function openRelated(filter: RelatedLogFilter) {
    const nextType = type === 'access' ? 'change' : 'access'
    setType(nextType)
    setDates({})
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
    <Tabs value={type} onValueChange={changeType} className="gap-4">
      <TabsList aria-label="Log type">
        <TabsTrigger value="access">Access Logs</TabsTrigger>
        <TabsTrigger value="change">Change Logs</TabsTrigger>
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
            <span>{logErrorMessage(query.error)}</span>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button>
          </div>
        )}
        {validDateRange && (
          <LogTable logs={query.isSuccess ? query.data.logs : []} type={type} sort={sort}
            onToggleSort={toggleSort} onOpenRelated={openRelated} loading={query.isPending} showEmpty={query.isSuccess} />
        )}
        {query.isSuccess && (cursor || nextCursor) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground" aria-live="polite">Page {cursors.length + 1}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={!cursor || query.isFetching}
                onClick={() => setCursors((old) => old.slice(0, -1))}>
                <ChevronLeft aria-hidden="true" /> Previous
              </Button>
              <Button size="sm" variant="outline" disabled={!nextCursor || query.isFetching}
                onClick={() => nextCursor && setCursors((old) => [...old, nextCursor])}>
                Next <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}
      </TabsContent>
    </Tabs>
  )
}

function logErrorMessage(error: unknown) {
  if (isApiError(error)) {
    if (error.status === 401) return 'Your session has expired. Sign in again to view Hub Logs.'
    if (error.status === 403) return 'You don’t have permission to view Hub Logs.'
    if (error.status === 400 || error.status === 503) return error.message
  }
  return 'Unable to load the logs. Try again in a moment.'
}

function LogTable({ logs, type, sort, onToggleSort, onOpenRelated, loading, showEmpty }: {
  logs: HubLogEntry[]
  type: HubLogType
  sort: HubLogSort
  onToggleSort: () => void
  onOpenRelated: (filter: RelatedLogFilter) => void
  loading: boolean
  showEmpty: boolean
}) {
  const SortIcon = sort === 'desc' ? ArrowDown : ArrowUp
  return (
    <div className="rounded-lg border bg-card">
      <Table aria-label={logLabels[type]} className="min-w-[760px]">
        <TableHeader>
          <TableRow>
            <TableHead aria-sort={sort === 'desc' ? 'descending' : 'ascending'}>
              <Button type="button" variant="ghost" size="sm" onClick={onToggleSort}
                title={sort === 'desc' ? 'Sort oldest first' : 'Sort newest first'} className="-ml-2">
                Time (UTC) <SortIcon aria-hidden="true" />
              </Button>
            </TableHead>
            <TableHead>User / site</TableHead>
            <TableHead>Action / resource</TableHead>
            <TableHead>Message / source</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead><span className="sr-only">Details</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(loading || (showEmpty && logs.length === 0)) && (
            <TableRow>
              <TableCell colSpan={6} className="p-5 text-muted-foreground">
                <span role="status">{loading ? 'Loading logs…' : 'No logs match these filters.'}</span>
              </TableCell>
            </TableRow>
          )}
          {logs.map((log) => (
            <TableRow key={log._id}>
              <TableCell><time dateTime={log.createdAt}>{formatTimestamp(log.createdAt)}</time></TableCell>
              <TableCell className="max-w-48 whitespace-normal break-words">
                {log.username || 'Unknown user'}
                <div className="text-xs text-muted-foreground">{log.locationName || log.site || '—'}</div>
              </TableCell>
              <TableCell className="max-w-36 whitespace-normal break-words">
                <div className="capitalize">{log.action}</div>
                <div className="text-xs text-muted-foreground">{log.resourceType}</div>
              </TableCell>
              <TableCell className="min-w-40 max-w-96 whitespace-normal break-words">
                {log.message || '—'}
                {log.source && <div className="text-xs text-muted-foreground">{log.source}</div>}
              </TableCell>
              <TableCell>
                <Badge variant={log.success ? 'secondary' : 'destructive'}>{log.success ? 'Succeeded' : 'Failed'}</Badge>
                {log.statusCode !== undefined && <div className="mt-1 text-xs text-muted-foreground">HTTP {log.statusCode}</div>}
              </TableCell>
              <TableCell className="text-right"><LogDetails log={log} type={type} onOpenRelated={onOpenRelated} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function formatTimestamp(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : timestampFormat.format(date)
}

function formatValue(value: unknown): string {
  if (value === undefined) return '—'
  if (typeof value === 'string') return value || '""'
  return JSON.stringify(value, null, 2) ?? '—'
}

function isFieldDiff(change: unknown): change is { path: string; operation?: string; before?: unknown; after?: unknown } {
  return !!change && typeof change === 'object' && 'path' in change && typeof change.path === 'string'
}

function LogDetails({ log, type, onOpenRelated }: {
  log: HubLogEntry
  type: HubLogType
  onOpenRelated: (filter: RelatedLogFilter) => void
}) {
  const metadata = [
    ['Time (UTC)', formatTimestamp(log.createdAt)], ['User', log.username], ['User ID', log.userId],
    ['Role', log.role], ['Site', log.locationName || log.site], ['Action', log.action], ['Source', log.source],
    ['Resource type', log.resourceType], ['Resource ID', log.resourceId], ['Resource store', log.resourceStore],
    ['Request', [log.method, log.path].filter(Boolean).join(' ')], ['HTTP status', log.statusCode],
    ['Request ID', log.requestId], ['Correlation ID', log.correlationId], ['Event ID', log.eventId],
    ['IP address', log.ip], ['User agent', log.userAgent],
  ]
  const extra = [['Change summary', log.changeSummary], ['Bulk update', log.bulk], ['Resource IDs', log.resourceIds]] as const
  const relatedFilter = relatedLogFilter(log, type)

  return (
    <Dialog>
      <DialogTrigger asChild><Button size="sm" variant="ghost">Details</Button></DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{type === 'access' ? 'Access log details' : 'Change log details'}</DialogTitle>
          <DialogDescription className="break-words">{log.message || `${log.action} ${log.resourceType}`}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          {metadata.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
        {relatedFilter && (
          <DialogClose asChild>
            <Button variant="outline" className="justify-self-start" onClick={() => onOpenRelated(relatedFilter)}>
              Find related {type === 'access' ? 'change' : 'access'} logs
            </Button>
          </DialogClose>
        )}
        {type === 'change' && (
          <div className="min-w-0 space-y-3 border-t pt-4 text-sm">
            <h3 className="font-medium">Recorded changes</h3>
            {log.changesTruncated && <p className="text-muted-foreground">This entry contains a limited list of changes.</p>}
            <ChangeDetails changes={log.changes} />
            {extra.filter(([, details]) => details !== undefined && details !== null).map(([label, details]) => (
              <details key={label} className="rounded-md border p-3">
                <summary className="cursor-pointer font-medium">{label}</summary>
                <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{formatValue(details)}</pre>
              </details>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ChangeDetails({ changes }: { changes: unknown }) {
  if (changes == null || (Array.isArray(changes) && changes.length === 0)) {
    return <p className="text-muted-foreground">No field-level changes recorded.</p>
  }
  if (!Array.isArray(changes) || !changes.every(isFieldDiff)) {
    return <pre className="rounded-md bg-muted p-3 whitespace-pre-wrap break-words text-xs">{formatValue(changes)}</pre>
  }
  return (
    <div className="rounded-md border">
      <Table className="min-w-[400px] table-fixed" aria-label="Field changes">
        <TableHeader><TableRow><TableHead>Field</TableHead><TableHead>Before</TableHead><TableHead>After</TableHead></TableRow></TableHeader>
        <TableBody>
          {changes.map(({ path, operation, before, after }, index) => (
            <TableRow key={`${path}-${index}`}>
              <TableCell className="align-top whitespace-normal break-words">
                {path}<div className="text-xs capitalize text-muted-foreground">{operation}</div>
              </TableCell>
              <TableCell className="align-top"><pre className="whitespace-pre-wrap break-words text-xs">{formatValue(before)}</pre></TableCell>
              <TableCell className="align-top"><pre className="whitespace-pre-wrap break-words text-xs">{formatValue(after)}</pre></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
