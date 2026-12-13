import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import type { RequestOptions } from '@/api/core/types'
export const safesheetsApi = {
  async backfill(apply: boolean, options: RequestOptions): Promise<{ sites: number; totalRows: number; inserted: number; logs: string[] }> {
    return (await apiClient.post('/safesheet-postgres/backfill', { apply }, {
      ...requestConfig(options),
      timeout: 120_000,
    })).data
  },
  async exists(site: string, options: RequestOptions, basePath = '/safesheets'): Promise<boolean> {
    return (await apiClient.get(`${basePath}/${encodeURIComponent(site)}`, requestConfig(options))).data.exists
  },
  async create(site: string, initialBalance: number, options: RequestOptions, basePath = '/safesheets'): Promise<void> {
    await apiClient.post(basePath, { site, initialBalance }, requestConfig(options))
  },
  async get<T = unknown>(site: string, query: { from?: string; to?: string; sortAssigned?: boolean }, options: RequestOptions, basePath = '/safesheets'): Promise<T> {
    return (await apiClient.get(`${basePath}/site/${encodeURIComponent(site)}`, {
      ...requestConfig(options),
      params: query,
    })).data
  },
  async addEntry<T = unknown>(site: string, input: unknown, options: RequestOptions, basePath = '/safesheets'): Promise<T> {
    return (await apiClient.post(`${basePath}/site/${encodeURIComponent(site)}/entries`, input, requestConfig(options))).data
  },
  async updateEntry<T = unknown>(site: string, entryId: string, input: unknown, options: RequestOptions, basePath = '/safesheets'): Promise<T> {
    return (await apiClient.put(`${basePath}/site/${encodeURIComponent(site)}/entries/${encodeURIComponent(entryId)}`, input, requestConfig(options))).data
  },
  async deleteEntry<T = unknown>(site: string, entryId: string, options: RequestOptions, basePath = '/safesheets'): Promise<T> {
    return (await apiClient.delete(`${basePath}/site/${encodeURIComponent(site)}/entries/${encodeURIComponent(entryId)}`, requestConfig(options))).data
  },
  async getDailyBalances<T = unknown>(site: string, from: string, to: string, options: RequestOptions, basePath = '/safesheets'): Promise<T> {
    return (await apiClient.get(`${basePath}/site/${encodeURIComponent(site)}/daily-balances`, {
      ...requestConfig(options),
      params: { from, to },
    })).data
  },
}
