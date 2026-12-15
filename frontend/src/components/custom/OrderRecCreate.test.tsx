import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OrderRecCreate } from './OrderRecCreate'

const { navigate, auth } = vi.hoisted(() => ({
  navigate: vi.fn(),
  auth: { user: { id: 'store-user', location: 'Rankin', email: 'store@example.com', access: { orderRec: { value: true, scanToOrder: true } } } },
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('@/context/SiteContext', () => ({ useSite: () => ({ selectedSite: '' }) }))
vi.mock('@/api/order-rec/order-rec.service', () => ({
  orderRecService: {
    lookupScanItem: async (site: string, upc: string, metrics?: string, signal?: AbortSignal) => {
      const query = new URLSearchParams({ site, upc })
      if (metrics) query.set('metrics', metrics)
      const response = await fetch(`/api/order-rec/scan/item?${query}`, {
        headers: { 'X-Required-Permission': 'orderRec.scanToOrder' },
        signal,
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message)
      return data
    },
    listScanVendors: async (site: string, signal?: AbortSignal) => {
      const response = await fetch(`/api/order-rec/scan/vendors?${new URLSearchParams({ site })}`, {
        headers: { 'X-Required-Permission': 'orderRec.scanToOrder' },
        signal,
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message)
      return data
    },
    createScan: async (input: unknown) => {
      const response = await fetch('/api/order-rec/scan', {
        method: 'POST', body: JSON.stringify(input),
        headers: { 'X-Required-Permission': 'orderRec.scanToOrder' },
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message)
      return data
    },
  },
}))
vi.mock('@/components/custom/sitePicker', () => ({
  SitePicker: ({ value, onValueChange }: any) => <select aria-label="Store" value={value} onChange={e => onValueChange(e.target.value)}><option>Rankin</option><option>Other store</option></select>,
}))

const item = { id: 7, gtin: '00012345678905', upc: '012345678905', itemName: 'Coffee',
  categoryNumber: '100', onHandQty: 12.5, packsPerCarton: 6, cartonsPerCase: 4, lastInventoryDate: '2026-10-26', imageUrl: null, active: true }
const response = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as Response
const scan = (code = '012345678905', key = 'Enter') => {
  const textbox = screen.getByLabelText('UPC barcode')
  fireEvent.change(textbox, { target: { value: code } })
  fireEvent.keyDown(textbox, { key })
}
const scannerKeys = (target: HTMLElement, code = '012345678905', terminator?: string) => {
  for (const key of code) fireEvent.keyDown(target, { key })
  if (terminator) fireEvent.keyDown(target, { key: terminator })
}
const vendors = [{ id: '507f1f77bcf86cd799439011', name: 'Core-Mark' }, { id: '507f1f77bcf86cd799439012', name: 'Acme Snacks' }]
const chooseCategory = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
// Most tests are about scanning, which only starts once a category has been chosen.
const renderReady = (category = 'FN') => {
  const view = render(<OrderRecCreate />)
  chooseCategory(category)
  return view
}
const loaded = () => waitFor(() => expect(screen.getByText('Coffee')).toBeInTheDocument(), { timeout: 5000 })

describe('Scan to Order', () => {
  beforeEach(() => {
    cleanup()
    vi.clearAllMocks()
    auth.user.access.orderRec = { value: true, scanToOrder: true }
    sessionStorage.clear()
    localStorage.setItem('token', 'test-token')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(item)))
  })
  afterEach(() => cleanup())

  it('blocks direct access without the scanner permission before mounting the editor', () => {
    auth.user.access.orderRec.scanToOrder = false
    render(<OrderRecCreate />)
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have access to Scan to Order.')
    expect(screen.queryByLabelText('UPC barcode')).not.toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })

  it('blocks access when the parent module is denied', () => {
    auth.user.access.orderRec.value = false
    render(<OrderRecCreate />)
    expect(screen.getByRole('alert')).toHaveTextContent(/do not have access/)
    expect(screen.queryByLabelText('UPC barcode')).not.toBeInTheDocument()
  })

  it('shows the scanner prompt only while the UPC textbox is focused', () => {
    renderReady()
    expect(screen.queryByText('Scan a barcode using the handheld scanner.')).not.toBeInTheDocument()
    const input = screen.getByLabelText('UPC barcode')
    fireEvent.focus(input)
    expect(screen.getByText('Scan a barcode using the handheld scanner.')).toBeInTheDocument()
    fireEvent.blur(input)
    expect(screen.queryByText('Scan a barcode using the handheld scanner.')).not.toBeInTheDocument()
    expect(screen.getByText('Handheld scanner ready. You can keep editing quantities.')).toBeInTheDocument()
    expect(input).toHaveAttribute('inputmode', 'none')
  })

  it('adds inventory data, increments repeat scans, edits quantities, and removes rows', async () => {
    renderReady()
    scan()
    await loaded()
    expect(screen.getByText('12.5')).toBeInTheDocument()
    expect(within(screen.getByLabelText('Item figures')).getByText('24 units')).toBeInTheDocument()
    expect(screen.getByText(`Inventory as of ${new Date(item.lastInventoryDate).toLocaleDateString(undefined, { timeZone: 'UTC' })}`)).toBeInTheDocument()
    expect(screen.getByRole('spinbutton')).toHaveValue('1')
    scan()
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
    expect(screen.getAllByText('Coffee')).toHaveLength(1)
    fireEvent.click(screen.getByLabelText('Increase Coffee'))
    expect(screen.getByRole('spinbutton')).toHaveValue('3')
    fireEvent.click(screen.getByLabelText('Decrease Coffee'))
    expect(screen.getByRole('spinbutton')).toHaveValue('2')
    fireEvent.click(screen.getByLabelText('Remove Coffee'))
    expect(screen.queryByText('Coffee')).not.toBeInTheDocument()
  })

  describe('item figures', () => {
    const figures = () => within(screen.getByLabelText('Item figures'))
    const withFigures = (extra: Record<string, unknown>) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...item, ...extra })))

    it('shows days on hand, case quantity and cost of item', async () => {
      withFigures({ metricsAvailable: true, caseQuantity: 24, unitCost: 1.8333, caseCost: 44, daysOnHand: 37.6, avgDailySales: 3.17, noRecentSales: false })
      renderReady()
      scan()
      await loaded()
      expect(figures().getByText('Days on hand')).toBeInTheDocument()
      expect(figures().getByText('37.6 days')).toBeInTheDocument()
      expect(figures().getByText('Based on 3.2 units sold per day.')).toBeInTheDocument()
      expect(figures().getByText('Case quantity')).toBeInTheDocument()
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(figures().getByText('Cost of item')).toBeInTheDocument()
      expect(figures().getByText('$1.8333 each')).toBeInTheDocument()
      expect(figures().getByText('$44.00 per case')).toBeInTheDocument()
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('shows loaders while reporting continues and warns without changing the latest quantity', async () => {
      let resolveDetails!: (value: Response) => void
      const details = new Promise<Response>(resolve => { resolveDetails = resolve })
      const base = { ...item, packsPerCarton: null, cartonsPerCase: null }
      vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...base, metricsPending: true }))))
      renderReady()
      scan()
      await loaded()
      expect(figures().getAllByText('Loading…')).toHaveLength(3)
      expect(figures().queryByText('Unavailable')).not.toBeInTheDocument()
      expect(screen.getByText('Loading suggested limit…')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
      scan()
      await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(screen.getByRole('spinbutton')).toHaveValue('3')
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('metrics=background'))).toHaveLength(1)
      await act(async () => { resolveDetails(response({ ...base, metricsAvailable: true, caseQuantity: 12,
        unitCost: 4.5, daysOnHand: 8, suggestedLimit: { maxCases: 2, targetDays: 10, leadTimeDays: 3 } })) })
      expect(figures().getByText('8 days')).toBeInTheDocument()
      expect(figures().getByText('12 units')).toBeInTheDocument()
      expect(figures().getByText('$4.50 each')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('3')
      expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
    })

    it('keeps the item book case quantity and falls back after a failed reporting request', async () => {
      let rejectDetails!: (error: Error) => void
      const details = new Promise<Response>((_, reject) => { rejectDetails = reject })
      vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...item, metricsPending: true }))))
      renderReady()
      scan()
      await loaded()
      expect(figures().getAllByText('Loading…')).toHaveLength(2)
      expect(figures().getByText('24 units')).toBeInTheDocument()
      await act(async () => { rejectDetails(new Error('Request timed out')) })
      expect(figures().getAllByText('Unavailable')).toHaveLength(2)
      expect(figures().getByText('Sales data could not be loaded. Scan again to retry.')).toBeInTheDocument()
      expect(screen.getByText('Limit unavailable')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
    })

    it('cancels an in-flight lookup on removal and discards its late response', async () => {
      let resolveDetails!: (value: Response) => void
      const details = new Promise<Response>(resolve => { resolveDetails = resolve })
      const fetcher = vi.fn((url: string, _init?: RequestInit) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...item, metricsPending: true })))
      vi.stubGlobal('fetch', fetcher)
      renderReady()
      scan()
      await loaded()
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
      const signal = fetcher.mock.calls[1][1]?.signal
      fireEvent.click(screen.getByLabelText('Remove Coffee'))
      expect(signal?.aborted).toBe(true)
      await act(async () => { resolveDetails(response({ ...item, metricsAvailable: true, unitCost: 4.5 })) })
      expect(screen.queryByText('Coffee')).not.toBeInTheDocument()
    })
    it('says so when nothing sold recently, instead of showing a number', async () => {
      withFigures({ metricsAvailable: true, caseQuantity: 24, unitCost: 2, caseCost: 48, daysOnHand: null, avgDailySales: 0, noRecentSales: true })
      renderReady()
      scan()
      await loaded()
      expect(figures().getByText('No recent sales')).toBeInTheDocument()
      expect(figures().getByText('Nothing sold in the reporting period.')).toBeInTheDocument()
    })
    it('shows unavailable figures, keeps the item usable, and falls back to the item book packing', async () => {
      withFigures({ metricsAvailable: false, caseQuantity: null, unitCost: null, caseCost: null, daysOnHand: null, avgDailySales: null, noRecentSales: false })
      renderReady()
      scan()
      await loaded()
      expect(figures().getAllByText('Unavailable')).toHaveLength(2)
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(figures().getByText('Sales data could not be loaded. Scan again to retry.')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('1')
    })
    it('still opens a draft saved before these figures existed', async () => {
      sessionStorage.setItem('order-rec-scan:store-user:Rankin', JSON.stringify({ items: [{ ...item, quantity: 2 }] }))
      renderReady()
      await loaded()
      expect(figures().getByText('Days on hand')).toBeInTheDocument()
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('2')
    })
  })

  describe('suggested ordering limit', () => {
    const limited = (maxCases: number) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      response({ ...item, metricsAvailable: true, suggestedLimit: { maxCases, targetDays: 10, leadTimeDays: 3 } })))
    const box = () => screen.getByRole('spinbutton')

    it('shows the suggestion and updates the warning on buttons, typed input, and keyboard edits', async () => {
      limited(2)
      renderReady()
      scan()
      await loaded()
      expect(screen.getByText('Suggested limit: 2 cases.')).toBeInTheDocument()
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(box()).toHaveValue('2')
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(box()).toHaveValue('3')
      expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument()
      fireEvent.click(screen.getByLabelText('Decrease Coffee'))
      expect(screen.getByText('Suggested limit: 2 cases.')).toBeInTheDocument()
      fireEvent.change(box(), { target: { value: '9' } })
      expect(box()).toHaveValue('9')
      expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument()
      fireEvent.change(box(), { target: { value: '2' } })
      fireEvent.keyDown(box(), { key: 'ArrowUp' })
      expect(box()).toHaveValue('3')
      expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument()
      expect(box()).toHaveAttribute('aria-valuemax', '99999')
    })
    it('keeps incrementing on repeat scans and warns as soon as the suggestion is exceeded', async () => {
      let resolveDetails!: (value: Response) => void
      const details = new Promise<Response>(resolve => { resolveDetails = resolve })
      const initial = { ...item, metricsAvailable: true, suggestedLimit: { maxCases: 2, targetDays: 10, leadTimeDays: 3 } }
      const fetcher = vi.fn((url: string) => url.includes('metrics=background')
        ? details
        : Promise.resolve(response({ ...item, metricsPending: true, suggestedLimit: null })))
      fetcher.mockResolvedValueOnce(response(initial))
      vi.stubGlobal('fetch', fetcher)
      renderReady()
      scan()
      await loaded()
      scan()
      await waitFor(() => expect(box()).toHaveValue('2'))
      scan()
      await waitFor(() => expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument())
      expect(box()).toHaveValue('3')
      await act(async () => { resolveDetails(response({ ...initial, suggestedLimit: { ...initial.suggestedLimit, maxCases: 4 } })) })
      expect(screen.getByText('Suggested limit: 4 cases.')).toBeInTheDocument()
      expect(box()).toHaveValue('3')
    })
    it('treats zero as a valid suggestion and allows a whole case to be ordered', async () => {
      limited(0)
      renderReady()
      scan()
      await loaded()
      expect(box()).toHaveValue('1')
      expect(screen.getByText('Above the suggested limit of 0 cases.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
      fireEvent.click(screen.getByLabelText('Decrease Coffee'))
      expect(screen.getByText('Suggested limit: 0 cases.')).toBeInTheDocument()
    })
    it('shows an unavailable suggestion and ignores a legacy hard cap in a saved draft', async () => {
      sessionStorage.setItem('order-rec-scan:store-user:Rankin', JSON.stringify({ items: [
        { ...item, quantity: 2, orderLimit: { maxCases: 2 } },
      ] }))
      renderReady()
      await loaded()
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(box()).toHaveValue('3')
      expect(screen.getByText('Limit unavailable')).toBeInTheDocument()
    })
    it('submits an above-suggestion quantity for a store user', async () => {
      limited(2)
      renderReady()
      scan()
      await loaded()
      fireEvent.change(box(), { target: { value: '5' } })
      expect(screen.getByText('Above the suggested limit of 2 cases.')).toBeInTheDocument()
      vi.mocked(fetch).mockResolvedValueOnce(response({ _id: 'new-order' }, 201))
      fireEvent.click(screen.getByRole('button', { name: 'Create order rec' }))
      await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/order-rec/$id', params: { id: 'new-order' } }))
      const [, init] = vi.mocked(fetch).mock.calls[1]
      expect(JSON.parse(init!.body as string)).toEqual({ site: 'Rankin', category: 'FN', items: [{ id: 7, quantity: 5 }] })
    })
  })

  it('puts the latest scan first and highlights it, including repeat scans', async () => {
    renderReady()
    scan()
    await loaded()
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...item, id: 8, itemName: 'Tea', upc: '012345678906' }))
    scan('012345678906')
    await waitFor(() => expect(screen.getByText('Tea')).toBeInTheDocument())
    const list = screen.getByRole('list', { name: 'Items to order' })
    let rows = within(list).getAllByRole('listitem')
    expect(within(rows[0]).getByRole('heading')).toHaveTextContent('Tea')
    expect(within(rows[0]).getByText('Last scanned')).toBeInTheDocument()
    expect(within(rows[1]).queryByText('Last scanned')).not.toBeInTheDocument()

    scan()
    await waitFor(() => expect(within(within(list).getAllByRole('listitem')[0]).getByRole('heading')).toHaveTextContent('Coffee'))
    rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByRole('spinbutton')).toHaveValue('2')
    expect(within(rows[0]).getByText('Last scanned')).toBeInTheDocument()
    expect(within(rows[1]).getByRole('heading')).toHaveTextContent('Tea')
    expect(within(rows[1]).queryByText('Last scanned')).not.toBeInTheDocument()
  })

  it('accepts a scanner Tab terminator and keeps focus in the textbox', async () => {
    renderReady()
    const input = screen.getByLabelText('UPC barcode')
    input.focus()
    scan('012345678905', 'Tab')
    await loaded()
    expect(input).toHaveFocus()
    expect(input).toHaveValue('012345678905')
  })

  it('queues quick scans while a lookup is still in progress', async () => {
    let resolve!: (value: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    renderReady()
    scan()
    scan()
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    resolve(response(item))
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('shows unknown barcode errors without adding a row', async () => {
    vi.mocked(fetch).mockResolvedValue(response({ message: 'No item found for this barcode at this store.' }, 404))
    renderReady()
    scan()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/No item found/))
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
  })

  it('blocks invalid input and zero quantities from being submitted', async () => {
    renderReady()
    scan('ABC123')
    expect(fetch).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/6 to 14 digits/)
    scan()
    await loaded()
    fireEvent.click(screen.getByLabelText('Decrease Coffee'))
    expect(screen.getByRole('button', { name: 'Create order rec' })).toBeDisabled()
    expect(screen.getByLabelText('Decrease Coffee')).toBeDisabled()
    expect(screen.getByLabelText('Store')).toBeDisabled()
  })

  it('saves only item IDs and quantities, then opens the created order', async () => {
    renderReady()
    scan()
    await loaded()
    expect(screen.queryByLabelText('Vendor')).not.toBeInTheDocument()
    expect(screen.getByText('Head office will select the vendor after you submit.')).toBeInTheDocument()
    vi.mocked(fetch).mockResolvedValueOnce(response({ _id: 'new-order' }, 201))
    fireEvent.click(screen.getByRole('button', { name: 'Create order rec' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/order-rec/$id', params: { id: 'new-order' } }))
    const [url, init] = vi.mocked(fetch).mock.calls[1]
    expect(url).toBe('/api/order-rec/scan')
    expect(init!.headers).toMatchObject({ 'X-Required-Permission': 'orderRec.scanToOrder' })
    expect(JSON.parse(init!.body as string)).toEqual({ site: 'Rankin', category: 'FN', items: [{ id: 7, quantity: 1 }] })
  })

  it('keeps the draft after a failed save and restores it after remounting', async () => {
    const view = renderReady()
    scan()
    await loaded()
    vi.mocked(fetch).mockResolvedValueOnce(response({ message: 'Unable to create this order.' }, 500))
    fireEvent.click(screen.getByRole('button', { name: 'Create order rec' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Unable to create/))
    expect(screen.getByText('Coffee')).toBeInTheDocument()
    view.unmount()
    render(<OrderRecCreate />)
    expect(screen.getByText('Coffee')).toBeInTheDocument()
    expect(screen.queryByLabelText('Vendor')).not.toBeInTheDocument()
  })

  it.each(['Enter', 'Tab'])('automatically adds a scan ending in %s without focusing UPC', async terminator => {
    renderReady()
    scannerKeys(document.body, '012345678905', terminator)
    await loaded()
    expect(screen.getByLabelText('UPC barcode')).toHaveValue('012345678905')
    expect(screen.getByLabelText('UPC barcode')).not.toHaveFocus()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('automatically adds a scan without an Enter or Tab suffix', async () => {
    renderReady()
    scannerKeys(document.body)
    await loaded()
    expect(screen.getByLabelText('UPC barcode')).toHaveValue('012345678905')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('scans while editing a quantity without inserting barcode digits into it', async () => {
    renderReady()
    scan()
    await loaded()
    fireEvent.click(screen.getByLabelText('Increase Coffee'))
    const quantity = screen.getByRole('spinbutton') as HTMLInputElement
    quantity.focus()
    quantity.select()
    vi.mocked(fetch).mockResolvedValueOnce(response({ ...item, id: 8, itemName: 'Tea', upc: '012345678906' }))
    scannerKeys(quantity, '012345678906', 'Enter')
    await waitFor(() => expect(screen.getByText('Tea')).toBeInTheDocument())
    expect(quantity).toHaveValue('2')
    expect(quantity).toHaveFocus()
    expect(screen.getByLabelText('UPC barcode')).toHaveValue('012345678906')
  })

  it('allows ordinary keyboard quantity editing, caret insertion, and arrow keys', async () => {
    renderReady()
    scan()
    await loaded()
    const quantity = screen.getByRole('spinbutton') as HTMLInputElement
    const user = userEvent.setup({ delay: 100 })
    quantity.focus()
    quantity.select()
    await user.keyboard('42')
    await waitFor(() => expect(quantity).toHaveValue('42'))
    quantity.setSelectionRange(1, 1)
    await user.keyboard('3')
    await waitFor(() => expect(quantity).toHaveValue('432'))
    await user.keyboard('{ArrowUp}')
    expect(quantity).toHaveValue('433')
    await user.keyboard('{ArrowDown}')
    expect(quantity).toHaveValue('432')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('accepts a barcode pasted by a scanner while a quantity has focus', async () => {
    renderReady()
    scan()
    await loaded()
    const quantity = screen.getByRole('spinbutton')
    quantity.focus()
    fireEvent.paste(quantity, { clipboardData: { getData: () => '012345678905' } })
    await waitFor(() => expect(quantity).toHaveValue('2'))
    expect(quantity).toHaveFocus()
  })

  it('keeps consecutive rapid scans in order and does not add twice for a trailing Enter', async () => {
    renderReady()
    scannerKeys(document.body, '012345678905', 'Enter')
    fireEvent.keyDown(document.body, { key: 'Enter' })
    scannerKeys(document.body, '012345678905', 'Tab')
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('removes scanner listeners on leaving the page', async () => {
    const view = renderReady()
    view.unmount()
    scannerKeys(document.body, '012345678905', 'Enter')
    expect(fetch).not.toHaveBeenCalled()
  })

  describe('category and vendor setup', () => {
    const vendorsOk = () => vi.mocked(fetch).mockImplementation(((url: string) =>
      Promise.resolve(String(url).includes('/scan/vendors') ? response(vendors) : response(item))) as typeof fetch)
    const chooseVendor = (name: string) => fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: vendors.find(v => v.name === name)!.id } })
    const storageKey = 'order-rec-scan:store-user:Rankin'
    const lineItem = { ...item, quantity: 1 }

    it('offers exactly Vapes, Cannabis, Convenience, GRE, FN and Quota', () => {
      render(<OrderRecCreate />)
      expect(screen.getAllByRole('radio').map(radio => (radio as HTMLInputElement).value)).toEqual(['Vapes', 'Cannabis', 'Convenience', 'GRE', 'FN', 'Quota'])
      expect(screen.queryByRole('radio', { name: 'Cigarettes' })).not.toBeInTheDocument()
    })

    it('does not allow scanning until a category is chosen', () => {
      render(<OrderRecCreate />)
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
      expect(screen.getByText('Choose a category to start scanning.', { selector: '#order-scan-status' })).toBeInTheDocument()
      scannerKeys(document.body, '012345678905', 'Enter')
      expect(fetch).not.toHaveBeenCalled()
      expect(screen.queryByRole('combobox', { name: 'Vendor' })).not.toBeInTheDocument()
    })

    it.each(['Vapes', 'Cannabis', 'GRE', 'FN', 'Quota'])('starts scanning straight away for %s, without asking for a vendor', async category => {
      render(<OrderRecCreate />)
      chooseCategory(category)
      expect(screen.getByLabelText('UPC barcode')).toBeEnabled()
      expect(screen.queryByLabelText('Vendor', { selector: 'select' })).not.toBeInTheDocument()
      expect(screen.getByText('Head office will select the vendor after you submit.')).toBeInTheDocument()
      scan()
      await loaded()
      expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/scan/vendors'), expect.anything())
    })

    it('asks for a Convenience vendor from this store\'s list and only then allows scanning', async () => {
      vendorsOk()
      render(<OrderRecCreate />)
      chooseCategory('Convenience')
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
      await waitFor(() => expect(screen.getByRole('option', { name: 'Core-Mark' })).toBeInTheDocument())
      expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/order-rec/scan/vendors?site=Rankin')
      expect(screen.getByText('Choose a vendor to start scanning.', { selector: '#order-scan-status' })).toBeInTheDocument()
      scannerKeys(document.body, '012345678905', 'Enter')
      expect(fetch).toHaveBeenCalledTimes(1)
      chooseVendor('Core-Mark')
      expect(screen.getByLabelText('UPC barcode')).toBeEnabled()
      scan()
      await loaded()
    })

    it('saves the category and vendor ID with the order', async () => {
      vendorsOk()
      renderReady('Convenience')
      await waitFor(() => expect(screen.getByRole('option', { name: 'Acme Snacks' })).toBeInTheDocument())
      chooseVendor('Acme Snacks')
      scan()
      await loaded()
      vi.mocked(fetch).mockImplementation((() => Promise.resolve(response({ _id: 'new-order' }, 201))) as typeof fetch)
      fireEvent.click(screen.getByRole('button', { name: 'Create order rec' }))
      await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/order-rec/$id', params: { id: 'new-order' } }))
      const [, init] = vi.mocked(fetch).mock.calls.at(-1)!
      expect(JSON.parse(init!.body as string)).toEqual({ site: 'Rankin', category: 'Convenience', vendorId: vendors[1].id, items: [{ id: 7, quantity: 1 }] })
    })

    it('forgets the vendor when the category changes away from Convenience', async () => {
      vendorsOk()
      render(<OrderRecCreate />)
      chooseCategory('Convenience')
      await waitFor(() => expect(screen.getByRole('option', { name: 'Core-Mark' })).toBeInTheDocument())
      chooseVendor('Core-Mark')
      chooseCategory('Quota')
      expect(screen.queryByLabelText('Vendor', { selector: 'select' })).not.toBeInTheDocument()
      chooseCategory('Convenience')
      await waitFor(() => expect(screen.getByLabelText('Vendor')).toHaveValue(''))
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
    })

    it('locks the category and vendor while the order has items', async () => {
      vendorsOk()
      render(<OrderRecCreate />)
      chooseCategory('Convenience')
      await waitFor(() => expect(screen.getByRole('option', { name: 'Core-Mark' })).toBeInTheDocument())
      chooseVendor('Core-Mark')
      expect(screen.getByRole('radio', { name: 'FN' })).toBeEnabled()
      scan()
      await loaded()
      expect(screen.getByRole('radio', { name: 'FN' })).toBeDisabled()
      expect(screen.getByLabelText('Vendor')).toBeDisabled()
      expect(screen.getByText('Store, category and vendor are locked while this order has items.')).toBeInTheDocument()
      fireEvent.click(screen.getByLabelText('Remove Coffee'))
      expect(screen.getByRole('radio', { name: 'FN' })).toBeEnabled()
    })

    it('locks the setup while a lookup is still pending', async () => {
      let resolve!: (value: Response) => void
      renderReady('Quota')
      vi.mocked(fetch).mockImplementationOnce(() => new Promise(done => { resolve = done }))
      scan()
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      expect(screen.getByRole('radio', { name: 'Vapes' })).toBeDisabled()
      resolve(response(item))
      await loaded()
    })

    it('restores the category and vendor with a saved draft', async () => {
      sessionStorage.setItem(storageKey, JSON.stringify({ items: [lineItem], category: 'Convenience', vendor: vendors[0] }))
      vendorsOk()
      render(<OrderRecCreate />)
      expect(screen.getByRole('radio', { name: 'Convenience' })).toBeChecked()
      expect(screen.getByLabelText('Vendor')).toHaveValue(vendors[0].id)
      expect(screen.getByText('Coffee')).toBeInTheDocument()
      expect(screen.getByLabelText('UPC barcode')).toBeEnabled()
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      expect(screen.getByLabelText('Vendor')).toHaveValue(vendors[0].id)
    })

    it('asks again when the saved vendor is no longer offered for the store', async () => {
      sessionStorage.setItem(storageKey, JSON.stringify({ items: [lineItem], category: 'Convenience', vendor: { id: '507f1f77bcf86cd799439099', name: 'Gone Vendor' } }))
      vendorsOk()
      render(<OrderRecCreate />)
      await waitFor(() => expect(screen.getByLabelText('Vendor')).toHaveValue(''))
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeDisabled()
      expect(screen.getByText(/no longer available for this store/)).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: 'Convenience' })).toBeEnabled()
    })

    it('keeps a draft saved before categories existed and asks for a category before it can be saved', () => {
      sessionStorage.setItem(storageKey, JSON.stringify({ items: [lineItem] }))
      render(<OrderRecCreate />)
      expect(screen.getByText('Coffee')).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: 'FN' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeDisabled()
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
      chooseCategory('FN')
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
    })

    it.each([
      ['an unknown category', { category: 'Cigarettes' }],
      ['a vendor with a non-Convenience category', { category: 'FN', vendor: vendors[0] }],
      ['a malformed vendor ID', { category: 'Convenience', vendor: { id: 'x', name: 'Bad' } }],
    ])('ignores a saved draft setup with %s', async (_label, setup) => {
      sessionStorage.setItem(storageKey, JSON.stringify({ items: [lineItem], ...setup }))
      vendorsOk()
      render(<OrderRecCreate />)
      expect(screen.queryByRole('radio', { name: 'Cigarettes' })).not.toBeInTheDocument()
      if (setup.category === 'FN') expect(screen.queryByLabelText('Vendor', { selector: 'select' })).not.toBeInTheDocument()
      else expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
    })

    it('lets the store retry when vendors cannot be loaded', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(response({ message: 'Unable to load vendors.' }, 500))
      render(<OrderRecCreate />)
      chooseCategory('Convenience')
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Vendors could not be loaded.'))
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
      vendorsOk()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(screen.getByRole('option', { name: 'Core-Mark' })).toBeInTheDocument())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('says so when the store has no Convenience vendors', async () => {
      vi.mocked(fetch).mockResolvedValue(response([]))
      render(<OrderRecCreate />)
      chooseCategory('Convenience')
      await waitFor(() => expect(screen.getByText(/No Convenience vendors are set up for this store/)).toBeInTheDocument())
      expect(screen.getByLabelText('UPC barcode')).toBeDisabled()
    })
  })
})
