import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react'
import type { HubLogEntry, HubLogRelatedFilter, HubLogSort, HubLogType } from '@/api/hub-logs/hub-logs.types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const logLabels = { access: 'Access Logs', change: 'Change Logs' }
const timestampFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' })

function relatedLogFilter(log: HubLogEntry, type: HubLogType): HubLogRelatedFilter | undefined {
  if (type === 'access' && log.action === 'read') return undefined
  if (log.requestId) return { requestId: log.requestId }
  if (type === 'access' && log.resourceId != null && log.resourceId !== '') {
    return { resourceId: String(log.resourceId), resourceType: log.resourceType }
  }
}

export function HubLogTable({ logs, type, sort, onToggleSort, onOpenRelated, loading, showEmpty }: {
  logs: HubLogEntry[]
  type: HubLogType
  sort: HubLogSort
  onToggleSort: () => void
  onOpenRelated?: (filter: HubLogRelatedFilter, createdAt: string) => void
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
  onOpenRelated?: (filter: HubLogRelatedFilter, createdAt: string) => void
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
        {relatedFilter && onOpenRelated && (
          <DialogClose asChild>
            <Button variant="outline" className="justify-self-start" onClick={() => onOpenRelated(relatedFilter, log.createdAt)}>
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

export function HubLogPagination({ page, canGoBack, canGoNext, disabled, onPrevious, onNext }: {
  page: number
  canGoBack: boolean
  canGoNext: boolean
  disabled: boolean
  onPrevious: () => void
  onNext: () => void
}) {
  if (!canGoBack && !canGoNext) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground" aria-live="polite">Page {page}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={!canGoBack || disabled} onClick={onPrevious}>
          <ChevronLeft aria-hidden="true" /> Previous
        </Button>
        <Button size="sm" variant="outline" disabled={!canGoNext || disabled} onClick={onNext}>
          Next <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
