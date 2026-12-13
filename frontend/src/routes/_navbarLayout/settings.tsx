import { createFileRoute, Link, Outlet } from '@tanstack/react-router'
import { useState } from 'react'
import { cashRecService } from '@/api/cash-rec/cash-rec.service'
import { fuelStationTanksService } from '@/api/fuel-management/fuel-station-tanks.service'
import { safesheetsApi } from '@/api/safesheets/safesheets.api'
import { actionOptions } from '@/api/resources/action-options'
import { isApiError } from '@/api/core/errors'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useAuth } from "@/context/AuthContext";
import { MasterDetailShell } from "@/components/custom/masterDetailShell";

// Define the route for the Settings section using TanStack Router
export const Route = createFileRoute('/_navbarLayout/settings')({
  component: RouteComponent,
})

/**
 * RouteComponent
 * Renders the Settings section with a sidebar for navigation.
 * The sidebar contains links to Settings pages.
 * The main area renders the selected settings page via <Outlet />.
 */
function RouteComponent() {

  const { user } = useAuth();
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');

  const [arReportSending, setArReportSending] = useState(false);
  const [arReportMessage, setArReportMessage] = useState('');
  const [backfillOpen, setBackfillOpen] = useState(false)
  const [backfillRunning, setBackfillRunning] = useState<'preview' | 'apply' | null>(null)
  const [canApplyBackfill, setCanApplyBackfill] = useState(false)
  const [backfillMessage, setBackfillMessage] = useState('')
  const [backfillError, setBackfillError] = useState('')
  const [backfillLogs, setBackfillLogs] = useState<string[]>([])
  // Retrieve access permissions from Auth provider
  // const access = user?.access || "{}" //markpoint
  const access = user?.access || {}

  const handleSafeSheetBackfill = async (apply: boolean) => {
    setBackfillOpen(true)
    setBackfillRunning(apply ? 'apply' : 'preview')
    if (!apply) setCanApplyBackfill(false)
    setBackfillMessage('')
    setBackfillError('')
    setBackfillLogs([])
    try {
      const result = await safesheetsApi.backfill(apply, actionOptions(
        'settings.maintenance', 'settings.safesheet-backfill', apply ? 'create' : 'read', 'safesheet',
        apply ? 'Safe Sheet backfill requested' : 'Safe Sheet backfill preview requested',
      ))
      setBackfillLogs(result.logs)
      setCanApplyBackfill(!apply && result.totalRows > 0)
      setBackfillMessage(apply
        ? `Import complete. Inserted ${result.inserted} rows across ${result.sites} sites. Skipped ${result.totalRows - result.inserted} existing rows.`
        : `Dry run found ${result.totalRows} ledger rows across ${result.sites} sites.`)
    } catch (error) {
      const details = isApiError(error) ? error.details as { logs?: string[] } | undefined : undefined
      setBackfillLogs(details?.logs ?? [])
      setBackfillError(error instanceof Error ? error.message : 'Safe Sheet backfill failed.')
    } finally {
      setBackfillRunning(null)
    }
  }

  // NEW SYNC HANDLER
  const handleManualSync = async () => {
    if (!confirm("This will pull sales and tank data for yesterday/today. Continue?")) return;

    setSyncing(true);
    setSyncMessage('');
    try {
      const result = await fuelStationTanksService.manualDailySync();
      setSyncMessage(result.message);
    } catch (err: any) {
      setSyncMessage(err.message || 'Manual sync failed');
    } finally {
      setSyncing(false);
    }
  };
  const handleSendWeeklyArReport = async () => {
    setArReportSending(true);
    setArReportMessage('');
    try {
      const result = await cashRecService.sendWeeklyArReport();
      setArReportMessage(result.message || 'Report queued successfully.');
    } catch (err: any) {
      setArReportMessage(err.message || 'Failed to send AR report.');
    } finally {
      setArReportSending(false);
    }
  };

  // Props to apply to the active link for highlighting
  const activeProps = {
    className: 'bg-gray-100 rounded-md',
  }

  // Sidebar navigation links for settings
  const links = [
    { to: '/settings/users', label: 'Users' },
    { to: '/settings/permissions', label: 'Permissions' },
    { to: '/settings/sites', label: 'Sites' },
    { to: '/settings/roles', label: 'Roles' },
    { to: '/settings/quick-customers', label: 'Quick Customers' },
  ]

  return (
    <MasterDetailShell
      className="pt-5"
      sidebar={
        <>
          {links.map((link) => (
            <Link key={link.to} className='p-2 w-full' to={link.to} activeProps={activeProps}>
              {link.label}
            </Link>
          ))}
          {access?.settings?.maintenance && (
            <Link key='/settings/maintenance' className='p-2 w-full' to='/settings/maintenance' activeProps={activeProps}>
              Maintenance
            </Link>
          )}
          {access?.settings?.hubLogs === true && (
            <Link className='p-2 w-full' to='/settings/hub-logs' activeProps={activeProps}>
              Hub Logs
            </Link>
          )}
          {access?.settings?.cronJobs?.view === true && (
            <Link className='p-2 w-full' to='/settings/cron-jobs' activeProps={activeProps}>
              Cron Jobs
            </Link>
          )}
          {access?.settings?.value && access.settings.maintenance && (
            <div className="w-full">
              <button
                type="button"
                className="w-full p-2 text-left hover:bg-gray-100 disabled:opacity-50"
                disabled={!!backfillRunning}
                onClick={() => void handleSafeSheetBackfill(false)}
              >
                Run Safe Sheet Backfill
              </button>
            </div>
          )}
          <div className='mt-4 pt-4 border-t border-gray-300 border-dashed w-full flex flex-col items-start'>
            {/* NEW MANUAL SYNC BUTTON */}
            <button
              onClick={handleManualSync}
              disabled={syncing}
              className='p-2 text-sm text-orange-600 hover:text-orange-800 disabled:text-gray-400 cursor-pointer disabled:cursor-not-allowed'
            >
              {syncing ? 'Syncing Data...' : 'Run Manual Fuel Sync'}
            </button>

            {syncMessage && (
              <span className='text-xs text-gray-500 mt-1 pr-2'>
                {syncMessage}
              </span>
            )}
            <button
              onClick={handleSendWeeklyArReport}
              disabled={arReportSending}
              className='p-2 text-sm text-green-900 hover:text-green-950 disabled:text-gray-400 cursor-pointer disabled:cursor-not-allowed'
            >
              {arReportSending ? 'Sending...' : 'Send Weekly AR Report'}
            </button>
            {arReportMessage && (
              <span className='text-xs text-gray-500 mt-1 pr-2'>{arReportMessage}</span>
            )}
          </div>
        </>
      }
    >
      <Outlet />
      <Dialog open={backfillOpen} onOpenChange={(open) => {
        if (!backfillRunning) setBackfillOpen(open)
      }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Safe Sheet Backfill</DialogTitle>
            <DialogDescription>Preview the Mongo Safe Sheet records before importing them into PostgreSQL.</DialogDescription>
          </DialogHeader>
          {backfillRunning && <p role="status">{backfillRunning === 'apply' ? 'Importing ledger rows…' : 'Running dry run…'}</p>}
          {backfillMessage && <p role="status">{backfillMessage}</p>}
          {backfillError && <p role="alert" className="text-red-700">{backfillError}</p>}
          {backfillLogs.length > 0 && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3 text-xs">{backfillLogs.join('\n')}</pre>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={!!backfillRunning} onClick={() => setBackfillOpen(false)}>Close</Button>
            {canApplyBackfill && (
              <Button disabled={!!backfillRunning} onClick={() => void handleSafeSheetBackfill(true)}>Apply Backfill</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MasterDetailShell>
  )
}
