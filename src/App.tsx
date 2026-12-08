import React, { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { OutreachProvider, useOutreach } from './context/OutreachContext';
import { NavSection } from './types/outreach';
import { ContactAvatar, ErrorBoundary } from './components/ConsoleUi';
import { SignInView } from './components/SignInView';

import { TodayView } from './components/TodayView';
import { InboxView } from './components/InboxView';
import { CampaignsView } from './components/CampaignsView';
import { AudienceView } from './components/AudienceView';
import { SendersView } from './components/SendersView';
import { SettingsView } from './components/SettingsView';
import { AskDmailDrawer } from './components/AskDmailDrawer';
import { OfflineIndicator, PWAInstallButton } from './components/PWAControls';

const NAV_ITEMS: Array<{ id: NavSection; label: string; kbd?: string }> = [
  { id: 'today', label: 'Today', kbd: 'G T' },
  { id: 'inbox', label: 'Inbox', kbd: 'G I' },
  { id: 'campaigns', label: 'Campaigns', kbd: 'G C' },
  { id: 'audience', label: 'Audience', kbd: 'G A' },
  { id: 'senders', label: 'Senders', kbd: 'G S' },
];

const ConsoleShell: React.FC = () => {
  const {
    authReady,
    backendOffline,
    currentUser,
    workspaces,
    activeWorkspace,
    pendingInvites,
    switchWorkspace,
    activeNav,
    setActiveNav,
    setAskDmailOpen,
    inboxThreads,
    queueStatus,
    countdownSeconds,
    toasts,
    dismissToast,
    setSelectedThreadId,
    markThreadRead,
  } = useOutreach();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const gChordRef = useRef<number>(0);

  // Superhuman / Linear "G then key" quick navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      const now = Date.now();
      if (k === 'g') {
        gChordRef.current = now;
        return;
      }
      if (now - gChordRef.current < 900) {
        if (k === 't') {
          e.preventDefault();
          setActiveNav('today');
        } else if (k === 'i') {
          e.preventDefault();
          setActiveNav('inbox');
        } else if (k === 'c') {
          e.preventDefault();
          setActiveNav('campaigns');
        } else if (k === 'a') {
          e.preventDefault();
          setActiveNav('audience');
        } else if (k === 's') {
          e.preventDefault();
          setActiveNav('senders');
        } else if (k === ',') {
          e.preventDefault();
          setActiveNav('settings');
        }
        gChordRef.current = 0;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setActiveNav]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0b0c0e] text-[#8a8f98] flex items-center justify-center text-xs gap-2.5 p-6">
        <span className="pulse" />
        <span>Loading command console…</span>
      </div>
    );
  }



  if (!currentUser) {
    return (
      <>
        <SignInView />
        <OfflineIndicator />
      </>
    );
  }

  const unreadInboxCount = inboxThreads.filter(
    (t) => t.unread && t.category !== 'Bounce/Auto-Reply',
  ).length;

  const renderView = () => {
    switch (activeNav) {
      case 'today':
        return <TodayView />;
      case 'inbox':
        return <InboxView />;
      case 'campaigns':
        return <CampaignsView />;
      case 'audience':
        return <AudienceView />;
      case 'senders':
        return <SendersView />;
      case 'settings':
        return <SettingsView />;
    }
  };

  const renderRailContent = () => (
    <>
      <div className="h-10 px-2 flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-[#c6f432] grid place-items-center text-[#0b0c0e] font-bold text-[13px] shrink-0">
            D
          </div>
          <span className="font-semibold tracking-tight text-sm text-[#e8e9eb] whitespace-nowrap">
            dmail
          </span>
        </div>
        {pendingInvites.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setActiveNav('settings');
              setMobileNavOpen(false);
            }}
            className="text-[10px] px-1.5 py-0.5 rounded bg-[#c6f432]/15 text-[#c6f432] font-medium whitespace-nowrap shrink-0"
          >
            {pendingInvites.length} invite
          </button>
        )}
      </div>

      {workspaces.length > 0 && (
        <div className="px-1 mb-3">
          <select
            aria-label="Active workspace"
            value={activeWorkspace?.id || ''}
            onChange={(e) => void switchWorkspace(e.target.value)}
            className="w-full h-9 md:h-8 px-2.5 rounded-md bg-[#0b0c0e] border border-[#23262b] text-xs text-[#8a8f98] focus:text-[#e8e9eb] focus:outline-none truncate"
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <nav className="flex flex-col gap-1 md:gap-0.5 text-[13px]">
        {NAV_ITEMS.map((item) => {
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveNav(item.id);
                setMobileNavOpen(false);
              }}
              className={`h-10 md:h-8 px-2.5 flex items-center gap-2.5 rounded-md text-left transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#17191d] border border-[#23262b] hl text-[#e8e9eb] font-medium'
                  : 'text-[#8a8f98] hover:bg-[#17191d]/70 hover:text-[#e8e9eb] border border-transparent'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  active ? 'bg-[#c6f432]' : 'border border-[#5b6068]'
                }`}
              />
              <span className="flex-1 truncate">{item.label}</span>
              {item.id === 'inbox' && unreadInboxCount > 0 ? (
                <span className="mono text-[11px] text-[#e8e9eb]">{unreadInboxCount}</span>
              ) : (
                item.kbd && <span className="kbd hidden xl:inline-flex">{item.kbd}</span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => {
            setActiveNav('settings');
            setMobileNavOpen(false);
          }}
          className={`mt-2 h-10 md:h-8 px-2.5 flex items-center gap-2.5 rounded-md text-left transition-colors whitespace-nowrap ${
            activeNav === 'settings'
              ? 'bg-[#17191d] border border-[#23262b] hl text-[#e8e9eb] font-medium'
              : 'text-[#8a8f98] hover:bg-[#17191d]/70 hover:text-[#e8e9eb] border border-transparent'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              activeNav === 'settings' ? 'bg-[#c6f432]' : 'border border-[#5b6068]'
            }`}
          />
          <span className="flex-1 truncate">Settings</span>
          <span className="kbd hidden xl:inline-flex">G ,</span>
        </button>
      </nav>

      <div className="mt-auto pt-4 space-y-2.5">
        <button
          type="button"
          onClick={() => {
            setAskDmailOpen(true);
            setMobileNavOpen(false);
          }}
          className="w-full h-9 md:h-8 px-2.5 flex items-center gap-2 rounded-md bg-[#0b0c0e] border border-[#23262b] hover:border-[#2c2f35] text-xs text-[#5b6068] hover:text-[#8a8f98]"
        >
          <span className="flex-1 text-left truncate">Ask Dmail…</span>
          <span className="kbd">⌘K</span>
        </button>

        <div className="px-2 py-1 flex items-center justify-between gap-2 text-[11px] text-[#5b6068]">
          <div className="flex items-center gap-2 min-w-0">
            <ContactAvatar
              size="xs"
              name={currentUser?.name || 'Alex Rivera'}
              email={currentUser?.email || 'alex@company.com'}
              avatarUrl={currentUser?.photoUrl}
            />
            <span className="truncate text-[#8a8f98]">{currentUser?.name || 'Alex Rivera'}</span>
          </div>
          <span className="mono text-[10px] shrink-0">
            {queueStatus === 'running' ? `${countdownSeconds}s` : queueStatus}
          </span>
        </div>
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex bg-[#0b0c0e] text-[#e8e9eb]">
      {/* Desktop Rail */}
      <aside className="hidden md:flex w-[208px] shrink-0 border-r border-[#23262b] bg-[#121316] p-3 flex-col sticky top-0 h-screen">
        {renderRailContent()}
      </aside>

      {/* Mobile Rail Overlay */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <aside className="w-[260px] max-w-[82vw] bg-[#121316] border-r border-[#23262b] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] flex flex-col h-full">
            <div className="flex justify-end mb-2">
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-2 rounded-md text-[#8a8f98] hover:text-[#e8e9eb]"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderRailContent()}
          </aside>
          <div className="flex-1 bg-black/60" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Console Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-14 pt-[env(safe-area-inset-top)] border-b border-[#23262b] px-4 sm:px-6 lg:px-10 py-2 flex items-center justify-between gap-3 sm:gap-4 bg-[#0b0c0e]/95 backdrop-blur-xs sticky top-0 z-30">
          <div className="flex items-center gap-2.5 md:hidden shrink-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="w-9 h-9 grid place-items-center rounded-md border border-[#23262b] bg-[#121316] text-[#8a8f98] hover:text-[#e8e9eb]"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAskDmailOpen(true)}
            className="flex-1 min-w-0 max-w-[440px] md:mx-auto h-9 rounded-lg bg-[#121316] border border-[#23262b] hover:border-[#2c2f35] hl flex items-center gap-2.5 px-3 text-xs text-[#5b6068] hover:text-[#8a8f98] transition-colors"
          >
            <span className="kbd hidden sm:inline-flex shrink-0">⌘K</span>
            <span className="truncate">Ask Dmail or run an action…</span>
          </button>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-[#8a8f98] whitespace-nowrap">
              {queueStatus === 'running' ? (
                <>
                  <span className="pulse" />
                  <span className="text-[#c6f432] font-medium">Sending</span>
                </>
              ) : queueStatus === 'paused' ? (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#f2b33d]" />
                  <span className="text-[#f2b33d]">Paused</span>
                </>
              ) : (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#5b6068]" />
                  <span>Idle</span>
                </>
              )}
            </div>
            <PWAInstallButton variant="compact" />
          </div>
        </header>

        <main className="flex-1 min-w-0">
          {backendOffline && (
            <div className="border-b border-[#f2b33d]/30 bg-[#f2b33d]/10 px-4 sm:px-6 lg:px-10 py-2 text-xs text-[#f2b33d] flex flex-wrap items-center justify-between gap-2">
              <span>
                Static preview mode — connect a Node backend (<code className="mono text-[11px]">server.ts</code> / <code className="mono text-[11px]">VITE_API_BASE_URL</code>) for sign-in, Gmail API / SMTP sending &amp; live AI.
              </span>
            </div>
          )}
          <div className="w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-6 sm:py-8">
            {renderView()}
          </div>
        </main>
      </div>

      {/* Ask Dmail Drawer */}
      <AskDmailDrawer />

      {/* Console Toasts */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-80 z-50 flex flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`rounded-[10px] bg-[#17191d] border hl px-3.5 py-3 shadow-2xl text-xs space-y-1 ${
                toast.tone === 'hot_buyer' || toast.tone === 'success'
                  ? 'border-[#c6f432]/40'
                  : toast.tone === 'warning'
                    ? 'border-[#f2b33d]/40'
                    : toast.tone === 'error'
                      ? 'border-[#f16b6b]/40'
                      : 'border-[#23262b]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold text-[#e8e9eb]">{toast.title}</div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="text-[#5b6068] hover:text-[#e8e9eb] p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[#8a8f98] leading-relaxed">{toast.message}</p>
              {toast.threadId && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedThreadId(toast.threadId!);
                    markThreadRead(toast.threadId!);
                    setActiveNav('inbox');
                    dismissToast(toast.id);
                  }}
                  className="text-[11px] font-semibold text-[#c6f432] hover:underline"
                >
                  Open thread →
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
};

export function App() {
  return (
    <ErrorBoundary>
      <OutreachProvider>
        <ConsoleShell />
      </OutreachProvider>
    </ErrorBoundary>
  );
}

export default App;
