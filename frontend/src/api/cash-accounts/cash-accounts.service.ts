import { apiClient } from '@/api/core/clients'
import { requestConfig } from '@/api/core/request-context'
import { filesApi } from '@/api/files/files.api'
import { actionOptions } from '@/api/resources/action-options'

export type BalanceEffect = 'in' | 'out' | 'none'

export type CashAccountColumn = {
  id: string
  name: string
  balance_effect: BalanceEffect
  proof_required: boolean
  is_active: boolean
  manual_entry_enabled: boolean
}

export type CashAccount = {
  id: string
  name: string
  is_active: boolean
  opening_balance_cents: string
  opening_balance_set_at: string | null
  columns: CashAccountColumn[]
}

export type CashAccountInput = {
  name: string
  isActive: boolean
  openingBalanceCents?: number
  columns: Array<{ id?: string; name: string; balanceEffect: BalanceEffect; proofRequired: boolean; isActive: boolean; manualEntryEnabled: boolean }>
}

export type CashAccountEntry = {
  id: string
  account_column_id: string
  business_date: string
  description: string
  proof_file_key: string | null
  amount_cents: string
  balance_cents: string
  is_manual_entry: boolean
  recorded_by_name: string | null
}

type Ledger = {
  opening_cents: string
  closing_cents: string
  entries: CashAccountEntry[]
}

type EntrySnapshot = Pick<CashAccountEntry, 'id' | 'business_date' | 'description' | 'proof_file_key' | 'amount_cents'>

export type CashAccountChange = {
  id: string
  action: 'edited' | 'deleted' | 'reversed'
  column_name: string
  recorded_at: string
  recorded_by: string | null
  recorded_by_name: string | null
  before: EntrySnapshot
  after: EntrySnapshot | null
}

type EntryInput = {
  requestId: string
  columnId: string
  amountCents: number
  businessDate: string
  description: string
  proofFileKey?: string | null
}

const permission = 'accounting.cashAccount'
const path = '/cash-accounts'
const config = (site: string, action: 'read' | 'create' | 'update' | 'delete',
  access?: 'manageAccounts.add' | 'manageAccounts.edit' | 'manageAccounts.viewChangeLogs' | 'add' | 'edit' | 'delete') => ({
  ...requestConfig(actionOptions(
    access ? `${permission}.${access}` : permission,
    access?.startsWith('manageAccounts.') ? 'cash-accounts.manage' : 'cash-accounts.page',
    action, 'cash-account', `Cash account ${action} requested for ${site}`,
  )),
  params: { site },
})

export const cashAccountService = {
  async list(site: string): Promise<CashAccount[]> {
    return (await apiClient.get(path, config(site, 'read'))).data
  },
  async create(site: string, input: CashAccountInput): Promise<CashAccount> {
    return (await apiClient.post(path, input, config(site, 'create', 'manageAccounts.add'))).data
  },
  async update(site: string, id: string, input: CashAccountInput): Promise<CashAccount> {
    return (await apiClient.put(`${path}/${id}`, input, config(site, 'update', 'manageAccounts.edit'))).data
  },
  async changeLogs(site: string, id: string, from: string, to: string): Promise<{ timezone: string; logs: CashAccountChange[] }> {
    return (await apiClient.get(`${path}/${id}/change-logs`, {
      ...config(site, 'read', 'manageAccounts.viewChangeLogs'), params: { site, from, to },
    })).data
  },
  async ledger(site: string, id: string, from: string, to: string): Promise<Ledger> {
    return (await apiClient.get(`${path}/${id}/entries`, {
      ...config(site, 'read'), params: { site, from, to },
    })).data
  },
  async post(site: string, id: string, input: EntryInput) {
    await apiClient.post(`${path}/${id}/entries`, input, config(site, 'create', 'add'))
  },
  async editEntry(site: string, id: string, entryId: string, input: Omit<EntryInput, 'columnId'>) {
    await apiClient.put(`${path}/${id}/entries/${entryId}`, input, config(site, 'update', 'edit'))
  },
  async voidEntry(site: string, id: string, entryId: string) {
    await apiClient.delete(`${path}/${id}/entries/${entryId}`, config(site, 'delete', 'delete'))
  },
  async uploadProof(file: File) {
    const result = await filesApi.upload(file, { auth: false })
    const filename = result.filename ?? result.fileInfo?.filename
    if (!filename) throw new Error('Proof upload did not return a filename.')
    return filename
  },
}
