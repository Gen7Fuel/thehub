import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Camera, Image, Pencil, Trash2 } from 'lucide-react'
import { createFileRoute, Link, Navigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { DateRange } from 'react-day-picker'
import { cashAccountService, type CashAccount, type CashAccountColumn, type CashAccountEntry } from '@/api/cash-accounts/cash-accounts.service'
import { SitePicker } from '@/components/custom/sitePicker'
import { DatePickerWithRange } from '@/components/custom/datePickerWithRange'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuth } from '@/context/AuthContext'
import { useSite } from '@/context/SiteContext'
import { formatCashAccountMoney, parseCashAccountMoney } from '@/lib/cashAccountMoney'
import { ymd } from '@/lib/safesheetUtils'

export const Route = createFileRoute('/_navbarLayout/cash-accounts/')({
  component: CashAccountsRoute,
  validateSearch: (search) => ({ site: typeof search.site === 'string' ? search.site : '' }),
})

function CashAccountsRoute() {
  const { user } = useAuth()
  const { selectedSite } = useSite()
  const access = user?.access?.accounting?.cashAccount
  const { site: requestedSite } = Route.useSearch()
  if (user && !access?.value) return <Navigate to="/no-access" />
  const site = requestedSite || selectedSite || user?.location || ''
  return <CashAccountsPage key={site} site={site} manage={access?.manageAccounts?.value === true} authorized={access?.value === true}
    canAdd={access?.add === true} canEdit={access?.edit === true} canDelete={access?.delete === true}
    canViewEntryOwner={access?.viewEntryOwner === true} />
}

function CashAccountsPage({ site, manage, authorized, canAdd, canEdit, canDelete, canViewEntryOwner }: {
  site: string; manage: boolean; authorized: boolean; canAdd: boolean; canEdit: boolean; canDelete: boolean
  canViewEntryOwner: boolean
}) {
  const navigate = Route.useNavigate()
  const [selected, setSelected] = useState('')
  const [entryColumn, setEntryColumn] = useState('')
  const [editEntry, setEditEntry] = useState<CashAccountEntry>()
  const [deleteEntry, setDeleteEntry] = useState<CashAccountEntry>()
  const [date, setDate] = useState<DateRange | undefined>(() => {
    const to = new Date()
    const from = new Date(to)
    from.setDate(from.getDate() - 6)
    return { from, to }
  })
  const accountQuery = useQuery({
    queryKey: ['cash-accounts', site],
    queryFn: () => cashAccountService.list(site),
    enabled: authorized && !!site,
  })
  const accounts = accountQuery.data ?? []
  const account = accounts.find(item => item.id === selected) ?? accounts.find(item => item.is_active) ?? accounts[0]
  const from = date?.from ? ymd(date.from) : ''
  const to = date?.to ? ymd(date.to) : from
  const ledger = useQuery({
    queryKey: ['cash-account-entries', site, account?.id, from, to],
    queryFn: () => cashAccountService.ledger(site, account!.id, from, to),
    enabled: authorized && !!account && !!from && !!to,
  })
  const usableColumns = account?.is_active
    ? account.columns.filter(column => column.is_active && column.manual_entry_enabled)
    : []
  const cashInColumn = usableColumns.find(column => column.balance_effect === 'in')

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold">Cash Accounts</h1>
      <div className="flex flex-wrap items-center gap-2">
        <SitePicker value={site} syncNavigation={false} onValueChange={(value) => void navigate({ search: { site: value } })} />
        <Select value={account?.id ?? ''} onValueChange={setSelected} disabled={!accounts.length}>
          <SelectTrigger className="w-[220px]" aria-label="Cash account">
            <SelectValue placeholder="Select a cash account" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map(item => <SelectItem key={item.id} value={item.id}>{item.name}{item.is_active ? '' : ' (inactive)'}</SelectItem>)}
          </SelectContent>
        </Select>
        <DatePickerWithRange date={date} setDate={setDate} />
        {canAdd && (
          <Button disabled={!usableColumns.length} title={usableColumns.length ? undefined : 'No columns allow manual entries'} onClick={() => setEntryColumn((cashInColumn ?? usableColumns[0]).id)}>Add Entry</Button>
        )}
        {manage && <Button asChild variant="outline"><Link to="/cash-accounts/manage" search={{ site }}>Manage Cash Accounts</Link></Button>}
      </div>
      {accountQuery.error && <p role="alert" className="text-destructive">{accountQuery.error.message}</p>}
      {ledger.error && <p role="alert" className="text-destructive">{ledger.error.message}</p>}
      {site && accountQuery.isLoading && <p role="status">Loading cash accounts…</p>}
      {!site && <p className="text-muted-foreground">Select a site to view its cash accounts.</p>}
      {site && accountQuery.isSuccess && !account && <p className="text-muted-foreground">This site has no cash accounts.</p>}
      {account && !account.is_active && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3">This cash account is inactive. You can view its history.</p>}
      {account && ledger.isLoading && <p role="status">Loading entries…</p>}
      {account && ledger.data && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <p>Opening balance <strong>{formatCashAccountMoney(ledger.data.opening_cents)}</strong></p>
            <p>Closing balance <strong>{formatCashAccountMoney(ledger.data.closing_cents)}</strong></p>
          </div>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-muted">
                <tr>
                  <th className="p-3">Date</th><th className="p-3">Description</th>
                  {account.columns.map(column => <th key={column.id} className="p-3 text-right">{column.name}{column.is_active ? '' : ' (inactive)'}</th>)}
                  <th className="p-3 text-right">Running Balance</th>
                  {canViewEntryOwner && <th className="p-3">Recorded By</th>}
                  <th className="p-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {ledger.data.entries.map(entry => (
                  <tr key={entry.id} className="border-t even:bg-muted/30">
                    <td className="p-3">{entry.business_date}</td><td className="p-3">{entry.description}</td>
                    {account.columns.map(column => <td key={column.id} className="p-3 text-right tabular-nums">
                      {entry.account_column_id === column.id ? formatCashAccountMoney(entry.amount_cents) : ''}
                    </td>)}
                    <td className="p-3 text-right tabular-nums">{formatCashAccountMoney(entry.balance_cents)}</td>
                    {canViewEntryOwner && <td className="p-3">{entry.recorded_by_name ?? '—'}</td>}
                    <td className="p-3">
                      <div className="grid min-h-11 w-max grid-cols-[repeat(3,2.75rem)] items-center gap-2">
                        {entry.proof_file_key && <Button asChild size="icon" variant="outline" className="col-start-1 row-start-1 size-11 border-blue-300 text-blue-600 hover:bg-blue-50 hover:text-blue-700 dark:border-blue-800 dark:text-blue-400 dark:hover:bg-blue-950 dark:hover:text-blue-300">
                          <a aria-label="View proof photo" title="View proof photo" target="_blank" rel="noreferrer" href={`/cdn/download/${encodeURIComponent(entry.proof_file_key)}`}>
                            <Image aria-hidden="true" />
                          </a>
                        </Button>}
                        {entry.is_manual_entry && account.is_active &&
                          account.columns.some(column => column.id === entry.account_column_id && column.is_active) && <>
                            {canEdit && (
                              <Button type="button" size="icon" variant="outline" className="col-start-2 row-start-1 size-11 border-amber-300 text-amber-700 hover:bg-amber-50 hover:text-amber-800 dark:border-amber-800 dark:text-amber-400 dark:hover:bg-amber-950 dark:hover:text-amber-300" aria-label="Edit entry" title="Edit entry" onClick={() => setEditEntry(entry)}>
                                <Pencil aria-hidden="true" />
                              </Button>
                            )}
                            {canDelete && (
                              <Button type="button" size="icon" variant="outline" className="col-start-3 row-start-1 size-11 border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950 dark:hover:text-red-300" aria-label="Delete entry" title="Delete entry" onClick={() => setDeleteEntry(entry)}>
                                <Trash2 aria-hidden="true" />
                              </Button>
                            )}
                          </>}
                      </div>
                    </td>
                  </tr>
                ))}
                {!ledger.data.entries.length && <tr><td className="p-4 text-muted-foreground" colSpan={account.columns.length + (canViewEntryOwner ? 5 : 4)}>No entries in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {account && ((canAdd && entryColumn) || (canEdit && editEntry)) && <EntryDialog
        key={editEntry?.id ?? 'new'}
        site={site} account={account} columns={usableColumns} entry={editEntry}
        initialColumn={editEntry?.account_column_id ?? entryColumn}
        close={() => { setEntryColumn(''); setEditEntry(undefined) }}
      />}
      {account && deleteEntry && <VoidEntryDialog site={site} account={account} entry={deleteEntry} close={() => setDeleteEntry(undefined)} />}
    </div>
  )
}

function EntryDialog({ site, account, columns, initialColumn, entry, close }: {
  site: string; account: CashAccount; columns: CashAccountColumn[]; initialColumn: string; entry?: CashAccountEntry; close: () => void
}) {
  const [columnId, setColumnId] = useState(initialColumn)
  const [amount, setAmount] = useState(() => entry ? (Number(entry.amount_cents) / 100).toFixed(2) : '')
  const [businessDate, setBusinessDate] = useState(entry?.business_date ?? ymd(new Date()))
  const [description, setDescription] = useState(entry?.description ?? '')
  const [proof, setProof] = useState<File>()
  const [capturedPhoto, setCapturedPhoto] = useState<File>()
  const [photoError, setPhotoError] = useState('')
  const cameraInput = useRef<HTMLInputElement>(null)
  const [uploaded, setUploaded] = useState<string | undefined>(entry?.proof_file_key ?? undefined)
  const [requestId] = useState(() => crypto.randomUUID())
  const queryClient = useQueryClient()
  const column = (entry ? account.columns : columns).find(item => item.id === columnId)
  const mutation = useMutation({
    mutationFn: async () => {
      const amountCents = parseCashAccountMoney(amount)
      if (amountCents <= 0) throw new Error('Enter an amount greater than zero.')
      if (!businessDate) throw new Error('Choose a business date.')
      if (!column) throw new Error('Choose a column that accepts manual entries.')
      if (column.proof_required && !proof && !uploaded && (!entry || entry.proof_file_key)) {
        throw new Error('Attach proof for this column.')
      }
      const proofFileKey = uploaded ?? (proof ? await cashAccountService.uploadProof(proof) : undefined)
      setUploaded(proofFileKey)
      const input = { requestId, amountCents, businessDate, description, proofFileKey: proofFileKey ?? null }
      if (entry) await cashAccountService.editEntry(site, account.id, entry.id, input)
      else await cashAccountService.post(site, account.id, { ...input, columnId })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['cash-account-entries', site, account.id] })
      close()
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!capturedPhoto && !mutation.isPending) mutation.mutate()
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{entry ? 'Edit Cash Account Entry' : 'Add Cash Account Entry'}</DialogTitle>
          <DialogDescription>{entry ? `Update the amount, business date, description, or proof photo in ${account.name}.`
            : `Choose the column that applies to this entry in ${account.name}.`}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {entry ? <label className="block text-sm">Column
            <Input readOnly value={account.columns.find(item => item.id === entry.account_column_id)?.name ?? ''} />
          </label> : <Select value={columnId} onValueChange={setColumnId} disabled={mutation.isPending}>
            <SelectTrigger aria-label="Entry column"><SelectValue /></SelectTrigger>
            <SelectContent>{columns.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
          </Select>}
          <label className="block text-sm">Amount (CAD)<Input required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
          <label className="block text-sm">Business date<Input type="date" required value={businessDate} onChange={event => setBusinessDate(event.target.value)} /></label>
          <label className="block text-sm">Description<Input maxLength={500} value={description} onChange={event => setDescription(event.target.value)} /></label>
          <div className="space-y-2 text-sm">
            <p>Proof{column?.proof_required ? ' (required)' : ''}</p>
            <input
              ref={cameraInput}
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (!file) return
                if (file.type && !file.type.startsWith('image/')) {
                  setPhotoError('Choose an image for proof.')
                  return
                }
                setPhotoError('')
                setCapturedPhoto(file)
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              {proof && <ProofPhoto file={proof} alt="Attached proof photo" className="size-16 rounded-md border object-cover" />}
              {!proof && uploaded && <img src={`/cdn/download/${encodeURIComponent(uploaded)}`} alt="Attached proof photo" className="size-16 rounded-md border object-cover" />}
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => cameraInput.current?.click()}>
                <Camera aria-hidden="true" /> {proof || uploaded ? 'Replace Proof Photo' : 'Take Proof Photo'}
              </Button>
              {(proof || uploaded) && !column?.proof_required && <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={() => {
                setProof(undefined)
                setUploaded(undefined)
              }}>Remove</Button>}
            </div>
            {photoError && <p role="alert" className="text-destructive">{photoError}</p>}
          </div>
          {mutation.error && <p role="alert" className="text-destructive">{mutation.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={mutation.isPending || (!entry && !column) || !!capturedPhoto}>{mutation.isPending ? 'Saving…' : 'Save Entry'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {capturedPhoto && (
        <Dialog open onOpenChange={open => { if (!open) setCapturedPhoto(undefined) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Review Proof Photo</DialogTitle>
              <DialogDescription>Confirm the photo to attach it to this entry.</DialogDescription>
            </DialogHeader>
            <ProofPhoto file={capturedPhoto} alt="Proof photo preview" className="max-h-[55dvh] w-full rounded-md object-contain" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => cameraInput.current?.click()}>Retake Photo</Button>
              <Button type="button" onClick={() => {
                setProof(capturedPhoto)
                setUploaded(undefined)
                setCapturedPhoto(undefined)
              }}>Use Photo</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Dialog>
  )
}

function VoidEntryDialog({ site, account, entry, close }: {
  site: string; account: CashAccount; entry: CashAccountEntry; close: () => void
}) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: () => cashAccountService.voidEntry(site, account.id, entry.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['cash-account-entries', site, account.id] })
      close()
    },
  })
  return (
    <AlertDialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this cash account entry?</AlertDialogTitle>
          <AlertDialogDescription>
            This would remove the {formatCashAccountMoney(entry.amount_cents)} entry from {entry.business_date} in {account.name}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {mutation.error && <p role="alert" className="text-destructive">{mutation.error.message}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
          <Button type="button" variant="destructive" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending ? 'Removing…' : 'Remove Entry'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ProofPhoto({ file, alt, className }: { file: File; alt: string; className: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const preview = URL.createObjectURL(file)
    setUrl(preview)
    return () => URL.revokeObjectURL(preview)
  }, [file])
  return url ? <img src={url} alt={alt} className={className} /> : null
}
