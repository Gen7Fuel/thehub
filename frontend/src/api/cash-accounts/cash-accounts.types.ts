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

export type Ledger = {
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

export type EntryInput = {
  requestId: string
  columnId: string
  amountCents: number
  businessDate: string
  description: string
  proofFileKey?: string | null
}
