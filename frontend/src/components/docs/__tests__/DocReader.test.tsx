import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense } from 'react'
import { expect, it, vi } from 'vitest'
import { Route } from '@/routes/_navbarLayout/doc-reader'

const mocks = vi.hoisted(() => ({ download: false, get: vi.fn() }))

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'reader', access: { docReader: { value: true, downloadDoc: mocks.download } } } }),
}))
vi.mock('@/api/core/clients', () => ({ apiClient: { get: mocks.get } }))
vi.mock('@/components/docs/DocsPreview', () => ({
  PreviewPaper: ({ scrollTarget }: { scrollTarget: { id: string } | null }) => <p>Reading {scrollTarget?.id ?? 'from top'}</p>,
}))

it('browses published cards, jumps from the mobile outline, and gates export separately', async () => {
  const activity = { kind: 'New', at: Date.now() }
  const document = { id: 'handbook', title: 'Operations Handbook', version: 'VER-B', publishedAt: '2026-12-01T11:00:00Z', activity }
  mocks.get.mockImplementation(async (path) => ({
    data: path.endsWith('/library')
      ? [{ id: 'operations', name: 'Operations', documents: [document], activity }]
      : { ...document, sections: [{ _id: 'checklist', title: 'Checklist', number: '1', badge: 'Updated', bodyJson: { type: 'doc' } }] },
  }))
  const Component = Route.options.component!
  const client = new QueryClient()
  const page = () => <QueryClientProvider client={client}><Suspense fallback={null}><Component /></Suspense></QueryClientProvider>
  const { rerender } = render(page())
  fireEvent.click(await screen.findByRole('button', { name: /operations\s*new\s*1 document/i }, { timeout: 10_000 }))
  expect(screen.getByText('New')).toBeInTheDocument()
  expect(screen.getByText(/last updated on/i)).toBeInTheDocument()
  expect(screen.queryByText(/VER-B/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /operations handbook/i }))
  expect(await screen.findByText('Reading from top')).toBeInTheDocument()
  expect(screen.getByText(/last updated on/i)).toBeInTheDocument()
  expect(screen.queryByText(/VER-B/)).toBeNull()
  expect(screen.queryByRole('button', { name: /export pdf/i })).toBeNull()
  const outline = screen.getByRole('button', { name: 'Sections' })
  fireEvent.click(outline)
  expect(outline).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Updated')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /checklist/i }))
  expect(screen.getByText('Reading checklist')).toBeInTheDocument()
  expect(outline).toHaveAttribute('aria-expanded', 'false')
  expect(mocks.get).toHaveBeenCalledWith('/documentation-reader/library/handbook', expect.objectContaining({
    signal: expect.anything(),
  }))
  mocks.download = true
  rerender(page())
  expect(screen.getByRole('button', { name: /export pdf/i })).toBeInTheDocument()
}, 15_000)
