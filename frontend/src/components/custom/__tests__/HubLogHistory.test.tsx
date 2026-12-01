import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HubLogEntry, HubLogHistorySearch, HubLogRelatedFilter } from '@/api/hub-logs/hub-logs.types'
import { HubLogHistory } from '../HubLogHistory'

const mocks = vi.hoisted(() => ({ range: vi.fn(), history: vi.fn(), onSearchChange: vi.fn(), onOpenLiveRelated: vi.fn() }))
vi.mock('@/api/hub-logs/hub-logs.service', () => ({
  hubLogsService: mocks,
  hubLogErrorMessage: () => 'Unable to load logs.',
}))
vi.mock('../HubLogFilterDialog', () => ({ HubLogFilterDialog: () => null }))
vi.mock('../HubLogTable', () => ({
  HubLogPagination: () => null,
  HubLogTable: ({ logs, onOpenRelated }: {
    logs: HubLogEntry[]
    onOpenRelated: (filter: HubLogRelatedFilter, createdAt: string) => void
  }) => (
    <div>
      {logs.map((entry) => (
        <div key={entry._id}>
          <p>{entry.message}</p>
          <button onClick={() => onOpenRelated(entry.requestId
            ? { requestId: entry.requestId }
            : { resourceId: String(entry.resourceId), resourceType: entry.resourceType }, entry.createdAt)}>
            Find related logs
          </button>
        </div>
      ))}
    </div>
  ),
}))

const liveRanges = {
  access: { liveFrom: '2026-11-12', liveTo: '2026-11-30', historicalThrough: '2026-11-11' },
  change: { liveFrom: '2026-11-11', liveTo: '2026-11-30', historicalThrough: '2026-11-10' },
}
const archivedEntry = {
  _id: 'archived-1', message: 'Archived site update', createdAt: '2026-11-11T15:00:00.000Z', requestId: 'request-1',
}
const archivedPage = { logs: [archivedEntry], nextCursor: null, availableDays: ['2026-11-11'], liveRanges }

function renderHistory(initialSearch: HubLogHistorySearch = { tab: 'history' }) {
  const client = new QueryClient()
  function HistoryPage() {
    const [search, setSearch] = useState(initialSearch)
    return <HubLogHistory userKey="user-1" search={search} onOpenLiveRelated={mocks.onOpenLiveRelated}
      onSearchChange={(next) => { mocks.onSearchChange(next); setSearch(next) }} />
  }
  render(<QueryClientProvider client={client}><HistoryPage /></QueryClientProvider>)
}

function setDates(from: string, to: string) {
  fireEvent.change(screen.getByLabelText('From (UTC)'), { target: { value: from } })
  fireEvent.change(screen.getByLabelText('To (UTC)'), { target: { value: to } })
}

describe('Historical Hub Logs', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.range.mockImplementation((type: keyof typeof liveRanges) => Promise.resolve(liveRanges[type]))
    mocks.history.mockResolvedValue(archivedPage)
  })

  it('validates the draft dates and only reads archives after a valid Get logs submission', async () => {
    renderHistory()
    await screen.findByText('2026-11-12')
    const getLogs = screen.getByRole('button', { name: 'Get logs' })

    fireEvent.click(getLogs)
    expect(screen.getByRole('alert').textContent).toContain('Select both')
    setDates('2026-11-04', '2026-11-11')
    fireEvent.click(getLogs)
    expect(screen.getByRole('alert').textContent).toContain('up to 7 calendar days')
    setDates('2026-11-12', '2026-11-11')
    fireEvent.click(getLogs)
    expect(screen.getByRole('alert').textContent).toContain('From must be on or before To')
    setDates('2026-11-12', '2026-11-12')
    fireEvent.click(getLogs)
    expect(screen.getByRole('alert').textContent).toContain('on or before 2026-11-11')
    expect(mocks.history).not.toHaveBeenCalled()
    expect(mocks.onSearchChange).not.toHaveBeenCalled()

    setDates('2026-11-11', '2026-11-11')
    expect(mocks.history).not.toHaveBeenCalled()
    fireEvent.click(getLogs)
    await screen.findByText('Archived site update')
    expect(mocks.onSearchChange).toHaveBeenCalledWith({
      tab: 'history', logType: 'access', from: '2026-11-11', to: '2026-11-11', sort: 'desc',
    })
    expect(mocks.history).toHaveBeenCalledWith('access', expect.objectContaining({
      from: '2026-11-11', to: '2026-11-11', sort: 'desc', limit: 50,
    }), expect.anything())
  })

  it('restores the committed selection and reports missing days in an inclusive range', async () => {
    renderHistory({ tab: 'history', logType: 'access', from: '2026-11-05', to: '2026-11-11', sort: 'asc' })
    await screen.findByText('Archives found for 1 of 7 selected days.')
    expect(screen.getByText(/Dates without an archive/).textContent).toContain('2026-11-05')
    expect(mocks.history).toHaveBeenCalledWith('access', expect.objectContaining({
      from: '2026-11-05', to: '2026-11-11', sort: 'asc',
    }), expect.anything())
    expect(mocks.onSearchChange).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Log type'), { target: { value: 'change' } })
    await waitFor(() => expect(mocks.range).toHaveBeenLastCalledWith('change', expect.anything()))
    expect(mocks.onSearchChange).toHaveBeenCalledWith({ tab: 'history', logType: 'change', sort: 'asc' })
    expect(mocks.history).toHaveBeenCalledTimes(1)
  })

  it('routes to the live collection on its first live day without querying related archives', async () => {
    mocks.history.mockResolvedValueOnce({
      ...archivedPage, logs: [{ ...archivedEntry, createdAt: '2026-11-10T23:30:00-05:00' }],
    })
    renderHistory({ tab: 'history', logType: 'access', from: '2026-11-05', to: '2026-11-11' })
    await screen.findByText('Archived site update')
    fireEvent.click(screen.getByRole('button', { name: 'Find related logs' }))
    expect(mocks.onOpenLiveRelated).toHaveBeenCalledWith('change', { requestId: 'request-1' }, '2026-11-11')
    expect(mocks.onSearchChange).not.toHaveBeenCalled()
    expect(mocks.history).toHaveBeenCalledTimes(1)
  })

  it('narrows an eligible related archive search to the clicked row’s UTC day', async () => {
    mocks.history.mockResolvedValueOnce({
      ...archivedPage,
      logs: [{ ...archivedEntry, createdAt: '2026-11-09T23:30:00-05:00', requestId: undefined, resourceId: 41, resourceType: 'site' }],
      availableDays: ['2026-11-10'],
    })
    renderHistory({ tab: 'history', logType: 'access', from: '2026-11-05', to: '2026-11-11', sort: 'asc' })
    await screen.findByText('Archived site update')
    fireEvent.click(screen.getByRole('button', { name: 'Find related logs' }))
    await waitFor(() => expect(mocks.history).toHaveBeenLastCalledWith('change', expect.objectContaining({
      from: '2026-11-10', to: '2026-11-10', sort: 'asc', resourceId: '41', resourceType: 'site',
    }), expect.anything()))
    expect(mocks.onSearchChange).toHaveBeenCalledWith({
      tab: 'history', logType: 'change', from: '2026-11-10', to: '2026-11-10', sort: 'asc',
    })
    expect(mocks.onOpenLiveRelated).not.toHaveBeenCalled()
  })

  it.each([
    { reason: 'the target range is absent', page: { ...archivedPage, liveRanges: undefined }, day: '2026-11-11' },
    { reason: 'the row timestamp has no time zone', page: { ...archivedPage, logs: [{ ...archivedEntry, createdAt: '2026-11-11T15:00:00' }] }, day: undefined },
  ])('uses live logs when $reason', async ({ page, day }) => {
    mocks.history.mockResolvedValueOnce(page)
    renderHistory({ tab: 'history', logType: 'access', from: '2026-11-11', to: '2026-11-11' })
    await screen.findByText('Archived site update')
    fireEvent.click(screen.getByRole('button', { name: 'Find related logs' }))
    expect(mocks.onOpenLiveRelated).toHaveBeenCalledWith('change', { requestId: 'request-1' }, day)
    expect(mocks.history).toHaveBeenCalledTimes(1)
  })
})
