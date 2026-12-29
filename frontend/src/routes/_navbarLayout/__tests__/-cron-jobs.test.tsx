import { Suspense, type ComponentType } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
import type { CronJob, CronRun } from '@/api/cron-jobs/cron-jobs.service'
import { ApiError } from '@/api/core/errors'

const waitForRoute = { timeout: 5_000 }
const scheduledRun: CronRun = {
  id: 'scheduled-1', jobKey: 'dashboard-cache', status: 'partial', trigger: 'scheduled',
  scheduledFor: '2026-12-01T13:00:00.000Z', requestedAt: '2026-12-01T13:00:00.000Z',
  startedAt: '2026-12-01T13:00:02.000Z', finishedAt: '2026-12-01T13:00:05.000Z', durationMs: 3000,
}
const manualRun: CronRun = {
  id: 'manual-1', jobKey: 'dashboard-cache', status: 'queued', trigger: 'manual-ui', requestedAt: '2026-12-01T14:00:00.000Z',
}
const jobs: CronJob[] = [
  {
    key: 'dashboard-cache', name: 'Dashboard Cache', description: 'Refreshes the cache for all stores.',
    expression: '0 8 * * *', timezone: 'America/Toronto', registered: true, manualEnabled: true,
    trackingEnabled: true, nextRunAt: '2026-12-02T13:00:00.000Z', lastRun: scheduledRun,
    manual: { impact: 'Refresh the dashboard cache for every store.', fields: [] },
  },
  {
    key: 'legacy-job', name: 'Legacy Job', description: 'A scheduled job.', expression: '0 6 * * *',
    timezone: 'UTC', registered: true, manualEnabled: false, trackingEnabled: false,
  },
  {
    key: 'archived-job', name: 'Archived Job', description: 'An archived job.', timezone: 'UTC', registered: false,
    manualEnabled: true, manual: { impact: 'Legacy configuration.', fields: [] },
  },
  {
    key: 'hub-log-archive', name: 'Hub Logs archive', description: 'Archive older access and change logs.',
    expression: '0 8 * * *', timezone: 'UTC', registered: true, manualEnabled: true, trackingEnabled: true,
    manual: {
      impact: 'Copies eligible logs to Azure and removes verified records from MongoDB.',
      fields: [
        { name: 'type', label: 'Log type', type: 'choice', required: true, choices: [
          { value: 'access', label: 'Access logs' }, { value: 'change', label: 'Change logs' },
        ] },
        { name: 'safeDays', label: 'Safe days', type: 'integer', min: 0, required: true },
      ],
    },
  },
  {
    key: 'fuel-sales-estimates', name: 'Fuel sales estimates', description: 'Save estimated fuel sales.',
    expression: '0 7 * * *', timezone: 'America/Toronto', registered: true, manualEnabled: true, trackingEnabled: true,
    manual: {
      impact: 'Save estimates for the inclusive date range.',
      fields: [
        { name: 'fromDate', label: 'From date', type: 'date', required: true },
        { name: 'toDate', label: 'To date', type: 'date', required: true },
      ],
    },
  },
  {
    key: 'cycle-count-weekly', name: 'Weekly cycle count', description: 'Generate cycle counts and archive records.',
    expression: '0 3 * * 0', timezone: 'America/Toronto', registered: true, manualEnabled: true, trackingEnabled: true,
    manual: {
      impact: 'Generate cycle counts across all eligible sites.',
      fields: [{ name: 'startDate', label: 'Start date', type: 'date' }],
    },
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
      if (path === '/cron-jobs/hub-log-archive/runs/manual-1') return Promise.resolve({ data: { run: {
        ...manualRun, jobKey: 'hub-log-archive', params: { type: 'change', safeDays: 0 }, logs: [],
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
    expect(screen.queryByRole('button', { name: 'Run Hub Logs archive now' })).toBeNull()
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

  it('uses one run permission for eligible jobs and hides controls for archived and unsupported jobs', async () => {
    setPermissions(true, true)
    renderCronJobs()
    expect(await screen.findByRole('button', { name: 'Run Dashboard Cache now' }, waitForRoute)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Run Hub Logs archive now' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Run Weekly cycle count now' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Run Archived Job now' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run Legacy Job now' })).toBeNull()
  })

  it('opens a known active run after a conflict', async () => {
    setPermissions(true, true)
    mocks.post.mockRejectedValue(new ApiError({
      isAxiosError: true,
      response: { status: 409, data: { message: 'A run is already active.', runId: manualRun.id } },
    }))
    const user = userEvent.setup()
    renderCronJobs()
    await user.click(await screen.findByRole('button', { name: 'Run Dashboard Cache now' }, waitForRoute))

    expect(await screen.findByText('A run is already active.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'View run' }))
    expect(await within(screen.getByRole('dialog', { name: 'Dashboard Cache' })).findByText('Starting refresh')).toBeTruthy()
  })

  it('shows sensitive job scope and requires valid typed inputs before posting', async () => {
    setPermissions(true, true)
    const user = userEvent.setup()
    renderCronJobs()
    await user.click(await screen.findByRole('button', { name: 'Run Hub Logs archive now' }, waitForRoute))
    const confirmation = within(screen.getByRole('dialog', { name: 'Run Hub Logs archive' }))
    expect(confirmation.getByText('Copies eligible logs to Azure and removes verified records from MongoDB.')).toBeTruthy()
    expect(mocks.post).not.toHaveBeenCalled()
    const confirm = confirmation.getByRole('button', { name: 'Confirm run' })
    await user.click(confirm)
    expect(confirmation.getByText('Log type is required.')).toBeTruthy()
    expect(confirmation.getByText('Safe days is required.')).toBeTruthy()
    expect(document.activeElement).toBe(confirmation.getByLabelText('Log type'))
    expect(mocks.post).not.toHaveBeenCalled()

    await user.selectOptions(confirmation.getByLabelText('Log type'), 'change')
    const safeDays = confirmation.getByLabelText('Safe days')
    fireEvent.change(safeDays, { target: { value: '-1' } })
    await user.click(confirm)
    expect(confirmation.getByText('Enter 0 or more.')).toBeTruthy()
    expect(mocks.post).not.toHaveBeenCalled()

    fireEvent.change(safeDays, { target: { value: '0' } })
    await user.click(confirm)
    expect(mocks.post).toHaveBeenCalledWith('/cron-jobs/hub-log-archive/runs', { type: 'change', safeDays: 0 },
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Required-Permission': 'settings.cronJobs.run' }) }))
    const parameters = within(await screen.findByRole('region', { name: 'Run parameters' }))
    expect(parameters.getByText('Change logs')).toBeTruthy()
    expect(parameters.getByText('0')).toBeTruthy()
  })

  it.each([[undefined, {}], ['2026-12-07', { startDate: '2026-12-07' }]])('submits an optional date only when one is selected (%s)', async (date, body) => {
    setPermissions(true, true)
    const user = userEvent.setup()
    renderCronJobs()
    await user.click(await screen.findByRole('button', { name: 'Run Weekly cycle count now' }, waitForRoute))
    const confirmation = within(screen.getByRole('dialog', { name: 'Run Weekly cycle count' }))
    if (date) fireEvent.change(confirmation.getByLabelText('Start date'), { target: { value: date } })
    await user.click(confirmation.getByRole('button', { name: 'Confirm run' }))
    expect(mocks.post).toHaveBeenCalledWith('/cron-jobs/cycle-count-weekly/runs', body, expect.anything())
  })

  it('requires both dates before queuing fuel sales estimates', async () => {
    setPermissions(true, true)
    const user = userEvent.setup()
    renderCronJobs()
    await user.click(await screen.findByRole('button', { name: 'Run Fuel sales estimates now' }, waitForRoute))
    const confirmation = within(screen.getByRole('dialog', { name: 'Run Fuel sales estimates' }))
    const confirm = confirmation.getByRole('button', { name: 'Confirm run' })
    fireEvent.change(confirmation.getByLabelText('From date'), { target: { value: '2027-01-04' } })
    await user.click(confirm)
    expect(confirmation.getByRole('alert').textContent).toContain('To date is required.')
    expect(mocks.post).not.toHaveBeenCalled()

    fireEvent.change(confirmation.getByLabelText('To date'), { target: { value: '2027-01-10' } })
    await user.click(confirm)
    expect(mocks.post).toHaveBeenCalledWith('/cron-jobs/fuel-sales-estimates/runs',
      { fromDate: '2027-01-04', toDate: '2027-01-10' }, expect.anything())
  })
})
