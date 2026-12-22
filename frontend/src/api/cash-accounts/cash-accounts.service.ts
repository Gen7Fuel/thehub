import { filesApi } from '@/api/files/files.api'
import { actionOptions } from '@/api/resources/action-options'
import { cashAccountsApi } from './cash-accounts.api'
import type { CashAccountInput, EntryInput } from './cash-accounts.types'

export type { BalanceEffect, CashAccountColumn, CashAccount, CashAccountInput, CashAccountEntry, CashAccountChange } from './cash-accounts.types'

const permission = 'accounting.cashAccount'
const options = (site: string, action: 'read' | 'create' | 'update' | 'delete',
  access?: 'manageAccounts.add' | 'manageAccounts.edit' | 'manageAccounts.viewChangeLogs' | 'add' | 'edit' | 'delete') => actionOptions(
  access ? `${permission}.${access}` : permission,
  access?.startsWith('manageAccounts.') ? 'cash-accounts.manage' : 'cash-accounts.page',
  action, 'cash-account', `Cash account ${action} requested for ${site}`,
)

export const cashAccountService = {
  list(site: string) {
    return cashAccountsApi.list(site, options(site, 'read'))
  },
  create(site: string, input: CashAccountInput) {
    return cashAccountsApi.create(site, input, options(site, 'create', 'manageAccounts.add'))
  },
  update(site: string, id: string, input: CashAccountInput) {
    return cashAccountsApi.update(site, id, input, options(site, 'update', 'manageAccounts.edit'))
  },
  changeLogs(site: string, id: string, from: string, to: string) {
    return cashAccountsApi.changeLogs(site, id, from, to, options(site, 'read', 'manageAccounts.viewChangeLogs'))
  },
  ledger(site: string, id: string, from: string, to: string) {
    return cashAccountsApi.ledger(site, id, from, to, options(site, 'read'))
  },
  post(site: string, id: string, input: EntryInput) {
    return cashAccountsApi.post(site, id, input, options(site, 'create', 'add'))
  },
  editEntry(site: string, id: string, entryId: string, input: Omit<EntryInput, 'columnId'>) {
    return cashAccountsApi.editEntry(site, id, entryId, input, options(site, 'update', 'edit'))
  },
  voidEntry(site: string, id: string, entryId: string) {
    return cashAccountsApi.voidEntry(site, id, entryId, options(site, 'delete', 'delete'))
  },
  async uploadProof(file: File) {
    const result = await filesApi.upload(file, { auth: false })
    const filename = result.filename ?? result.fileInfo?.filename
    if (!filename) throw new Error('Proof upload did not return a filename.')
    return filename
  },
}
