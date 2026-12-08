import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useOutreach } from '../context/OutreachContext';
import { CompanyLogoTile, ContactAvatar, HealthBars, formatRelativeTime, resolveSenderAvatarUrl } from './ConsoleUi';

export function TodayView() {
  const {
    currentUser,
    accounts,
    contacts,
    campaigns,
    queueJobs,
    inboxThreads,
    awayAutoReplies,
    onboarding,
    dismissOnboarding,
    queueStatus,
    countdownSeconds,
    toggleQueuePauseResume,
    settings,
    setActiveNav,
    openCampaign,
    setFindLeadsOpen,
    setSelectedThreadId,
    markThreadRead,
    syncInboxMessages,
    syncingInbox,
  } = useOutreach();

  const [cursorIndex, setCursorIndex] = useState(0);

  // Hot / unreplied genuine buyer threads needing human action first
  const priorityThreads = inboxThreads
    .filter(
      (t) =>
        !t.isAutomatedPlatform &&
        !t.repliedBack &&
        !t.won &&
        !t.snoozedUntil &&
        t.category !== 'Bounce/Auto-Reply' &&
        t.category !== 'Not now' &&
        t.category !== 'Not Interested',
    )
    .slice(0, 8);

  const waitingBuyersCount = inboxThreads.filter(
    (t) =>
      !t.isAutomatedPlatform &&
      !t.repliedBack &&
      !t.won &&
      !t.snoozedUntil &&
      t.category !== 'Bounce/Auto-Reply' &&
      t.category !== 'Not now' &&
      t.category !== 'Not Interested' &&
      (t.unread ||
        t.category === 'Interested' ||
        t.category === 'Meeting' ||
        t.category === 'Question' ||
        t.category === 'Needs Info' ||
        t.category === 'Hot Buyer / Interested'),
  ).length;

  const sentTodayTotal = accounts.reduce((sum, a) => sum + (a.sentToday || 0), 0);
  const dailyCap = settings.globalDailyCap || 600;
  const queuedCount = queueJobs.filter((j) => j.status === 'queued' || j.status === 'sending').length;

  const safeCursorIndex =
    priorityThreads.length > 0 ? Math.min(cursorIndex, priorityThreads.length - 1) : 0;

  // J / K / R keyboard navigation on the Waiting Buyers table
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'j' || e.key === 'J') {
        setCursorIndex((idx) => Math.min(Math.max(0, priorityThreads.length - 1), idx + 1));
      } else if (e.key === 'k' || e.key === 'K') {
        setCursorIndex((idx) => Math.max(0, idx - 1));
      } else if ((e.key === 'r' || e.key === 'R' || e.key === 'Enter') && priorityThreads[safeCursorIndex]) {
        e.preventDefault();
        const thr = priorityThreads[safeCursorIndex];
        markThreadRead(thr.id);
        setSelectedThreadId(thr.id);
        setActiveNav('inbox');
      } else if ((e.key === 'p' || e.key === 'P') && queuedCount > 0) {
        e.preventDefault();
        void toggleQueuePauseResume();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [markThreadRead, priorityThreads, queuedCount, safeCursorIndex, setActiveNav, setSelectedThreadId, toggleQueuePauseResume]);

  // First-run onboarding steps derived cleanly from live workspace state
  const checklistSteps = [
    {
      id: 'sender',
      label: 'Connect a sender',
      done: accounts.length > 0,
      action: () => setActiveNav('senders'),
    },
    {
      id: 'dns',
      label: 'Check SPF / DKIM / DMARC',
      done: onboarding.dnsChecked,
      action: () => setActiveNav('senders'),
    },
    {
      id: 'leads',
      label: 'Find or import leads',
      done: contacts.length > 0,
      action: () => {
        setActiveNav('audience');
        setFindLeadsOpen(true);
      },
    },
    {
      id: 'campaign',
      label: 'Create first sequence',
      done: campaigns.length > 0,
      action: () => setActiveNav('campaigns'),
    },
  ];
  const allChecklistDone = checklistSteps.every((s) => s.done);
  const showChecklist = !onboarding.dismissed && !allChecklistDone;

  const headline =
    waitingBuyersCount === 0
      ? 'No buyers waiting on you'
      : waitingBuyersCount === 1
        ? '1 buyer waiting on you'
        : `${waitingBuyersCount} buyers waiting on you`;

  return (
    <div className="space-y-6 sm:space-y-8">
      {/* Guided First-Run Onboarding Bar */}
      {showChecklist && (
        <section className="rounded-xl bg-[#121316] border border-[#23262b] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#c6f432] shrink-0" />
              <span className="text-xs font-semibold tracking-tight text-[#e8e9eb] truncate">
                Finish setting up autonomous outbound
              </span>
              <span className="mono text-[11px] text-[#5b6068] shrink-0">
                {checklistSteps.filter((s) => s.done).length}/{checklistSteps.length}
              </span>
            </div>
            <button
              type="button"
              onClick={dismissOnboarding}
              className="text-[#5b6068] hover:text-[#e8e9eb] p-1 shrink-0"
              title="Dismiss onboarding checklist"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
            {checklistSteps.map((step, idx) => (
              <button
                key={step.id}
                type="button"
                onClick={step.action}
                className={`flex items-center justify-between px-3 py-2.5 min-h-[42px] rounded-lg border text-left transition-colors ${
                  step.done
                    ? 'bg-[#17191d]/60 border-[#23262b] text-[#8a8f98]'
                    : 'bg-[#17191d] border-[#2c2f35] hover:border-[#c6f432]/50 text-[#e8e9eb]'
                }`}
              >
                <span className="flex items-center gap-2.5 text-xs font-medium min-w-0">
                  <span
                    className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] mono shrink-0 ${
                      step.done
                        ? 'bg-[#c6f432] text-[#0b0c0e]'
                        : 'border border-[#363a42] text-[#8a8f98]'
                    }`}
                  >
                    {step.done ? <Check className="w-2.5 h-2.5" /> : idx + 1}
                  </span>
                  <span className={`truncate ${step.done ? 'line-through opacity-75' : ''}`}>
                    {step.label}
                  </span>
                </span>
                {!step.done && <ArrowUpRight className="w-3.5 h-3.5 text-[#5b6068] shrink-0" />}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Hero Headline + Single Console Status Line */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 sm:pb-6 border-b border-[#23262b]">
        <div className="space-y-2 min-w-0">
          <div className="flex items-center gap-3">
            {waitingBuyersCount > 0 && <span className="pulse shrink-0" />}
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#e8e9eb] text-balance">
              {headline}
            </h1>
          </div>
          <p className="mono text-xs text-[#8a8f98] flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className={queueStatus === 'running' ? 'text-[#c6f432]' : 'text-[#8a8f98]'}>
              {queueStatus === 'running' ? 'Sending' : queueStatus === 'paused' ? 'Paused' : 'Idle'}
            </span>
            <span className="text-[#363a42]">·</span>
            <span>
              {sentTodayTotal} / {dailyCap} today
            </span>
            {queuedCount > 0 && (
              <>
                <span className="text-[#363a42]">·</span>
                <span>
                  {queueStatus === 'running' ? `next in ${countdownSeconds}s` : `${queuedCount} queued`}
                </span>
              </>
            )}
            <span className="text-[#363a42]">·</span>
            <span>
              {accounts.filter((a) => a.health === 'healthy').length} senders healthy
              {settings.rotationRules?.bypassHealthCheck ? ' · bypass on' : ''}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void syncInboxMessages(true)}
            disabled={syncingInbox}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs font-medium text-[#e8e9eb] transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingInbox ? 'animate-spin text-[#c6f432]' : 'text-[#8a8f98]'}`} />
            Sync
          </button>
          {queuedCount > 0 && (
            <button
              type="button"
              onClick={() => void toggleQueuePauseResume()}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                queueStatus === 'running'
                  ? 'bg-[#17191d] border-[#2c2f35] text-[#e8e9eb] hover:border-[#f2b33d]/50'
                  : 'bg-[#c6f432] border-[#c6f432] text-[#0b0c0e] font-semibold'
              }`}
            >
              {queueStatus === 'running' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {queueStatus === 'running' ? 'Pause queue' : 'Resume queue'}
              <span className="kbd hidden sm:inline-flex">P</span>
            </button>
          )}
        </div>
      </header>

      {/* Main 2-Column Command Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.55fr)_minmax(280px,1fr)] gap-6 lg:gap-8">
        {/* Left: Needs a reply */}
        <section className="space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">Needs a reply</h2>
              <span className="hidden sm:inline-flex items-center mono text-[11px] text-[#5b6068]">
                <span className="kbd mr-1">J</span>
                <span className="kbd mr-1.5">K</span>
                navigate · <span className="kbd mx-1">R</span> reply
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveNav('inbox')}
              className="text-xs text-[#8a8f98] hover:text-[#e8e9eb] whitespace-nowrap shrink-0"
            >
              Open Inbox →
            </button>
          </div>

          <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b] overflow-hidden">
            {priorityThreads.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <CheckCircle2 className="w-5 h-5 text-[#c6f432] mx-auto" />
                <p className="text-sm font-medium text-[#e8e9eb]">All buyer replies handled</p>
                <p className="text-xs text-[#8a8f98] max-w-sm mx-auto leading-relaxed">
                  New interested replies and meeting requests land here automatically as connected mailboxes sync.
                </p>
              </div>
            ) : (
              priorityThreads.map((thr, idx) => {
                const selected = idx === safeCursorIndex;
                const isHot =
                  thr.category === 'Interested' ||
                  thr.category === 'Meeting' ||
                  thr.category === 'Hot Buyer / Interested';
                return (
                  <button
                    key={thr.id}
                    type="button"
                    onClick={() => {
                      setCursorIndex(idx);
                      markThreadRead(thr.id);
                      setSelectedThreadId(thr.id);
                      setActiveNav('inbox');
                    }}
                    className={`w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 px-4 py-3.5 text-left transition-colors ${
                      selected ? 'bg-[#17191d]' : 'hover:bg-[#17191d]/70'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <CompanyLogoTile
                        company={thr.company}
                        website={thr.companyWebsite}
                        email={thr.contactEmail}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                            {thr.contactName}
                          </span>
                          <span className="text-xs text-[#5b6068] truncate">{thr.company}</span>
                        </div>
                        <p className="text-xs text-[#8a8f98] truncate mt-0.5">{thr.replyBody}</p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 pl-10 sm:pl-0 shrink-0">
                      <span
                        className={`mono text-[11px] ${
                          isHot ? 'text-[#c6f432]' : 'text-[#8a8f98]'
                        }`}
                      >
                        {thr.category}
                      </span>
                      <span className="mono text-[11px] text-[#5b6068] sm:w-14 sm:text-right">
                        {formatRelativeTime(thr.receivedAt)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Sender Health Bars + Auto-replied while away */}
        <div className="space-y-6 min-w-0">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">Senders</h2>
              <button
                type="button"
                onClick={() => setActiveNav('senders')}
                className="text-xs text-[#8a8f98] hover:text-[#e8e9eb] whitespace-nowrap"
              >
                Manage →
              </button>
            </div>

            <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b]">
              {accounts.length === 0 ? (
                <div className="p-5 text-xs text-[#8a8f98] flex items-center justify-between gap-3">
                  <span>No sender connected yet.</span>
                  <button
                    type="button"
                    onClick={() => setActiveNav('senders')}
                    className="text-[#c6f432] font-medium hover:underline whitespace-nowrap"
                  >
                    Connect →
                  </button>
                </div>
              ) : (
                accounts.slice(0, 6).map((acc) => {
                  const warn = acc.health !== 'healthy';
                  return (
                    <div key={acc.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ContactAvatar
                          size="sm"
                          name={acc.displayName}
                          email={acc.email}
                          avatarUrl={resolveSenderAvatarUrl(acc.email, accounts, currentUser)}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[#e8e9eb] truncate">
                            {acc.email}
                          </div>
                          <div className="mono text-[11px] text-[#5b6068]">
                            {acc.sentToday}/{acc.dailyLimit} today · {acc.warmupScore}% warmup
                          </div>
                        </div>
                      </div>
                      <HealthBars score={acc.warmupScore || 80} warn={warn} />
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">
                Auto-replied while you were away
              </h2>
              <span className="mono text-[11px] text-[#5b6068]">{awayAutoReplies.length}</span>
            </div>

            <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b]">
              {awayAutoReplies.length === 0 ? (
                <div className="p-4 text-xs text-[#8a8f98] leading-relaxed">
                  High-confidence hot buyer replies handled autonomously by Dmail appear here.
                  {settings.autoCloser?.mode !== 'auto_send_hot_buyers' && (
                    <button
                      type="button"
                      onClick={() => setActiveNav('settings')}
                      className="block mt-2 text-[#c6f432] hover:underline text-left"
                    >
                      Enable auto-send ({settings.autoCloser?.minConfidence ?? 85}%+ confidence) in Settings →
                    </button>
                  )}
                </div>
              ) : (
                awayAutoReplies.slice(0, 4).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedThreadId(item.threadId);
                      setActiveNav('inbox');
                    }}
                    className="w-full px-4 py-3 text-left hover:bg-[#17191d] transition-colors space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#e8e9eb] truncate">
                        {item.contactName} · {item.company}
                      </span>
                      <span className="mono text-[10px] text-[#c6f432] shrink-0">
                        {item.repliedByTag}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8a8f98] truncate">{item.summary}</p>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Bottom: Active & Paused Campaigns 3-Col Strip */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#e8e9eb]">Campaigns</h2>
          <button
            type="button"
            onClick={() => setActiveNav('campaigns')}
            className="text-xs text-[#8a8f98] hover:text-[#e8e9eb] whitespace-nowrap"
          >
            All campaigns →
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {campaigns.length === 0 ? (
            <button
              type="button"
              onClick={() => setActiveNav('campaigns')}
              className="sm:col-span-2 lg:col-span-3 rounded-xl bg-[#121316] border border-dashed border-[#2c2f35] hover:border-[#c6f432]/50 p-5 sm:p-6 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors"
            >
              <div>
                <div className="text-sm font-medium text-[#e8e9eb]">No campaigns running yet</div>
                <div className="text-xs text-[#8a8f98] mt-1">
                  Group your audience, steps, rotating senders, and spam score in one place.
                </div>
              </div>
              <span className="px-3.5 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold whitespace-nowrap self-start sm:self-center">
                New campaign
              </span>
            </button>
          ) : (
            campaigns.slice(0, 3).map((camp) => {
              const target = Math.max(1, camp.contactIds.length);
              const pct = Math.min(100, Math.round((camp.sentCount / target) * 100));
              const replyRate = camp.sentCount > 0 ? Math.round((camp.repliedCount / camp.sentCount) * 100) : 0;
              return (
                <button
                  key={camp.id}
                  type="button"
                  onClick={() => openCampaign(camp.id)}
                  className="rounded-xl bg-[#121316] hover:bg-[#17191d] border border-[#23262b] p-4 text-left space-y-3 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                      {camp.name}
                    </span>
                    <span className="inline-flex items-center gap-1.5 mono text-[11px] text-[#8a8f98] shrink-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          camp.status === 'running'
                            ? 'bg-[#c6f432]'
                            : camp.status === 'paused'
                              ? 'bg-[#f2b33d]'
                              : 'bg-[#5b6068]'
                        }`}
                      />
                      {camp.status}
                    </span>
                  </div>

                  <div className="h-1 w-full rounded-full bg-[#23262b] overflow-hidden">
                    <div
                      className="h-full bg-[#c6f432] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between mono text-[11px] text-[#8a8f98]">
                    <span>
                      {camp.sentCount} / {camp.contactIds.length} sent
                    </span>
                    <span className="text-[#e8e9eb]">{replyRate}% reply</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
