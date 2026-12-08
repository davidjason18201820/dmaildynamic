import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pencil, AlertTriangle, Check, Copy, Flame, Plus, RefreshCw, RotateCcw, ShieldCheck, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useOutreach } from '../context/OutreachContext';
import {
  connectSmtpAccountApi,
  getGmailOAuthUrlApi,
} from '../services/gmailService';
import { DomainDeliverabilityReport, SenderAccount } from '../types/outreach';
import { ContactAvatar, formatRelativeTime, resolveSenderAvatarUrl } from './ConsoleUi';

export const SendersView: React.FC = () => {
  const {
    currentUser,
    accounts,
    sentMessages,
    inboxThreads,
    domainReports,
    warmupLogs,
    settings,
    updateSettings,
    connectSmtpAccount,
    refreshWorkspaceState,
    updateAccount,
    removeAccount,
    resetAccountHealth,
    checkAccountDns,
    runWarmupCycle,
    pushToast,
  } = useOutreach();

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingSender, setEditingSender] = useState<SenderAccount | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editAvatarUrl, setEditAvatarUrl] = useState('');
  const [editDailyLimit, setEditDailyLimit] = useState('50');
  const [editBatchCap, setEditBatchCap] = useState('20');
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [fixDomain, setFixDomain] = useState<DomainDeliverabilityReport | null>(null);
  const [copiedRecord, setCopiedRecord] = useState<string | null>(null);


  // Add sender form state
  const [providerMode, setProviderMode] = useState<'gmail_app_password' | 'custom_smtp'>('gmail_app_password');
  const [senderEmail, setSenderEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [senderAvatarUrl, setSenderAvatarUrl] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState('465');
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState('993');
  const [dailyLimit, setDailyLimit] = useState('50');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');

  // Custom DNS lookup + warmup state
  const [customDomainInput, setCustomDomainInput] = useState('');
  const [checkingDnsDomain, setCheckingDnsDomain] = useState<string | null>(null);
  const [recheckingDnsModal, setRecheckingDnsModal] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [runningWarmup, setRunningWarmup] = useState(false);
  const [showAllSenders, setShowAllSenders] = useState(false);

  // Rotation rule draft state
  const [rotStrategy, setRotStrategy] = useState<'round_robin_health' | 'lowest_daily_usage'>(
    settings.rotationRules?.rotationStrategy ?? 'round_robin_health',
  );
  const [minDelaySec, setMinDelaySec] = useState(String(settings.minDelaySec));
  const [maxDelaySec, setMaxDelaySec] = useState(String(settings.maxDelaySec));
  const [bouncesLimit, setBouncesLimit] = useState(String(settings.rotationRules?.bouncesPerHourLimit ?? 3));
  const [bypassHealth, setBypassHealth] = useState(Boolean(settings.rotationRules?.bypassHealthCheck));
  const [batchCap, setBatchCap] = useState(String(settings.globalBatchCap));
  const [autoWarmup, setAutoWarmup] = useState(Boolean(settings.deliverability?.autoWarmupEnabled));
  const [warmupTarget, setWarmupTarget] = useState(String(settings.deliverability?.warmupDailyTargetPerAccount ?? 10));

  useEffect(() => {
    setRotStrategy(settings.rotationRules?.rotationStrategy ?? 'round_robin_health');
    setMinDelaySec(String(settings.minDelaySec));
    setMaxDelaySec(String(settings.maxDelaySec));
    setBouncesLimit(String(settings.rotationRules?.bouncesPerHourLimit ?? 3));
    setBypassHealth(Boolean(settings.rotationRules?.bypassHealthCheck));
    setBatchCap(String(settings.globalBatchCap));
    setAutoWarmup(Boolean(settings.deliverability?.autoWarmupEnabled));
    setWarmupTarget(String(settings.deliverability?.warmupDailyTargetPerAccount ?? 10));
  }, [settings]);

  const uniqueDomains = useMemo(() => {
    const set = new Set<string>();
    for (const acc of accounts) {
      const dom = acc.email.split('@')[1]?.toLowerCase();
      if (dom) set.add(dom);
    }
    for (const dom of Object.keys(domainReports)) {
      if (dom) set.add(dom.toLowerCase());
    }
    return Array.from(set);
  }, [accounts, domainReports]);

  const warningDomainReport = useMemo(() => {
    for (const dom of uniqueDomains) {
      const r = domainReports[dom];
      if (r && (!r.spf.present || !r.dkim.present || !r.dmarc.present)) return r;
    }
    return null;
  }, [domainReports, uniqueDomains]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setAddModalOpen(true);
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setRulesModalOpen(true);
      } else if (e.key.toLowerCase() === 'f' && warningDomainReport) {
        e.preventDefault();
        setFixDomain(warningDomainReport);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [warningDomainReport]);

  const healthyCount = accounts.filter((a) => a.health === 'healthy').length;
  const issueSenders = accounts.filter((a) => a.health !== 'healthy');

  const senderReplyRates = useMemo(() => {
    const map = new Map<string, { sent: number; replies: number }>();
    for (const m of sentMessages) {
      if (m.source === 'warmup') continue;
      const cur = map.get(m.senderAccountId) ?? { sent: 0, replies: 0 };
      cur.sent += 1;
      map.set(m.senderAccountId, cur);
    }
    for (const t of inboxThreads) {
      if (t.category === 'Bounce/Auto-Reply') continue;
      const cur = map.get(t.senderAccountId) ?? { sent: 0, replies: 0 };
      cur.replies += 1;
      map.set(t.senderAccountId, cur);
    }
    return map;
  }, [inboxThreads, sentMessages]);

  const handleProviderModeChange = (mode: 'gmail_app_password' | 'custom_smtp') => {
    setProviderMode(mode);
    setConnectError('');
    if (mode === 'gmail_app_password') {
      setSmtpHost('smtp.gmail.com');
      setSmtpPort('465');
      setImapHost('imap.gmail.com');
      setImapPort('993');
    } else if (mode === 'custom_smtp') {
      if (smtpHost === 'smtp.gmail.com') setSmtpHost('');
      if (imapHost === 'imap.gmail.com') setImapHost('');
    }
  };

  const handleConnectSender = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectError('');
    setConnecting(true);
    try {
      const res = await connectSmtpAccountApi({
        email: senderEmail.trim().toLowerCase(),
        displayName: displayName.trim() || senderEmail.split('@')[0],
        password: appPassword.trim(),
        provider: providerMode,
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 465,
        imapHost: imapHost.trim() || undefined,
        imapPort: Number(imapPort) || 993,
      });
      connectSmtpAccount({
        accountId: res.accountId,
        email: res.email,
        displayName: res.displayName,
        avatarUrl: senderAvatarUrl.trim() || undefined,
        provider: res.provider,
        smtpHost: res.smtpHost,
        smtpPort: res.smtpPort,
        imapHost: res.imapHost,
        imapPort: res.imapPort,
        dailyLimit: Math.max(10, Math.min(250, Number(dailyLimit) || 50)),
        batchCap: 20,
      });
      setAddModalOpen(false);
      setSenderEmail('');
      setDisplayName('');
      setSenderAvatarUrl('');
      setAppPassword('');
      const dom = res.email.split('@')[1]?.toLowerCase();
      if (dom && !domainReports[dom]) {
        void checkAccountDns(dom).catch(() => {});
      }
    } catch (err: unknown) {
      setConnectError(err instanceof Error ? err.message : 'Unable to verify SMTP/IMAP credentials.');
    } finally {
      setConnecting(false);
    }
  };

  const handleGoogleOAuthConnect = async () => {
    setConnectError('');
    setConnecting(true);
    try {
      const url = await getGmailOAuthUrlApi({
        displayName: displayName.trim() || senderEmail.split('@')[0],
        dailyLimit: Math.max(10, Math.min(250, Number(dailyLimit) || 50)),
        loginHint: senderEmail.trim() || undefined,
      });
      const w = 600;
      const h = 700;
      const left = window.screenX + (window.innerWidth - w) / 2;
      const top = window.screenY + (window.innerHeight - h) / 2;
      const popup = window.open(
        url,
        'dmail_gmail_oauth',
        `width=${w},height=${h},left=${left},top=${top},scrollbars=yes`,
      );
      if (!popup) {
        window.location.assign(url);
      } else {
        const timer = window.setInterval(() => {
          if (popup.closed) {
            window.clearInterval(timer);
            setConnecting(false);
            setAddModalOpen(false);
            void refreshWorkspaceState();
          }
        }, 1000);
      }
    } catch (err: unknown) {
      setConnectError(err instanceof Error ? err.message : 'Unable to initialize Google OAuth.');
      setConnecting(false);
    }
  };

  const handleCheckDomain = async (domain: string) => {
    const clean = domain.trim().toLowerCase();
    if (!clean) return;
    setCheckingDnsDomain(clean);
    try {
      const report = await checkAccountDns(clean);
      setCustomDomainInput('');
      pushToast({
        tone: report.status === 'healthy' ? 'success' : 'warning',
        title: `${report.domain} · ${report.overallScore}%`,
        message: `SPF ${report.spf.present ? 'OK' : 'Missing'} · DKIM ${report.dkim.present ? 'OK' : 'Missing'} · DMARC ${report.dmarc.present ? 'OK' : 'Missing'}`,
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'DNS lookup failed',
        message: err instanceof Error ? err.message : 'Check failed',
      });
    } finally {
      setCheckingDnsDomain(null);
    }
  };

  const handleRunWarmup = async () => {
    setRunningWarmup(true);
    try {
      await runWarmupCycle();
    } catch (err: unknown) {
      pushToast({
        tone: 'warning',
        title: 'Warmup cycle skipped',
        message: err instanceof Error ? err.message : 'Connect at least 2 healthy senders to run peer warmup.',
      });
    } finally {
      setRunningWarmup(false);
    }
  };

  const handleSaveRules = (e: React.FormEvent) => {
    e.preventDefault();
    const minD = Math.max(10, Number(minDelaySec) || 30);
    const maxD = Math.max(minD + 5, Number(maxDelaySec) || 120);
    updateSettings({
      minDelaySec: minD,
      maxDelaySec: maxD,
      globalBatchCap: Math.max(5, Number(batchCap) || 50),
      rotationRules: {
        rotationStrategy: rotStrategy,
        bouncesPerHourLimit: Math.max(1, Number(bouncesLimit) || 3),
        bypassHealthCheck: bypassHealth,
      },
      deliverability: {
        includeUnsubscribeLink: settings.deliverability?.includeUnsubscribeLink ?? true,
        unsubscribeLabel:
          settings.deliverability?.unsubscribeLabel ?? "Reply stop anytime if you'd rather not hear from me.",
        autoWarmupEnabled: autoWarmup,
        warmupDailyTargetPerAccount: Math.max(1, Math.min(40, Number(warmupTarget) || 10)),
      },
    });
    setRulesModalOpen(false);
    pushToast({ tone: 'success', title: 'Rotation rules saved', message: 'Applied to live server dispatch loop.' });
  };

  const handleToggleBypassHealth = () => {
    const next = !Boolean(settings.rotationRules?.bypassHealthCheck);
    setBypassHealth(next);
    updateSettings({
      rotationRules: {
        rotationStrategy: settings.rotationRules?.rotationStrategy ?? 'round_robin_health',
        bouncesPerHourLimit: settings.rotationRules?.bouncesPerHourLimit ?? 3,
        bypassHealthCheck: next,
      },
    });
    pushToast({
      tone: next ? 'warning' : 'success',
      title: next ? 'Weak-health bypass enabled' : 'Health protection restored',
      message: next
        ? 'Mailboxes will keep sending even if marked weak, rate-limited, or cooling down (unless manually paused).'
        : 'Only healthy mailboxes will be used for outbound campaigns.',
    });
  };

  const handleCopy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRecord(label);
      window.setTimeout(() => setCopiedRecord(null), 1800);
    } catch {
      pushToast({
        tone: 'warning',
        title: 'Clipboard blocked',
        message: 'Copy the DNS record manually from the box below.',
      });
    }
  };

  const displayedAccounts = showAllSenders ? accounts : accounts.slice(0, 6);

  const renderStatus = (acc: SenderAccount) => {
    if (acc.health === 'healthy') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-[#e8e9eb]">
          <span className="pulse" />
          Healthy
        </span>
      );
    }
    if (acc.health === 'cooldown' || acc.health === 'rate_limited') {
      return (
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs text-[#f2b33d]" title={acc.lastError}>
            <span className="w-1.5 h-1.5 rounded-full bg-[#f2b33d]" />
            {acc.cooldownUntil ? `Until ${new Date(acc.cooldownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Cooling down'}
          </span>
          <button
            type="button"
            onClick={() => resetAccountHealth(acc.id)}
            className="text-[11px] text-[#8a8f98] hover:text-[#e8e9eb] underline"
          >
            Reset
          </button>
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs text-[#f16b6b]" title={acc.lastError}>
          <span className="w-1.5 h-1.5 rounded-full bg-[#f16b6b]" />
          {acc.health === 'needs_reauth' ? 'Re-auth' : 'Paused'}
        </span>
        <button
          type="button"
          onClick={() => resetAccountHealth(acc.id)}
          className="text-[11px] text-[#8a8f98] hover:text-[#e8e9eb] underline"
        >
          Resume
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[24px] sm:text-[28px] leading-tight font-semibold tracking-[-0.025em] text-[#e8e9eb] text-balance">
            {accounts.length === 0
              ? 'Connect your first sender'
              : `${healthyCount} of ${accounts.length} sender${accounts.length === 1 ? '' : 's'} healthy`}
          </h1>
          <p className="mt-1.5 text-[13px] text-[#8a8f98]">
            {issueSenders.length > 0 ? (
              <>
                <span className="mono text-[12px] text-[#f2b33d]">{issueSenders[0].email}</span>{' '}
                {issueSenders[0].cooldownUntil
                  ? `is cooling down until ${new Date(issueSenders[0].cooldownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
                  : issueSenders[0].lastError || 'needs attention before sending.'}
              </>
            ) : accounts.length > 0 ? (
              'All verified inboxes are ready for round-robin dispatch and HTTPS / IMAP reply sync.'
            ) : (
              'Connect a Gmail mailbox via Google OAuth (HTTPS) or add a Gmail App Password / custom SMTP mailbox.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {accounts.length > 0 && (
            <button
              type="button"
              onClick={() => {
                accounts.forEach((a) => resetAccountHealth(a.id));
                pushToast({
                  tone: 'success',
                  title: 'Senders refreshed & healed',
                  message: 'All cooldowns cleared and mailboxes restored to healthy status.',
                });
              }}
              title="Reset health status, clear cooldowns, and unlock all accounts to send"
              className="h-9 sm:h-8 px-3 rounded-md bg-[#17191d] border border-[#23262b] hl text-xs font-medium text-[#8a8f98] hover:text-[#c6f432] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#c6f432]" />
              Heal &amp; Reset Health
            </button>
          )}
          {accounts.length >= 2 && (
            <button
              type="button"
              onClick={() => void handleRunWarmup()}
              disabled={runningWarmup}
              className="h-9 sm:h-8 px-3 rounded-md bg-[#17191d] border border-[#23262b] hl text-xs font-medium text-[#8a8f98] hover:text-[#e8e9eb] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Flame className="w-3.5 h-3.5 text-[#f2b33d]" />
              {runningWarmup ? 'Warming…' : 'Run warmup'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="h-9 sm:h-8 px-3.5 rounded-md bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap hover:brightness-105"
          >
            <Plus className="w-3.5 h-3.5" />
            Add sender
            <span className="hidden sm:inline mono text-[10px] opacity-70">A</span>
          </button>
        </div>

      </div>

      {/* Domain Authentication Strip */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] uppercase tracking-[0.12em] text-[#5b6068] font-medium">
            Domain authentication · SPF / DKIM / DMARC
          </span>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleCheckDomain(customDomainInput);
            }}
            className="w-full sm:w-auto flex items-center gap-2"
          >
            <input
              type="text"
              value={customDomainInput}
              onChange={(e) => setCustomDomainInput(e.target.value)}
              placeholder="Check domain (e.g. acme.io)"
              className="flex-1 sm:w-48 min-w-0 h-8 sm:h-7 px-2.5 rounded-md bg-[#121316] border border-[#23262b] text-xs text-[#e8e9eb] placeholder-[#5b6068] focus:outline-none focus:border-[#c6f432]/60"
            />
            <button
              type="submit"
              disabled={!customDomainInput.trim() || checkingDnsDomain !== null}
              className="h-8 sm:h-7 px-2.5 rounded-md bg-[#17191d] border border-[#23262b] text-[11px] font-medium text-[#e8e9eb] hover:border-[#2c2f35] whitespace-nowrap shrink-0 disabled:opacity-40"
            >
              {checkingDnsDomain ? 'Checking…' : 'Verify DNS'}
            </button>
          </form>
        </div>

        {uniqueDomains.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {uniqueDomains.map((dom) => {
              const report = domainReports[dom];
              const missingDmarc = report && !report.dmarc.present;
              const missingSpfOrDkim = report && (!report.spf.present || !report.dkim.present);
              const hasWarning = Boolean(missingDmarc || missingSpfOrDkim);

              return (
                <div
                  key={dom}
                  className={`rounded-[10px] bg-[#121316] border hl px-4 min-h-14 py-2.5 flex flex-wrap items-center gap-3 ${
                    hasWarning ? 'border-[#f2b33d]/55' : 'border-[#23262b]'
                  }`}
                >
                  <span className="mono text-xs text-[#e8e9eb] break-all">{dom}</span>

                  {report ? (
                    <>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <span
                          className={`px-1.5 py-0.5 rounded-[4px] ${
                            report.spf.present
                              ? 'bg-[#c6f432]/12 text-[#c6f432]'
                              : 'border border-[#f2b33d] text-[#f2b33d]'
                          }`}
                        >
                          {report.spf.present ? 'SPF' : 'SPF missing'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-[4px] ${
                            report.dkim.present
                              ? 'bg-[#c6f432]/12 text-[#c6f432]'
                              : 'border border-[#f2b33d] text-[#f2b33d]'
                          }`}
                        >
                          {report.dkim.present ? 'DKIM' : 'DKIM missing'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-[4px] ${
                            report.dmarc.present
                              ? 'bg-[#c6f432]/12 text-[#c6f432]'
                              : 'border border-[#f2b33d] text-[#f2b33d]'
                          }`}
                        >
                          {report.dmarc.present ? 'DMARC' : 'DMARC missing'}
                        </span>
                      </div>

                      <div className="ml-auto flex items-center gap-3">
                        {hasWarning ? (
                          <button
                            type="button"
                            onClick={() => setFixDomain(report)}
                            className="text-xs font-medium text-[#f2b33d] hover:underline inline-flex items-center gap-1.5"
                          >
                            Fix <span className="kbd">F</span>
                          </button>
                        ) : (
                          <div>
                            <span className="mono text-[15px] text-[#e8e9eb]">{report.overallScore}%</span>
                            <span className="ml-1.5 text-[11px] text-[#5b6068]">auth</span>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCheckDomain(dom)}
                          disabled={checkingDnsDomain === dom}
                          title="Re-check DNS records"
                          className="p-1 text-[#5b6068] hover:text-[#e8e9eb]"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${checkingDnsDomain === dom ? 'animate-spin' : ''}`} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCheckDomain(dom)}
                      disabled={checkingDnsDomain === dom}
                      className="ml-auto h-7 px-2.5 rounded-md bg-[#17191d] border border-[#23262b] text-[11px] text-[#e8e9eb] hover:border-[#c6f432]/50 inline-flex items-center gap-1.5"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-[#c6f432]" />
                      {checkingDnsDomain === dom ? 'Inspecting DNS…' : 'Check SPF / DKIM / DMARC'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[10px] bg-[#121316] border border-[#23262b] px-4 py-3 text-xs text-[#5b6068]">
            Domain SPF, DKIM, and DMARC status appears automatically once you add a sender or test a domain above.
          </div>
        )}
      </div>

      {/* Main Split: Senders Table + Rotation Rules */}
      <div className="flex flex-col xl:flex-row gap-5 items-start">
        <div className="flex-1 w-full min-w-0 rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden">
          <div className="overflow-x-auto scroll-dark">
            <div className="md:min-w-[660px]">
              <div className="hidden md:grid grid-cols-[1.6fr_.7fr_1.3fr_1.1fr_1.1fr_.7fr] gap-4 px-4 h-10 items-center text-[11px] uppercase tracking-[0.12em] text-[#5b6068]">
                <span>Account</span>
                <span>Provider</span>
                <span>Today</span>
                <span>Warmup</span>
                <span>Status</span>
                <span className="text-right">Reply</span>
              </div>

              {displayedAccounts.length === 0 ? (
                <div className="px-6 py-12 text-center border-t border-[#23262b] space-y-3">
                  <p className="text-sm font-medium text-[#e8e9eb]">No mailboxes connected yet</p>
                  <p className="text-xs text-[#8a8f98] max-w-md mx-auto">
                    Connect a Gmail account via Google OAuth (HTTPS Gmail API) or add an App Password / custom SMTP account. All tokens and credentials are encrypted with AES-256-GCM on the server.
                  </p>
                  <button
                    type="button"
                    onClick={() => setAddModalOpen(true)}
                    className="h-9 sm:h-8 px-3.5 rounded-md bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Connect first sender
                  </button>
                </div>
              ) : (
                displayedAccounts.map((acc) => {
                  const pct = Math.min(100, Math.round((acc.sentToday / Math.max(1, acc.dailyLimit)) * 100));
                  const rateStats = senderReplyRates.get(acc.id);
                  const replyPct =
                    rateStats && rateStats.sent > 0
                      ? `${((rateStats.replies / rateStats.sent) * 100).toFixed(1)}%`
                      : '—';
                  const warnBar = acc.health !== 'healthy' || pct >= 90;

                  return (
                    <div
                      key={acc.id}
                      className="grid grid-cols-1 md:grid-cols-[1.6fr_.7fr_1.3fr_1.1fr_1.1fr_.7fr] gap-2.5 md:gap-4 px-4 py-3.5 md:py-0 md:h-14 items-center border-t border-[#23262b] hover:bg-[#17191d] transition-colors group"
                    >
                      <div className="min-w-0 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ContactAvatar
                            size="sm"
                            name={acc.displayName}
                            email={acc.email}
                            avatarUrl={resolveSenderAvatarUrl(acc.email, accounts, currentUser)}
                          />
                          <div className="min-w-0">
                            <div className="mono text-xs text-[#e8e9eb] truncate" title={acc.email}>
                              {acc.email}
                            </div>
                            <div className="text-[11px] text-[#5b6068] truncate">
                              {acc.displayName}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRemoveId(null);
                              setEditingSender(acc);
                              setEditDisplayName(acc.displayName);
                              setEditAvatarUrl(acc.avatarUrl || '');
                              setEditDailyLimit(String(acc.dailyLimit ?? 50));
                              setEditBatchCap(String(acc.batchCap ?? 20));
                            }}
                            title="Edit sender name, daily limit & photo"
                            className="md:opacity-0 md:group-hover:opacity-100 p-1 rounded text-[#5b6068] hover:text-[#e8e9eb] transition-opacity"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {confirmRemoveId === acc.id ? (
                            <div className="flex items-center gap-1 ml-1">
                              <button
                                type="button"
                                onClick={() => {
                                  removeAccount(acc.id);
                                  setConfirmRemoveId(null);
                                }}
                                className="px-2 py-0.5 rounded bg-[#f16b6b]/20 text-[#f16b6b] text-[10px] font-medium whitespace-nowrap"
                              >
                                Remove
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                className="px-1.5 py-0.5 rounded text-[#8a8f98] hover:text-[#e8e9eb] text-[10px]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(acc.id)}
                              title="Remove sender"
                              className="md:opacity-0 md:group-hover:opacity-100 p-1 rounded text-[#5b6068] hover:text-[#f16b6b] transition-opacity"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:block text-xs text-[#8a8f98]">
                        <span className="md:hidden text-[#5b6068]">Provider</span>
                        <span>
                          {acc.provider === 'gmail_oauth'
                            ? 'Gmail API'
                            : acc.provider === 'custom_smtp'
                              ? 'SMTP'
                              : 'Gmail SMTP'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="md:hidden text-xs text-[#5b6068] w-14 shrink-0">Today</span>
                        <div className="flex-1 h-1 rounded-full bg-[#17191d] overflow-hidden">
                          <div
                            className={`h-1 rounded-full ${warnBar ? 'bg-[#f2b33d]' : 'bg-[#8a8f98]'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRemoveId(null);
                            setEditingSender(acc);
                            setEditDisplayName(acc.displayName);
                            setEditAvatarUrl(acc.avatarUrl || '');
                            setEditDailyLimit(String(acc.dailyLimit ?? 50));
                            setEditBatchCap(String(acc.batchCap ?? 20));
                          }}
                          title="Click to edit daily send limit and batch cap"
                          className="mono text-[11px] text-[#8a8f98] hover:text-[#c6f432] shrink-0 underline decoration-dotted underline-offset-2 transition-colors"
                        >
                          {acc.sentToday}/{acc.dailyLimit}
                        </button>
                      </div>

                      <div className="flex items-center justify-between md:block text-xs text-[#8a8f98]">
                        <span className="md:hidden text-[#5b6068]">Warmup</span>
                        <span>
                          {acc.warmupStage.includes('Fully') ? 'Warm' : 'Ramping'}{' '}
                          <span className="mono text-[11px] text-[#5b6068]">{acc.warmupScore}%</span>
                        </span>
                      </div>

                      <div className="flex items-center justify-between md:block">
                        <span className="md:hidden text-xs text-[#5b6068]">Status</span>
                        {renderStatus(acc)}
                      </div>

                      <div className="flex items-center justify-between md:block md:text-right mono text-xs text-[#e8e9eb]">
                        <span className="md:hidden font-sans text-xs text-[#5b6068]">Reply</span>
                        {replyPct === '—' ? <span className="text-[#5b6068]">—</span> : replyPct}
                      </div>
                    </div>
                  );
                })
              )}

              {accounts.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllSenders((v) => !v)}
                  className="w-full px-4 h-11 flex items-center justify-between border-t border-[#23262b] text-xs text-[#8a8f98] hover:text-[#e8e9eb] hover:bg-[#17191d]"
                >
                  <span>
                    {showAllSenders
                      ? 'Show top 6 senders'
                      : `${accounts.length - 6} more sender${accounts.length - 6 === 1 ? '' : 's'}`}
                  </span>
                  <span className="kbd">{showAllSenders ? '↑' : '↓'}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Panel: Rotation & Auto-Pause Rules */}
        <div className="w-full xl:w-[296px] shrink-0 space-y-4">
          <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden">
            <header className="h-11 px-4 flex items-center justify-between border-b border-[#23262b]">
              <h2 className="text-[11px] uppercase tracking-[0.12em] text-[#8a8f98] font-medium">
                Rotation
              </h2>
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#5b6068]" />
            </header>
            <div className="p-4 text-[13px] space-y-3">
              <div className="flex justify-between gap-2">
                <span className="text-[#8a8f98]">Order</span>
                <span className="text-[#e8e9eb]">
                  {settings.rotationRules?.rotationStrategy === 'lowest_daily_usage'
                    ? 'Lowest usage first'
                    : 'Round-robin by health'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#8a8f98]">Delay</span>
                <span className="mono text-xs text-[#e8e9eb]">
                  {settings.minDelaySec}–{settings.maxDelaySec}s
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#8a8f98]">Auto-pause</span>
                <span className="text-[#e8e9eb]">
                  <span className="mono text-xs">{settings.rotationRules?.bouncesPerHourLimit ?? 3}</span> bounces / hr
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#8a8f98]">Peer warmup</span>
                <span className={settings.deliverability?.autoWarmupEnabled ? 'text-[#c6f432]' : 'text-[#8a8f98]'}>
                  {settings.deliverability?.autoWarmupEnabled
                    ? `Active (${settings.deliverability.warmupDailyTargetPerAccount}/day)`
                    : 'Manual'}
                </span>
              </div>
              <div className="pt-2 border-t border-[#23262b] space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#e8e9eb] font-medium">Bypass weak health</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.rotationRules?.bypassHealthCheck)}
                    onClick={handleToggleBypassHealth}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                      settings.rotationRules?.bypassHealthCheck
                        ? 'bg-[#c6f432] border-[#c6f432]'
                        : 'bg-[#0b0c0e] border-[#2c2f35]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        settings.rotationRules?.bypassHealthCheck
                          ? 'translate-x-4 bg-[#0b0c0e]'
                          : 'translate-x-0.5 bg-[#8a8f98]'
                      }`}
                    />
                  </button>
                </div>
                <p className="text-[11px] leading-snug text-[#8a8f98]">
                  {settings.rotationRules?.bypassHealthCheck
                    ? 'Active: weak or cooling mailboxes keep sending unless paused.'
                    : 'Off: weak or cooling mailboxes pause until healthy.'}
                </p>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setRulesModalOpen(true)}
                  className="h-8 px-3 rounded-md bg-[#17191d] border border-[#23262b] hl text-xs text-[#8a8f98] hover:text-[#e8e9eb] inline-flex items-center gap-2"
                >
                  Edit rules <span className="kbd">R</span>
                </button>
              </div>
            </div>
          </section>

          {warmupLogs.length > 0 && (
            <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden">
              <header className="h-10 px-4 flex items-center justify-between border-b border-[#23262b]">
                <h2 className="text-[11px] uppercase tracking-[0.12em] text-[#8a8f98] font-medium">
                  Recent warmup
                </h2>
                <span className="mono text-[11px] text-[#5b6068]">{warmupLogs.length}</span>
              </header>
              <div className="divide-y divide-[#23262b] max-h-56 overflow-y-auto scroll-dark">
                {warmupLogs.slice(0, 5).map((log) => (
                  <div key={log.id} className="px-4 py-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="mono text-[11px] text-[#e8e9eb] truncate">{log.fromEmail}</span>
                      <span className={`text-[10px] ${log.status === 'sent' ? 'text-[#c6f432]' : 'text-[#f2b33d]'}`}>
                        {formatRelativeTime(log.timestamp)}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#5b6068] truncate">→ {log.toEmail} · {log.subject}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Add Sender Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto scroll-dark rounded-xl bg-[#121316] border border-[#23262b] hl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-[#e8e9eb]">Connect sender mailbox</h2>
                <p className="text-xs text-[#8a8f98] mt-0.5">
                  Verified live via SMTP &amp; IMAP and encrypted in the server vault.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1 text-[#5b6068] hover:text-[#e8e9eb] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

                        <div className="space-y-3">
              <button
                type="button"
                onClick={() => void handleGoogleOAuthConnect()}
                disabled={connecting}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 min-h-[42px] rounded-lg bg-[#17191d] hover:bg-[#1e2126] border border-[#2c2f35] text-[#e8e9eb] text-xs font-medium transition-colors disabled:opacity-50"
              >
                {connecting ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#c6f432]" />
                ) : (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                    <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.08.72-2.46 1.15-4.23 1.15-3.25 0-6.01-2.19-7-5.14H1.01v3.14C3.05 21.2 7.21 24 12 24Z" />
                    <path fill="#FBBC05" d="M5 14c-.25-.72-.39-1.49-.39-2.29s.14-1.57.39-2.29V6.28H1.01A11.97 11.97 0 0 0 0 11.71c0 1.93.46 3.76 1.01 5.43L5 14Z" />
                    <path fill="#EA4335" d="M12 4.75c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.8 1.01 6.28L5 9.42c.99-2.95 3.75-4.67 7-4.67Z" />
                  </svg>
                )}
                <span>Continue with Google (OAuth)</span>
              </button>
              <div className="flex items-center gap-3 text-[10px] text-[#5b6068] uppercase tracking-[0.1em]">
                <span className="flex-1 h-px bg-[#23262b]" />
                <span>or manual setup</span>
                <span className="flex-1 h-px bg-[#23262b]" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0b0c0e] border border-[#23262b]">
              <button
                type="button"
                onClick={() => handleProviderModeChange('gmail_app_password')}
                className={`h-8 rounded-md text-[10.5px] sm:text-[11px] font-medium whitespace-nowrap truncate px-1 sm:px-2 ${
                  providerMode === 'gmail_app_password'
                    ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                    : 'text-[#8a8f98] hover:text-[#e8e9eb]'
                }`}
              >
                App Password
              </button>
              <button
                type="button"
                onClick={() => handleProviderModeChange('custom_smtp')}
                className={`h-8 rounded-md text-[10.5px] sm:text-[11px] font-medium whitespace-nowrap truncate px-1 sm:px-2 ${
                  providerMode === 'custom_smtp'
                    ? 'bg-[#17191d] text-[#e8e9eb] border border-[#2c2f35]'
                    : 'text-[#8a8f98] hover:text-[#e8e9eb]'
                }`}
              >
                Custom SMTP
              </button>
            </div>

            <form onSubmit={(e) => void handleConnectSender(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#8a8f98] mb-1">Mailbox email</label>
                  <input
                    type="email"
                    required
                    value={senderEmail}
                    onChange={(e) => setSenderEmail(e.target.value)}
                    placeholder="alex@company.com"
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                  />
                </div>
                <div>
                  <label className="block text-[#8a8f98] mb-1">From name</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[#8a8f98] mb-1">
                  {providerMode === 'gmail_app_password' ? '16-char Google App Password' : 'SMTP / IMAP password'}
                </label>
                <input
                  type="password"
                  required
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder="•••• •••• •••• ••••"
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono focus:outline-none focus:border-[#c6f432]"
                />
              </div>

              {providerMode === 'custom_smtp' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[#8a8f98] mb-1">SMTP Host : Port</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        required
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder="smtp.domain.com"
                        className="flex-1 min-w-0 h-9 px-2.5 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                      />
                      <input
                        type="number"
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(e.target.value)}
                        className="w-16 shrink-0 h-9 px-2 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[#8a8f98] mb-1">IMAP Host : Port</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={imapHost}
                        onChange={(e) => setImapHost(e.target.value)}
                        placeholder="imap.domain.com"
                        className="flex-1 min-w-0 h-9 px-2.5 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                      />
                      <input
                        type="number"
                        value={imapPort}
                        onChange={(e) => setImapPort(e.target.value)}
                        className="w-16 shrink-0 h-9 px-2 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#8a8f98] mb-1">Daily send cap</label>
                  <input
                    type="number"
                    min={10}
                    max={250}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
                <div>
                  <label className="block text-[#8a8f98] mb-1">Sender photo URL (optional)</label>
                  <input
                    type="url"
                    value={senderAvatarUrl}
                    onChange={(e) => setSenderAvatarUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                  />
                </div>
              </div>

              {connectError && (
                <div className="rounded-md bg-[#f16b6b]/10 border border-[#f16b6b]/30 px-3 py-2 text-[#f16b6b]">
                  {connectError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="h-9 px-3.5 rounded-md border border-[#23262b] text-[#8a8f98] hover:text-[#e8e9eb]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connecting}
                  className="h-9 px-4 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold hover:brightness-105 disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {connecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{connecting ? 'Verifying SMTP & IMAP…' : 'Verify & connect'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Rotation Rules Modal */}
      {rulesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md max-h-[90vh] overflow-y-auto scroll-dark rounded-xl bg-[#121316] border border-[#23262b] hl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[#e8e9eb]">Sender rotation &amp; warmup rules</h2>
              <button
                type="button"
                onClick={() => setRulesModalOpen(false)}
                className="p-1 text-[#5b6068] hover:text-[#e8e9eb] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveRules} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-[#8a8f98] mb-1">Selection order</label>
                <select
                  value={rotStrategy}
                  onChange={(e) => setRotStrategy(e.target.value as 'round_robin_health' | 'lowest_daily_usage')}
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                >
                  <option value="round_robin_health">Round-robin by health</option>
                  <option value="lowest_daily_usage">Lowest daily volume first</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#8a8f98] mb-1">Min delay (sec)</label>
                  <input
                    type="number"
                    min={10}
                    value={minDelaySec}
                    onChange={(e) => setMinDelaySec(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
                <div>
                  <label className="block text-[#8a8f98] mb-1">Max delay (sec)</label>
                  <input
                    type="number"
                    min={15}
                    value={maxDelaySec}
                    onChange={(e) => setMaxDelaySec(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#8a8f98] mb-1">Auto-pause bounces / hr</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={bouncesLimit}
                    onChange={(e) => setBouncesLimit(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
                <div>
                  <label className="block text-[#8a8f98] mb-1">Batch cap per cycle</label>
                  <input
                    type="number"
                    min={5}
                    max={200}
                    value={batchCap}
                    onChange={(e) => setBatchCap(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
              </div>

              <div className="rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 space-y-2.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#e8e9eb]">Autonomous background peer warmup</span>
                  <input
                    type="checkbox"
                    checked={autoWarmup}
                    onChange={(e) => setAutoWarmup(e.target.checked)}
                    className="accent-[#c6f432] shrink-0"
                  />
                </label>
                {autoWarmup && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[#8a8f98]">Warmup sends / sender / day</span>
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={warmupTarget}
                      onChange={(e) => setWarmupTarget(e.target.value)}
                      className="w-20 h-8 px-2.5 rounded bg-[#121316] border border-[#23262b] text-[#e8e9eb] mono"
                    />
                  </div>
                )}
              </div>

              <div className="rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 space-y-1">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#e8e9eb]">Bypass weak email health guard</span>
                  <input
                    type="checkbox"
                    checked={bypassHealth}
                    onChange={(e) => setBypassHealth(e.target.checked)}
                    className="accent-[#c6f432] shrink-0"
                  />
                </label>
                <p className="text-[11px] text-[#8a8f98] leading-snug">
                  Allow campaigns to keep sending from weak, cooling down, or rate-limited mailboxes unless manually paused.
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRulesModalOpen(false)}
                  className="h-9 px-3.5 rounded-md border border-[#23262b] text-[#8a8f98]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-9 px-4 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold"
                >
                  Save rules
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DNS Remediation Modal */}
      {fixDomain && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto scroll-dark rounded-xl bg-[#121316] border border-[#23262b] hl p-5 sm:p-6 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#f2b33d] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[#e8e9eb] break-words">
                    DNS fix for {fixDomain.domain}
                  </h2>
                  <p className="text-[#8a8f98]">Add these TXT records at your DNS provider, then re-verify.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFixDomain(null)}
                className="p-1 text-[#5b6068] hover:text-[#e8e9eb] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!fixDomain.spf.present && (
              <div className="rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[#f2b33d]">SPF Record (Host: @ · Type: TXT)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('spf', 'v=spf1 include:_spf.google.com ~all')}
                    className="inline-flex items-center gap-1 text-[#8a8f98] hover:text-[#e8e9eb]"
                  >
                    {copiedRecord === 'spf' ? <Check className="w-3.5 h-3.5 text-[#c6f432]" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
                <code className="block mono text-[11px] text-[#e8e9eb] break-all">
                  v=spf1 include:_spf.google.com ~all
                </code>
                <p className="text-[#5b6068]">{fixDomain.spf.recommendation}</p>
              </div>
            )}

            {!fixDomain.dkim.present && (
              <div className="rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 space-y-1">
                <span className="font-medium text-[#f2b33d]">DKIM Signing</span>
                <p className="text-[#8a8f98] leading-relaxed">{fixDomain.dkim.recommendation}</p>
              </div>
            )}

            {!fixDomain.dmarc.present && (
              <div className="rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#f2b33d]">DMARC Record (Host: _dmarc · Type: TXT)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('dmarc', `v=DMARC1; p=quarantine; rua=mailto:dmarc@${fixDomain.domain}`)}
                    className="inline-flex items-center gap-1 text-[#8a8f98] hover:text-[#e8e9eb]"
                  >
                    {copiedRecord === 'dmarc' ? <Check className="w-3.5 h-3.5 text-[#c6f432]" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
                <code className="block mono text-[11px] text-[#e8e9eb] break-all">
                  v=DMARC1; p=quarantine; rua=mailto:dmarc@{fixDomain.domain}
                </code>
                <p className="text-[#5b6068]">{fixDomain.dmarc.recommendation}</p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setFixDomain(null)}
                className="h-8 px-3 rounded-md border border-[#23262b] text-[#8a8f98]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={recheckingDnsModal}
                onClick={async () => {
                  setRecheckingDnsModal(true);
                  try {
                    const updated = await checkAccountDns(fixDomain.domain);
                    setFixDomain(updated);
                    pushToast({
                      tone: updated.status === 'healthy' ? 'success' : 'info',
                      title: `${updated.domain} · ${updated.overallScore}%`,
                      message: 'DNS records refreshed.',
                    });
                  } catch (err: unknown) {
                    pushToast({
                      tone: 'error',
                      title: 'DNS lookup failed',
                      message: err instanceof Error ? err.message : 'Unable to check DNS right now.',
                    });
                  } finally {
                    setRecheckingDnsModal(false);
                  }
                }}
                className="h-8 px-3.5 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${recheckingDnsModal ? 'animate-spin' : ''}`} />
                {recheckingDnsModal ? 'Checking…' : 'Re-check DNS'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Sender Identity & Photo Modal */}
      {editingSender && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl bg-[#121316] border border-[#23262b] hl p-5 sm:p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ContactAvatar
                  size="md"
                  name={editDisplayName || editingSender.displayName}
                  email={editingSender.email}
                  avatarUrl={editAvatarUrl.trim() || resolveSenderAvatarUrl(editingSender.email, accounts, currentUser)}
                />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-[#e8e9eb] truncate">{editingSender.email}</h2>
                  <p className="text-[#8a8f98]">Update sender display name &amp; avatar photo</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingSender(null)}
                className="p-1 text-[#5b6068] hover:text-[#e8e9eb]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsedDaily = Math.max(1, parseInt(editDailyLimit, 10) || 50);
                const parsedBatch = Math.max(1, parseInt(editBatchCap, 10) || 20);
                updateAccount(editingSender.id, {
                  displayName: editDisplayName.trim() || editingSender.displayName,
                  avatarUrl: editAvatarUrl.trim() || undefined,
                  dailyLimit: parsedDaily,
                  batchCap: parsedBatch,
                });
                setEditingSender(null);
                pushToast({
                  tone: 'success',
                  title: 'Sender updated',
                  message: `Saved sender settings. Daily send limit: ${parsedDaily}, batch cap: ${parsedBatch}.`,
                });
              }}
              className="space-y-3"
            >
              <div>
                <label className="block text-[#8a8f98] mb-1">From name</label>
                <input
                  type="text"
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#8a8f98] mb-1">Daily send limit</label>
                  <input
                    type="number"
                    min="1"
                    max="2000"
                    value={editDailyLimit}
                    onChange={(e) => setEditDailyLimit(e.target.value)}
                    placeholder="50"
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432] mono"
                  />
                  <p className="mt-1 text-[10px] text-[#5b6068]">Max emails sent per 24 hours</p>
                </div>
                <div>
                  <label className="block text-[#8a8f98] mb-1">Batch cap per cycle</label>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={editBatchCap}
                    onChange={(e) => setEditBatchCap(e.target.value)}
                    placeholder="20"
                    className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432] mono"
                  />
                  <p className="mt-1 text-[10px] text-[#5b6068]">Max emails before rotation</p>
                </div>
              </div>

              <div>
                <label className="block text-[#8a8f98] mb-1">Avatar photo URL (optional)</label>
                <input
                  type="url"
                  value={editAvatarUrl}
                  onChange={(e) => setEditAvatarUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] focus:outline-none focus:border-[#c6f432]"
                />
                {currentUser?.photoUrl && editAvatarUrl !== currentUser.photoUrl && (
                  <button
                    type="button"
                    onClick={() => setEditAvatarUrl(currentUser.photoUrl || '')}
                    className="mt-1.5 text-[11px] text-[#c6f432] hover:underline"
                  >
                    Use my profile photo
                  </button>
                )}
              </div>

              {editingSender.health !== 'healthy' && (
                <div className="p-3 rounded-lg bg-[#f2b33d]/10 border border-[#f2b33d]/20 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[#f2b33d]">
                      Sender status: {editingSender.health.replace('_', ' ')}
                    </div>
                    {editingSender.lastError && (
                      <div className="text-[10px] text-[#8a8f98] truncate">{editingSender.lastError}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      resetAccountHealth(editingSender.id);
                      setEditingSender((prev) => (prev ? { ...prev, health: 'healthy', cooldownUntil: undefined, lastError: undefined } : null));
                      pushToast({
                        tone: 'success',
                        title: 'Sender healed',
                        message: 'Sender unlocked and restored to healthy status.',
                      });
                    }}
                    className="h-7 px-2.5 rounded bg-[#c6f432] text-[#0b0c0e] text-[11px] font-semibold shrink-0"
                  >
                    Heal &amp; Unpause
                  </button>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingSender(null)}
                  className="h-8 px-3 rounded-md border border-[#23262b] text-[#8a8f98]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 px-3.5 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
