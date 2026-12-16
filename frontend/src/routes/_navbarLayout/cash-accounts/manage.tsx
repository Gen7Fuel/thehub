import { useState, type FormEvent } from 'react'
import { createFileRoute, Link, Navigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format, subDays } from 'date-fns'
import { CashAccountProofButton } from '@/components/custom/CashAccountProofButton'
import { cashAccountService, type BalanceEffect, type CashAccount, type CashAccountChange, type CashAccountInput } from '@/api/cash-accounts/cash-accounts.service'
import { SitePicker } from '@/components/custom/sitePicker'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuth } from '@/context/AuthContext'
import { useSite } from '@/context/SiteContext'
import { formatCashAccountMoney, parseCashAccountMoney } from '@/lib/cashAccountMoney'

export const Route = createFileRoute('/_navbarLayout/cash-accounts/manage')({
  component: ManageCashAccountsRoute,
  validateSearch: (search) => ({ site: typeof search.site === 'string' ? search.site : '' }),
})

const effects: Record<BalanceEffect, string> = { in: 'Cash In', out: 'Cash Out', none: 'No Effect on Balance' }
const newColumn = (): CashAccountInput['columns'][number] => ({
  name: '', balanceEffect: 'in', proofRequired: false, isActive: true, manualEntryEnabled: false,
})

function ManageCashAccountsRoute() {
  const { user } = useAuth()
  const { selectedSite } = useSite()
  const access = user?.access?.accounting?.cashAccount
  const { site: requestedSite } = Route.useSearch()
  const permissions = access?.manageAccounts
  const authorized = access?.value === true && permissions?.value === true
  if (user && !authorized) return <Navigate to="/no-access" />
  const site = requestedSite || selectedSite || user?.location || ''
  return <ManageCashAccounts key={site} site={site} authorized={authorized}
    canAdd={permissions?.add === true} canEdit={permissions?.edit === true}
    canViewChangeLogs={permissions?.viewChangeLogs === true} />
}

function ManageCashAccounts({ site, authorized, canAdd, canEdit, canViewChangeLogs }: {
  site: string; authorized: boolean; canAdd: boolean; canEdit: boolean; canViewChangeLogs: boolean
}) {
  const navigate = Route.useNavigate()
  const [editor, setEditor] = useState<CashAccount | 'new' | null>(null)
  const [logAccount, setLogAccount] = useState<CashAccount | null>(null)
  const query = useQuery({
    queryKey: ['cash-accounts', site],
    queryFn: () => cashAccountService.list(site),
    enabled: authorized && !!site,
  })

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Manage Cash Accounts</h1>
        {canAdd && <Button disabled={!site || !authorized} onClick={() => setEditor('new')}>Add New Account</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SitePicker value={site} syncNavigation={false} onValueChange={value => void navigate({ search: { site: value } })} />
        <Button asChild variant="outline"><Link to="/cash-accounts" search={{ site }}>Back to Cash Accounts</Link></Button>
      </div>
      {!site && <p className="text-muted-foreground">Select a site to manage its cash accounts.</p>}
      {site && query.isLoading && <p role="status">Loading cash accounts…</p>}
      {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
      {query.isSuccess && !query.data.length && <p className="text-muted-foreground">This site has no cash accounts.</p>}
      <ul className="space-y-3">
        {query.data?.map(account => (
          <li key={account.id} className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-4">
            <div className="space-y-1">
              <h2 className="font-semibold">{account.name}{account.is_active ? '' : ' (inactive)'}</h2>
              <p className="text-sm">Initial safe balance {account.opening_balance_set_at
                ? formatCashAccountMoney(account.opening_balance_cents)
                : 'Not set (using $0.00)'}</p>
              <p className="text-sm text-muted-foreground">{account.columns.map(column => column.name + (column.is_active ? '' : ' (inactive)')).join(', ')}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canEdit && <Button variant="outline" onClick={() => setEditor(account)} aria-label={`Edit ${account.name}`}>Edit</Button>}
              {canViewChangeLogs && <Button variant="outline" onClick={() => setLogAccount(account)} aria-label={`Change logs for ${account.name}`}>Change Logs</Button>}
            </div>
          </li>
        ))}
      </ul>
      {editor && (editor === 'new' ? canAdd : canEdit) &&
        <AccountDialog site={site} account={editor === 'new' ? undefined : editor} close={() => setEditor(null)} />}
      {logAccount && canViewChangeLogs &&
        <ChangeLogsDialog site={site} account={logAccount} close={() => setLogAccount(null)} />}
    </div>
  )
}

const changeTags = {
  edited: { label: 'Edited', className: 'border-amber-300 text-amber-800 dark:text-amber-300' },
  deleted: { label: 'Deleted', className: 'border-red-300 text-red-700 dark:text-red-300' },
  reversed: { label: 'Reversed', className: 'border-border text-muted-foreground' },
}

function EntryDetails({ label, entry, before, comparison }: {
  label: string; entry: CashAccountChange['before']; before?: CashAccountChange['before']
  comparison?: { before: string | null; after: string | null }
}) {
  const proof = entry.proof_file_key || null
  const proofStatus = !before ? undefined
    : (before.proof_file_key || null) === proof ? 'Unchanged'
    : proof ? 'Changed' : 'Removed'

  return (
    <div className="min-w-0 space-y-1 rounded-md bg-muted/50 p-3 text-sm">
      <p className="font-medium">{label} · Entry #{entry.id}</p>
      <p>{entry.business_date} · {formatCashAccountMoney(entry.amount_cents)}</p>
      {entry.description && <p className="whitespace-pre-wrap break-words">{entry.description}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Proof:</span>
        {proof ? (
          <CashAccountProofButton file={proof} label={`Open proof photo for ${label.toLowerCase()}`}
            className="size-9" comparison={comparison} />
        ) : <span className="text-muted-foreground">No proof attached</span>}
        {proofStatus && (
          <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
            changeTags[proofStatus === 'Changed' ? 'edited' : proofStatus === 'Removed' ? 'deleted' : 'reversed'].className
          }`}>{proofStatus}</span>
        )}
      </div>
    </div>
  )
}

function ChangeLogsDialog({ site, account, close }: { site: string; account: CashAccount; close: () => void }) {
  const [from, setFrom] = useState(() => format(subDays(new Date(), 6), 'yyyy-MM-dd'))
  const [to, setTo] = useState(() => format(new Date(), 'yyyy-MM-dd'))
  const validRange = !!from && !!to && from <= to
  const query = useQuery({
    queryKey: ['cash-account-change-logs', site, account.id, from, to],
    queryFn: () => cashAccountService.changeLogs(site, account.id, from, to),
    enabled: validRange,
  })
  const timestamp = query.data && new Intl.DateTimeFormat(undefined, {
    timeZone: query.data.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })

  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Change Logs · {account.name}</DialogTitle>
          <DialogDescription>Entry edits and reversals by the date the change was recorded at the site.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-3">
          <label className="space-y-1 text-sm">From<Input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
          <label className="space-y-1 text-sm">To<Input type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        </div>
        {!validRange && <p role="alert" className="text-sm text-destructive">Select a start and end date in order.</p>}
        {query.isLoading && <p role="status">Loading change logs…</p>}
        {query.error && <p role="alert" className="text-destructive">{query.error.message}</p>}
        {query.data?.logs.length === 0 && <p className="text-sm text-muted-foreground">No changes recorded in this date range.</p>}
        <ul className="space-y-3">
          {query.data?.logs.map(log => {
            const comparison = log.after ? { before: log.before.proof_file_key, after: log.after.proof_file_key } : undefined
            return (
              <li key={log.id} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className={`rounded-full border px-2 py-0.5 font-medium ${changeTags[log.action].className}`}>{changeTags[log.action].label}</span>
                  <span className="font-medium">{log.column_name}</span>
                </div>
                <p className="break-words text-sm text-muted-foreground">
                  {log.recorded_by_name || log.recorded_by || 'Unknown user'} · <time dateTime={log.recorded_at}>{timestamp?.format(new Date(log.recorded_at))}</time>
                </p>
                <div className={log.after ? 'grid gap-2 sm:grid-cols-2' : ''}>
                  <EntryDetails label={log.after ? 'Before' : 'Original entry'} entry={log.before} comparison={comparison} />
                  {log.after && <EntryDetails label="After" entry={log.after} before={log.before} comparison={comparison} />}
                </div>
              </li>
            )
          })}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

function AccountDialog({ site, account, close }: { site: string; account?: CashAccount; close: () => void }) {
  const [name, setName] = useState(account?.name ?? '')
  const [active, setActive] = useState(account?.is_active ?? true)
  const [includeOpening, setIncludeOpening] = useState(false)
  const [opening, setOpening] = useState('')
  const [columns, setColumns] = useState<CashAccountInput['columns']>(() => account ? account.columns.map(column => ({
    id: column.id, name: column.name, balanceEffect: column.balance_effect,
    proofRequired: column.proof_required, isActive: column.is_active, manualEntryEnabled: column.manual_entry_enabled,
  })) : [newColumn()])
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: () => {
      const input: CashAccountInput = {
        name, isActive: active, columns,
        ...(includeOpening ? { openingBalanceCents: parseCashAccountMoney(opening) } : {}),
      }
      return account ? cashAccountService.update(site, account.id, input) : cashAccountService.create(site, input)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['cash-accounts', site] }),
        queryClient.invalidateQueries({ queryKey: ['payable-cash-accounts', site] }),
        queryClient.invalidateQueries({ queryKey: ['cash-account-entries', site] }),
      ])
      close()
    },
  })
  const changeColumn = (index: number, changes: Partial<CashAccountInput['columns'][number]>) =>
    setColumns(previous => previous.map((column, i) => i === index ? { ...column, ...changes } : column))
  const invalidColumns = (['in', 'out'] as const).some(effect => {
    const matches = columns.filter(column => column.balanceEffect === effect)
    return matches.length > 1 || matches.some(column => !column.isActive)
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!invalidColumns) save.mutate()
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) close() }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{account ? `Edit ${account.name}` : 'Add Cash Account'}</DialogTitle>
          <DialogDescription>Set the account status, initial balance, and posting columns.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-sm">Account name<Input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /> Active account</label>
          <fieldset className="space-y-2 rounded-md border p-3">
            <legend className="px-1 font-medium">Initial Balance</legend>
            {account?.opening_balance_set_at
              ? <p className="text-sm">{formatCashAccountMoney(account.opening_balance_cents)} · Locked</p>
              : <>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={includeOpening} onChange={event => setIncludeOpening(event.target.checked)} /> Set the initial balance now</label>
                {includeOpening
                  ? <label className="block text-sm">Initial balance (CAD)<Input required inputMode="decimal" value={opening} onChange={event => setOpening(event.target.value)} /></label>
                  : <p className="text-sm text-muted-foreground">Use $0.00 until the initial balance is set.</p>}
              </>}
          </fieldset>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-medium">Columns</h3>
              <Button type="button" size="sm" variant="outline" disabled={columns.length >= 50} onClick={() => setColumns(previous => [...previous, { ...newColumn(), balanceEffect: 'none' }])}>Add Column</Button>
            </div>
            {columns.map((column, index) => (
              <fieldset key={column.id ?? `new-${index}`} className="space-y-2 rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">Column {index + 1}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-sm">Name<Input required maxLength={100} value={column.name} onChange={event => changeColumn(index, { name: event.target.value })} /></label>
                  <div className="space-y-1 text-sm">
                    <span>Balance effect</span>
                    <Select value={column.balanceEffect} onValueChange={value => changeColumn(index, {
                      balanceEffect: value as BalanceEffect, ...(value !== 'none' && { isActive: true }),
                    })}>
                      <SelectTrigger aria-label={`Column ${index + 1} balance effect`}><SelectValue /></SelectTrigger>
                      <SelectContent>{Object.entries(effects).map(([value, label]) => (
                        <SelectItem key={value} value={value} disabled={value !== 'none' && value !== column.balanceEffect &&
                          columns.some(other => other.balanceEffect === value)}>{label}</SelectItem>
                      ))}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={column.proofRequired} onChange={event => changeColumn(index, { proofRequired: event.target.checked })} /> Proof required</label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={column.isActive} onChange={event => changeColumn(index, { isActive: event.target.checked })}
                      disabled={column.balanceEffect !== 'none' && column.isActive} /> Active column
                  </label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={column.manualEntryEnabled} onChange={event => changeColumn(index, { manualEntryEnabled: event.target.checked })} /> Manual Entry Enabled</label>
                  {!column.id && columns.length > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => setColumns(previous => previous.filter((_, i) => i !== index))}>Remove</Button>}
                </div>
              </fieldset>
            ))}
          </div>
          {invalidColumns && <p role="alert" className="text-destructive">Use at most one Cash In and one Cash Out column. Both must be active.</p>}
          {save.error && <p role="alert" className="text-destructive">{save.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || invalidColumns}>{save.isPending ? 'Saving…' : 'Save Account'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
