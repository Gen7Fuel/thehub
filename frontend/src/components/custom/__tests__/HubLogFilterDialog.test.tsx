import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HubLogFilterOptionsQuery, HubLogFilters } from '@/api/hub-logs/hub-logs.types'
import { HubLogFilterDialog } from '../HubLogFilterDialog'

const listFilterOptions = vi.hoisted(() => vi.fn((_type: string, { field, after }: HubLogFilterOptionsQuery) => {
  if (field === 'usernames') return Promise.resolve(after
    ? { values: ['Sam'], nextCursor: null }
    : { values: ['Avery'], nextCursor: 'next-users' })
  return Promise.resolve({ values: ['West'], nextCursor: null })
}))

vi.mock('@/api/hub-logs/hub-logs.service', () => ({ hubLogsService: { listFilterOptions } }))

function renderDialog(filters: HubLogFilters = {}) {
  const queryClient = new QueryClient()
  const onApply = vi.fn()
  render(<QueryClientProvider client={queryClient}>
    <HubLogFilterDialog type="access" dates={{ from: '2026-11-01', to: '2026-11-30' }} filters={filters} onApply={onApply} />
  </QueryClientProvider>)
  return onApply
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('HubLogFilterDialog', () => {
  it('loads date-scoped values on opening and keeps selected values across fields and pages', async () => {
    const user = userEvent.setup()
    const onApply = renderDialog()
    expect(listFilterOptions).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Filters' }))
    await user.click(await screen.findByRole('checkbox', { name: 'West' }))
    expect(listFilterOptions).toHaveBeenCalledWith('access', {
      field: 'sites', from: '2026-11-01', to: '2026-11-30', after: undefined,
    }, expect.anything())

    await user.click(screen.getByRole('button', { name: 'User' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Avery' }))
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Sam' }))
    expect(listFilterOptions).toHaveBeenLastCalledWith('access', {
      field: 'usernames', from: '2026-11-01', to: '2026-11-30', after: 'next-users',
    }, expect.anything())

    await user.click(screen.getByRole('button', { name: 'Outcome' }))
    await user.click(screen.getByRole('radio', { name: 'Failed' }))
    await user.click(screen.getByRole('button', { name: 'Message' }))
    await user.type(screen.getByRole('textbox', { name: 'Message contains' }), ' opened ')
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))

    expect(onApply).toHaveBeenCalledWith({ sites: ['West'], usernames: ['Avery', 'Sam'], success: false, message: 'opened' })
  })

  it('restores applied filters after cancel and clears them after reset and apply', async () => {
    const user = userEvent.setup()
    const onApply = renderDialog({ sites: ['Previous'] })

    await user.click(screen.getByRole('button', { name: 'Filters 1' }))
    expect(await screen.findByRole('checkbox', { name: 'Previous' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Reset all' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onApply).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Filters 1' }))
    expect(await screen.findByRole('checkbox', { name: 'Previous' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Reset all' }))
    await user.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(onApply).toHaveBeenCalledWith({})
  })
})
