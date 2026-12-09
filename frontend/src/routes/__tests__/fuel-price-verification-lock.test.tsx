import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense, type ComponentType } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Route } from '../_navbarLayout'
import type { FuelPriceVerificationPayload } from '@/api/fuel-pricing/fuel-pricing.types'

const { check, upload, verify, listeners } = vi.hoisted(() => ({
  check: vi.fn(),
  upload: vi.fn(),
  verify: vi.fn(),
  listeners: new Map<string, (value?: unknown) => void>(),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: { component: ComponentType }) => ({ options }),
  Outlet: () => null,
  useNavigate: () => vi.fn(),
}))
vi.mock('@/api/fuel-pricing/fuel-pricing.service', () => ({
  fuelPricingService: { checkPendingVerification: check, verifyPriceReceipt: verify },
}))
vi.mock('@/lib/utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/utils')>(),
  uploadBase64Image: upload,
}))
vi.mock('@/api/notifications/notifications.service', () => ({
  notificationsService: { pollUnreadSummary: async () => ({ unreadCount: 0 }) },
}))
vi.mock('@/lib/websocket', () => ({
  getSocket: () => ({
    on: (event: string, listener: (value?: unknown) => void) => listeners.set(event, listener),
    off: (event: string) => listeners.delete(event),
  }),
}))
vi.mock('@/components/custom/navbar', () => ({ default: () => null }))
vi.mock('@/components/custom/MaintenanceBanner', () => ({ default: () => null }))
vi.mock('@/components/custom/FuelPriceTicker', () => ({ default: () => null }))
vi.mock('@/components/custom/OfflineBanner', () => ({ OfflineBanner: () => null }))

afterEach(() => {
  localStorage.removeItem('token')
  vi.resetAllMocks()
})

it('restores an unresolved receipt after remount and closes only after verification clears', async () => {
  const pending: FuelPriceVerificationPayload = {
    locationId: 'test-site', stationName: 'Test Lab', hasInfonet: true, hasStructuralChanges: true,
    changedGrades: [{ gradeId: 'MID', label: 'Mid Grade', color: '#60a5fa', oldPrice: 1.635, newPrice: 1.632 }],
    unchangedGrades: [],
  }
  localStorage.setItem('token', 'test-session')
  check.mockResolvedValue({ requiresVerification: true, payload: pending })
  const Layout = Route.options.component as ComponentType
  const mount = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <Suspense><Layout /></Suspense>
    </QueryClientProvider>,
  )

  const first = mount()
  const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 })
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  fireEvent.keyDown(dialog, { key: 'Escape' })
  fireEvent.pointerDown(document.body)
  expect(screen.getByRole('dialog')).toBeVisible()
  first.unmount()
  mount()
  expect(await screen.findByRole('dialog')).toHaveTextContent('Test Lab')
  await act(async () => listeners.get('retail-price-verified')?.({ locationId: 'other-site' }))
  expect(screen.getByRole('dialog')).toBeVisible()
  await act(async () => listeners.get('retail-price-published')?.({ ...pending, hasStructuralChanges: false }))
  expect(screen.getByRole('dialog')).toHaveTextContent('Take Photo: Bulloch Report')

  check.mockResolvedValue({ requiresVerification: false })
  fireEvent.click(screen.getByRole('button', { name: /already uploaded/i }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it.each([false, true])('requires only the applicable terminal photos (InfoNet: %s)', async (hasInfonet) => {
  const locationId = hasInfonet ? 'standard-site' : '687aa45d0d4d01e74f0b0e9e'
  const pending: FuelPriceVerificationPayload = {
    locationId, stationName: 'Test Station', hasInfonet, hasStructuralChanges: true,
    changedGrades: [{ gradeId: 'MID', label: 'Mid Grade', color: '#60a5fa', oldPrice: 1.635, newPrice: 1.632 }],
    unchangedGrades: [],
  }
  localStorage.setItem('token', 'test-session')
  check.mockResolvedValue({ requiresVerification: true, payload: pending })
  upload.mockResolvedValueOnce({ filename: 'bulloch.jpg' }).mockResolvedValueOnce({ filename: 'infonet.jpg' })
  let finishUpload!: () => void
  verify.mockImplementation(() => new Promise<void>(resolve => { finishUpload = resolve }))

  const Layout = Route.options.component as ComponentType
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <Suspense><Layout /></Suspense>
    </QueryClientProvider>,
  )
  await screen.findByRole('dialog', {}, { timeout: 5000 })
  const saveButton = () => screen.queryByRole('button', { name: /save & complete verification/i })
  const capture = async (terminal: string) => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`take photo: ${terminal} report`, 'i') }))
    const input = view.container.querySelector('input[type=file]')!
    fireEvent.change(input, { target: { files: [new File(['proof'], 'receipt.jpg', { type: 'image/jpeg' })] } })
    fireEvent.click(await screen.findByRole('button', { name: /this looks good/i }))
  }

  expect(saveButton()).toBeNull()
  if (!hasInfonet) expect(screen.queryByRole('button', { name: /take photo: infonet/i })).toBeNull()
  await capture('Bulloch')
  if (hasInfonet) {
    expect(saveButton()).toBeNull()
    expect(verify).not.toHaveBeenCalled()
    await capture('InfoNet')
  }
  fireEvent.click(saveButton()!)
  await waitFor(() => expect(verify).toHaveBeenCalledWith({
    locationId, filename: 'bulloch.jpg', infonetFilename: hasInfonet ? 'infonet.jpg' : null,
  }, 'Test Station'))
  expect(upload).toHaveBeenCalledTimes(hasInfonet ? 2 : 1)
  expect(screen.getByRole('dialog')).toBeVisible()
  check.mockResolvedValue({ requiresVerification: false })
  await act(async () => finishUpload())
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
