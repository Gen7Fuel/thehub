import { useState } from 'react'
import { createFileRoute, Navigate, Outlet, useNavigate } from '@tanstack/react-router'
import { PasswordProtection } from '@/components/custom/PasswordProtection'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/cash-accounts')({
  component: CashAccountsLayout,
})

function CashAccountsLayout() {
  const { user } = useAuth()
  if (!user) return null
  if (user.access?.accounting?.cashAccount?.value !== true) return <Navigate to="/no-access" />
  if (!user.location) return <p role="alert" className="p-4">A site must be assigned to your profile to verify the manager code.</p>

  return <CashAccountsPasscode key={JSON.stringify([user.id, user.location])} location={user.location} />
}

function CashAccountsPasscode({ location }: { location: string }) {
  const [unlocked, setUnlocked] = useState(false)
  const navigate = useNavigate()

  if (unlocked) return <Outlet />

  return (
    <PasswordProtection
      isOpen
      userLocation={location}
      source="cash-accounts.access-code"
      onSuccess={() => setUnlocked(true)}
      onCancel={() => void navigate({ to: '/' })}
    />
  )
}
