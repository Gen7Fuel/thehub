import { createFileRoute, useNavigate, redirect } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
import { getSocket } from '@/lib/websocket';
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPHiddenSlot,
} from "@/components/custom/input-otp-masked";
import { authService } from '@/api/auth/auth.service'
// import { domain } from '@/lib/constants'
import { clearLocalDB } from "@/lib/orderRecIndexedDB";
import { clearDashboardDB } from '@/lib/dashboardIndexedDB';
import { useAuth } from '@/context/AuthContext';
import { isActuallyOnline } from '@/lib/network';
import { Loader2, ArrowRight, AlertTriangle, WifiOff } from "lucide-react"

export const Route = createFileRoute('/(auth)/login')({
  validateSearch: (search: Record<string, unknown>): { deskSsoInteraction?: string } => ({
    deskSsoInteraction:
      typeof search.deskSsoInteraction === 'string' &&
      /^[A-Za-z0-9_-]{16,128}$/.test(search.deskSsoInteraction)
        ? search.deskSsoInteraction
        : undefined,
  }),
  loaderDeps: ({ search }) => ({ deskSsoInteraction: search.deskSsoInteraction }),
  loader: ({ deps }) => {
    const token = localStorage.getItem('token')
    if (token && !deps.deskSsoInteraction) throw redirect({ to: '/' })
    return null
  },
  component: RouteComponent,
})

function RouteComponent() {
  const { deskSsoInteraction } = Route.useSearch()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<'identify' | 'authenticate'>('identify')
  const [isStoreAccount, setIsStoreAccount] = useState(true) // Default to true (Passcode)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()
  const { refreshAuth, clearSession } = useAuth();
  const [maintInfo, setMaintInfo] = useState<{ active: boolean; endTime: string } | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  // const testEmails = ['daksh@gen7fuel.com', 'demo@demo.com'];

  useEffect(() => {
    let mounted = true;

    const handleOffline = () => { if (mounted) setIsOffline(true); };
    const handleOnline = async () => {
      const ok = await isActuallyOnline();
      if (mounted) setIsOffline(!ok);
    };

    handleOnline();

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      mounted = false;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const handleIdentify = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!email) return
    setLoading(true)
    setError(null)

    const formattedEmail = email.trim().toLowerCase();

    try {
      const result = await authService.identifyLogin(formattedEmail);
      setIsStoreAccount(result.inStoreAccount);

      // Set maintenance info if returned
      if (result.maintenance?.active) {
        setMaintInfo(result.maintenance);
      } else {
        setMaintInfo(null);
      }
    } catch (err: unknown) {
      // If 404, we still check if maintenance info was attached to the error response
      const maintenance = (err as { response?: { data?: { maintenance?: { active: boolean; endTime: string } } } })
        .response?.data?.maintenance;
      if (maintenance?.active) setMaintInfo(maintenance);
      setIsStoreAccount(true);
    } finally {
      setStep('authenticate');
      setLoading(false);
    }
  }

  const handleReset = () => {
    setStep('identify')
    setPassword('')
    setError(null)
    setIsStoreAccount(true) // Reset default for next attempt
  }

  const handleLogin = async (finalPassword?: string) => {
    const passToSubmit = finalPassword || password
    setError(null)
    setLoading(true)
    // const formattedEmail = email.trim().toLowerCase();

    try {
      const response = await authService.login(email.trim().toLowerCase(), passToSubmit)
      clearSession()
      localStorage.setItem('token', response.token)
      try {
        await refreshAuth()
      } catch (error) {
        clearSession()
        throw error
      }

      // Initialize showFuelTicker to 'false' by default
      const existingFuelTickerState = localStorage.getItem('showFuelTicker');
      if (!existingFuelTickerState) {
        localStorage.setItem('showFuelTicker', 'false');
      }
      window.dispatchEvent(new Event('fuelTickerToggle'));

      clearLocalDB();
      clearDashboardDB();
      const socket = getSocket();
      socket.auth = { token: response.token }; // Update the token manually
      socket.disconnect().connect();               // Force a fresh handshake with the new token

      if (deskSsoInteraction) {
        window.location.assign(`/login-auth/sso/interaction/${deskSsoInteraction}`)
        return
      }
      navigate({ to: '/' })
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid credentials');
      setLoading(false)
    }
  }

  return (
    <div className="flex items-center justify-center h-screen bg-slate-50">
      <div className="max-w-md w-full p-8 bg-white border rounded-xl shadow-sm space-y-6">
        {isOffline && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
            <WifiOff className="text-red-600 w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-red-900 uppercase tracking-tight">No Internet Connection</p>
              <p className="text-[11px] text-red-800 leading-tight mt-0.5">
                Check your connection and try again.
              </p>
            </div>
          </div>
        )}
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-bold tracking-tight">Login</h2>
          <p className="text-sm text-muted-foreground">
            {step === 'identify' ? "Enter your email to continue" : `Welcome back, ${email}`}
          </p>
        </div>

        {step === 'identify' ? (
          <form onSubmit={handleIdentify} className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="email" className="text-sm font-medium">Email</label>
              <Input
                id="email"
                name="email" // Added for browser context
                type="email"
                autoComplete="username" // Triggers Email Autofill suggestions
                placeholder="name@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            {error && <p className="text-xs text-red-500 font-medium">{error}</p>}
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : "Next"}
              {!loading && <ArrowRight className="ml-2 h-4 w-4" />}
            </Button>
          </form>
        ) : (
          <div className="space-y-4">
            {maintInfo?.active && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-300">
                <AlertTriangle className="text-amber-600 w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-amber-900 uppercase tracking-tight">System Maintenance</p>
                  <p className="text-[11px] text-amber-800 leading-tight mt-0.5">
                    The Hub is currently undergoing updates. User's won't be able to log in currently.
                    Estimated completion: {new Date(maintInfo.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
            )}
            {isStoreAccount ? (
              <div className="flex flex-col items-center space-y-4">
                <label className="text-sm font-medium">Enter 6-Digit Passcode</label>
                {/* OTP usually doesn't need a form because it auto-submits on completion */}
                <InputOTP
                  maxLength={6}
                  autoFocus
                  inputMode="numeric"
                  pattern="\d*"
                  autoComplete="one-time-code"
                  onComplete={(val) => handleLogin(val)}
                  disabled={loading}
                >
                  <InputOTPGroup>
                    {[...Array(6)].map((_, i) => (
                      <InputOTPHiddenSlot key={i} index={i} />
                    ))}
                  </InputOTPGroup>
                </InputOTP>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest">
                  Secure Station Entry
                </p>
              </div>
            ) : (
              /* OFFICE ACCOUNT - Wrapped in form for Enter key support */
              <form
                onSubmit={(e) => {
                  e.preventDefault(); // Prevents page reload
                  handleLogin();
                }}
                className="space-y-4"
              >
                <div className="space-y-2">
                  <label htmlFor="password" className="text-sm font-medium">Password</label>
                  <Input
                    id="password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <Button type="submit" className="w-full" disabled={loading}>
                  {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Sign In
                </Button>
              </form>
            )}

            <Button
              variant="ghost"
              className="w-full text-xs text-muted-foreground hover:bg-transparent hover:text-primary underline-offset-4 hover:underline"
              onClick={handleReset}
              disabled={loading}
            >
              Not your email? Use a different email
            </Button>
            {error && <p className="text-sm text-red-500 text-center">{error}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
