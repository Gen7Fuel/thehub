import { useEffect } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export const Route = createFileRoute('/_navbarLayout/audit')({
  component: LegacyAuditRedirect,
})

function LegacyAuditRedirect() {
  const navigate = useNavigate()

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void navigate({ to: '/station-audits', replace: true })
    }, 5000)
    return () => window.clearTimeout(timeout)
  }, [navigate])

  function continueToStationAudits() {
    void navigate({ to: '/station-audits', replace: true })
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) continueToStationAudits() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Station Audits has moved</DialogTitle>
          <DialogDescription>
            Use the new Station Audits page to select your station and checklist. You’ll be redirected in a few seconds.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={continueToStationAudits}>Open Station Audits</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
