import { useEffect, useState, type CSSProperties } from 'react'
import { ChevronRight, Info } from 'lucide-react'
import timelineStyles from './order-timeline.module.css'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'

import { orderRecService } from '@/api/order-rec/order-rec.service'
import { vendorsService } from '@/api/vendors/vendors.service'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getOrderRecStatusColor } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export const Route = createFileRoute('/_navbarLayout/order-rec/workflow-new')({
  validateSearch: (search: Record<string, unknown>) => ({
    from: validDate(search.from),
    to: validDate(search.to),
  }),
  component: OrderWorkflow,
})

type Vendor = { _id: string; name: string; category: string; location: string; leadTime?: number | null; lastPlacedOrder?: string; vendor_order_frequency?: number | string }
type OrderComment = { _id?: string; author?: string; text?: string; timestamp?: string; photos?: string[] }
type Order = {
  _id: string
  integerId?: number
  filename?: string
  site: string
  vendor?: string | { _id: string }
  scanCategory?: string
  currentStatus?: string
  createdAt: string
  invoiceId?: string
  invoiceDate?: string
  statusHistory?: { status: string; timestamp?: string }[]
  comments?: OrderComment[]
}

const activeStages = ['Created', 'Completed', 'Placed', 'Delivered']
const historyStages = ['Invoice Received', 'Not Placed']
const dayMs = 86_400_000

function validDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && dateKey(parsed) === value ? value : undefined
}

function dateKey(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 10)
}

function weeksBetween(from: string, to: string) {
  const weeks: string[] = []
  const start = Date.parse(from)
  const monday = start - ((new Date(start).getUTCDay() + 6) % 7) * dayMs
  for (let week = monday; week <= Date.parse(to); week += 7 * dayMs) {
    weeks.push(dateKey(week))
  }
  return weeks
}
function formatDate(value?: string, time = false) {
  if (!value) return 'Unavailable'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Unavailable'
  return new Intl.DateTimeFormat('en-CA', {
    dateStyle: 'medium',
    ...(time ? { timeStyle: 'short' } : {}),
    ...(value.length === 10 ? { timeZone: 'UTC' } : {}),
  }).format(date)
}

function options(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

function Filter({ label, value, onChange, values }: {
  label: string
  value: string
  onChange: (value: string) => void
  values: string[]
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
      {label}
      <select className="border-input bg-background h-9 min-w-0 rounded-md border px-3 font-normal"
        value={value} onChange={event => onChange(event.target.value)}>
        <option value="">All</option>
        {values.map(option => <option key={option}>{option}</option>)}
      </select>
    </label>
  )
}

function OrderWorkflow() {
  const [view, setView] = useState<'active' | 'history'>('active')
  const [category, setCategory] = useState('')
  const [vendor, setVendor] = useState('')
  const [station, setStation] = useState('')
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const [cadence, setCadence] = useState('')
  const [vendorViewOpen, setVendorViewOpen] = useState(false)
  const now = Date.now()
  const searchDates = Route.useSearch()
  const navigate = Route.useNavigate()
  const today = dateKey(Date.now())
  const to = searchDates.to ?? today
  const from = searchDates.from ?? dateKey(Date.parse(to) - 7 * dayMs)
  const validRange = from <= to
  const weeks = validRange ? weeksBetween(from, to) : []

  useEffect(() => {
    if (!searchDates.from || !searchDates.to) {
      void navigate({ replace: true, search: (previous: Record<string, unknown>) => ({ ...previous, from, to }) })
    }
  }, [from, navigate, searchDates.from, searchDates.to, to])
  const [selection, setSelection] = useState<{ id: string; panel: Panel }>()

  const vendors = useQuery({
    queryKey: ['order-rec-workflow', 'vendors'],
    queryFn: () => vendorsService.list<Vendor[]>('order-rec.workflow', undefined, 'Vendors loaded for Order Rec workflow', 'orderRec.workflow'),
  })
  const locations = useQuery({
    queryKey: ['order-rec-workflow', 'locations'],
    queryFn: () => orderRecService.listWorkflowLocations(),
  })
  const weeklyQueries = useQueries({
    queries: weeks.map(week => {
      return {
        queryKey: ['order-rec-workflow', week],
        queryFn: () => orderRecService.workflow<Order[]>(week),
        staleTime: 60_000,
      }
    }),
  })

  const vendorRecords = vendors.data ?? []
  const vendorById = new Map(vendorRecords.map(record => [record._id, record]))
  const orderById = new Map(weeklyQueries.flatMap(query =>
    (query.data ?? []).filter(order => {
      const created = Date.parse(order.createdAt)
      return created >= Date.parse(from) && created < Date.parse(to) + dayMs
    }).map(order => [order._id, order] as const)))
  const orders = [...orderById.values()].map(order => {
    const vendorId = typeof order.vendor === 'object' ? order.vendor?._id : order.vendor
    const record = vendorId ? vendorById.get(vendorId) : undefined
    return {
      ...order,
      vendorName: record?.name.trim() || (vendorId ? 'Unknown vendor' : 'Awaiting vendor'),
      vendorRecord: record,
      category: record?.category || order.scanCategory || 'Uncategorized',
      status: order.currentStatus || 'Created',
    }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const categories = options([...vendorRecords.map(record => record.category), ...orders.map(order => order.category)])
  const stationNames = options([...(locations.data ?? []).map(location => location.stationName), ...orders.map(order => order.site)])
  const categoryVendors = vendorRecords.filter(record => !category || record.category === category)
  const categoryOrders = orders.filter(order => !category || order.category === category)
  const vendorNames = options([...categoryVendors.map(record => record.name.trim()), ...categoryOrders.map(order => order.vendorName)])
  const normalizedSearch = search.trim().toLowerCase()
  const matchingOrders = categoryOrders.filter(order =>
    (!vendor || order.vendorName === vendor) &&
    (!station || order.site === station) &&
    (!cadence || getCadence(order.vendorRecord, now)?.status === cadence) &&
    [order.integerId, order.filename, order.invoiceId, order.vendorName, order.site].some(
      value => String(value ?? '').toLowerCase().includes(normalizedSearch),
    ),
  )
  const viewOrders = matchingOrders.filter(order => historyStages.includes(order.status) === (view === 'history'))
  const visibleOrders = viewOrders.filter(order => !stage || order.status === stage)
  const selected = orders.find(order => order._id === selection?.id)
  const stages = view === 'active' ? activeStages : historyStages
  const queries = [vendors, locations, ...weeklyQueries]
  const pending = queries.some(query => query.isPending)
  const failures = queries.filter(query => query.isError)

  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Order Rec workflow</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Orders created between the selected dates, inclusive (UTC).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setVendorViewOpen(true)}>Vendor cadence</Button>
          <Button asChild variant="outline"><Link to="/order-rec/workflow">Open station grid</Link></Button>
        </div>
      </header>

      <section aria-label="Order filters" className="bg-card grid gap-4 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className="grid gap-1.5 text-sm font-medium">
          From date
          <Input type="date" value={from} max={to} onChange={event => {
            const value = validDate(event.target.value)
            if (value) void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, from: value, to }) })
          }} />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          To date
          <Input type="date" value={to} min={from} onChange={event => {
            const value = validDate(event.target.value)
            if (value) void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, from, to: value }) })
          }} />
        </label>
        <Filter label="Category" value={category} values={categories} onChange={value => {
          setCategory(value)
          setVendor('')
        }} />
        <Filter label="Vendor" value={vendor} values={vendorNames} onChange={setVendor} />
        <Filter label="Station" value={station} values={stationNames} onChange={setStation} />
        <Filter label="Vendor due status" value={cadence} values={cadenceStatuses} onChange={setCadence} />
        <label className="grid gap-1.5 text-sm font-medium">
          Search orders
          <Input placeholder="Order or invoice number" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Order view" className="flex gap-2">
          {(['active', 'history'] as const).map(option => (
            <Button key={option} variant={view === option ? 'default' : 'outline'} aria-pressed={view === option}
              onClick={() => { setView(option); setStage('') }}>
              {option === 'active' ? 'Active' : 'History'}
            </Button>
          ))}
        </div>

      </div>

      {!validRange && <p role="alert" className="text-destructive text-sm">From date must be on or before To date.</p>}
      {failures.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
          Some order or filter data could not be loaded. Results may be incomplete.
          <Button variant="outline" size="sm" onClick={() => failures.forEach(query => void query.refetch())}>Retry</Button>
        </div>
      )}
      {pending && <p role="status" className="text-muted-foreground text-sm">Loading workflow data…</p>}

      <section aria-label="Filter by pipeline stage" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {['', ...stages].map(status => (
          <button key={status} type="button" aria-pressed={stage === status} onClick={() => setStage(status)}
            className={`rounded-lg border p-3 text-left focus-visible:ring-2 focus-visible:ring-ring ${stage === status ? 'border-primary bg-primary/10' : 'bg-card hover:bg-muted'}`}>
            <span className="flex items-center gap-2 text-sm font-medium">
              {status && <span aria-hidden="true" className="size-2.5 rounded-full border"
                style={{ backgroundColor: getOrderRecStatusColor(status) }} />}
              {status || 'All stages'}
            </span>
            <span className="mt-1 block text-xl font-semibold tabular-nums">
              {status ? viewOrders.filter(order => order.status === status).length : viewOrders.length}
            </span>
          </button>
        ))}
      </section>

      <div className="bg-card overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[1020px] text-left text-sm">
          <caption className="sr-only">{view === 'active' ? 'Active orders' : 'Order history'}</caption>
          <thead className="bg-muted/60 text-muted-foreground">
            <tr>
              {['Order', 'Vendor', 'Station', 'Status', 'Created', 'Vendor cadence', 'Actions'].map(heading => (
                <th key={heading} scope="col" className="px-4 py-3 font-medium">
                  {heading}{heading === 'Vendor cadence' && <LeadTimeHelp />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleOrders.map(order => (
              <tr key={order._id} className="border-t hover:brightness-95" style={{ backgroundColor: 'color-mix(in srgb, ' + getOrderRecStatusColor(order.status) + ' 24%, var(--background))' }}>
                <td className="px-4 py-3">
                  <button type="button" className="text-primary text-left font-medium hover:underline"
                    onClick={() => setSelection({ id: order._id, panel: 'preview' })}>
                    {order.integerId != null ? `#${order.integerId}` : order.filename || order._id}
                  </button>
                </td>
                <td className="px-4 py-3">{order.vendorName}
                  <div className="text-muted-foreground text-xs">{order.category}</div>
                </td>
                <td className="px-4 py-3">{order.site}</td>
                <td className="px-4 py-3">
                  <button type="button" className="whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold text-slate-950 hover:underline"
                    style={{ backgroundColor: getOrderRecStatusColor(order.status) }}
                    onClick={() => setSelection({ id: order._id, panel: 'status' })}>{order.status}</button>
                  <div className="text-muted-foreground mt-1 whitespace-nowrap text-xs">
                    {formatDate(order.statusHistory?.find(event => event.status === order.status)?.timestamp, true)}
                  </div>
                </td>
                <td className="px-4 py-3 whitespace-nowrap">{formatDate(order.createdAt)}</td>
                <td className="px-4 py-3"><Cadence vendor={order.vendorRecord} now={now} /></td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setSelection({ id: order._id, panel: 'history' })}>
                      History & comments{order.comments?.length ? ' (' + order.comments.length + ')' : ''}
                    </Button>

                  </div>
                </td>
              </tr>
            ))}
            {!visibleOrders.length && !pending && (
              <tr><td colSpan={7} className="text-muted-foreground p-8 text-center">No matching orders in the selected date range.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {vendorViewOpen && (
        <VendorCadenceDialog vendors={vendorRecords} now={now} initialCadence={cadence}
          loading={vendors.isPending} failed={vendors.isError} onRetry={() => void vendors.refetch()}
          onClose={() => setVendorViewOpen(false)} />
      )}
      {selected && selection && (
        <OrderDialog key={selected._id + selection.panel} order={selected} panel={selection.panel}
          vendorName={selected.vendorName} onClose={() => setSelection(undefined)} />
      )}
    </main>
  )
}

type Panel = 'preview' | 'status' | 'history'
type OrderPreview = {
  categories?: { _id: string; name: string; items?: {
    _id: string; itemName: string; gtin: string; image_url?: string; itemsToOrder?: number; casesToOrder?: number
  }[] }[]
}
const nextStatuses: Record<string, string[]> = {
  Completed: ['Not Placed', 'Placed'],
  Placed: ['Delivered'],
  Delivered: ['Invoice Received'],
}
const titles: Record<Panel, string> = {
  preview: 'Order preview', status: 'Update status', history: 'Order history',
}

const cadenceStatuses = ['Overdue', 'Due now', 'Upcoming']

function getCadence(vendor: Vendor | undefined, now: number) {
  const frequency = Number(vendor?.vendor_order_frequency) * 7
  const placed = Date.parse(vendor?.lastPlacedOrder ?? '')
  const dueAt = placed + frequency * dayMs
  if (frequency <= 0 || !Number.isFinite(dueAt)) return undefined

  const elapsed = Math.max(0, Math.floor((now - placed) / dayMs))
  const overdueDays = Math.floor((now - dueAt) / dayMs)
  if (overdueDays > 0) return { status: 'Overdue', label: overdueDays + 'd overdue', dueAt, frequency, elapsed }
  if (now >= dueAt) return { status: 'Due now', label: 'Due now', dueAt, frequency, elapsed }
  return { status: 'Upcoming', label: 'Due in ' + Math.ceil((dueAt - now) / dayMs) + 'd', dueAt, frequency, elapsed }
}

function LeadTimeHelp() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label="Lead time" className="ml-1 inline-flex align-middle">
          <Info aria-hidden="true" className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent>Lead time</TooltipContent>
    </Tooltip>
  )
}

function Cadence({ vendor, now }: { vendor?: Vendor; now: number }) {
  if (!vendor) return <span className="text-muted-foreground">Unavailable</span>
  const cadence = getCadence(vendor, now)
  const frequency = Number(vendor.vendor_order_frequency) * 7
  return (
    <div className="space-y-1 whitespace-nowrap text-xs tabular-nums">
      <p><span className="text-muted-foreground">Last placed</span> {vendor.lastPlacedOrder ? formatDate(vendor.lastPlacedOrder) : '—'}</p>
      <div className="flex items-center gap-1.5">
        {vendor.leadTime != null && <span>LT {Math.round(vendor.leadTime)}d</span>}
        {cadence ? (
          <span className={'rounded-full px-1.5 py-0.5 font-medium ' + (cadence.status === 'Upcoming' ? 'bg-emerald-100 text-emerald-900' : 'bg-red-100 text-red-900')}
            title={cadence.elapsed + ' days elapsed · ' + cadence.frequency + '-day order cycle'}>
            {cadence.label}
            <span className="sr-only">{'. ' + cadence.elapsed + ' days elapsed on a ' + cadence.frequency + '-day order cycle.'}</span>
          </span>
        ) : frequency > 0 && <span className="text-muted-foreground">Cycle {frequency}d</span>}
      </div>
    </div>
  )
}

function VendorCadenceDialog({ vendors, now, initialCadence, loading, failed, onRetry, onClose }: {
  vendors: Vendor[]; now: number; initialCadence: string; loading: boolean; failed: boolean
  onRetry: () => void; onClose: () => void
}) {
  const [status, setStatus] = useState(initialCadence)
  const [sort, setSort] = useState('due-first')
  const rows = vendors.map(vendor => ({ vendor, cadence: getCadence(vendor, now) }))
    .filter(row => !status || row.cadence?.status === status)
    .sort((a, b) => {
      const byVendor = a.vendor.name.localeCompare(b.vendor.name)
      const byStation = a.vendor.location.localeCompare(b.vendor.location)
      if (sort === 'vendor') return byVendor || byStation
      if (sort === 'station') return byStation || byVendor
      if (!a.cadence || !b.cadence) return Number(!a.cadence) - Number(!b.cadence) || byVendor || byStation
      const byDue = a.cadence.dueAt - b.cadence.dueAt
      return (sort === 'due-last' ? -byDue : byDue) || byVendor || byStation
    })

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <header className="space-y-1.5 pr-6">
          <DialogTitle>Vendor cadence</DialogTitle>
          <DialogDescription>Review ordering schedules by vendor and station.</DialogDescription>
        </header>
        <div className="grid grid-cols-2 gap-3">
          <Filter label="Due status" value={status} values={cadenceStatuses} onChange={setStatus} />
          <label className="grid gap-1.5 text-sm font-medium">
            Sort by
            <select className="border-input bg-background h-9 rounded-md border px-3" value={sort}
              onChange={event => setSort(event.target.value)}>
              <option value="due-first">Due date · earliest</option>
              <option value="due-last">Due date · latest</option>
              <option value="vendor">Vendor · A–Z</option>
              <option value="station">Station · A–Z</option>
            </select>
          </label>
        </div>
        {loading && <p role="status">Loading vendors…</p>}
        {failed && <div role="alert" className="flex items-center gap-2">Vendor data could not be loaded.
          <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
        </div>}
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted">
              <tr>
                <th scope="col" className="px-3 py-2">Vendor</th>
                <th scope="col" className="px-3 py-2">Station</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Cadence <LeadTimeHelp /></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ vendor }) => (
                <tr key={vendor._id} className="border-t">
                  <td className="px-3 py-2">{vendor.name}</td>
                  <td className="px-3 py-2">{vendor.location}</td>
                  <td className="px-3 py-2"><Cadence vendor={vendor} now={now} /></td>
                </tr>
              ))}
              {!rows.length && !loading && !failed && (
                <tr><td colSpan={3} className="text-muted-foreground px-3 py-6 text-center">No vendor and station pairs match.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  )
}
function OrderDialog({ order, panel, vendorName, onClose }: {
  order: Order; panel: Panel; vendorName: string; onClose: () => void
}) {
  const client = useQueryClient()
  const [status, setStatus] = useState('')
  const [openedComment, setOpenedComment] = useState<OrderComment>()
  const [comment, setComment] = useState('')
  const [reasonSaved, setReasonSaved] = useState(false)
  const [invoiceId, setInvoiceId] = useState(order.invoiceId ?? '')
  const [invoiceDate, setInvoiceDate] = useState(order.invoiceDate ?? '')
  const transitions = order.vendor ? (nextStatuses[order.currentStatus ?? 'Created'] ?? []) : []
  const preview = useQuery({
    queryKey: ['order-rec-preview', order._id],
    queryFn: () => orderRecService.get<OrderPreview>(order._id),
    enabled: panel === 'preview',
  })
  const save = useMutation({
    mutationFn: async () => {
      if (panel === 'history' || (status === 'Not Placed' && !reasonSaved)) {
        await orderRecService.addComment<Order>(order, { text: comment.trim() }, 'order-rec.workflow')
        if (panel === 'status') setReasonSaved(true)
      }
      if (panel === 'status') {
        await orderRecService.updateStatus<Order>(order, {
          status,
          ...(status === 'Invoice Received' ? { invoiceId: invoiceId.trim(), invoiceDate } : {}),
        })
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['order-rec-workflow'] }),
    onSuccess: () => {
      setComment('')
      if (panel === 'status') onClose()
    },
  })
  const valid = panel === 'history' ? Boolean(comment.trim()) : transitions.includes(status) &&
    (status !== 'Not Placed' || reasonSaved || Boolean(comment.trim())) &&
    (status !== 'Invoice Received' || Boolean(invoiceId.trim() && invoiceDate))

  return (
    <>
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose() }}>
      <DialogContent className={'max-h-[90dvh] overflow-y-auto ' + (panel === 'preview' ? 'sm:max-w-5xl' : panel === 'history' ? 'sm:max-w-xl' : '')}>
        <header className="space-y-1 pr-6">
          <DialogTitle>{titles[panel]} · {order.integerId != null ? '#' + order.integerId : order.filename || order._id}</DialogTitle>
          <DialogDescription>{vendorName} · {order.site} · {order.currentStatus || 'Created'}</DialogDescription>
        </header>
        {panel === 'preview' && (
          <>
            {preview.isPending && <p role="status">Loading order items…</p>}
            {preview.isError && <div role="alert" className="space-y-2">
              <p>{preview.error.message}</p><Button variant="outline" onClick={() => void preview.refetch()}>Retry</Button>
            </div>}
            {preview.data && !preview.data.categories?.some(group => group.items?.length) && <p>No order items recorded.</p>}
            {preview.data?.categories?.filter(group => group.items?.length).map(group => (
              <section key={group._id} className="space-y-2">
                <h2 className="font-semibold">{group.name}</h2>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {group.items?.map(item => (
                    <li key={item._id} className="flex items-center gap-3 rounded-md border p-2 text-sm">
                      {item.image_url
                        ? <img src={item.image_url} alt="" loading="lazy" className="bg-muted size-16 shrink-0 rounded object-contain" />
                        : <span className="bg-muted grid size-16 shrink-0 place-items-center rounded text-xs">No image</span>}
                      <div className="min-w-0 break-words">
                        <p className="font-medium">{item.itemName || item.gtin}</p>
                        <p className="text-muted-foreground">{item.itemsToOrder ?? 0} units · {item.casesToOrder ?? 0} cases</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
        {panel === 'history' && <OrderTimeline order={order} onComment={setOpenedComment} />}
        {(panel === 'history' || panel === 'status') && (
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault()
            if (valid && !save.isPending) save.mutate()
          }}>
            {panel === 'status' && (transitions.length > 0 ? (
              <label className="grid gap-1.5 text-sm font-medium">
                Next status
                <select className="border-input bg-background h-9 rounded-md border px-3" value={status}
                  disabled={save.isPending || reasonSaved} onChange={event => { save.reset(); setStatus(event.target.value) }}>
                  <option value="">Select status</option>
                  {transitions.map(option => <option key={option}>{option}</option>)}
                </select>
              </label>
            ) : <p className="text-muted-foreground text-sm">
              {!order.vendor ? 'Assign a vendor before updating the status.' :
                (order.currentStatus ?? 'Created') === 'Created' ? 'The store must complete this order first.' :
                'This order has reached its final status.'}
            </p>)}
            {(panel === 'history' || status === 'Not Placed') && (
              <label className="grid gap-1.5 text-sm font-medium">
                {panel === 'history' ? 'New comment' : 'Reason for not placing the order'}
                <textarea required rows={3} value={comment} disabled={save.isPending || reasonSaved}
                  onChange={event => setComment(event.target.value)} className="border-input bg-background rounded-md border p-2" />
              </label>
            )}
            {status === 'Invoice Received' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-medium">Invoice ID
                  <Input required value={invoiceId} disabled={save.isPending} onChange={event => setInvoiceId(event.target.value)} />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">Invoice date
                  <Input required type="date" value={invoiceDate} disabled={save.isPending} onChange={event => setInvoiceDate(event.target.value)} />
                </label>
              </div>
            )}
            {save.isError && <p role="alert" className="text-destructive text-sm">
              {reasonSaved ? 'The reason was saved. Retry to update the status. ' : ''}{save.error.message}
            </p>}
            {(panel === 'history' || transitions.length > 0) && (
              <Button type="submit" disabled={!valid || save.isPending}>
                {save.isPending ? 'Saving…' : panel === 'history' ? 'Add comment' : 'Save status'}
              </Button>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
    {openedComment && (
      <Dialog open onOpenChange={open => { if (!open) setOpenedComment(undefined) }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogTitle>Order comment</DialogTitle>
          <DialogDescription>{openedComment.author || 'Unknown author'} · {formatDate(openedComment.timestamp, true)}</DialogDescription>
          <p className="whitespace-pre-wrap break-words text-sm">{openedComment.text}</p>
          {openedComment.photos?.filter(Boolean).map((photo, index) => (
            <img key={index} src={commentPhoto(photo)} alt={'Comment attachment ' + (index + 1)}
              className="bg-muted max-h-[65dvh] w-full rounded-md object-contain" loading="lazy" />
          ))}
        </DialogContent>
      </Dialog>
    )}
    </>
  )
}

function commentPhoto(photo: string) {
  return '/cdn/download/' + encodeURIComponent(photo)
}

function OrderTimeline({ order, onComment }: { order: Order; onComment: (comment: OrderComment) => void }) {
  const milestones = order.statusHistory ?? []
  const events = [
    ...(!milestones.some(event => event.status === 'Created')
      ? [{ status: 'Created', timestamp: order.createdAt }] : []),
    ...milestones.map(event => ({
      ...event,
      timestamp: event.timestamp || (event.status === 'Created' ? order.createdAt : undefined),
    })),
  ].map((event, index) => ({ ...event, kind: 'status' as const, key: 'status-' + index }))
  const timeline = [
    ...events,
    ...(order.comments ?? []).map((entry, index) => ({
      kind: 'comment' as const, key: 'comment-' + (entry._id ?? index), timestamp: entry.timestamp, entry,
    })),
  ].sort((a, b) => (a.timestamp ? Date.parse(a.timestamp) || Infinity : Infinity) -
    (b.timestamp ? Date.parse(b.timestamp) || Infinity : Infinity))

  return (
    <section aria-label="Order activity" className="max-h-[48dvh] space-y-3 overflow-y-auto overscroll-contain px-1 py-2">
      <ol className="text-sm">
        {timeline.map((event, index) => {
          const isStatus = event.kind === 'status'
          const color = isStatus ? getOrderRecStatusColor(event.status) : 'var(--muted-foreground)'
          const delay = Math.round(index * Math.min(105, 780 / Math.max(1, timeline.length - 1)))
          const follows = index < timeline.length - 1
          return (
            <li key={event.key} className={timelineStyles.row}
              style={{ '--milestone-color': color, '--event-delay': delay + 'ms' } as CSSProperties}>
              <div aria-hidden="true" className={timelineStyles.rail}>
                {follows && <span className={timelineStyles.connector} />}
                <span className={timelineStyles.marker} />
              </div>
              <div className={timelineStyles.event}>
                {isStatus ? (
                  <div className="bg-card rounded-lg border px-3 py-2.5">
                    <p className="font-semibold">{event.status}</p>
                    <time className="text-muted-foreground mt-0.5 block text-xs tabular-nums" dateTime={event.timestamp}>
                      {formatDate(event.timestamp, true)}
                    </time>
                  </div>
                ) : (
                  <button type="button" onClick={() => onComment(event.entry)}
                    className="bg-muted/40 hover:bg-muted focus-visible:ring-ring w-full rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:ring-2">
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium">{event.entry.author || 'Unknown author'}</span>
                        <time className="text-muted-foreground mt-0.5 block text-xs tabular-nums" dateTime={event.timestamp}>
                          {formatDate(event.timestamp, true)}
                        </time>
                      </span>
                      <ChevronRight aria-hidden="true" className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                    </span>
                    <span className="text-muted-foreground mt-1 block break-words">
                      {[...(event.entry.text || '')].slice(0, 20).join('') || 'View comment'}
                      {[...(event.entry.text || '')].length > 20 ? '…' : ''}
                    </span>
                    {!!event.entry.photos?.length && (
                      <span className="mt-2 flex flex-wrap items-center gap-1.5">
                        {event.entry.photos.filter(Boolean).slice(0, 3).map((photo, photoIndex) => (
                          <img key={photoIndex} src={commentPhoto(photo)} alt={'Attachment preview ' + (photoIndex + 1)}
                            className="bg-muted size-10 rounded-md border object-cover" loading="lazy" />
                        ))}
                        {event.entry.photos.length > 3 && <span className="text-muted-foreground text-xs">+{event.entry.photos.length - 3}</span>}
                      </span>
                    )}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      {order.invoiceId && <p className="text-muted-foreground pl-11 text-xs">Invoice {order.invoiceId} · {formatDate(order.invoiceDate)}</p>}
    </section>
  )
}

