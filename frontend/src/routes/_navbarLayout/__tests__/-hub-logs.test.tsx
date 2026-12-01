import { Suspense, type ComponentType } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), useAuth: vi.fn(), search: vi.fn(), navigate: vi.fn() }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: unknown) => ({ options, useSearch: mocks.search, useNavigate: () => mocks.navigate }),
}))
vi.mock('@/api/core/clients', () => ({ apiClient: { get: mocks.get } }))
vi.mock('@/context/AuthContext', () => ({ useAuth: mocks.useAuth }))

import { Route } from '../settings/hub-logs'

const accessLog = {
  _id: 'access-1', createdAt: '2026-11-30T14:00:00.000Z', username: 'tester@example.com',
  action: 'update', resourceType: 'location', success: true, statusCode: 200, message: 'Site update requested',
  path: '/api/locations/one', method: 'PUT', requestId: 'request-1',
}
const changeLog = {
  ...accessLog, _id: 'change-1', message: 'Site changed',
  changes: [{ path: 'storeHours.wednesday.close', operation: 'replace', before: '22:00', after: '23:00' }],
}
const lazyRouteTimeout = { timeout: 5_000 }

function renderHubLogs() {
  const queryClient = new QueryClient()
  const Component = Route.options.component as ComponentType
  const tree = () => <QueryClientProvider client={queryClient}><Suspense><Component /></Suspense></QueryClientProvider>
  const view = render(tree())
  return { rerenderRoute: () => view.rerender(tree()) }
}

describe('Hub Logs', () => {
  beforeEach(() => {
    mocks.useAuth.mockReturnValue({ user: { id: 'admin', access: { settings: { hubLogs: true } } } })
    mocks.search.mockReturnValue({})
    mocks.get.mockImplementation((path, config) => {
      if (path.endsWith('/filter-options')) {
        const values = config.params.field === 'sites' ? ['Rankin'] : ['tester@example.com', 'another@example.com']
        return Promise.resolve({ data: { values, nextCursor: null } })
      }
      return Promise.resolve({
        data: path.endsWith('/change')
          ? { logs: [changeLog], nextCursor: null }
          : { logs: [accessLog], nextCursor: config.params.cursor ? null : 'next-page' },
      })
    })
  })

  afterEach(() => {
    cleanup()
    vi.resetAllMocks()
  })

  it('makes no requests without the Hub Logs permission', async () => {
    mocks.useAuth.mockReturnValue({ user: { id: 'viewer', access: { settings: { value: true } } } })
    renderHubLogs()
    expect((await screen.findByRole('alert', {}, lazyRouteTimeout)).textContent).toContain('permission to view Hub Logs')
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it('opens the Historical Logs tab through route search params', async () => {
    const user = userEvent.setup()
    renderHubLogs()
    await user.click(await screen.findByRole('tab', { name: 'Historical Logs' }, lazyRouteTimeout))
    expect(mocks.navigate).toHaveBeenCalledWith(expect.objectContaining({
      search: { tab: 'history', logType: 'access' },
    }))
  })

  it('loads saved dates from the historical route without loading the live table', async () => {
    const search = { tab: 'history', logType: 'change', from: '2026-11-15', to: '2026-11-21', sort: 'asc' }
    const validateSearch = Route.options.validateSearch
    if (typeof validateSearch !== 'function') throw new Error('Hub Logs search validator is missing')
    mocks.search.mockReturnValue(validateSearch(search))
    mocks.get.mockResolvedValueOnce({ data: { liveFrom: '2026-12-01', liveTo: '2026-12-01', historicalThrough: '2026-11-30' } })
    mocks.get.mockResolvedValueOnce({ data: { logs: [changeLog], nextCursor: null, availableDays: ['2026-11-15'] } })
    renderHubLogs()
    await screen.findByText('Site changed', {}, lazyRouteTimeout)
    expect(screen.getByRole('tab', { name: 'Historical Logs' }).getAttribute('aria-selected')).toBe('true')
    expect(mocks.get.mock.calls.map(([path]) => path)).toEqual(['/hub-logs/change/range', '/hub-logs/change/history'])
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/change/history', expect.objectContaining({
      params: expect.objectContaining({ from: search.from, to: search.to, sort: 'asc' }),
      headers: expect.objectContaining({ 'X-Required-Permission': 'settings.hubLogs' }),
    }))
  })

  it('opens live Change Logs from an archived access row when the change date is still live', async () => {
    const accessRange = { liveFrom: '2026-12-01', liveTo: '2026-12-02', historicalThrough: '2026-11-30' }
    const changeRange = { liveFrom: '2026-11-29', liveTo: '2026-12-02', historicalThrough: '2026-11-28' }
    mocks.search.mockReturnValue({ tab: 'history', logType: 'access', from: '2026-11-24', to: '2026-11-30' })
    mocks.get.mockResolvedValueOnce({ data: accessRange })
    mocks.get.mockResolvedValueOnce({ data: {
      logs: [accessLog], nextCursor: null, availableDays: ['2026-11-30'],
      liveRanges: { access: accessRange, change: changeRange },
    } })
    const user = userEvent.setup()
    const { rerenderRoute } = renderHubLogs()
    mocks.navigate.mockImplementation(({ search }) => {
      mocks.search.mockReturnValue(search)
      rerenderRoute()
    })

    await user.click(await screen.findByRole('button', { name: 'Details' }, lazyRouteTimeout))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Find related change logs' }))
    await screen.findByText('Site changed')
    expect(screen.getByRole('tab', { name: 'Change Logs' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Related request')).toBeTruthy()
    expect(mocks.get.mock.calls.map(([path]) => path)).toEqual(['/hub-logs/access/range', '/hub-logs/access/history', '/hub-logs/change'])
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/change', expect.objectContaining({
      params: expect.objectContaining({ requestId: accessLog.requestId }),
    }))
  })

  it('shows dates above the log table and applies multiple server options from the filter dialog', async () => {
    const user = userEvent.setup()
    renderHubLogs()
    await screen.findByText('Site update requested', {}, lazyRouteTimeout)
    expect(mocks.get).toHaveBeenCalledWith('/hub-logs/access', expect.objectContaining({
      headers: expect.objectContaining({ 'X-Required-Permission': 'settings.hubLogs', 'X-Action-Source': 'settings.hubLogs' }),
      params: expect.objectContaining({ from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), limit: 50 }),
    }))
    const from = (screen.getByLabelText('From (UTC)') as HTMLInputElement).value
    expect(screen.getByLabelText('To (UTC)')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Message contains' })).toBeNull()
    expect(mocks.get).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Filters' }))
    const dialog = within(screen.getByRole('dialog'))
    await user.click(await dialog.findByRole('checkbox', { name: 'Rankin' }))
    await user.click(dialog.getByRole('button', { name: 'User' }))
    await user.click(await dialog.findByRole('checkbox', { name: 'tester@example.com' }))
    await user.click(dialog.getByRole('checkbox', { name: 'another@example.com' }))
    expect(mocks.get).toHaveBeenCalledWith('/hub-logs/access/filter-options', expect.objectContaining({
      params: expect.objectContaining({ field: 'usernames', from }),
    }))
    await user.click(dialog.getByRole('button', { name: 'Outcome' }))
    await user.click(dialog.getByRole('radio', { name: 'Failed' }))
    await user.click(dialog.getByRole('button', { name: 'Message' }))
    fireEvent.change(dialog.getByRole('textbox', { name: 'Message contains' }), { target: { value: ' tester ' } })
    await user.click(dialog.getByRole('button', { name: 'Apply filters' }))
    const filters = { message: 'tester', sites: ['Rankin'], usernames: ['tester@example.com', 'another@example.com'], success: false }
    await waitFor(() => expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining(filters),
      paramsSerializer: { indexes: null },
    })))

    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await screen.findByText('Page 2')
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining({ ...filters, cursor: 'next-page' }),
    }))

    const pageTwoParams = mocks.get.mock.lastCall?.[1].params
    const callsBeforeRefresh = mocks.get.mock.calls.length
    mocks.get.mockResolvedValueOnce({ data: { logs: [{ ...accessLog, message: 'Refreshed log entry' }], nextCursor: null } })
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('Refreshed log entry')
    expect(mocks.get).toHaveBeenCalledTimes(callsBeforeRefresh + 1)
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({ params: pageTwoParams }))
    expect(screen.getByText('Page 2')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: '2000-01-01' } })
    await waitFor(() => expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining({ ...filters, from: '2000-01-01', cursor: undefined }),
    })))
  })

  it('toggles server-side time sorting and restarts pagination in the new direction', async () => {
    const user = userEvent.setup()
    renderHubLogs()
    await screen.findByText('Site update requested', {}, lazyRouteTimeout)
    const timeHeader = screen.getByRole('columnheader', { name: 'Time (UTC)' })
    const toggleTimeSort = within(timeHeader).getByRole('button', { name: 'Time (UTC)' })
    expect(timeHeader.getAttribute('aria-sort')).toBe('descending')
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining({ sort: 'desc', cursor: undefined }),
    }))

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Page 2')
    await user.click(toggleTimeSort)
    expect(timeHeader.getAttribute('aria-sort')).toBe('ascending')
    await screen.findByText('Page 1')
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining({ sort: 'asc', cursor: undefined }),
    }))

    await user.click(toggleTimeSort)
    expect(timeHeader.getAttribute('aria-sort')).toBe('descending')
    await waitFor(() => expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/access', expect.objectContaining({
      params: expect.objectContaining({ sort: 'desc', cursor: undefined }),
    })))
  })

  it('opens the related Change Logs by request ID and displays a field diff', async () => {
    const user = userEvent.setup()
    renderHubLogs()
    await user.click(await screen.findByRole('button', { name: 'Details' }, lazyRouteTimeout))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Find related change logs' }))
    await screen.findByText('Site changed')
    expect(screen.getByRole('tab', { name: 'Change Logs' }).getAttribute('aria-selected')).toBe('true')
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/change', expect.objectContaining({
      params: expect.objectContaining({ requestId: 'request-1', cursor: undefined }),
    }))

    await user.click(screen.getByRole('button', { name: 'Details' }))
    const diff = within(within(screen.getByRole('dialog')).getByRole('table', { name: 'Field changes' }))
    expect(diff.getByText('storeHours.wednesday.close')).toBeTruthy()
    expect(diff.getByText('22:00')).toBeTruthy()
    expect(diff.getByText('23:00')).toBeTruthy()
  })

  it('hides the related Change Logs link for read entries with a request ID', async () => {
    mocks.get.mockResolvedValueOnce({ data: { logs: [{ ...accessLog, action: 'read' }], nextCursor: null } })
    const user = userEvent.setup()
    renderHubLogs()
    await user.click(await screen.findByRole('button', { name: 'Details' }, lazyRouteTimeout))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText('request-1')).toBeTruthy()
    expect(dialog.queryByRole('button', { name: 'Find related change logs' })).toBeNull()
  })

  it('opens changes by resource ID and type when the request ID is missing', async () => {
    mocks.get.mockResolvedValueOnce({ data: { logs: [{ ...accessLog, requestId: undefined, resourceId: '507f1f77bcf86cd799439011' }], nextCursor: null } })
    const user = userEvent.setup()
    renderHubLogs()
    await user.click(await screen.findByRole('button', { name: 'Details' }, lazyRouteTimeout))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Find related change logs' }))
    await screen.findByText('Site changed')
    expect(screen.getByText('Related resource')).toBeTruthy()
    expect(mocks.get).toHaveBeenLastCalledWith('/hub-logs/change', expect.objectContaining({
      params: expect.objectContaining({ resourceId: '507f1f77bcf86cd799439011', resourceType: 'location' }),
    }))
  })
})
