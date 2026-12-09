import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import FuelPriceTicker from '../FuelPriceTicker'

const { getTicker, on, off } = vi.hoisted(() => ({ getTicker: vi.fn(), on: vi.fn(), off: vi.fn() }))

vi.mock('@/api/fuel-pricing/fuel-pricing.service', () => ({ fuelPricingService: { getTicker } }))
vi.mock('@/lib/websocket', () => ({ getSocket: () => ({ on, off }) }))
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { access: { site_access: { 'Test Lab': true } } } }) }))

it('uses catalog names, colors and order while keeping the legacy price visible', async () => {
  getTicker.mockResolvedValue([{
    stationName: 'Test Lab',
    grades: [
      { grade: 'Legacy Grade', price: '1.500' },
      { grade: 'Regular', gradeId: 'REGULAR-ID', color: '#22c55e', sortOrder: 2, price: '1.600' },
      { grade: 'Marine Premium', gradeId: 'MARINE-ID', color: '#c6395c', sortOrder: 1, price: '1.700' },
    ],
  }])
  const { unmount } = render(<FuelPriceTicker />)
  const [marine] = await screen.findAllByText('Marine Premium')
  const [regular] = screen.getAllByText('Regular')
  const [legacy] = screen.getAllByText('Legacy Grade')

  expect(marine.parentElement).toHaveStyle({ borderLeftColor: '#c6395c' })
  expect(marine.compareDocumentPosition(regular) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(regular.compareDocumentPosition(legacy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  unmount()
  expect(off).toHaveBeenCalledWith('retail-price-published', on.mock.calls[0][1])
})
