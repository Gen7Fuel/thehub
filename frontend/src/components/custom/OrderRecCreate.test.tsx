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
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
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
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(figures().getByText('Days on hand')).toBeInTheDocument()
      expect(figures().getByText('37.6 days')).toBeInTheDocument()
      expect(figures().getByText('Based on 3.2 units sold per day over the last 30 days.')).toBeInTheDocument()
      expect(figures().getByText('Case quantity')).toBeInTheDocument()
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(figures().getByText('Cost of item')).toBeInTheDocument()
      expect(figures().getByText('$1.8333 each')).toBeInTheDocument()
      expect(figures().getByText('$44.00 per case')).toBeInTheDocument()
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('shows loaders while reporting continues and applies the cap to the latest quantity', async () => {
      let resolveDetails!: (value: Response) => void
      const details = new Promise<Response>(resolve => { resolveDetails = resolve })
      const base = { ...item, packsPerCarton: null, cartonsPerCase: null }
      vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...base, metricsPending: true }))))
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(figures().getAllByText('Loading…')).toHaveLength(3)
      expect(figures().queryByText('Unavailable')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeDisabled()
      scan()
      await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(screen.getByRole('spinbutton')).toHaveValue('3')
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('metrics=background'))).toHaveLength(1)
      await act(async () => { resolveDetails(response({ ...base, metricsAvailable: true, caseQuantity: 12,
        unitCost: 4.5, daysOnHand: 8, orderLimit: { maxCases: 2, targetDays: 28, reorderPointDays: 14, minimumOneCase: false } })) })
      expect(figures().getByText('8 days')).toBeInTheDocument()
      expect(figures().getByText('12 units')).toBeInTheDocument()
      expect(figures().getByText('$4.50 each')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('2')
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
    })

    it('keeps the item book case quantity and falls back after a failed reporting request', async () => {
      let rejectDetails!: (error: Error) => void
      const details = new Promise<Response>((_, reject) => { rejectDetails = reject })
      vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...item, metricsPending: true }))))
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(figures().getAllByText('Loading…')).toHaveLength(2)
      expect(figures().getByText('24 units')).toBeInTheDocument()
      await act(async () => { rejectDetails(new Error('Request timed out')) })
      expect(figures().getAllByText('Unavailable')).toHaveLength(2)
      expect(figures().getByText('Sales data could not be loaded. Scan again to retry.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeEnabled()
    })

    it('cancels an in-flight lookup on removal and discards its late response', async () => {
      let resolveDetails!: (value: Response) => void
      const details = new Promise<Response>(resolve => { resolveDetails = resolve })
      const fetcher = vi.fn((url: string, _init?: RequestInit) => url.includes('metrics=background')
        ? details : Promise.resolve(response({ ...item, metricsPending: true })))
      vi.stubGlobal('fetch', fetcher)
      render(<OrderRecCreate />)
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
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(figures().getByText('No recent sales')).toBeInTheDocument()
      expect(figures().getByText('Nothing sold in the last 30 days.')).toBeInTheDocument()
    })
    it('shows unavailable figures, keeps the item usable, and falls back to the item book packing', async () => {
      withFigures({ metricsAvailable: false, caseQuantity: null, unitCost: null, caseCost: null, daysOnHand: null, avgDailySales: null, noRecentSales: false })
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(figures().getAllByText('Unavailable')).toHaveLength(2)
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(figures().getByText('Sales data could not be loaded. Scan again to retry.')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('1')
    })
    it('still opens a draft saved before these figures existed', async () => {
      sessionStorage.setItem('order-rec-scan:store-user:Rankin', JSON.stringify({ items: [{ ...item, quantity: 2 }] }))
      render(<OrderRecCreate />)
      await loaded()
      expect(figures().getByText('Days on hand')).toBeInTheDocument()
      expect(figures().getByText('24 units')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton')).toHaveValue('2')
    })
  })

  describe('ordering limit', () => {
    const limited = (maxCases: number, extra: Record<string, unknown> = {}) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      response({ ...item, metricsAvailable: true, orderLimit: { maxCases, targetDays: 28, reorderPointDays: 14, minimumOneCase: false, ...extra } })))
    const box = () => screen.getByRole('spinbutton')

    it('tells the store the most it can order and stops the quantity there', async () => {
      limited(2)
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(screen.getByText('Maximum 2 cases: reaches the 28-day target stock.')).toBeInTheDocument()
      fireEvent.click(screen.getByLabelText('Increase Coffee'))
      expect(box()).toHaveValue('2')
      expect(screen.getByLabelText('Increase Coffee')).toBeDisabled()
      fireEvent.change(box(), { target: { value: '9' } })
      expect(box()).toHaveValue('2')
      expect(box()).toHaveAttribute('aria-valuemax', '2')
    })
    it('stops repeat scans at the limit and says so', async () => {
      limited(2)
      render(<OrderRecCreate />)
      scan()
      await loaded()
      scan()
      await waitFor(() => expect(box()).toHaveValue('2'))
      scan()
      await waitFor(() => expect(screen.getByText('Coffee scanned. Limit reached: at most 2 cases can be ordered.')).toBeInTheDocument())
      expect(box()).toHaveValue('2')
    })
    it('explains an item that is already at its target and cannot be ordered', async () => {
      limited(0)
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(box()).toHaveValue('0')
      expect(screen.getByText('Already at its 28-day target stock: no cases can be ordered. Remove this item.')).toBeInTheDocument()
      expect(screen.queryByText('Increase the quantity or remove this item before saving.')).not.toBeInTheDocument()
      expect(screen.getByLabelText('Increase Coffee')).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Create order rec' })).toBeDisabled()
    })
    it('explains the one-case minimum for an item below its reorder point', async () => {
      limited(1, { minimumOneCase: true })
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(screen.getByText('Maximum 1 case: below its reorder point, but one case is more than the 28-day target stock.')).toBeInTheDocument()
    })
    it('does not limit an item without a limit', async () => {
      render(<OrderRecCreate />)
      scan()
      await loaded()
      fireEvent.change(box(), { target: { value: '50' } })
      expect(box()).toHaveValue('50')
      expect(screen.queryByText(/Maximum/)).not.toBeInTheDocument()
    })
    it('lets head office go past the limit, with a recorded-override warning', async () => {
      auth.user.access.orderRec = { value: true, scanToOrder: true, workflow: true } as typeof auth.user.access.orderRec
      limited(2)
      render(<OrderRecCreate />)
      scan()
      await loaded()
      expect(screen.getByText(/Head office can order more/)).toBeInTheDocument()
      fireEvent.change(box(), { target: { value: '5' } })
      expect(box()).toHaveValue('5')
      expect(screen.getByText(/Over the limit of 2 cases \(28-day target stock\)\. Allowed because you are head office; the override is recorded\./)).toBeInTheDocument()
    })
    it('shows the server message when a save is refused for being over the limit', async () => {
      limited(2)
      render(<OrderRecCreate />)
      scan()
      await loaded()
      vi.mocked(fetch).mockResolvedValueOnce(response({ message: 'Over the ordering limit: Coffee (maximum 2 cases, you entered 2).' }, 409))
      fireEvent.click(screen.getByRole('button', { name: 'Create order rec' }))
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Over the ordering limit: Coffee/))
      expect(screen.getByText('Coffee')).toBeInTheDocument()
    })
  })

  it('puts the latest scan first and highlights it, including repeat scans', async () => {
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
    scan()
    scan()
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    resolve(response(item))
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('shows unknown barcode errors without adding a row', async () => {
    vi.mocked(fetch).mockResolvedValue(response({ message: 'No item found for this barcode at this store.' }, 404))
    render(<OrderRecCreate />)
    scan()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/No item found/))
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
  })

  it('blocks invalid input and zero quantities from being submitted', async () => {
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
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
    expect(JSON.parse(init!.body as string)).toEqual({ site: 'Rankin', items: [{ id: 7, quantity: 1 }] })
  })

  it('keeps the draft after a failed save and restores it after remounting', async () => {
    const view = render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
    scannerKeys(document.body, '012345678905', terminator)
    await loaded()
    expect(screen.getByLabelText('UPC barcode')).toHaveValue('012345678905')
    expect(screen.getByLabelText('UPC barcode')).not.toHaveFocus()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('automatically adds a scan without an Enter or Tab suffix', async () => {
    render(<OrderRecCreate />)
    scannerKeys(document.body)
    await loaded()
    expect(screen.getByLabelText('UPC barcode')).toHaveValue('012345678905')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('scans while editing a quantity without inserting barcode digits into it', async () => {
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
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
    render(<OrderRecCreate />)
    scan()
    await loaded()
    const quantity = screen.getByRole('spinbutton')
    quantity.focus()
    fireEvent.paste(quantity, { clipboardData: { getData: () => '012345678905' } })
    await waitFor(() => expect(quantity).toHaveValue('2'))
    expect(quantity).toHaveFocus()
  })

  it('keeps consecutive rapid scans in order and does not add twice for a trailing Enter', async () => {
    render(<OrderRecCreate />)
    scannerKeys(document.body, '012345678905', 'Enter')
    fireEvent.keyDown(document.body, { key: 'Enter' })
    scannerKeys(document.body, '012345678905', 'Tab')
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue('2'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('removes scanner listeners on leaving the page', async () => {
    const view = render(<OrderRecCreate />)
    view.unmount()
    scannerKeys(document.body, '012345678905', 'Enter')
    expect(fetch).not.toHaveBeenCalled()
  })
})
