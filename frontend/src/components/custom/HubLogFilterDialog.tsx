import { useId, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { SlidersHorizontal } from 'lucide-react'
import { hubLogErrorMessage, hubLogsService } from '@/api/hub-logs/hub-logs.service'
import { HUB_LOG_FILTER_SELECTION_LIMIT, type HubLogDateRange, type HubLogFilterField, type HubLogFilters, type HubLogType } from '@/api/hub-logs/hub-logs.types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type DialogFilterKey = HubLogFilterField | 'success' | 'message'
type DialogFilters = Pick<HubLogFilters, DialogFilterKey>

const filterFields = [
  { key: 'sites', label: 'Site' },
  { key: 'usernames', label: 'User' },
  { key: 'actions', label: 'Action' },
  { key: 'success', label: 'Outcome' },
  { key: 'resourceTypes', label: 'Resource type' },
  { key: 'sources', label: 'Source' },
  { key: 'statusCodes', label: 'HTTP status' },
  { key: 'message', label: 'Message' },
] as const satisfies readonly { key: DialogFilterKey; label: string }[]

function selectionCount(filters: DialogFilters, key: DialogFilterKey) {
  if (key === 'success') return filters.success === undefined ? 0 : 1
  if (key === 'message') return filters.message?.trim() ? 1 : 0
  return filters[key]?.length ?? 0
}

function pickDialogFilters(filters: HubLogFilters): DialogFilters {
  const picked: DialogFilters = {}
  for (const { key } of filterFields) {
    if (!selectionCount(filters, key)) continue
    if (key === 'success') picked.success = filters.success
    else if (key === 'message') picked.message = filters.message?.trim()
    else picked[key] = filters[key]
  }
  return picked
}

interface DialogProps {
  type: HubLogType
  dates: HubLogDateRange
  filters: HubLogFilters
  userKey?: string
  history?: boolean
  onApply: (filters: HubLogFilters) => void
}

export function HubLogFilterDialog({ type, dates, filters, userKey, history = false, onApply }: DialogProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DialogFilters>({})
  const [activeField, setActiveField] = useState<(typeof filterFields)[number]>(filterFields[0])
  const fieldTitleId = useId()
  const activeCount = filterFields.filter(({ key }) => selectionCount(filters, key) > 0).length

  function setDialogOpen(nextOpen: boolean) {
    if (nextOpen) setDraft(pickDialogFilters(filters))
    setOpen(nextOpen)
  }

  const key = activeField.key

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant={activeCount ? 'secondary' : 'outline'}>
          <SlidersHorizontal aria-hidden="true" />
          Filters
          {activeCount > 0 && <Badge variant="outline">{activeCount}</Badge>}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex h-[min(34rem,calc(100dvh-2rem))] !max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:!max-w-2xl">
        <DialogHeader className="shrink-0 border-b bg-muted/30 p-4 pr-10 text-left">
          <DialogTitle>Filter {type === 'access' ? 'access logs' : 'change logs'}</DialogTitle>
          <DialogDescription>Options come from logs in the selected date range.</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => {
          event.preventDefault()
          onApply(pickDialogFilters(draft))
          setDialogOpen(false)
        }}>
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(6.5rem,1fr)_minmax(0,2fr)] sm:grid-cols-[11rem_minmax(0,1fr)]">
            <div role="group" aria-label="Filter fields" className="min-h-0 space-y-1 overflow-y-auto border-r bg-muted/20 p-2">
              {filterFields.map((field) => {
                const count = selectionCount(draft, field.key)
                return (
                  <Button
                    type="button"
                    key={field.key}
                    size="sm"
                    variant={key === field.key ? 'secondary' : 'ghost'}
                    aria-pressed={key === field.key}
                    onClick={() => setActiveField(field)}
                    className="h-auto min-h-9 w-full justify-between whitespace-normal px-2 py-1.5 text-left"
                  >
                    <span>{field.label}</span>
                    {count > 0 && <Badge variant="outline">{count}</Badge>}
                  </Button>
                )
              })}
            </div>
            <section aria-labelledby={fieldTitleId} className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <h3 id={fieldTitleId} className="text-sm font-semibold">{activeField.label}</h3>
                {selectionCount(draft, key) > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setDraft((prev) => ({ ...prev, [key]: undefined }))}>
                    Clear field
                  </Button>
                )}
              </div>
              {key === 'message' ? (
                <Input aria-label="Message contains" autoComplete="off" maxLength={120} value={draft.message ?? ''}
                  placeholder="Message contains…" onChange={(event) => setDraft((prev) => ({ ...prev, message: event.target.value }))} />
              ) : key === 'success' ? (
                <fieldset aria-labelledby={fieldTitleId} className="divide-y rounded-md border">
                  {[
                    { label: 'All outcomes', value: undefined },
                    { label: 'Succeeded', value: true },
                    { label: 'Failed', value: false },
                  ].map(({ label, value }) => (
                    <Label key={label} className="cursor-pointer p-3">
                      <input type="radio" name="hub-log-outcome" className="size-4 shrink-0 accent-primary"
                        checked={draft.success === value} onChange={() => setDraft((prev) => ({ ...prev, success: value }))} />
                      {label}
                    </Label>
                  ))}
                </fieldset>
              ) : open && (
                <FilterValueList
                  key={key}
                  field={key}
                  type={type}
                  dates={dates}
                  userKey={userKey}
                  history={history}
                  selected={draft[key] ?? []}
                  onToggle={(value) => setDraft((prev) => {
                    const selected = prev[key] ?? []
                    return { ...prev, [key]: selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value] }
                  })}
                />
              )}
            </section>
          </div>
          <DialogFooter className="grid shrink-0 grid-cols-2 border-t bg-muted/30 p-3 sm:flex">
            <Button type="button" variant="ghost" className="col-span-2 sm:mr-auto" onClick={() => setDraft({})}>Reset all</Button>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button type="submit">Apply filters</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function FilterValueList({ field, type, dates, userKey, history, selected, onToggle }: {
  field: HubLogFilterField
  type: HubLogType
  dates: HubLogDateRange
  userKey?: string
  history: boolean
  selected: string[]
  onToggle: (value: string) => void
}) {
  const options = useInfiniteQuery({
    queryKey: ['hub-log-filter-options', history, userKey, type, dates, field],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const params = { ...dates, field, after: pageParam }
      return history ? hubLogsService.listFilterOptions(type, params, signal, true) : hubLogsService.listFilterOptions(type, params, signal)
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 30_000,
    gcTime: 60_000,
  })

  const available = new Set(options.data?.pages.flatMap((page) => page.values))
  const values = [...selected.filter((value) => !available.has(value)), ...available]
  const atSelectionLimit = selected.length >= HUB_LOG_FILTER_SELECTION_LIMIT

  return (
    <div className="divide-y rounded-md border">
      {atSelectionLimit && <p className="p-3 text-sm text-muted-foreground">Up to {HUB_LOG_FILTER_SELECTION_LIMIT} selections per field.</p>}
      {values.map((value) => {
        const checked = selected.includes(value)
        return (
          <Label key={value} className="cursor-pointer p-3 hover:bg-muted/40 has-disabled:cursor-not-allowed has-disabled:opacity-60">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={checked}
              disabled={atSelectionLimit && !checked} onChange={() => onToggle(value)} />
            <span className="min-w-0 break-all">{value}</span>
          </Label>
        )
      })}
      {options.isPending && <p role="status" className="p-3 text-sm text-muted-foreground">Loading options…</p>}
      {options.isError && (
        <div className="space-y-2 p-3">
          <p role="alert" className="text-sm text-muted-foreground">
            {history ? hubLogErrorMessage(options.error) : 'Could not load options for this date range.'}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => void (options.isFetchNextPageError ? options.fetchNextPage() : options.refetch())}>Try again</Button>
        </div>
      )}
      {options.isSuccess && values.length === 0 && <p className="p-3 text-sm text-muted-foreground">No options in this date range.</p>}
      {options.hasNextPage && !options.isError && (
        <div className="p-2">
          <Button type="button" size="sm" variant="outline" onClick={() => void options.fetchNextPage()} disabled={options.isFetching}>
            {options.isFetchingNextPage ? 'Loading more…' : 'Load more'}
          </Button>
        </div>
      )}
    </div>
  )
}
