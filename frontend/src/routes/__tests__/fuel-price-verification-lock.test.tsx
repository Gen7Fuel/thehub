import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense, type ComponentType } from 'react'
import { expect, it, vi } from 'vitest'
import { Route } from '../_navbarLayout'
import type { FuelPriceVerificationPayload } from '@/api/fuel-pricing/fuel-pricing.types'

const { check, listeners } = vi.hoisted(() => ({
  check: vi.fn(),
  listeners: new Map<string, (value?: unknown) => void>(),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: { component: ComponentType }) => ({ options }),
  Outlet: () => null,
  useNavigate: () => vi.fn(),
}))
vi.mock('@/api/fuel-pricing/fuel-pricing.service', () => ({
  fuelPricingService: { checkPendingVerification: check },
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
  localStorage.removeItem('token')
})
