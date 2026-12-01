import { Suspense, type ComponentType } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), useAuth: vi.fn() }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/api/core/clients', () => ({ apiClient: { get: mocks.get, post: mocks.post } }))
vi.mock('@/context/AuthContext', () => ({ useAuth: mocks.useAuth }))

import { Route } from '../settings/cron-jobs'

const waitForRoute = { timeout: 5_000 }
const scheduledRun = {
  id: 'scheduled-1', jobKey: 'dashboard-cache', status: 'partial', trigger: 'scheduled',
  scheduledFor: '2026-12-01T13:00:00.000Z', requestedAt: '2026-12-01T13:00:00.000Z',
  startedAt: '2026-12-01T13:00:02.000Z', finishedAt: '2026-12-01T13:00:05.000Z', durationMs: 3000,
}
const manualRun = {
  id: 'manual-1', jobKey: 'dashboard-cache', status: 'queued', trigger: 'manual-ui', requestedAt: '2026-12-01T14:00:00.000Z',
}
const jobs = [
  {
    key: 'dashboard-cache', name: 'Dashboard Cache', description: 'Refreshes the cache for all stores.',
    expression: '0 8 * * *', timezone: 'America/Toronto', registered: true, manualEnabled: true,
    trackingEnabled: true, nextRunAt: '2026-12-02T13:00:00.000Z', lastRun: scheduledRun,
  },
  {
    key: 'legacy-job', name: 'Legacy Job', description: 'A scheduled job.', expression: '0 6 * * *',
    timezone: 'UTC', registered: true, manualEnabled: false, trackingEnabled: false,
  },
]

function renderCronJobs() {
  const client = new QueryClient()
  const Component = Route.options.component as ComponentType
  return render(<QueryClientProvider client={client}><Suspense><Component /></Suspense></QueryClientProvider>)
}

function setPermissions(view: boolean, run: boolean) {
  mocks.useAuth.mockReturnValue({ user: { id: 'operator', access: { settings: { cronJobs: { view, run } } } } })
}

describe('Cron Jobs', () => {
  beforeEach(() => {
    setPermissions(true, false)
    mocks.get.mockImplementation((path: string) => {
      if (path === '/cron-jobs') return Promise.resolve({ data: { jobs } })
      if (path.endsWith('/scheduled-1')) return Promise.resolve({ data: { run: {
        ...scheduledRun, reason: 'One store failed.', droppedLogs: 2,
        logs: [{ seq: 1, at: scheduledRun.startedAt, level: 'error', message: 'Cache refresh failed', context: { site: 'Rankin' } }],
      } } })
      if (path.endsWith('/manual-1')) return Promise.resolve({ data: { run: { ...manualRun, status: 'running', logs: [
        { seq: 1, at: manualRun.requestedAt, level: 'info', message: 'Starting refresh' },
      ] } } })
      return Promise.resolve({ data: { runs: [scheduledRun] } })
    })
    mocks.post.mockResolvedValue({ data: { run: manualRun } })
  })

  afterEach(() => {
    cleanup()
    vi.resetAllMocks()
  })

  it('makes no requests without view permission', async () => {
    setPermissions(false, true)
    renderCronJobs()
    expect((await screen.findByRole('alert', {}, waitForRoute)).textContent).toContain('permission to view Cron Jobs')
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('lets a view-only user inspect history and logs and identifies untracked jobs', async () => {
    const user = userEvent.setup()
    renderCronJobs()
    const viewRuns = await screen.findByRole('button', { name: 'View Dashboard Cache runs' }, waitForRoute)
    expect(screen.queryByRole('button', { name: 'Run Dashboard Cache now' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'View Legacy Job runs' })).toBeNull()
    expect(screen.getByText('History unavailable')).toBeTruthy()
    await user.click(viewRuns)

    const dialog = within(screen.getByRole('dialog'))
    const viewLogs = await dialog.findByRole('button', { name: 'View logs' })
    expect(dialog.getByText('3 s')).toBeTruthy()
    expect(dialog.getByText('Partial')).toBeTruthy()
    expect(dialog.getByText('Run history · America/Toronto')).toBeTruthy()
    await user.click(viewLogs)

    expect(await dialog.findByText('Cache refresh failed')).toBeTruthy()
    expect(dialog.getByText('One store failed.')).toBeTruthy()
    expect(dialog.getByText(/"site": "Rankin"/)).toBeTruthy()
    expect(dialog.getByText(/storage limit: 2/)).toBeTruthy()
    expect(mocks.get).toHaveBeenLastCalledWith('/cron-jobs/dashboard-cache/runs/scheduled-1', expect.objectContaining({
      headers: expect.objectContaining({ 'X-Required-Permission': 'settings.cronJobs.view' }),
    }))
  })

  it('opens the dashboard cache run returned by the manual request', async () => {
    setPermissions(true, true)
    const user = userEvent.setup()
    renderCronJobs()
    await user.click(await screen.findByRole('button', { name: 'Run Dashboard Cache now' }, waitForRoute))

    expect(mocks.post).toHaveBeenCalledWith('/cron-jobs/dashboard-cache/runs', {}, expect.objectContaining({
      headers: expect.objectContaining({ 'X-Required-Permission': 'settings.cronJobs.run' }),
    }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByText('Starting refresh')).toBeTruthy()
    expect(dialog.getByText('Running')).toBeTruthy()
    expect(dialog.getByText('Manual')).toBeTruthy()
  })
})
