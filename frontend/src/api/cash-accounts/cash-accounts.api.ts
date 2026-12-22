import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { RequestOptions } from '@/api/core/types'
import type { CashAccount, CashAccountChange, CashAccountInput, EntryInput, Ledger } from './cash-accounts.types'

const path = '/cash-accounts'

export const cashAccountsApi = {
  async list(site: string, options: RequestOptions): Promise<CashAccount[]> {
    return (await apiClient.get(path, { ...requestConfig(options), params: { site } })).data
  },
  async create(site: string, input: CashAccountInput, options: RequestOptions): Promise<CashAccount> {
    return (await apiClient.post(path, input, { ...requestConfig(options), params: { site } })).data
  },
  async update(site: string, id: string, input: CashAccountInput, options: RequestOptions): Promise<CashAccount> {
    return (await apiClient.put(`${path}/${id}`, input, { ...requestConfig(options), params: { site } })).data
  },
  async changeLogs(site: string, id: string, from: string, to: string, options: RequestOptions): Promise<{ timezone: string; logs: CashAccountChange[] }> {
    return (await apiClient.get(`${path}/${id}/change-logs`, { ...requestConfig(options), params: { site, from, to } })).data
  },
  async ledger(site: string, id: string, from: string, to: string, options: RequestOptions): Promise<Ledger> {
    return (await apiClient.get(`${path}/${id}/entries`, { ...requestConfig(options), params: { site, from, to } })).data
  },
  async post(site: string, id: string, input: EntryInput, options: RequestOptions) {
    await apiClient.post(`${path}/${id}/entries`, input, { ...requestConfig(options), params: { site } })
  },
  async editEntry(site: string, id: string, entryId: string, input: Omit<EntryInput, 'columnId'>, options: RequestOptions) {
    await apiClient.put(`${path}/${id}/entries/${entryId}`, input, { ...requestConfig(options), params: { site } })
  },
  async voidEntry(site: string, id: string, entryId: string, options: RequestOptions) {
    await apiClient.delete(`${path}/${id}/entries/${entryId}`, { ...requestConfig(options), params: { site } })
  },
}
