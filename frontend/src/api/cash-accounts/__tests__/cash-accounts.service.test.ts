import { expect, it, vi } from 'vitest'
import { cashAccountService } from '../cash-accounts.service'
import type { EntryInput } from '../cash-accounts.types'

const transport = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/core/clients', () => ({ apiClient: transport }))
vi.mock('@/api/files/files.api', () => ({ filesApi: {} }))

it('passes cash-account permissions, action headers, and site filters through the resource API', async () => {
  transport.get.mockResolvedValue({ data: { timezone: 'America/Toronto', logs: [] } })
  const result = await cashAccountService.changeLogs('Oliver', 'account', '2026-12-01', '2026-12-02')
  expect(result.logs).toEqual([])
  expect(transport.get).toHaveBeenCalledWith('/cash-accounts/account/change-logs', expect.objectContaining({
    params: { site: 'Oliver', from: '2026-12-01', to: '2026-12-02' },
    headers: expect.objectContaining({
      'X-Required-Permission': 'accounting.cashAccount.manageAccounts.viewChangeLogs',
      'X-Action-Type': 'read',
      'X-Action-Source': 'cash-accounts.manage',
    }),
  }))
  const entry: EntryInput = {
    requestId: 'request',
    columnId: 'column',
    amountCents: 2500,
    businessDate: '2026-12-01',
    description: 'Cash deposit',
  }
  await cashAccountService.post('Oliver', 'account', entry)
  expect(transport.post).toHaveBeenCalledWith('/cash-accounts/account/entries', entry, expect.objectContaining({
    params: { site: 'Oliver' },
    headers: expect.objectContaining({
      'X-Required-Permission': 'accounting.cashAccount.add',
      'X-Action-Type': 'create',
      'X-Action-Source': 'cash-accounts.page',
    }),
  }))
})
