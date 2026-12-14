import { Suspense, type ComponentType } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  useAuth: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  hasSafesheet: vi.fn(),
  listAssignableUsers: vi.fn(),
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ id: 'site-1' }),
  }),
  useNavigate: () => mocks.navigate,
}))
vi.mock('@/context/AuthContext', () => ({ useAuth: mocks.useAuth }))
vi.mock('@/api/sites/sites.service', () => ({ sitesApi: mocks }))

import { Route } from '../settings/sites/$id'

const SiteSettings = Route.options.component as ComponentType
const site = {
  _id: 'site-1',
  type: 'store',
  stationName: 'Example Site',
  legalName: 'Example Fuel Ltd.',
  INDNumber: '123',
  csoCode: '456',
  email: 'site@example.com',
  timezone: 'America/Toronto',
  province: 'Ontario',
  managerCode: 1234,
  fuelInvoiceShipToName: 'Example Fuel',
  fuelInvoiceCustomerId: 'C01234',
}

function renderSiteSettings() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Suspense><SiteSettings /></Suspense>
    </QueryClientProvider>,
  )
}

async function mappingFields() {
  const name = await screen.findByLabelText('Fuel invoice Ship To name', {}, { timeout: 5_000 })
  const customer = screen.getByLabelText('Sage AR Customer ID')
  await waitFor(() => expect(name).toHaveValue(site.fuelInvoiceShipToName))
  return { name, customer }
}

function saveSite() {
  const form = screen.getByRole('button', { name: 'Save Changes' }).closest('form')
  if (!form) throw new Error('Site settings form not found')
  fireEvent.submit(form)
}

describe('Fuel invoice site settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('alert', vi.fn())
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    mocks.useAuth.mockReturnValue({ user: { access: { settings: { value: true } } } })
    mocks.get.mockResolvedValue(site)
    mocks.update.mockResolvedValue(site)
    mocks.hasSafesheet.mockResolvedValue(true)
    mocks.listAssignableUsers.mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads the saved mapping and sends both values when the customer ID changes', async () => {
    renderSiteSettings()
    const { customer } = await mappingFields()
    expect(customer).toHaveValue(site.fuelInvoiceCustomerId)
    fireEvent.change(customer, { target: { value: ' C04321 ' } })
    saveSite()
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('site-1', expect.objectContaining({
      fuelInvoiceShipToName: site.fuelInvoiceShipToName,
      fuelInvoiceCustomerId: 'C04321',
    }), 'details'))
  })

  it('requires both values and lets the user clear the mapping as a pair', async () => {
    renderSiteSettings()
    const { name, customer } = await mappingFields()
    fireEvent.change(name, { target: { value: '' } })
    saveSite()
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Enter both'))
    expect(mocks.update).not.toHaveBeenCalled()

    fireEvent.change(customer, { target: { value: '' } })
    saveSite()
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('site-1', expect.objectContaining({
      fuelInvoiceShipToName: '',
      fuelInvoiceCustomerId: '',
    }), 'details'))
  })

  it('leaves the mapping out of saves when the values are unchanged', async () => {
    renderSiteSettings()
    await mappingFields()
    saveSite()
    await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce())
    const input = mocks.update.mock.calls[0][1]
    expect(input).not.toHaveProperty('fuelInvoiceShipToName')
    expect(input).not.toHaveProperty('fuelInvoiceCustomerId')
  })
})
