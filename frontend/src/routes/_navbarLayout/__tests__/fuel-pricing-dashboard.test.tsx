import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { Suspense, type ComponentType } from 'react'
import { expect, it, vi } from 'vitest'
import { Route } from '../fuel-pricing'

const { getMatrix, setSelectedSite } = vi.hoisted(() => ({
  getMatrix: vi.fn(),
  setSelectedSite: vi.fn(),
}))

vi.mock('@/api/fuel-pricing/fuel-pricing.service', () => ({ fuelPricingService: { getMatrix } }))
vi.mock('@/context/SiteContext', () => ({ useSite: () => ({ setSelectedSite }) }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: { component: ComponentType }) => ({ options }),
  Outlet: () => null,
  useChildMatches: () => false,
}))

it('uses the catalog cards and selects station pricing through the market code', async () => {
  const price = (recPrice: number) => ({ metrics: { recPrice }, competitors: [] })
  getMatrix.mockResolvedValue({
    dashboardGrades: [
      { gradeId: 'GENERATED-1', marketGradeCode: 'REG', name: 'Regular 87', color: '#22c55e' },
      { gradeId: 'GENERATED-2', marketGradeCode: 'DSL', name: 'Road Diesel', color: '#fbbf24' },
    ],
    stations: [{ csoCode: 'A1', stationName: 'Station A' }, { csoCode: 'B1', stationName: 'Station B' }],
    pricingData: {
      A1: { REG: price(1.2345), DSL: price(1.6543), MID: price(1.9) },
      B1: { REG: price(1.4321), MID: price(1.8) },
    },
  })

  const Dashboard = Route.options.component as ComponentType
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Suspense><Dashboard /></Suspense>
    </QueryClientProvider>,
  )

  expect(await screen.findByText('$1.2345', {}, { timeout: 5000 })).toBeVisible()
  expect(screen.queryByRole('button', { name: /mid grade/i })).toBeNull()
  const diesel = screen.getByRole('button', { name: /road diesel/i })
  fireEvent.click(diesel)
  expect(diesel).toHaveAttribute('aria-pressed', 'true')
  expect(diesel).toHaveStyle({ backgroundColor: '#fbbf24' })
  expect(screen.getByText('$1.6543')).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: /station b/i }))
  expect(diesel).toBeDisabled()
  expect(screen.getByRole('button', { name: /regular 87/i })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('$1.4321')).toBeVisible()
  expect(getMatrix).toHaveBeenCalledTimes(1)
})
