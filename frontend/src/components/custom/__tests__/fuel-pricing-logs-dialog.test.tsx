import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FuelPricingLogsDialog } from '../FuelPricingLogsDialog'

it('renders the catalog grade name and badge color supplied by the logs API', () => {
  render(<FuelPricingLogsDialog
    isLogsOpen
    setIsLogsOpen={vi.fn()}
    selectedSite="Test Station"
    loadingLogs={false}
    historyLogPayload={[{
      id: 1, dateSK: '20261208', dayName: 'Tuesday',
      fuelGrade: 'Marine Premium', fuelGradeColor: '#c6395c',
      currentPrice: 1.559, previousPrice: 1.539,
      postedBy: null, receivedBy: null, postedAt: null, receivedAt: null,
      imageUrl: 'receipt.jpg', infonetImageUrl: null,
    }]}
  />)

  expect(screen.getByText('Marine Premium')).toHaveStyle({ backgroundColor: '#c6395c' })
  expect(screen.getByRole('img', { name: 'Bulloch' })).toHaveAttribute('src', '/cdn/download/receipt.jpg')
})
