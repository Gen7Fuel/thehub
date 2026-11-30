import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => navigate,
}))

import { Route } from '../../audit'

const LegacyAuditRedirect = Route.options.component! as typeof Route.options.component & {
  preload?: () => Promise<unknown>
}

beforeAll(async () => {
  await LegacyAuditRedirect.preload?.()
})

afterEach(() => {
  vi.useRealTimers()
  navigate.mockClear()
})

describe('Legacy Station Audits cutover', () => {
  it('shows the move notice and opens the new module on request', async () => {
    render(<Suspense><LegacyAuditRedirect /></Suspense>)

    expect(await screen.findByRole('dialog', { name: 'Station Audits has moved' }, { timeout: 5000 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Station Audits' }))

    expect(navigate).toHaveBeenCalledWith({ to: '/station-audits', replace: true })
  })

  it('automatically redirects after the notice', () => {
    vi.useFakeTimers()
    render(<Suspense><LegacyAuditRedirect /></Suspense>)

    expect(navigate).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(5000))

    expect(navigate).toHaveBeenCalledWith({ to: '/station-audits', replace: true })
  })
})
import { Suspense } from 'react'
