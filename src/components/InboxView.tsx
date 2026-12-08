import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Bot,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useOutreach } from '../context/OutreachContext';
import { InboxThread, ReplyCategory, SentEmailRecord } from '../types/outreach';
import {
  CompanyLogoTile,
  ContactAvatar,
  formatRelativeTime,
  resolveSenderAvatarUrl,
} from './ConsoleUi';

type FilterChip = 'All' | 'Interested' | 'Meeting' | 'Question' | 'Not now' | 'Sent' | 'Unsubscribes';
type SentSourceFilter = 'all' | 'campaign' | 'replies' | 'imap_sent';

const FILTER_CHIPS: FilterChip[] = [
  'All',
  'Interested',
  'Meeting',
  'Question',
  'Not now',
  'Sent',
  'Unsubscribes',
];

function formatSentSourceLabel(msg: SentEmailRecord): string {
  switch (msg.source) {
    case 'campaign':
      return `Campaign · Step ${msg.stepNumber || 1}${msg.variantUsed ? ` (${msg.variantUsed})` : ''}`;
    case 'reply':
      return 'Manual reply';
    case 'auto_closer':
      return 'Replied by Dmail';
    case 'quiet_followup':
      return '4-day follow-up';
    case 'imap_sent':
      return 'Mailbox Sent';
    case 'direct':
      return 'Direct send';
    default:
      return 'Sent';
  }
}

function matchesFilter(thread: InboxThread, filter: FilterChip): boolean {
  if (filter === 'Unsubscribes' || filter === 'Sent') return false;
  if (thread.isAutomatedPlatform || thread.category === 'Bounce/Auto-Reply') return false;
  if (thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()) return false;
  if (filter === 'All') return true;
  if (filter === 'Interested') {
    return thread.category === 'Interested' || thread.category === 'Hot Buyer / Interested';
  }
  if (filter === 'Meeting') return thread.category === 'Meeting';
  if (filter === 'Question') return thread.category === 'Question' || thread.category === 'Needs Info';
  if (filter === 'Not now') return thread.category === 'Not now' || thread.category === 'Not Interested';
  return true;
}

export function InboxView() {
  const {
    currentUser,
    accounts,
    inboxThreads,
    sentMessages,
    dncList,
    selectedThreadId,
    setSelectedThreadId,
    markThreadRead,
    sendInboxReply,
    snoozeThread,
    markThreadWon,
    markThreadDnc,
    overrideThreadCategory,
    rewriteDraftWithDmail,
    syncInboxMessages,
    syncingInbox,
    runAutoCloserOnUnreplied,
    followUpQuietLeads,
    settings,
    removeFromDnc,
    pushToast,
  } = useOutreach();

  const [filter, setFilter] = useState<FilterChip>('All');
  const [sentSourceFilter, setSentSourceFilter] = useState<SentSourceFilter>('all');
  const [selectedSentId, setSelectedSentId] = useState<string | null>(null);
  const [draftBody, setDraftBody] = useState('');
  const [replyGuidance, setReplyGuidance] = useState('');
  const [sending, setSending] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [runningAuto, setRunningAuto] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(Boolean(selectedThreadId));

  const visibleThreads = useMemo(
    () => inboxThreads.filter((t) => matchesFilter(t, filter)),
    [filter, inboxThreads],
  );

  const outboundSentMessages = useMemo(
    () =>
      [...sentMessages]
        .filter((m) => m.source !== 'warmup')
        .sort((a, b) => (Date.parse(b.sentAt) || 0) - (Date.parse(a.sentAt) || 0)),
    [sentMessages],
  );

  const visibleSentMessages = useMemo(() => {
    if (sentSourceFilter === 'all') return outboundSentMessages;
    if (sentSourceFilter === 'campaign') {
      return outboundSentMessages.filter((m) => m.source === 'campaign');
    }
    if (sentSourceFilter === 'replies') {
      return outboundSentMessages.filter(
        (m) =>
          m.source === 'reply' ||
          m.source === 'auto_closer' ||
          m.source === 'quiet_followup' ||
          m.source === 'direct',
      );
    }
    return outboundSentMessages.filter((m) => m.source === 'imap_sent');
  }, [outboundSentMessages, sentSourceFilter]);

  const selectedSent = useMemo(
    () =>
      visibleSentMessages.find((m) => m.id === selectedSentId) ??
      visibleSentMessages[0] ??
      null,
    [selectedSentId, visibleSentMessages],
  );

  const selectedThread = useMemo(
    () =>
      visibleThreads.find((t) => t.id === selectedThreadId) ??
      visibleThreads[0] ??
      null,
    [selectedThreadId, visibleThreads],
  );

  useEffect(() => {
    if (selectedThreadId) setMobileShowDetail(true);
  }, [selectedThreadId]);

  useEffect(() => {
    setReplyGuidance('');
    if (selectedThread) {
      setDraftBody(selectedThread.suggestedReply || '');
    } else {
      setDraftBody('');
    }
  }, [selectedThread?.id]);

  const handleSend = useCallback(async () => {
    if (!selectedThread || !draftBody.trim() || sending) return;
    setSending(true);
    try {
      await sendInboxReply(selectedThread.id, draftBody.trim());
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Reply failed',
        message: err instanceof Error ? err.message : 'Unable to send reply.',
      });
    } finally {
      setSending(false);
    }
  }, [draftBody, pushToast, selectedThread, sendInboxReply, sending]);

  // Keyboard shortcuts: J / K to move threads, W to mark won, S to snooze, Cmd+Enter to send
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditor =
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'INPUT' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && selectedThread && draftBody.trim()) {
        e.preventDefault();
        void handleSend();
        return;
      }
      if (inEditor || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'j' || e.key === 'J') {
        const idx = visibleThreads.findIndex((t) => t.id === selectedThread?.id);
        const next = visibleThreads[Math.min(visibleThreads.length - 1, idx + 1)];
        if (next) {
          setSelectedThreadId(next.id);
          markThreadRead(next.id);
        }
      } else if (e.key === 'k' || e.key === 'K') {
        const idx = visibleThreads.findIndex((t) => t.id === selectedThread?.id);
        const prev = visibleThreads[Math.max(0, idx - 1)];
        if (prev) {
          setSelectedThreadId(prev.id);
          markThreadRead(prev.id);
        }
      } else if ((e.key === 'w' || e.key === 'W') && selectedThread) {
        e.preventDefault();
        void markThreadWon(selectedThread.id);
      } else if ((e.key === 's' || e.key === 'S') && selectedThread) {
        e.preventDefault();
        void snoozeThread(selectedThread.id, 24);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    draftBody,
    handleSend,
    markThreadRead,
    markThreadWon,
    selectedThread,
    setSelectedThreadId,
    snoozeThread,
    visibleThreads,
  ]);

  const handleRewriteShorter = async () => {
    if (!selectedThread || rewriting) return;
    setRewriting(true);
    try {
      const next = await rewriteDraftWithDmail({
        fromName: selectedThread.contactName,
        company: selectedThread.company,
        replyText: selectedThread.replyBody,
        category: selectedThread.category,
        currentDraft: draftBody,
        originalSentBody: selectedThread.originalSentBody,
        toneInstruction: `Rewrite the current draft to be 40% shorter and crisper (under 50 words) while keeping the exact next step.`,
      });
      setDraftBody(next);
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Rewrite failed',
        message: err instanceof Error ? err.message : 'AI provider unavailable.',
      });
    } finally {
      setRewriting(false);
    }
  };

  const handleDraftWithGuidance = async () => {
    if (!selectedThread || rewriting) return;
    const instruction = replyGuidance.trim();
    if (!instruction) return;
    setRewriting(true);
    try {
      const next = await rewriteDraftWithDmail({
        fromName: selectedThread.contactName,
        company: selectedThread.company,
        replyText: selectedThread.replyBody,
        category: selectedThread.category,
        currentDraft: draftBody,
        originalSentBody: selectedThread.originalSentBody,
        toneInstruction: instruction,
      });
      setDraftBody(next);
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'AI draft failed',
        message: err instanceof Error ? err.message : 'AI provider unavailable.',
      });
    } finally {
      setRewriting(false);
    }
  };

  const handleAddMeetingLink = () => {
    const link = settings.autoCloser?.bookingUrl?.trim();
    if (!link) {
      pushToast({
        tone: 'warning',
        title: 'No booking link set',
        message: 'Add your calendar link in Settings → Auto-closer.',
      });
      return;
    }
    setDraftBody((prev) =>
      prev.includes(link)
        ? prev
        : `${prev.trimEnd()}\n\nGrab any time that fits best here: ${link}`,
    );
  };

  const unsubEntries = dncList.filter(
    (d) => d.source === 'unsubscribe_link' || d.source === 'auto_reply',
  );

  return (
    <div className="space-y-5">
      {/* Top Filter Chips & Engine Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-[#23262b]">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0 scroll-dark">
          {FILTER_CHIPS.map((chip) => {
            const count =
              chip === 'Unsubscribes'
                ? unsubEntries.length
                : chip === 'Sent'
                  ? outboundSentMessages.length
                  : inboxThreads.filter((t) => matchesFilter(t, chip)).length;
            const active = filter === chip;
            return (
              <button
                key={chip}
                type="button"
                onClick={() => {
                  setFilter(chip);
                  setMobileShowDetail(false);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#e8e9eb] text-[#0b0c0e]'
                    : 'bg-[#121316] text-[#8a8f98] hover:text-[#e8e9eb] border border-[#23262b]'
                }`}
              >
                <span>{chip}</span>
                <span className={`mono text-[11px] ${active ? 'text-[#0b0c0e]/70' : 'text-[#5b6068]'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={runningAuto}
            onClick={async () => {
              setRunningAuto(true);
              try {
                const n = await followUpQuietLeads();
                pushToast({
                  tone: 'info',
                  title: 'Quiet-lead sweep finished',
                  message: `Sent ${n} follow-ups for leads silent ${settings.autoCloser?.autoFollowUpQuietDays ?? 4}+ days.`,
                });
              } catch (err: unknown) {
                pushToast({
                  tone: 'error',
                  title: 'Follow-up sweep failed',
                  message: err instanceof Error ? err.message : 'Unable to process follow-ups.',
                });
              } finally {
                setRunningAuto(false);
              }
            }}
            className="px-2.5 py-1.5 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs text-[#8a8f98] hover:text-[#e8e9eb] transition-colors whitespace-nowrap"
          >
            4-day follow-ups
          </button>
          <button
            type="button"
            disabled={runningAuto}
            onClick={async () => {
              setRunningAuto(true);
              try {
                const n = await runAutoCloserOnUnreplied();
                pushToast({
                  tone: n > 0 ? 'success' : 'info',
                  title: 'Auto-closer run complete',
                  message: `${n} high-confidence replies sent.`,
                });
              } catch (err: unknown) {
                pushToast({
                  tone: 'error',
                  title: 'Auto-closer failed',
                  message: err instanceof Error ? err.message : 'Unable to run auto-closer.',
                });
              } finally {
                setRunningAuto(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs text-[#e8e9eb] transition-colors whitespace-nowrap"
          >
            <Bot className="w-3.5 h-3.5 text-[#c6f432]" />
            Run auto-closer
          </button>
          <button
            type="button"
            onClick={() => void syncInboxMessages(true)}
            disabled={syncingInbox}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs text-[#e8e9eb] transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingInbox ? 'animate-spin text-[#c6f432]' : 'text-[#8a8f98]'}`} />
            Sync
          </button>
        </div>
      </div>

      {/* Sent Emails Subview */}
      {filter === 'Sent' ? (
        outboundSentMessages.length === 0 ? (
          <div className="rounded-xl bg-[#121316] border border-[#23262b] py-16 px-6 text-center space-y-4">
            <svg
              className="w-16 h-16 mx-auto"
              viewBox="0 0 64 64"
              fill="none"
              aria-hidden="true"
            >
              <rect x="8" y="16" width="48" height="34" rx="5" fill="#17191d" stroke="#2c2f35" strokeWidth="1.5" />
              <path d="M10 19L32 35L54 19" stroke="#2c2f35" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="48" cy="46" r="10" fill="#0b0c0e" stroke="#c6f432" strokeWidth="1.5" />
              <path d="M44 46L47 49L52.5 43.5" stroke="#c6f432" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[#e8e9eb]">No sent emails yet</h3>
              <p className="text-xs text-[#8a8f98] max-w-sm mx-auto leading-relaxed">
                Emails sent by campaigns, auto-closer, manual replies, and synced Gmail Sent items appear here automatically.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', 'All sent'],
                    ['campaign', 'Campaigns'],
                    ['replies', 'Replies & Auto'],
                    ['imap_sent', 'Gmail Sent'],
                  ] as Array<[SentSourceFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSentSourceFilter(key)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      sentSourceFilter === key
                        ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                        : 'text-[#8a8f98] hover:text-[#e8e9eb] border border-transparent'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="mono text-[11px] text-[#5b6068]">
                Showing {visibleSentMessages.length} of {outboundSentMessages.length} sent
              </span>
            </div>

            {visibleSentMessages.length === 0 ? (
              <div className="rounded-xl bg-[#121316] border border-[#23262b] py-12 px-6 text-center text-xs text-[#8a8f98]">
                No sent messages match this filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] rounded-xl bg-[#121316] border border-[#23262b] overflow-hidden lg:min-h-[600px]">
                {/* Left: Sent List */}
                <div
                  className={`${
                    mobileShowDetail ? 'hidden lg:block' : 'block'
                  } lg:border-r border-[#23262b] divide-y divide-[#23262b] overflow-y-auto lg:max-h-[720px] scroll-dark`}
                >
                  {visibleSentMessages.map((msg) => {
                    const active = msg.id === selectedSent?.id;
                    const senderAcc = accounts.find(
                      (a) =>
                        a.id === msg.senderAccountId ||
                        a.email.toLowerCase() === msg.senderAccountEmail.toLowerCase(),
                    );
                    const senderAvatar = resolveSenderAvatarUrl(
                      msg.senderAccountEmail,
                      accounts,
                      currentUser,
                    );
                    return (
                      <button
                        key={msg.id}
                        type="button"
                        onClick={() => {
                          setSelectedSentId(msg.id);
                          setMobileShowDetail(true);
                        }}
                        className={`w-full p-3.5 text-left transition-colors space-y-1.5 ${
                          active ? 'bg-[#17191d]' : 'hover:bg-[#17191d]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <CompanyLogoTile
                              size="sm"
                              company={msg.company}
                              email={msg.toEmail}
                            />
                            <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                              {msg.toName || msg.toEmail}
                            </span>
                          </div>
                          <span className="mono text-[10px] text-[#5b6068] shrink-0">
                            {formatRelativeTime(msg.sentAt)}
                          </span>
                        </div>
                        <div className="text-xs text-[#e8e9eb]/90 truncate font-medium">
                          {msg.subject}
                        </div>
                        <p className="text-[11px] text-[#8a8f98] line-clamp-1 leading-snug">
                          {msg.body}
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <ContactAvatar
                              size="xs"
                              name={senderAcc?.displayName}
                              email={msg.senderAccountEmail}
                              avatarUrl={senderAvatar}
                            />
                            <span className="mono text-[10px] text-[#5b6068] truncate">
                              {msg.senderAccountEmail}
                            </span>
                          </span>
                          <span
                            className={`mono text-[10px] shrink-0 ${
                              msg.source === 'auto_closer' ? 'text-[#c6f432]' : 'text-[#5b6068]'
                            }`}
                          >
                            {formatSentSourceLabel(msg)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Right: Sent Message Detail */}
                {selectedSent && (() => {
                  const senderAcc = accounts.find(
                    (a) =>
                      a.id === selectedSent.senderAccountId ||
                      a.email.toLowerCase() === selectedSent.senderAccountEmail.toLowerCase(),
                  );
                  const senderDisplay =
                    senderAcc?.displayName || selectedSent.senderAccountEmail.split('@')[0] || 'Sender';
                  const senderAvatar = resolveSenderAvatarUrl(
                    selectedSent.senderAccountEmail,
                    accounts,
                    currentUser,
                  );
                  return (
                    <div
                      className={`${
                        mobileShowDetail ? 'flex' : 'hidden lg:flex'
                      } flex-col p-4 sm:p-6 space-y-5 min-w-0 lg:max-h-[720px] overflow-y-auto scroll-dark`}
                    >
                      <button
                        type="button"
                        onClick={() => setMobileShowDetail(false)}
                        className="lg:hidden inline-flex items-center gap-1.5 text-xs text-[#8a8f98] hover:text-[#e8e9eb] self-start"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        All sent
                      </button>

                      <div className="space-y-4 pb-4 border-b border-[#23262b]">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h2 className="text-base sm:text-lg font-semibold text-[#e8e9eb] break-words">
                            {selectedSent.subject}
                          </h2>
                          <span className="mono text-[11px] text-[#c6f432] bg-[#c6f432]/10 border border-[#c6f432]/25 px-2 py-0.5 rounded shrink-0">
                            {formatSentSourceLabel(selectedSent)}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div className="flex items-center gap-2.5 rounded-lg bg-[#0b0c0e]/70 border border-[#23262b] px-3 py-2.5 min-w-0">
                            <ContactAvatar
                              size="md"
                              name={senderDisplay}
                              email={selectedSent.senderAccountEmail}
                              avatarUrl={senderAvatar}
                            />
                            <div className="min-w-0">
                              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">
                                From sender
                              </div>
                              <div className="font-medium text-[#e8e9eb] truncate">
                                {senderDisplay}
                              </div>
                              <div className="mono text-[11px] text-[#8a8f98] truncate">
                                {selectedSent.senderAccountEmail}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 rounded-lg bg-[#0b0c0e]/70 border border-[#23262b] px-3 py-2.5 min-w-0">
                            <CompanyLogoTile
                              size="md"
                              company={selectedSent.company}
                              email={selectedSent.toEmail}
                            />
                            <div className="min-w-0">
                              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">
                                Recipient
                              </div>
                              <div className="font-medium text-[#e8e9eb] truncate">
                                {selectedSent.toName || selectedSent.toEmail}
                                {selectedSent.company ? ` · ${selectedSent.company}` : ''}
                              </div>
                              <div className="mono text-[11px] text-[#8a8f98] truncate">
                                {selectedSent.toEmail}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px] text-[#5b6068]">
                          <span>
                            {selectedSent.campaignName
                              ? `Campaign: ${selectedSent.campaignName}`
                              : 'Direct / Synced message'}
                          </span>
                          <span>{new Date(selectedSent.sentAt).toLocaleString()}</span>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#0b0c0e]/80 border border-[#23262b] p-4 sm:p-5">
                        <p className="text-sm text-[#e8e9eb] whitespace-pre-wrap leading-relaxed break-words">
                          {selectedSent.body}
                        </p>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )
      ) : filter === 'Unsubscribes' ? (
        unsubEntries.length === 0 ? (
          <div className="rounded-xl bg-[#121316] border border-[#23262b] py-16 px-6 text-center space-y-4">
            <svg
              className="w-16 h-16 mx-auto"
              viewBox="0 0 64 64"
              fill="none"
              aria-hidden="true"
            >
              <rect x="8" y="16" width="48" height="34" rx="5" fill="#17191d" stroke="#2c2f35" strokeWidth="1.5" />
              <path d="M10 19L32 35L54 19" stroke="#2c2f35" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="48" cy="46" r="10" fill="#0b0c0e" stroke="#c6f432" strokeWidth="1.5" />
              <path d="M44 46L47 49L52.5 43.5" stroke="#c6f432" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[#e8e9eb]">No unsubscribes</h3>
              <p className="text-xs text-[#8a8f98] max-w-sm mx-auto leading-relaxed">
                Opt-outs from one-click headers or reply intent appear here automatically and halt all queued follow-ups.
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b]">
            {unsubEntries.map((item) => (
              <div key={item.email} className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#e8e9eb] truncate">{item.email}</div>
                  <div className="text-[11px] text-[#8a8f98]">{item.reason}</div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="mono text-[11px] text-[#5b6068]">
                    {formatRelativeTime(item.addedAt)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeFromDnc(item.email)}
                    className="text-xs text-[#8a8f98] hover:text-[#e8e9eb]"
                  >
                    Restore
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : visibleThreads.length === 0 ? (
        <div className="rounded-xl bg-[#121316] border border-[#23262b] py-16 px-6 text-center space-y-4">
          <svg
            className="w-16 h-16 mx-auto"
            viewBox="0 0 64 64"
            fill="none"
            aria-hidden="true"
          >
            <rect x="8" y="16" width="48" height="34" rx="5" fill="#17191d" stroke="#2c2f35" strokeWidth="1.5" />
            <path d="M10 19L32 35L54 19" stroke="#2c2f35" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="48" cy="46" r="10" fill="#0b0c0e" stroke="#c6f432" strokeWidth="1.5" />
            <path d="M44 46L47 49L52.5 43.5" stroke="#c6f432" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-[#e8e9eb]">No replies in {filter}</h3>
            <p className="text-xs text-[#8a8f98] max-w-sm mx-auto leading-relaxed">
              Connected mailboxes sync automatically every minute. Hit Sync above to check right now.
            </p>
          </div>
        </div>
      ) : (
        /* Responsive 3-Pane Triage Console: 1-pane toggle on <lg, 2-pane+context on lg, full 3-pane on xl */
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_268px] rounded-xl bg-[#121316] border border-[#23262b] overflow-hidden lg:min-h-[600px]">
          {/* Left Pane: Thread List */}
          <div
            className={`${
              mobileShowDetail ? 'hidden lg:block' : 'block'
            } lg:border-r border-[#23262b] divide-y divide-[#23262b] overflow-y-auto lg:max-h-[720px] scroll-dark`}
          >
            {visibleThreads.map((thr) => {
              const active = thr.id === selectedThread?.id;
              const isHot =
                thr.category === 'Interested' ||
                thr.category === 'Meeting' ||
                thr.category === 'Hot Buyer / Interested';
              return (
                <button
                  key={thr.id}
                  type="button"
                  onClick={() => {
                    setSelectedThreadId(thr.id);
                    markThreadRead(thr.id);
                    setMobileShowDetail(true);
                  }}
                  className={`w-full p-3.5 text-left transition-colors space-y-1.5 ${
                    active ? 'bg-[#17191d]' : 'hover:bg-[#17191d]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {thr.unread && <span className="w-1.5 h-1.5 rounded-full bg-[#c6f432] shrink-0" />}
                      <CompanyLogoTile
                        size="sm"
                        company={thr.company}
                        website={thr.companyWebsite}
                        email={thr.contactEmail}
                      />
                      <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                        {thr.contactName}
                      </span>
                    </div>
                    <span className="mono text-[10px] text-[#5b6068] shrink-0">
                      {formatRelativeTime(thr.receivedAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#8a8f98] line-clamp-2 leading-snug">
                    {thr.replyBody}
                  </p>
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span
                      className={`mono text-[10px] ${
                        isHot ? 'text-[#c6f432]' : 'text-[#5b6068]'
                      }`}
                    >
                      {thr.category}
                    </span>
                    {thr.repliedByTag && (
                      <span className="mono text-[10px] text-[#c6f432]">
                        {thr.repliedByTag}
                      </span>
                    )}
                    {thr.won && (
                      <span className="mono text-[10px] text-[#c6f432]">
                        Won
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Center Pane: Thread & Draft by Dmail Composer */}
          {selectedThread && (() => {
            const threadSenderAcc = accounts.find(
              (a) =>
                a.id === selectedThread.senderAccountId ||
                a.email.toLowerCase() === selectedThread.senderAccountEmail.toLowerCase(),
            );
            const threadSenderName =
              threadSenderAcc?.displayName ||
              selectedThread.senderAccountEmail.split('@')[0] ||
              'Sender';
            const threadSenderAvatar = resolveSenderAvatarUrl(
              selectedThread.senderAccountEmail,
              accounts,
              currentUser,
            );
            return (
              <div
                className={`${
                  mobileShowDetail ? 'flex' : 'hidden lg:flex'
                } flex-col justify-between p-4 sm:p-5 space-y-5 min-w-0 lg:max-h-[720px] overflow-y-auto scroll-dark`}
              >
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => setMobileShowDetail(false)}
                    className="lg:hidden inline-flex items-center gap-1.5 text-xs text-[#8a8f98] hover:text-[#e8e9eb]"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    All replies
                  </button>

                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#23262b]">
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold text-[#e8e9eb] break-words">
                        {selectedThread.subject}
                      </h2>
                      <div className="flex items-center gap-2 mt-1 min-w-0">
                        <ContactAvatar
                          size="xs"
                          name={threadSenderName}
                          email={selectedThread.senderAccountEmail}
                          avatarUrl={threadSenderAvatar}
                        />
                        <p className="mono text-[11px] text-[#8a8f98] truncate">
                          via {threadSenderName} ({selectedThread.senderAccountEmail})
                        </p>
                      </div>
                    </div>
                    <select
                      value={selectedThread.category}
                      onChange={(e) =>
                        overrideThreadCategory(selectedThread.id, e.target.value as ReplyCategory)
                      }
                      className="bg-[#17191d] border border-[#23262b] rounded-md px-2.5 py-1.5 text-xs text-[#e8e9eb] focus:outline-none shrink-0"
                    >
                      <option value="Interested">Interested</option>
                      <option value="Meeting">Meeting</option>
                      <option value="Question">Question</option>
                      <option value="Not now">Not now</option>
                    </select>
                  </div>

                  {selectedThread.originalSentBody && (
                    <div className="rounded-lg bg-[#0b0c0e]/70 border border-[#23262b] p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 mono text-[10px] text-[#5b6068]">
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <ContactAvatar
                            size="xs"
                            name={threadSenderName}
                            email={selectedThread.senderAccountEmail}
                            avatarUrl={threadSenderAvatar}
                          />
                          <span className="truncate">YOU SENT · {threadSenderName.toUpperCase()}</span>
                        </span>
                        <span className="shrink-0">
                          {selectedThread.originalSentAt ? formatRelativeTime(selectedThread.originalSentAt) : ''}
                        </span>
                      </div>
                      <p className="text-xs text-[#8a8f98] whitespace-pre-wrap leading-relaxed break-words">
                        {selectedThread.originalSentBody}
                      </p>
                    </div>
                  )}

                  <div className="rounded-lg bg-[#17191d] border border-[#2c2f35] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2 mono text-[10px] text-[#8a8f98]">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <ContactAvatar
                          size="xs"
                          name={selectedThread.contactName}
                          email={selectedThread.contactEmail}
                        />
                        <span className="truncate">{selectedThread.contactName.toUpperCase()} REPLIED</span>
                      </span>
                      <span className="shrink-0">{formatRelativeTime(selectedThread.receivedAt)}</span>
                    </div>
                    <p className="text-sm text-[#e8e9eb] whitespace-pre-wrap leading-relaxed break-words">
                      {selectedThread.replyBody}
                    </p>
                  </div>

                  {selectedThread.repliedBack && selectedThread.repliedBackBody && (
                    <div className="rounded-lg bg-[#0e120c] border border-[#c6f432]/30 p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 mono text-[10px] text-[#c6f432]">
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <ContactAvatar
                            size="xs"
                            name={threadSenderName}
                            email={selectedThread.senderAccountEmail}
                            avatarUrl={threadSenderAvatar}
                          />
                          <span className="truncate">{selectedThread.repliedByTag || 'REPLIED'}</span>
                        </span>
                        <span className="shrink-0">{formatRelativeTime(selectedThread.repliedBackAt)}</span>
                      </div>
                      <p className="text-xs text-[#e8e9eb] whitespace-pre-wrap leading-relaxed break-words">
                        {selectedThread.repliedBackBody}
                      </p>
                    </div>
                  )}
                </div>

              {/* Draft by Dmail Inline Composer */}
              <div className="rounded-xl bg-[#0b0c0e] border border-[#2c2f35] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#e8e9eb]">
                    <Sparkles className="w-3.5 h-3.5 text-[#c6f432]" />
                    Draft by Dmail
                  </span>
                  <span className="mono text-[10px] text-[#5b6068]">
                    {selectedThread.confidence}% intent match
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={replyGuidance}
                    onChange={(e) => setReplyGuidance(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleDraftWithGuidance();
                      }
                    }}
                    placeholder="Tell Dmail what to say (e.g. offer $499/mo annual rate, suggest Thu 2pm EST)..."
                    className="flex-1 min-w-0 bg-[#121316] border border-[#23262b] focus:border-[#c6f432]/60 rounded-lg px-3 py-1.5 text-xs text-[#e8e9eb] placeholder-[#5b6068] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleDraftWithGuidance()}
                    disabled={rewriting || !replyGuidance.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#2c2f35] text-xs font-medium text-[#c6f432] transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {rewriting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    Draft with AI
                  </button>
                </div>

                <textarea
                  rows={4}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder="Write your reply..."
                  className="w-full bg-transparent text-sm text-[#e8e9eb] placeholder-[#5b6068] focus:outline-none resize-none leading-relaxed"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#23262b]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRewriteShorter()}
                      disabled={rewriting}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#17191d] hover:bg-[#1d2026] text-xs text-[#8a8f98] hover:text-[#e8e9eb] transition-colors whitespace-nowrap"
                    >
                      {rewriting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                      Rewrite shorter
                    </button>
                    <button
                      type="button"
                      onClick={handleAddMeetingLink}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#17191d] hover:bg-[#1d2026] text-xs text-[#8a8f98] hover:text-[#e8e9eb] transition-colors whitespace-nowrap"
                    >
                      <Calendar className="w-3 h-3" />
                      Add meeting link
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftBody('')}
                      className="px-2.5 py-1.5 rounded-md text-xs text-[#5b6068] hover:text-[#e8e9eb] whitespace-nowrap"
                    >
                      Discard
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={sending || !draftBody.trim()}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#c6f432] hover:brightness-105 text-[#0b0c0e] text-xs font-semibold transition-all disabled:opacity-40 whitespace-nowrap"
                  >
                    {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Send
                    <span className="hidden sm:inline-flex px-1 py-0.5 rounded bg-[#0b0c0e]/15 mono text-[10px]">⌘↵</span>
                  </button>
                </div>
              </div>
              </div>
            );
          })()}

          {/* Right Pane: Lead & Campaign Context + Quick Actions */}
          {selectedThread && (
            <div
              className={`${
                mobileShowDetail ? 'grid' : 'hidden lg:grid'
              } lg:col-span-2 xl:col-span-1 border-t xl:border-t-0 xl:border-l border-[#23262b] p-4 sm:p-5 grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-5 bg-[#0e1013] content-start`}
            >
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <ContactAvatar name={selectedThread.contactName} email={selectedThread.contactEmail} />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#e8e9eb] truncate">
                      {selectedThread.contactName}
                    </div>
                    <div className="text-xs text-[#8a8f98] truncate">
                      {selectedThread.contactRole || selectedThread.company}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="text-[#8a8f98] truncate">{selectedThread.contactEmail}</div>
                  <div className="flex items-center gap-2 text-[#e8e9eb]">
                    <CompanyLogoTile
                      size="sm"
                      company={selectedThread.company}
                      website={selectedThread.companyWebsite}
                      email={selectedThread.contactEmail}
                    />
                    <span className="truncate">{selectedThread.company}</span>
                  </div>
                  {selectedThread.companyWebsite && (
                    <a
                      href={
                        selectedThread.companyWebsite.startsWith('http')
                          ? selectedThread.companyWebsite
                          : `https://${selectedThread.companyWebsite}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[#8a8f98] hover:text-[#c6f432]"
                    >
                      {selectedThread.companyWebsite.replace(/^https?:\/\//, '')}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>

              <div className="sm:border-l sm:pl-5 xl:border-l-0 xl:pl-0 xl:pt-4 xl:border-t border-[#23262b] space-y-4">
                <div className="space-y-1.5">
                  <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">
                    Classification
                  </div>
                  <div className="text-xs text-[#e8e9eb]">
                    {selectedThread.category}{' '}
                    <span className="mono text-[#c6f432]">({selectedThread.confidence}%)</span>
                  </div>
                  <p className="text-[11px] text-[#8a8f98] leading-relaxed">
                    {selectedThread.classificationReason}
                  </p>
                </div>

                <div className="pt-3 border-t border-[#23262b] space-y-1">
                  <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">
                    Campaign history
                  </div>
                  <div className="text-xs text-[#8a8f98]">
                    {selectedThread.campaignName || 'Direct outreach'}
                  </div>
                  <div className="mono text-[11px] text-[#5b6068]">
                    Step {selectedThread.stepNumber || 1} · Variant {selectedThread.variantUsed || 'A'}
                  </div>
                </div>
              </div>

              <div className="sm:col-span-2 xl:col-span-1 pt-4 border-t border-[#23262b] grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => void markThreadWon(selectedThread.id)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs font-medium text-[#e8e9eb]"
                >
                  <span className="inline-flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#c6f432]" />
                    Mark won
                  </span>
                  <span className="kbd hidden sm:inline-flex">W</span>
                </button>
                <button
                  type="button"
                  onClick={() => void snoozeThread(selectedThread.id, 24)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs font-medium text-[#e8e9eb]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-[#8a8f98]" />
                    Snooze 24h
                  </span>
                  <span className="kbd hidden sm:inline-flex">S</span>
                </button>
                <button
                  type="button"
                  onClick={() => void markThreadDnc(selectedThread.id)}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-[#17191d] hover:bg-[#f16b6b]/10 border border-[#23262b] text-xs font-medium text-[#8a8f98] hover:text-[#f16b6b]"
                >
                  <span className="inline-flex items-center gap-2">
                    <Ban className="w-3.5 h-3.5" />
                    Do not contact
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
