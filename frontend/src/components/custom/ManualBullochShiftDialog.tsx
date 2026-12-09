import { useState, type FormEvent } from 'react'
import { sftpService } from '@/api/sftp/sftp.service'
import type { ManualShiftResult } from '@/api/sftp/sftp.api'
import { isApiError } from '@/api/core/errors'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { SitePicker } from './sitePicker'

export function ManualBullochShiftDialog({ initialSite }: { initialSite: string }) {
  const [open, setOpen] = useState(false)
  const [site, setSite] = useState(initialSite)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmationId, setConfirmationId] = useState<string>()
  const [result, setResult] = useState<ManualShiftResult>()

  function changeOpen(next: boolean) {
    if (busy) return
    setOpen(next)
    if (next) {
      setSite(initialSite)
      setFile(null)
      setError('')
      setConfirmationId(undefined)
      setResult(undefined)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!site || !file || busy || result) return
    if (!/\.sft$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
      setError('Choose a .sft file up to 5 MB.')
      return
    }

    setBusy(true)
    setError('')
    setConfirmationId(undefined)
    try {
      setResult(await sftpService.addManualShift({
        site,
        filename: file.name,
        content: await file.text(),
        confirmedId: confirmationId,
      }))
    } catch (err) {
      if (isApiError(err) && err.status === 409) {
        const id = (err.details as { confirmationId?: unknown } | undefined)?.confirmationId
        if (typeof id === 'string') setConfirmationId(id)
      }
      setError(err instanceof Error ? err.message : 'Could not import the shift.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">Add Shift Manually</Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogTitle>Add Shift Manually</DialogTitle>
        <DialogDescription>Choose the store and upload the original Bulloch .sft report.</DialogDescription>
        {result ? (
          <>
            <p role="status" className="text-sm">
              Shift {result.shiftNumber} {result.status === 'updated' ? 'updated' : 'added'} at {result.site}
              {' for '}{result.businessDate}. Total sales {new Intl.NumberFormat('en-CA', {
                style: 'currency',
                currency: 'CAD',
              }).format(result.totalSales)}.
            </p>
            <Button type="button" onClick={() => changeOpen(false)}>Done</Button>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <fieldset disabled={busy || Boolean(confirmationId)} className="space-y-4">
              <SitePicker
                value={site}
                onValueChange={value => {
                  setSite(value)
                  setError('')
                }}
                label="Store"
                placeholder="Select a store"
                className="w-full"
                syncNavigation={false}
              />
              <label className="block space-y-1 text-sm">
                <span>Bulloch SFT file</span>
                <input
                  type="file"
                  accept=".sft"
                  className="block w-full rounded border p-2"
                  onChange={event => {
                    setFile(event.target.files?.[0] ?? null)
                    setError('')
                  }}
                />
              </label>
            </fieldset>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {confirmationId && <p className="text-sm">Add again to refresh the values parsed from this file.</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !site || !file}>
                {busy ? 'Importing…' : confirmationId ? 'Add Again' : 'Import Shift'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
