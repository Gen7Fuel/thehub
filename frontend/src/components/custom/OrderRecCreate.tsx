import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Barcode, Check, LoaderCircle, Minus, Package, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SitePicker } from '@/components/custom/sitePicker'
import { useAuth } from '@/context/AuthContext'
import { useSite } from '@/context/SiteContext'
import { useHandheldScanner } from '@/lib/useHandheldScanner'
import { orderRecService } from '@/api/order-rec/order-rec.service'

interface ScannedItem {
  id: number
  gtin: string
  upc: string
  itemName: string
  categoryNumber: string
  onHandQty: number | null
  packsPerCarton: number | null
  cartonsPerCase: number | null
  lastInventoryDate: string | null
  imageUrl: string | null
  active: boolean
  // Added figures. Optional because a draft saved before they existed has none.
  caseQuantity?: number | null
  unitCost?: number | null
  caseCost?: number | null
  daysOnHand?: number | null
  avgDailySales?: number | null
  noRecentSales?: boolean
  metricsAvailable?: boolean
  // Most cases a store may order (target days of stock). Absent or null: no limit for this item.
  orderLimit?: { maxCases: number; targetDays: number; reorderPointDays: number | null; minimumOneCase: boolean } | null
  quantity: number
}

interface Draft { items: ScannedItem[] }
type ScanLookup = Omit<ScannedItem, 'quantity'> & { metricsPending?: boolean }

const MAX_CASES = 99999
// Head office (who can assign vendors) may order past a limit; the server enforces the same rule.
const limitFor = (item: Pick<ScannedItem, 'orderLimit'>, headOffice: boolean) =>
  headOffice || !item.orderLimit ? MAX_CASES : item.orderLimit.maxCases
const cases = (count: number) => `${count} ${count === 1 ? 'case' : 'cases'}`

function LimitNote({ item, headOffice }: { item: ScannedItem; headOffice: boolean }) {
  const limit = item.orderLimit
  if (!limit) return null
  const target = `${limit.targetDays}-day target stock`
  if (headOffice && item.quantity > limit.maxCases) {
    return <p className="mt-2 text-sm text-amber-700">Over the limit of {cases(limit.maxCases)} ({target}). Allowed because you are head office; the override is recorded.</p>
  }
  if (limit.maxCases === 0) {
    return <p className="mt-2 text-sm text-amber-700">Already at its {target}: no cases can be ordered. Remove this item.</p>
  }
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {limit.minimumOneCase
        ? `Maximum ${cases(1)}: below its reorder point, but one case is more than the ${target}.`
        : `Maximum ${cases(limit.maxCases)}: reaches the ${target}.`}
      {headOffice ? ' Head office can order more.' : ''}
    </p>
  )
}

const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', minimumFractionDigits: 2, maximumFractionDigits: 4 })
const count = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 1 })
const cents = (value: number) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(value)

function LoadingFigure() {
  return <span className="inline-flex items-center gap-1.5 text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />Loading…</span>
}

function ItemFigures({ item, loading }: { item: ScannedItem; loading: boolean }) {
  const caseQuantity = item.caseQuantity ?? (item.packsPerCarton && item.cartonsPerCase ? item.packsPerCarton * item.cartonsPerCase : null)
  const unavailable = item.metricsAvailable === false
  let days = 'Unavailable'
  let basis: string | null = null
  if (item.daysOnHand != null) {
    days = `${count.format(item.daysOnHand)} ${item.daysOnHand === 1 ? 'day' : 'days'}`
    if (item.avgDailySales != null) basis = `Based on ${count.format(item.avgDailySales)} units sold per day over the last 30 days.`
  } else if (item.noRecentSales) {
    days = 'No recent sales'
    basis = 'Nothing sold in the last 30 days.'
  } else if (item.onHandQty == null) {
    basis = 'On-hand quantity is unavailable.'
  } else if (unavailable) {
    basis = 'Sales data could not be loaded. Scan again to retry.'
  }
  return (
    <dl className="mt-3 grid grid-cols-1 gap-2 border-t pt-3 text-sm min-[400px]:grid-cols-3" aria-label="Item figures" aria-busy={loading}>
      <div>
        <dt className="text-xs text-muted-foreground">Days on hand</dt>
        <dd className="font-semibold">{loading ? <LoadingFigure /> : days}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Case quantity</dt>
        <dd className="font-semibold">{caseQuantity ? `${count.format(caseQuantity)} units` : loading ? <LoadingFigure /> : 'Unavailable'}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Cost of item</dt>
        <dd className="font-semibold">{loading ? <LoadingFigure /> : item.unitCost != null ? `${money.format(item.unitCost)} each` : 'Unavailable'}</dd>
        {!loading && item.caseCost != null && <dd className="text-xs text-muted-foreground">{cents(item.caseCost)} per case</dd>}
      </div>
      {!loading && basis && <p className="text-xs text-muted-foreground min-[400px]:col-span-3">{basis}</p>}
    </dl>
  )
}
export function OrderRecCreate() {
  const { user } = useAuth()
  const { selectedSite } = useSite()
  const navigate = useNavigate()
  const [site, setSite] = useState(selectedSite || user?.location || '')
  if (!user?.access?.orderRec?.value || user.access.orderRec.scanToOrder !== true) {
    return <p className="p-6" role="alert">You do not have access to Scan to Order.</p>
  }
  // A separate keyed editor prevents requests or drafts crossing store boundaries.
  return <OrderRecScanEditor key={`${user?.id}:${site}`} site={site} setSite={setSite} navigate={navigate} />
}

function OrderRecScanEditor({ site, setSite, navigate }: {
  site: string
  setSite: (site: string) => void
  navigate: ReturnType<typeof useNavigate>
}) {
  const { user } = useAuth()
  const headOffice = user?.access?.orderRec?.workflow === true
  const storageKey = `order-rec-scan:${user?.id || user?.email}:${site}`
  const [draft, setDraft] = useState<Draft>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
      if (saved && Array.isArray(saved.items) && saved.items.length <= 500 &&
          saved.items.every((item: ScannedItem) => item && Number.isSafeInteger(item.id) && typeof item.itemName === 'string' &&
            Number.isSafeInteger(item.quantity) && item.quantity >= 0 && item.quantity <= 99999)) return { items: saved.items }
    } catch { /* A damaged or unavailable cache must not prevent scanning. */ }
    return { items: [] }
  })
  const [upc, setUpc] = useState('')
  const [focused, setFocused] = useState(false)
  const [pending, setPending] = useState(0)
  const [loadingMetrics, setLoadingMetrics] = useState<ReadonlySet<number>>(() => new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [lastScannedId, setLastScannedId] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const queue = useRef(Promise.resolve())
  const metricsQueue = useRef(Promise.resolve())
  const metricsRequests = useRef(new Map<number, AbortController>())
  const submitting = useRef(false)
  const mounted = useRef(true)
  const latestDraft = useRef(draft)
  latestDraft.current = draft
  const { items } = draft
  const total = items.reduce((sum, item) => sum + item.quantity, 0)

  useEffect(() => {
    mounted.current = true
    const requests = metricsRequests.current
    return () => {
      mounted.current = false
      for (const request of requests.values()) request.abort()
      requests.clear()
    }
  }, [])

  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(draft)) } catch { /* Scanning still works without storage. */ }
  }, [draft, storageKey])

  useHandheldScanner({ enabled: !!site && !saving, upcInput: input, onScan: code => scan(code) })

  function finishMetrics(id: number) {
    metricsRequests.current.delete(id)
    setLoadingMetrics(current => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }

  function loadMetrics(id: number, code: string) {
    if (metricsRequests.current.has(id)) return
    const request = new AbortController()
    metricsRequests.current.set(id, request)
    setLoadingMetrics(current => new Set(current).add(id))
    // Serialize reporting queries without holding up the next item-book scan.
    metricsQueue.current = metricsQueue.current.then(async () => {
      if (request.signal.aborted) return
      let details: Partial<Omit<ScannedItem, 'quantity'>> = { metricsAvailable: false }
      try {
        const result = await orderRecService.lookupScanItem<ScanLookup>(site, code, 'background', request.signal)
        if (result.id === id && result.metricsAvailable === true) details = result
      } catch { /* Reporting failure leaves the item and any known figures usable. */ }
      if (!mounted.current || request.signal.aborted) return
      setDraft(current => ({ ...current, items: current.items.map(row => {
        if (row.id !== id) return row
        const updated = { ...row, ...details }
        return { ...updated, quantity: Math.min(row.quantity, limitFor(updated, headOffice)) }
      }) }))
      finishMetrics(id)
    })
  }

  function removeItem(id: number) {
    const request = metricsRequests.current.get(id)
    if (request) {
      request.abort()
      finishMetrics(id)
    }
    setDraft(current => ({ ...current, items: current.items.filter(row => row.id !== id) }))
  }

  function scan(barcode = upc) {
    const code = barcode.trim()
    if (!code || !site || submitting.current) return
    setUpc(code)
    setError('')
    setNotice('')
    if (!/^\d{6,14}$/.test(code) || !code.replace(/^0+/, '')) {
      setError('Enter a barcode containing 6 to 14 digits.')
      return
    }
    setPending(count => count + 1)
    // Keep the textbox available while slow lookups are queued in scan order.
    queue.current = queue.current.then(async () => {
      try {
        const { metricsPending, ...item } = await orderRecService.lookupScanItem<ScanLookup>(site, code, 'deferred')
        if (!mounted.current) return
        const existing = latestDraft.current.items.find(row => row.id === item.id)
        if (!existing && latestDraft.current.items.length >= 500) {
          setError('This order already has 500 items. Save it before starting another order.')
          return
        }
        const cap = limitFor(metricsPending && existing ? existing : item, headOffice)
        const wanted = existing ? existing.quantity + 1 : 1
        setDraft(current => {
          const existing = current.items.find(row => row.id === item.id)
          const updated = { ...(metricsPending ? existing : undefined), ...item }
          return {
            ...current,
            items: [
              { ...updated, quantity: Math.min(existing ? existing.quantity + 1 : 1, limitFor(updated, headOffice)) },
              ...current.items.filter(row => row.id !== item.id),
            ],
          }
        })
        if (metricsPending) loadMetrics(item.id, code)
        setLastScannedId(item.id)
        setNotice(wanted > cap
          ? `${item.itemName} scanned. Limit reached: at most ${cases(cap)} can be ordered.`
          : `${item.itemName} scanned.`)
      } catch (err) {
        if (mounted.current) setError(`${code}: ${err instanceof Error ? err.message : 'Lookup failed. Please scan again.'}`)
      } finally {
        if (mounted.current) setPending(count => count - 1)
      }
    })
  }

  function changeQuantity(id: number, quantity: number) {
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_CASES) return
    setDraft(current => ({
      ...current,
      // Stores cannot go past an item's limit; the server checks again when the order is saved.
      items: current.items.map(item => item.id === id ? { ...item, quantity: Math.min(quantity, limitFor(item, headOffice)) } : item),
    }))
  }

  async function save() {
    if (submitting.current || pending || metricsRequests.current.size) return
    if (!site || !items.length || items.some(item => item.quantity < 1)) {
      setError('Choose a store, and give every item a quantity of at least 1. Remove any unwanted rows.')
      return
    }
    submitting.current = true
    setSaving(true)
    setError('')
    try {
      const order = await orderRecService.createScan<
        { site: string; items: Array<{ id: number; quantity: number }> },
        { _id: string }
      >({ site, items: items.map(({ id, quantity }) => ({ id, quantity })) })
      setDraft({ items: [] })
      try { sessionStorage.removeItem(storageKey) } catch { /* Navigation can continue. */ }
      await navigate({ to: '/order-rec/$id', params: { id: order._id } })
    } catch (err) {
      setError(err instanceof Error && err.name === 'Error' ? err.message : 'Save could not be confirmed. Check List before trying again; your draft is still here.')
    } finally {
      submitting.current = false
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <main className="w-full max-w-2xl space-y-4 px-3 pb-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Scan to Order</h1>
        <p className="mt-1 text-sm text-muted-foreground">Build an order rec as you walk the store.</p>
      </header>

      <div className="grid grid-cols-1 gap-3 rounded-xl border p-3 min-[400px]:grid-cols-2">
        <fieldset disabled={items.length > 0 || pending > 0 || saving} className="min-w-0 space-y-1 disabled:opacity-60">
          <legend className="mb-1 text-sm font-medium">Store</legend>
          <SitePicker value={site} onValueChange={setSite} className="h-11 w-full" />
        </fieldset>
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">Vendor</p>
          <p className="text-sm font-semibold text-amber-700">Pending</p>
          <p className="text-xs text-muted-foreground">Head office will select the vendor after you submit.</p>
        </div>
        {items.length > 0 && <p className="text-xs text-muted-foreground min-[400px]:col-span-2">Store is locked while this order has items.</p>}
      </div>

      <section className="sticky top-16 z-[5] rounded-xl border bg-background p-3 shadow-sm" aria-label="Barcode scanner">
        <form onSubmit={event => { event.preventDefault(); scan(); input.current?.focus({ preventScroll: true }); input.current?.select() }}>
          <label htmlFor="order-upc" className="mb-2 flex items-center gap-2 text-sm font-semibold"><Barcode className="h-5 w-5" />UPC barcode</label>
          <div className="flex gap-2">
            <input ref={input} id="order-upc" value={upc} onChange={event => setUpc(event.target.value)}
              onFocus={event => { setFocused(true); event.target.select() }} onBlur={() => setFocused(false)}
              onKeyDown={event => {
                if ((event.key === 'Tab' || event.key === 'Enter') && upc.trim()) { event.preventDefault(); scan() }
              }}
              inputMode="none" autoComplete="off" autoCorrect="off" spellCheck={false}
              disabled={!site || saving} placeholder="Scan or enter UPC" aria-describedby="order-scan-status"
              className="h-12 w-full min-w-0 rounded-lg border bg-background px-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/30" />
            <Button type="submit" className="h-12" disabled={!site || !upc.trim() || saving}>Add</Button>
          </div>
        </form>
        <p id="order-scan-status" role="status" className={`mt-2 text-sm ${focused ? 'font-medium text-primary' : 'text-muted-foreground'}`}>
          {focused ? 'Scan a barcode using the handheld scanner.' : 'Handheld scanner ready. You can keep editing quantities.'}
        </p>
        {pending > 0 && <p className="mt-1 text-xs text-muted-foreground" role="status">Looking up {pending} scan{pending === 1 ? '' : 's'}…</p>}
        {notice && <p className="mt-1 text-xs text-muted-foreground" role="status">{notice}</p>}
        {error && <p className="mt-2 break-words text-sm text-destructive" role="alert">{error}</p>}
      </section>

      <div className="flex items-center justify-between gap-2 text-sm">
        <p><strong>{items.length}</strong> items · <strong>{total}</strong> cases to order</p>
        <Button variant="ghost" className="h-11" disabled={saving || !site} onClick={() => input.current?.focus()}>Scan next</Button>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-10 text-center">
          <Package className="mx-auto mb-3 h-9 w-9 text-muted-foreground" />
          <h2 className="font-semibold">Your order starts here</h2>
          <p className="mt-2 text-sm text-muted-foreground">Choose a store and scan your first item.</p>
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Items to order">
          {items.map(item => (
            <li key={item.id} className={`rounded-xl border p-4 shadow-sm transition-colors ${item.id === lastScannedId ? 'border-primary bg-primary/5 ring-1 ring-primary/20' : 'bg-card'}`}>
              {item.id === lastScannedId && <p className="mb-2 flex items-center gap-1 text-xs font-semibold text-primary"><Check className="h-3 w-3" />Last scanned</p>}
              <div className="flex items-start gap-3">
                {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" className="h-16 w-14 shrink-0 object-contain" />}
                <div className="min-w-0 flex-1">
                  <h2 className="break-words text-base font-bold text-primary">{item.itemName}</h2>
                  <p className="mt-1 break-all text-xs text-muted-foreground">UPC {item.upc}</p>
                  {!item.active && <p className="mt-1 text-xs text-amber-700">Inactive item</p>}
                </div>
                <Button variant="ghost" className="h-11 w-11 text-destructive" aria-label={`Remove ${item.itemName}`} disabled={saving}
                  onClick={() => removeItem(item.id)}><Trash2 /></Button>
              </div>
              <div className="my-3 rounded-lg bg-muted/50 p-3 text-sm">
                <p>On hand: <strong>{item.onHandQty ?? 'Unavailable'}</strong> units</p>
                <p className="mt-1 text-xs text-muted-foreground">{item.lastInventoryDate
                  ? `Inventory as of ${new Date(item.lastInventoryDate).toLocaleDateString(undefined, { timeZone: 'UTC' })}`
                  : 'Inventory date unavailable'}</p>
                <ItemFigures item={item} loading={loadingMetrics.has(item.id)} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={`quantity-${item.id}`} className="text-sm font-semibold">Cases to order</label>
                <div className="flex items-center rounded-lg border">
                  <Button variant="ghost" className="h-12 w-12 rounded-r-none" aria-label={`Decrease ${item.itemName}`} disabled={saving || item.quantity === 0}
                    onClick={() => changeQuantity(item.id, item.quantity - 1)}><Minus /></Button>
                  <input id={`quantity-${item.id}`} type="text" role="spinbutton" data-scan-quantity
                    aria-valuemin={0} aria-valuemax={limitFor(item, headOffice)} aria-valuenow={item.quantity} inputMode="numeric" pattern="[0-9]*"
                    value={item.quantity} disabled={saving} onChange={event => { if (event.target.value !== '') changeQuantity(item.id, Number(event.target.value)) }}
                    onKeyDown={event => {
                      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                        event.preventDefault()
                        changeQuantity(item.id, Math.max(0, Math.min(99999, item.quantity + (event.key === 'ArrowUp' ? 1 : -1))))
                      }
                    }}
                    className="h-12 w-16 border-x bg-transparent text-center text-lg font-bold" />
                  <Button variant="ghost" className="h-12 w-12 rounded-l-none" aria-label={`Increase ${item.itemName}`} disabled={saving || item.quantity >= limitFor(item, headOffice)}
                    onClick={() => changeQuantity(item.id, item.quantity + 1)}><Plus /></Button>
                </div>
              </div>
              <LimitNote item={item} headOffice={headOffice} />
              {item.quantity === 0 && item.orderLimit?.maxCases !== 0 && <p className="mt-2 text-sm text-destructive">Increase the quantity or remove this item before saving.</p>}
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-2 rounded-xl border bg-background p-3">
        <Button className="h-12 w-full text-base" disabled={saving || pending > 0 || loadingMetrics.size > 0 || !items.length || items.some(item => item.quantity < 1)} onClick={save}>
          <Check />{saving ? 'Creating order rec…' : 'Create order rec'}
        </Button>
        {loadingMetrics.size > 0 && <p className="text-center text-xs text-muted-foreground" role="status">Checking item figures and order limits before saving.</p>}
        <p className="text-center text-xs text-muted-foreground">Save to the existing order rec review workflow. This does not place an order.</p>
      </div>
    </main>
  )
}
