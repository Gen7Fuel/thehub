import { useRef, useState, type MouseEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { cronJobErrorMessage, cronJobsApi, type CronJob, type CronRun, type CronRunStatus } from '@/api/cron-jobs/cron-jobs.api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/settings/cron-jobs')({ component: CronJobsRoute })

const ACTIVE_REFRESH_MS = 5_000
const CATALOG_REFRESH_MS = 60_000
const statusLabels: Record<CronRunStatus, string> = {
  queued: 'Queued', running: 'Running', succeeded: 'Succeeded', partial: 'Partial',
  failed: 'Failed', skipped: 'Skipped', interrupted: 'Interrupted',
}
const statusStyles: Record<CronRunStatus, string> = {
  queued: 'bg-muted text-muted-foreground',
  running: 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-200',
  succeeded: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  partial: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  failed: 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
  skipped: 'bg-muted text-muted-foreground',
  interrupted: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
}

function isActive(run?: CronRun | null) {
  return run?.status === 'queued' || run?.status === 'running'
}

function displayTimezone(timezone?: string | null) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'UTC' }).resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}

function Timestamp({ value, timezone }: { value?: string | null; timezone: string }) {
  if (!value || !Number.isFinite(Date.parse(value))) return <span aria-label="Unavailable">—</span>
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'medium',
  }).format(new Date(value))
  return <time dateTime={value} title={value}>{formatted}</time>
}

function formatDuration(durationMs?: number | null) {
  if (durationMs == null) return '—'
  if (durationMs < 1000) return `${durationMs} ms`
  if (durationMs < 60_000) return `${Math.round(durationMs / 100) / 10} s`
  const seconds = Math.floor(durationMs / 1000)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

function formatTrigger(trigger: string) {
  if (trigger === 'schedule' || trigger === 'scheduled') return 'Scheduled'
  if (trigger === 'manual-ui') return 'Manual'
  if (trigger === 'manual-api') return 'Manual API'
  if (trigger === 'cli') return 'CLI'
  return trigger.charAt(0).toUpperCase() + trigger.slice(1)
}

function RunStatus({ status }: { status: CronRunStatus }) {
  return <Badge variant="outline" className={statusStyles[status]}>{statusLabels[status] ?? status}</Badge>
}

function CronJobsRoute() {
  const { user } = useAuth()
  const permissions = user?.access?.settings?.cronJobs

  return (
    <section className="w-full space-y-5 p-4 md:p-8">
      {permissions?.view === true && user
        ? <CronJobsBrowser key={user.id ?? user.email} userKey={user.id ?? user.email} canRun={permissions.run === true} />
        : <>
            <h1 className="text-2xl font-bold">Cron Jobs</h1>
            <p role="alert" className="rounded-md border p-4 text-sm">You don’t have permission to view Cron Jobs.</p>
          </>}
    </section>
  )
}

function CronJobsBrowser({ userKey, canRun }: { userKey?: string; canRun: boolean }) {
  const [selection, setSelection] = useState<{ jobKey: string; run?: CronRun }>()
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const queryClient = useQueryClient()
  const keyPrefix = ['cron-jobs', userKey] as const
  const catalogKey = [...keyPrefix, 'catalog'] as const
  const catalog = useQuery({
    queryKey: catalogKey,
    queryFn: ({ signal }) => cronJobsApi.list(signal),
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => state.data?.jobs.some(({ lastRun }) => isActive(lastRun)) ? ACTIVE_REFRESH_MS : CATALOG_REFRESH_MS,
  })
  const requestRun = useMutation({
    mutationFn: cronJobsApi.run,
    onSuccess: ({ run }, jobKey) => {
      queryClient.setQueryData<{ jobs: CronJob[] }>(catalogKey, (data) => data && ({
        jobs: data.jobs.map((job) => job.key === jobKey ? { ...job, lastRun: run } : job),
      }))
      setSelection({ jobKey, run })
      void queryClient.invalidateQueries({ queryKey: keyPrefix })
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: catalogKey }),
  })
  const selectedJob = catalog.data?.jobs.find((job) => job.key === selection?.jobKey)

  function rememberOpener(event: MouseEvent<HTMLButtonElement>) {
    openerRef.current = event.currentTarget
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold">Cron Jobs</h1>
        <Button type="button" variant="outline" disabled={catalog.isFetching}
          onClick={() => void queryClient.invalidateQueries({ queryKey: keyPrefix })}>
          <RefreshCw aria-hidden="true" className={catalog.isRefetching ? 'animate-spin' : undefined} /> Refresh
        </Button>
      </header>
      {requestRun.isError && <p role="alert" className="rounded-md border p-3 text-sm text-destructive">
        {cronJobErrorMessage(requestRun.error, 'Could not start the job. Refresh to check whether a run was created.')}
      </p>}
      {catalog.isError && <p role="alert" className="rounded-md border p-3 text-sm text-destructive">
        {cronJobErrorMessage(catalog.error, 'Could not load cron jobs. Try refreshing.')}
      </p>}
      {catalog.isPending && <p role="status" className="text-sm text-muted-foreground">Loading cron jobs…</p>}
      {catalog.data?.jobs.length === 0 && <p className="text-sm text-muted-foreground">No cron jobs are configured.</p>}
      {!!catalog.data?.jobs.length && <div className="rounded-lg border">
        <Table aria-label="Cron jobs">
          <TableHeader>
            <TableRow className="bg-muted/40">
              <TableHead scope="col" className="pl-4">Job</TableHead>
              <TableHead scope="col">Schedule</TableHead>
              <TableHead scope="col">Latest run</TableHead>
              <TableHead scope="col" className="pr-4 text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {catalog.data.jobs.map((job) => {
              const timezone = displayTimezone(job.timezone)
              const lastRun = job.lastRun
              const tracked = job.trackingEnabled !== false
              return (
                <TableRow key={job.key}>
                  <TableCell className="min-w-48 py-3 pl-4 whitespace-normal align-top">
                    <div className="font-medium">{job.name}</div>
                    <div className="mt-1 text-xs text-muted-foreground">{job.description}</div>
                  </TableCell>
                  <TableCell className="align-top">
                    {job.registered
                      ? <>
                          {job.nextRunAt && <div><Timestamp value={job.nextRunAt} timezone={timezone} /></div>}
                          <div className="mt-1 text-xs text-muted-foreground">
                            {job.expression && <><code>{job.expression}</code> · </>}
                            {job.timezone || 'Server time zone'}
                          </div>
                        </>
                      : <span className="text-muted-foreground">Unscheduled</span>}
                  </TableCell>
                  <TableCell className="align-top">
                    {lastRun
                      ? <>
                          <RunStatus status={lastRun.status} />
                          <div className="mt-1 text-xs text-muted-foreground">
                            <Timestamp value={lastRun.startedAt || lastRun.requestedAt} timezone={timezone} />
                          </div>
                        </>
                      : <span className="text-muted-foreground">{tracked ? 'No recorded runs' : 'History unavailable'}</span>}
                  </TableCell>
                  <TableCell className="pr-4 align-top">
                    <div className="flex justify-end gap-2">
                      {tracked && <Button type="button" size="sm" variant="outline" aria-label={`View ${job.name} runs`}
                        onClick={(event) => {
                          rememberOpener(event)
                          setSelection({ jobKey: job.key })
                        }}>
                        View runs
                      </Button>}
                      {canRun && job.manualEnabled && <Button type="button" size="sm" aria-label={`Run ${job.name} now`}
                        disabled={requestRun.isPending || isActive(lastRun)}
                        onClick={(event) => {
                          rememberOpener(event)
                          requestRun.mutate(job.key)
                        }}>
                        {requestRun.isPending ? 'Starting…' : 'Run now'}
                      </Button>}
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>}
      <Dialog open={Boolean(selectedJob && selection)} onOpenChange={(open) => { if (!open) setSelection(undefined) }}>
        {selectedJob && selection && <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-4xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const opener = openerRef.current
            if (opener && !opener.disabled) opener.focus()
            else headingRef.current?.focus()
          }}>
          <JobRuns key={selectedJob.key} userKey={userKey} job={selectedJob} selectedRun={selection.run}
            onSelectRun={(run) => setSelection({ jobKey: selectedJob.key, run })} />
        </DialogContent>}
      </Dialog>
    </>
  )
}

function JobRuns({ userKey, job, selectedRun, onSelectRun }: {
  userKey?: string
  job: CronJob
  selectedRun?: CronRun
  onSelectRun: (run?: CronRun) => void
}) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const timezone = displayTimezone(job.timezone)
  const history = useQuery({
    queryKey: ['cron-jobs', userKey, 'history', job.key, cursor],
    queryFn: ({ signal }) => cronJobsApi.history(job.key, cursor, signal),
    enabled: !selectedRun,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (state.data?.runs.some(isActive) || (!cursor && isActive(job.lastRun)))
      ? ACTIVE_REFRESH_MS : CATALOG_REFRESH_MS,
  })
  const nextCursor = history.data?.nextCursor

  return (
    <>
      <DialogHeader className="pr-5 text-left">
        <DialogTitle>{job.name}</DialogTitle>
        <DialogDescription>{selectedRun ? 'Run details' : 'Run history'} · {timezone}</DialogDescription>
      </DialogHeader>
      {selectedRun ? <>
        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => onSelectRun()}>
          <ArrowLeft aria-hidden="true" /> Run history
        </Button>
        <RunDetails key={selectedRun.id} userKey={userKey} run={selectedRun} timezone={timezone} />
      </> : <>
        {history.isPending && <p role="status" className="text-sm text-muted-foreground">Loading run history…</p>}
        {history.isError && <p role="alert" className="text-sm text-destructive">
          {cronJobErrorMessage(history.error, 'Could not load run history.')}{' '}
          <Button variant="outline" size="sm" onClick={() => void history.refetch()}>Try again</Button>
        </p>}
        {history.data?.runs.length === 0 && <p className="text-sm text-muted-foreground">No recorded runs.</p>}
        {!!history.data?.runs.length && <div className="min-w-0 rounded-md border">
          <Table aria-label={`${job.name} run history`}>
            <TableHeader>
              <TableRow className="bg-muted/40">
                <TableHead scope="col" className="pl-3">Status</TableHead>
                <TableHead scope="col">Trigger</TableHead>
                <TableHead scope="col">Scheduled / requested</TableHead>
                <TableHead scope="col">Started</TableHead>
                <TableHead scope="col">Finished</TableHead>
                <TableHead scope="col">Duration</TableHead>
                <TableHead scope="col" className="pr-3 text-right">Logs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.data.runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="pl-3"><RunStatus status={run.status} /></TableCell>
                  <TableCell>{formatTrigger(run.trigger)}</TableCell>
                  <TableCell><Timestamp value={run.scheduledFor || run.requestedAt} timezone={timezone} /></TableCell>
                  <TableCell><Timestamp value={run.startedAt} timezone={timezone} /></TableCell>
                  <TableCell><Timestamp value={run.finishedAt || run.interruptedAt} timezone={timezone} /></TableCell>
                  <TableCell>{formatDuration(run.durationMs)}</TableCell>
                  <TableCell className="pr-3 text-right">
                    <Button type="button" size="sm" variant="outline" onClick={() => onSelectRun(run)}>View logs</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>}
        {(cursor || nextCursor) && <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" disabled={!cursor || history.isFetching}
            onClick={() => setCursors((previous) => previous.slice(0, -1))}>Newer runs</Button>
          <Button type="button" variant="outline" size="sm" disabled={!nextCursor || history.isFetching}
            onClick={() => { if (nextCursor) setCursors((previous) => [...previous, nextCursor]) }}>Older runs</Button>
        </div>}
      </>}
    </>
  )
}

function RunDetails({ userKey, run, timezone }: { userKey?: string; run: CronRun; timezone: string }) {
  const details = useQuery({
    queryKey: ['cron-jobs', userKey, 'details', run.jobKey, run.id],
    queryFn: ({ signal }) => cronJobsApi.detail(run.jobKey, run.id, signal),
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => isActive(state.data?.run ?? run) ? ACTIVE_REFRESH_MS : false,
  })
  const current = details.data?.run ?? run

  return (
    <div className="min-w-0 space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <RunStatus status={current.status} />
        <span>{formatTrigger(current.trigger)}</span>
        <code className="break-all text-xs text-muted-foreground">{current.id}</code>
      </div>
      <dl className="grid grid-cols-2 gap-3 rounded-md border p-3 sm:grid-cols-4">
        <div><dt className="text-muted-foreground">{current.scheduledFor ? 'Scheduled' : 'Requested'}</dt><dd><Timestamp value={current.scheduledFor || current.requestedAt} timezone={timezone} /></dd></div>
        <div><dt className="text-muted-foreground">Started</dt><dd><Timestamp value={current.startedAt} timezone={timezone} /></dd></div>
        <div><dt className="text-muted-foreground">{current.interruptedAt && !current.finishedAt ? 'Interrupted' : 'Finished'}</dt><dd><Timestamp value={current.finishedAt || current.interruptedAt} timezone={timezone} /></dd></div>
        <div><dt className="text-muted-foreground">Duration</dt><dd>{formatDuration(current.durationMs)}</dd></div>
      </dl>
      {current.reason && <p className="break-words">{current.reason}</p>}
      <h3 className="font-semibold">Log entries</h3>
      {details.isPending && <p role="status" className="text-muted-foreground">Loading logs…</p>}
      {details.isError && <p role="alert" className="text-destructive">
        {cronJobErrorMessage(details.error, 'Could not load log entries.')}{' '}
        <Button variant="outline" size="sm" onClick={() => void details.refetch()}>Try again</Button>
      </p>}
      {details.data?.run.logs.length === 0 && <p className="text-muted-foreground">No log entries recorded yet.</p>}
      {!!details.data?.run.logs.length && <ol className="divide-y rounded-md border">
        {details.data.run.logs.map((entry) => (
          <li key={entry.seq} className="space-y-1 px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="font-semibold uppercase">{entry.level}</span>
              <Timestamp value={entry.at} timezone={timezone} />
            </div>
            <p className="whitespace-pre-wrap break-words">{entry.message}</p>
            {entry.context != null && <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{JSON.stringify(entry.context, null, 2)}</pre>}
          </li>
        ))}
      </ol>}
      {!!current.droppedLogs && <p className="text-muted-foreground">Omitted log entries due to the run’s storage limit: {current.droppedLogs}</p>}
    </div>
  )
}
