import { Link, useLocation, useMatchRoute, useNavigate } from '@tanstack/react-router'
import { Button } from '../ui/button'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { isTokenExpired } from '../../lib/utils'
import { getSocket } from "@/lib/websocket";
import { triggerBackgroundSync } from "@/lib/utils"
import { useAuth } from "@/context/AuthContext";
import { BookOpen, HelpCircle, LogOut, Settings as SettingsIcon, LayoutDashboard, Home as HomeIcon, KeyRound, ExternalLink, Bell, Fuel } from 'lucide-react'
import { useGuideIndex } from '@/components/docs/publishedGuideReader'
import { DocumentationUpdateNotice } from '@/components/docs/DocumentationUpdateNotice'
import { useOptionalSite } from '@/context/SiteContext'
import { clearLocalDB } from "@/lib/orderRecIndexedDB";
import { cn } from "@/lib/utils"
import { NavbarMobileMenu, type MobileMenuItem, type MobileMenuState } from './navbarMobileMenu'
import { notificationsService } from '@/api/notifications/notifications.service'
import { authService } from '@/api/auth/auth.service'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"


const PublishedGuideDialog = lazy(() => import('@/components/docs/PublishedGuideDialog'))

// Navbar component for the application
export default function Navbar() {
  // Initialize navigation and route matching hooks
  const navigate = useNavigate()
  const matchRoute = useMatchRoute()
  const [isHelpOpen, setIsHelpOpen] = useState(false)
  const [forceLogoutMessage, setForceLogoutMessage] = useState<string | null>(null);
  // Mobile hamburger menu (below md only). See navbarMobileMenu.tsx.
  const [mobileMenuState, setMobileMenuState] = useState<MobileMenuState>('closed')
  // Inside your Navbar Component
  const [unreadCount, setUnreadCount] = useState(0);
  const { user, refreshAuth, clearSession } = useAuth();
  const userId = user?.id;
  const location = useLocation();
  const selectedSite = useOptionalSite()?.selectedSite || user?.location
  const guideIndex = useGuideIndex(location.pathname, userId, selectedSite)
  const documentationButton = useRef<HTMLButtonElement>(null)
  const navbarRef = useRef<HTMLDivElement>(null)
  const [openGuideKey, setOpenGuideKey] = useState('')
  const hasGuide = guideIndex.guides.length > 0
  const guideLabel = guideIndex.guides.some((guide) => guide.hasUpdates) ? 'Documentation · Recent changes' : 'Documentation'

  const [showFuelTicker, setShowFuelTicker] = useState<boolean>(() => {
    const savedState = localStorage.getItem('showFuelTicker');
    // Default to false if not set in localStorage
    return savedState ? savedState === 'true' : false;
  });

  useEffect(() => {
    const handleTickerToggle = () => {
      const savedState = localStorage.getItem('showFuelTicker');
      setShowFuelTicker(savedState ? savedState === 'true' : false);
    };

    window.addEventListener('fuelTickerToggle', handleTickerToggle);
    return () => {
      window.removeEventListener('fuelTickerToggle', handleTickerToggle);
    };
  }, []);

  const handleToggleFuelTicker = () => {
    const newState = !showFuelTicker;
    setShowFuelTicker(newState);
    localStorage.setItem('showFuelTicker', String(newState));
    window.dispatchEvent(new Event('fuelTickerToggle'));
  };

  useEffect(() => {
    const token = localStorage.getItem('token');

    if (isTokenExpired(token)) {
      // Call backend logout so is_loggedIn becomes false
      if (token) {
        authService.logout('expired').catch(err => {
          console.warn("Logout API failed:", err);
        });
      }

      // Clear token locally
      clearSession();


      // Clear IndexedDB
      clearLocalDB();

      alert("Your session has expired. Please log in again.");
      // Redirect
      navigate({ to: '/login' });
    }
  }, [clearSession, navigate]);



  // Global background sync trigger — this navbar is rendered on every
  // authenticated page (_navbarLayout.tsx), so this is what makes the
  // offline queue (purchase orders, order rec edits, ...) sync regardless of
  // which module the user is currently in, not just while on that module's
  // own page. triggerBackgroundSync() checks connectivity itself and is a
  // no-op if genuinely offline.
  useEffect(() => {
    const handleOnline = () => {
      console.log("🌐 Online — attempting background sync...");
      triggerBackgroundSync();
    };

    window.addEventListener("online", handleOnline);

    const interval = setInterval(() => {
      triggerBackgroundSync();
    }, 15 * 1000); // 15 sec

    return () => {
      window.removeEventListener("online", handleOnline);
      clearInterval(interval);
    };
  }, []);



  // Route matchers for header text and navigation highlighting
  const isHome = matchRoute({ to: '/' })
  const isCashSummary = matchRoute({ to: '/cash-summary', fuzzy: true })
  const isPurchaseOrder = matchRoute({ to: '/po', fuzzy: true })
  const isStatusSales = matchRoute({ to: '/status', fuzzy: true })
  const isReports = matchRoute({ to: '/reports', fuzzy: true })
  const isPayables = matchRoute({ to: '/payables', fuzzy: true })
  const isOrderRec = matchRoute({ to: '/order-rec', fuzzy: true })
  const isCycleCount = matchRoute({ to: '/cycle-count', fuzzy: true })
  const isVendor = matchRoute({ to: '/vendor', fuzzy: true })
  const isAudit = matchRoute({ to: '/audit', fuzzy: true })
  const isStationAudits = matchRoute({ to: '/station-audits', fuzzy: true })
  const isAuditTracker = matchRoute({ to: '/audit-tracker', fuzzy: true })
  const isDashboard = matchRoute({ to: '/dashboard', fuzzy: true })
  const isSupport = matchRoute({ to: '/support', fuzzy: true })
  const isSafesheet = matchRoute({ to: '/safesheet', fuzzy: true })
  const isCashAccounts = matchRoute({ to: '/cash-accounts', fuzzy: true })
  const isSafesheetOld = matchRoute({ to: '/safesheet-old', fuzzy: true })
  const isCashRec = matchRoute({ to: '/cash-rec', fuzzy: true })
  const isFuelRec = matchRoute({ to: '/fuel-rec', fuzzy: true })
  const isDocs = matchRoute({ to: '/docs', fuzzy: true })

  // Returns the header text based on the current route
  const headerText = () => {
    if (isHome) return 'Home'
    if (isCashSummary) return 'Cash Summary'
    if (isPurchaseOrder) return 'Purchase Order'
    if (isStatusSales) return 'Status Sales'
    if (isReports) return 'Reports'
    if (isPayables) return 'Payables'
    if (isOrderRec) return 'Order Rec'
    if (isCycleCount) return 'Cycle Count'
    if (isVendor) return 'Vendor Management'
    if (isStationAudits) return 'Station Audits New'
    if (isAuditTracker) return 'Audits Tracker'
    if (isAudit) return 'Station Audits'
    if (isDashboard) return 'Dashboard'
    if (isSupport) return 'Support'
    if (isSafesheetOld) return 'Safesheet Old'
    if (isSafesheet) return 'Safesheet'
    if (isCashAccounts) return 'Cash Accounts'
    if (isCashRec) return 'Cash Rec'
    if (isFuelRec) return 'Fuel Rec'
    if (isDocs) return 'Doc Manager'
    return ''
  }

  const handleLogout = async () => {
    try {
      const token = localStorage.getItem("token");

      if (token) {
        await authService.logout('manual');
      }
    } catch (err) {
      // don't block logout if server fails
      console.warn("Logout API failed:", err);
    }

    // Same as before
    clearSession();
    clearLocalDB();
    navigate({ to: '/login' });
  }

  // Handles navigation to the settings page
  const handleSettings = () => {
    navigate({ to: '/settings' })
  }

  const handlePasswordReset = () => {
    navigate({ to: '/reset-password' })
  }

  // Get access permissions from localStorage

  // Retrieve access permissions from auth provider
  // const access = user?.access || '{}' //markpoint
  const access = user?.access || {}

  // Mobile-only menu contents (below md). Deliberately declared separately
  // from the desktop button row below rather than sharing one config array:
  // the desktop row is non-uniform (the fuel button has a hover tooltip and a
  // variant switch, the bell has an absolutely-positioned badge, Dashboard
  // has a responsive icon/label pair, Logout uses the default variant), so a
  // shared array would need enough per-item escape hatches to be larger than
  // the duplication — and every hatch is a chance to shift a desktop pixel.
  // All the actual logic is shared by reference; only the gating expression
  // and the handler name are repeated. If you add a button to the desktop
  // row, add it here too — navbar.test.tsx asserts the two stay in parity.
  const mobileMenuItems: MobileMenuItem[] = [
    {
      key: 'fuel-ticker',
      icon: Fuel,
      label: showFuelTicker ? 'Hide Fuel Price Ticker' : 'Show Fuel Price Ticker',
      onSelect: handleToggleFuelTicker,
      show: !!access?.toggleFuelPriceTicker,
      // Stay open so the label and pill visibly flip — this is the one row
      // users may tap twice, and closing would read as an accidental dismiss.
      keepOpen: true,
      trailing: (
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-semibold',
            showFuelTicker ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-500'
          )}
        >
          {showFuelTicker ? 'On' : 'Off'}
        </span>
      ),
    },
    {
      key: 'notifications',
      icon: Bell,
      label: 'Notifications',
      onSelect: () => navigate({ to: '/notification' }),
      show: !!access?.notification?.value,
      badge: unreadCount,
    },
    {
      key: 'help',
      icon: HelpCircle,
      label: 'Help',
      onSelect: () => setIsHelpOpen(true),
    },
    {
      key: 'published-guide',
      icon: BookOpen,
      label: guideLabel,
      show: hasGuide,
      onSelect: () => setOpenGuideKey(guideIndex.key),
    },
    {
      key: 'dashboard',
      icon: LayoutDashboard,
      label: 'Dashboard',
      onSelect: () => navigate({ to: '/dashboard' }),
      show: !!access?.dashboard?.value,
    },
    {
      key: 'settings',
      icon: SettingsIcon,
      label: 'Settings',
      onSelect: handleSettings,
      show: !!access?.settings?.value,
    },
    {
      key: 'reset-password',
      icon: KeyRound,
      label: 'Reset Password',
      onSelect: handlePasswordReset,
      show: !!access?.passwordReset,
    },
    {
      key: 'logout',
      icon: LogOut,
      label: 'Logout',
      onSelect: handleLogout,
      tone: 'danger',
    },
  ]

  // 1. Function to fetch the actual count from the server
  const refreshUnreadCount = useCallback(async () => {
    try {
      const result = await notificationsService.pollUnreadCount();
      setUnreadCount(result.count);
    } catch (err) {
      console.error("Error syncing count", err);
    }
  }, []);

  // 2. Initial load and Event Listener
  useEffect(() => {
    refreshUnreadCount();

    // Listen for the "Read" event from the Notification Page
    window.addEventListener('notificationRead', refreshUnreadCount);

    return () => window.removeEventListener('notificationRead', refreshUnreadCount);
  }, [refreshUnreadCount]);

  // useEffect(() => {
  //   const socket = getSocket();

  //   // Define the handler for new notifications
  //   const handleNewNotification = () => {
  //     console.log("🔔 Socket: New notification received");
  //     refreshUnreadCount();
  //   };

  //   socket.on("connect", () => {
  //     if (user?.id) {
  //       socket.emit("join-room", user?.id);
  //     }
  //     // console.log("socket from auth ", socket.id);
  //   });
  //   // console.log("Listeners now:", socket.listeners("permissions-updated"));

  //   // Add the notification listener
  //   socket.on("new-notification", handleNewNotification);

  //   socket.on("permissions-updated", handlePermissionsUpdated);

  //   // socket.on("force-logout", (data) => {
  //   //   alert(data.message || "You have been logged out by an admin.");

  //   //   localStorage.removeItem("token");
  //   //   clearLocalDB();

  //   //   navigate({ to: "/login" });
  //   // });
  //   socket.on("force-logout", (data) => {
  //     setForceLogoutMessage(data.message || "You have been logged out by an admin.");
  //   });


  //   return () => {
  //     socket.off("permissions-updated", handlePermissionsUpdated);
  //     socket.off("force-logout");
  //     socket.off("new-notification", handleNewNotification);
  //   };
  // }, [user])

  useEffect(() => {
    const socket = getSocket();

    const joinRoom = () => {
      if (userId) {
        socket.emit("join-room", userId);
      }
    };

    const handlePermissionsUpdated = () => {
      void refreshAuth().catch((error) => {
        if (!localStorage.getItem("token")) {
          clearLocalDB();
          void navigate({ to: "/login" });
          return;
        }
        console.warn("Could not reload session permissions:", error);
      });
    };

    const handleConnect = () => {
      joinRoom();
      handlePermissionsUpdated();
    };

    // 1. If already connected, join immediately
    if (socket.connected) {
      joinRoom();
    }

    // 2. Also listen for the connect event (for refreshes/reconnects)
    socket.on("connect", handleConnect);

    const handleNewNotification = () => {
      refreshUnreadCount();
    };

    socket.on("new-notification", handleNewNotification);
    socket.on("permissions-updated", handlePermissionsUpdated);
    socket.on("force-logout", (data) => {
      setForceLogoutMessage(data.message || "You have been logged out by an admin.");
    });

    return () => {
      socket.off("connect", handleConnect);
      socket.off("permissions-updated", handlePermissionsUpdated);
      socket.off("force-logout");
      socket.off("new-notification", handleNewNotification);
    };
  }, [userId, refreshAuth, navigate]);

  useEffect(() => {
    if (forceLogoutMessage) {
      const timer = setTimeout(() => {
        // Perform logout actions
        clearSession();
        clearLocalDB();
        navigate({ to: "/login" });
      }, 3000); // 3 seconds delay

      return () => clearTimeout(timer);
    }
  }, [forceLogoutMessage, clearSession, navigate]);

  // 1. Define base URL
  const DOCS_BASE_URL = "https://docs.gen7fuel.com/share";

  // 1. TanStack's hook (e.g., "/infonet-report")

  // 2. Extract the module slug from the URL (e.g., "infonet-report")
  const module_slug = location.pathname.split('/').filter(Boolean)[0] || '';

  // Any in-app navigation dismisses the mobile menu — menu items, the Home
  // link, browser back. Declared here rather than with the other effects
  // above because it reads `location`, which isn't initialised until now.
  // The functional guard makes it a no-op on mount and while already closed,
  // so it never restarts an exit animation that's already running.
  useEffect(() => {
    setMobileMenuState((s) => (s === 'open' ? 'closing' : s))
  }, [location.pathname]);

  const getDocContent = (slug: string) => {
    switch (slug) {
      case 'audit':
        return { title: 'Station Audits', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/station-audits-22uoVYgRfG` };
      case 'station-audits':
        return { title: 'Station Audits New', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/station-audits-22uoVYgRfG` };
      case 'po':
        return { title: 'Purchase Orders', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/purchase-order-Jjf8hbmjcT` };
      case 'payables':
        return { title: 'Payables & Payouts', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/payables-and-payouts-zlNABR1hBI` };
      case 'cash-summary':
        return { title: 'Cash Summary', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/cash-summary-Sm6CWBVpgi` };
      case 'safesheet':
      case 'safesheet old':
        return { title: 'Safesheet Guide', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/safesheet-NasYIFjhzC` };
      case 'cash-rec':
        return { title: 'Cash Reconciliation', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/cash-rec-eUeiKLLjg6` };
      case 'fuel-rec':
        return { title: 'Fuel Reconciliation', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/fuel-rec-Z4kivBO3Tg` };
      case 'order-rec':
        return { title: 'Order Reconciliation', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/order-rec-5985gQP73S` };
      case 'cycle-count':
        return { title: 'Cycle Counting', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/cycle-count-psiNrrRMeS` };
      case 'vendor':
        return { title: 'Vendor Management', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/vendor-management-xXFLPVRW5c` };
      case 'category':
        return { title: 'Category Management', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/category-management-G7GY640Yrd` };
      case 'write-off':
        return { title: 'Write-offs & Markdowns', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/write-offs-and-markdowns-jqHcm9CCbD` };
      case 'infonet-report':
        return { title: 'Infonet Tax Report', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/infonet-tax-report-bNWL7qOUTA` };
      case 'fuel-management':
        return { title: 'Fuel Management', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/fuel-management-6Ag4MFLA2U` };
      case 'dashboard':
        return { title: 'Dashboard', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/dashboard-pjDseu6OE6` };
      default:
        return { title: 'The Hub User Guide', url: `${DOCS_BASE_URL}/9b0j5ary4m/p/the-hub-user-guide-JX89JyLv77` };
    }
  };

  const { title, url } = getDocContent(module_slug);

  return (
    // Navbar container
    // `sticky ... z-10` creates a stacking context, so the mobile panel
    // rendered inside it can never paint above the FuelPriceTicker (z-25) or
    // MaintenanceBanner (z-40) siblings in _navbarLayout.tsx no matter what
    // z-index the panel itself gets. Raising the whole navbar while the menu
    // is visible is what lets the panel cover them, as it should.
    <div ref={navbarRef} className={cn(
      "sticky top-0 left-0 w-full bg-white border-b border-dashed border-gray-300",
      mobileMenuState === 'closed' ? "z-10" : "z-50"
    )}>
      <div className="max-w-7xl mx-auto flex justify-between items-center p-2 relative">

        {/* Logo / Home Link */}
        <Link to="/" className="flex items-center gap-2 group">
          {/* Mobile View: Keep the Home Icon */}
          <HomeIcon className="h-6 w-6 md:hidden text-slate-600" />

          {/* Desktop/Tablet View: Logo + "Hub" */}
          <div className="hidden md:flex items-center gap-3">
            <img
              src="/logo.png"
              alt="Company Logo"
              className="h-8 w-auto object-contain transition-transform group-hover:scale-105"
            />
            <span className="text-xl font-bold tracking-tight text-slate-800">
              Hub
            </span>
          </div>
        </Link>
        {/* Centered dynamic header */}
        {/* <h1 className="absolute left-1/2 transform -translate-x-1/2 text-lg font-bold">
          {headerText()}
        </h1> */}
        {/* Shown on mobile too now that the right side collapses to one
            button. The `max-md:` variants keep the >=768px CSS identical to
            what it was; below md the title is capped and truncated so a long
            one ("Vendor Management") can't collide with the Home icon or the
            hamburger even at 320px. */}
        <h1 className="absolute left-1/2 transform -translate-x-1/2 text-lg font-bold max-md:max-w-[calc(100vw-8rem)] max-md:truncate max-md:text-base">
          {headerText()}
        </h1>

        {/* Right-side navigation buttons (md and up; below that these all
            move into the mobile menu mounted at the end of this container) */}
        <span className="hidden md:flex gap-4 items-center">
          {/* Fuel Price Ticker Toggle Button */}
          {access?.toggleFuelPriceTicker && (
            <div className="relative group flex items-center">
              <Button
                variant={showFuelTicker ? "default" : "outline"}
                size="icon"
                onClick={handleToggleFuelTicker}
                className={`transition-colors ${
                  showFuelTicker 
                    ? "bg-slate-900 text-white hover:bg-slate-800" 
                    : "text-slate-400 hover:text-slate-700"
                }`}
              >
                <Fuel className="h-5 w-5" />
              </Button>

              {/* Tooltip rendered to the left of the button */}
              <div className="absolute right-full mr-2 top-1/2 -translate-y-1/2 hidden group-hover:flex items-center z-50 pointer-events-none">
                <div className="bg-slate-900 text-white text-xs rounded py-1 px-2.5 whitespace-nowrap shadow-md">
                  {showFuelTicker ? "Hide Fuel Price Ticker" : "Show Fuel Price Ticker"}
                </div>
                {/* Small right-facing arrow pointing to the button */}
                <div className="w-2 h-2 bg-slate-900 rotate-45 -ml-1"></div>
              </div>
            </div>
          )}

          {/* Notification Button */}
          {access?.notification?.value && (
            <Button
              variant="outline"
              size="icon"
              className="relative"
              onClick={() => navigate({ to: '/notification' })}
            >
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 text-[10px] font-medium text-white">
                  {unreadCount}
                </span>
              )}
            </Button>
          )}
          <Button variant="outline" size="icon" onClick={() => setIsHelpOpen(true)}>
            <HelpCircle className="h-5 w-5" />
          </Button>
          {hasGuide && <Button ref={documentationButton} variant="outline" size="icon" className="relative" title={guideLabel}
            aria-label={guideLabel} onClick={() => setOpenGuideKey(guideIndex.key)}>
            <BookOpen className="h-5 w-5" />
            {guideIndex.guides.some((guide) => guide.hasUpdates) && <span aria-hidden="true" className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-background" />}
          </Button>}
          {/* Dashboard button, shown if user has access */}
          {/* {access.module_dashboard && ( //markpoint */}
          {access?.dashboard?.value && (
            <Button variant="outline" onClick={() => navigate({ to: '/dashboard' })}>
              <LayoutDashboard className="h-5 w-5 md:hidden" />
              <span className="hidden md:inline">Dashboard</span>
            </Button>
          )}
          {/* Settings button, shown if user has access */}
          {/* {access.component_settings && ( //markpoint */}
          {access?.settings?.value && (
            <Button variant="outline" onClick={handleSettings}>
              <SettingsIcon className="h-5 w-5" />
            </Button>
          )}
          {/* Reset Password Button */}
          {access?.passwordReset && (
            <Button variant="outline" title="Reset Password" onClick={handlePasswordReset}>
              <KeyRound className="h-5 w-5" />
            </Button>
          )}
          {/* Logout button */}
          <Button onClick={handleLogout}>
            <LogOut className="h-5 w-5" />
          </Button>
        </span>

        {/* Mobile hamburger + full-screen panel. Must stay the last child of
            this `relative` container — the panel hangs off it with
            `absolute top-full`. */}
        <NavbarMobileMenu
          state={mobileMenuState}
          onStateChange={setMobileMenuState}
          items={mobileMenuItems}
          unreadCount={access?.notification?.value ? unreadCount : 0}
        />
      </div>
      {userId && guideIndex.key && <DocumentationUpdateNotice key={guideIndex.key} anchor={documentationButton} navbar={navbarRef}
        userId={userId} pageUrl={guideIndex.context.url} guides={guideIndex.guides}
        reading={openGuideKey === guideIndex.key}
        paused={isHelpOpen || mobileMenuState !== 'closed' || Boolean(forceLogoutMessage)}
        onRead={() => setOpenGuideKey(guideIndex.key)} />}
      {hasGuide && openGuideKey && openGuideKey === guideIndex.key && (
        <Suspense fallback={null}>
          <PublishedGuideDialog key={openGuideKey} sessionKey={openGuideKey} guides={guideIndex.guides}
            context={guideIndex.context} onClose={() => setOpenGuideKey('')} />
        </Suspense>
      )}
      {/* Help Modal */}
      <Dialog open={isHelpOpen} onOpenChange={setIsHelpOpen}>
        <DialogContent className="max-w-[95vw] md:max-w-5xl h-[90vh] flex flex-col p-0 overflow-hidden gap-0">
          <DialogHeader className="p-4 border-b bg-gray-50 flex flex-row items-center justify-between space-y-0">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-5 w-5 text-blue-600" />
              <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
            </div>

            {/* Optional: Open in New Tab Button */}
            <Button
              variant="ghost"
              size="sm"
              className="mr-6 hidden md:flex items-center gap-2 text-gray-500 hover:text-gray-900"
              onClick={() => window.open(url, '_blank')}
            >
              <span className="text-xs">Open in New Tab</span>
              <ExternalLink className="h-4 w-4" />
            </Button>
          </DialogHeader>

          <div className="flex-1 w-full bg-white relative">
            {/* The Iframe Implementation */}
            <iframe
              src={url}
              title={title}
              className="w-full h-full border-none"
              loading="lazy"
              // Ensure "allow-forms" is added if your docs have search bars/contact forms
              sandbox="allow-same-origin allow-scripts allow-popups allow-forms"
            />
          </div>
        </DialogContent>
      </Dialog>
      {/* Render logout modal */}
      {forceLogoutMessage && (
        <Dialog open={!!forceLogoutMessage} onOpenChange={() => { /* do nothing */ }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Logged Out</DialogTitle>
            </DialogHeader>
            <p>{forceLogoutMessage}</p>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
