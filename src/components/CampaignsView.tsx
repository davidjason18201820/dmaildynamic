import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Clock,
  Loader2,
  Pause,
  Play,
  Plus,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { isWithinSendingWindow, useOutreach } from '../context/OutreachContext';
import { Campaign, QueueJob, SequenceStep } from '../types/outreach';
import { analyzeDraftSpam } from '../services/aiService';

const TIMEZONE_PRESETS: Array<{ label: string; offsetMinutes: number }> = [
  { label: 'UTC (GMT+0)', offsetMinutes: 0 },
  { label: 'US Eastern (EST -5)', offsetMinutes: -300 },
  { label: 'US Eastern (EDT -4)', offsetMinutes: -240 },
  { label: 'US Central (CST -6)', offsetMinutes: -360 },
  { label: 'US Pacific (PST -8)', offsetMinutes: -480 },
  { label: 'US Pacific (PDT -7)', offsetMinutes: -420 },
  { label: 'UK / London (BST +1)', offsetMinutes: 60 },
  { label: 'Central Europe (CET +1)', offsetMinutes: 60 },
  { label: 'West Africa (WAT +1)', offsetMinutes: 60 },
];

type JobFilter = 'all' | 'queued' | 'sent' | 'failed';
type DetailTab = 'queue' | 'sequence';

export function CampaignsView() {
  const {
    campaigns,
    contacts,
    segments,
    accounts,
    queueJobs,
    queueStatus,
    countdownSeconds,
    activeSenderId,
    settings,
    focusedCampaignId,
    setFocusedCampaignId,
    createCampaign,
    updateCampaign,
    launchCampaign,
    pauseCampaign,
    resumeCampaign,
    retryCampaignFailedJobs,
    deleteCampaign,
    rewriteDraftWithDmail,
    pushToast,
  } = useOutreach();

  const [detailTab, setDetailTab] = useState<DetailTab>('queue');
  const [jobFilter, setJobFilter] = useState<JobFilter>('all');
  const [jobSearch, setJobSearch] = useState('');
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const [editingStepKey, setEditingStepKey] = useState<string | null>(null);
  const [rewritingStepKey, setRewritingStepKey] = useState<string | null>(null);
  const [spamResultByCamp, setSpamResultByCamp] = useState<
    Record<string, { score: number; riskLevel: string; triggers: string[] }>
  >({});
  const [checkingSpamId, setCheckingSpamId] = useState<string | null>(null);

  // New Campaign Modal
  const [builderOpen, setBuilderOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSegment, setNewSegment] = useState('');
  const [newSubject1, setNewSubject1] = useState('Quick question on {company}');
  const [newBody1, setNewBody1] = useState(
    'Hi {first_name},\n\nSaw {company} is growing in {custom_1}. Curious how you handle outbound reply routing without sacrificing domain health.\n\nWorth a 2-minute look?',
  );
  const [newBody2, setNewBody2] = useState(
    'Quick follow-up {first_name} — happy to share a brief breakdown for {company} if useful, or close the loop for now.',
  );
  const [newDelay2, setNewDelay2] = useState('4');
  const [newMinDelaySec, setNewMinDelaySec] = useState(String(settings.minDelaySec));
  const [newMaxDelaySec, setNewMaxDelaySec] = useState(String(settings.maxDelaySec));
  const [minDelayDraft, setMinDelayDraft] = useState(String(settings.minDelaySec));
  const [maxDelayDraft, setMaxDelayDraft] = useState(String(settings.maxDelaySec));
  const [stepDelayDrafts, setStepDelayDrafts] = useState<Record<number, string>>({});
  const [newVariantBEnabled, setNewVariantBEnabled] = useState(false);
  const [newSubject1B, setNewSubject1B] = useState('Idea for {company}');
  const [newUseAiVar, setNewUseAiVar] = useState(true);
  const [newSelectedSenders, setNewSelectedSenders] = useState<string[]>(() => {
    const bypass = Boolean(settings.rotationRules?.bypassHealthCheck);
    return accounts.filter((a) => (bypass ? a.health !== 'paused' : a.health === 'healthy')).map((a) => a.id);
  });
  const [newScheduleAt, setNewScheduleAt] = useState('');

  const localOffsetMin = -new Date().getTimezoneOffset();

  const focusedCampaign = useMemo(
    () => (focusedCampaignId ? campaigns.find((c) => c.id === focusedCampaignId) ?? null : null),
    [campaigns, focusedCampaignId],
  );

  useEffect(() => {
    if (focusedCampaign) {
      setDetailTab(focusedCampaign.status === 'draft' ? 'sequence' : 'queue');
      setJobFilter('all');
      setJobSearch('');
      setExpandedJobId(null);
    }
  }, [focusedCampaign?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!focusedCampaign) return;
    const minVal = focusedCampaign.minDelaySec ?? settings.minDelaySec;
    const maxVal = Math.max(minVal, focusedCampaign.maxDelaySec ?? settings.maxDelaySec);
    setMinDelayDraft(String(minVal));
    setMaxDelayDraft(String(maxVal));
    const nextStepDrafts: Record<number, string> = {};
    for (const s of focusedCampaign.steps) {
      nextStepDrafts[s.stepNumber] = String(s.delayDays);
    }
    setStepDelayDrafts(nextStepDrafts);
  }, [
    focusedCampaign?.id,
    focusedCampaign?.minDelaySec,
    focusedCampaign?.maxDelaySec,
    focusedCampaign?.steps,
    settings.minDelaySec,
    settings.maxDelaySec,
  ]);

  // Cmd+J shortcut to rewrite first step when viewing a campaign detail
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'j' || e.key === 'J')) {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'SELECT' || target.isContentEditable)) return;
        if (focusedCampaign && focusedCampaign.steps[0]) {
          e.preventDefault();
          void handleRewriteStep(focusedCampaign, focusedCampaign.steps[0]);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedCampaign]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRewriteStep = async (camp: Campaign, step: SequenceStep) => {
    const key = `${camp.id}:${step.stepNumber}`;
    setRewritingStepKey(key);
    try {
      const nextBody = await rewriteDraftWithDmail({
        replyText: `Subject: ${step.subject}\n\n${step.body}`,
        toneInstruction:
          'Rewrite this cold outreach sequence step to be sharper, more conversational, and under 80 words. Preserve template variables like {first_name}, {company}, {custom_1}. Return body text only.',
      });
      const nextSteps = camp.steps.map((s) =>
        s.stepNumber === step.stepNumber ? { ...s, body: nextBody.trim() } : s,
      );
      updateCampaign(camp.id, { steps: nextSteps });
      pushToast({
        tone: 'success',
        title: `Rewrote Step ${step.stepNumber}`,
        message: 'Applied trained sales playbook phrasing.',
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Rewrite failed',
        message: err instanceof Error ? err.message : 'AI provider unavailable.',
      });
    } finally {
      setRewritingStepKey(null);
    }
  };

  const handleRunSpamCheck = async (camp: Campaign) => {
    const step1 = camp.steps[0];
    if (!step1) return;
    setCheckingSpamId(camp.id);
    try {
      const res = await analyzeDraftSpam({
        subject: step1.subject,
        body: step1.body,
        routing: settings.aiRouting,
      });
      setSpamResultByCamp((prev) => ({
        ...prev,
        [camp.id]: { score: res.score, riskLevel: res.riskLevel, triggers: res.spamTriggers },
      }));
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Spam check failed',
        message: err instanceof Error ? err.message : 'AI unavailable.',
      });
    } finally {
      setCheckingSpamId(null);
    }
  };

  const handleCreateCampaign = async (launchNow: boolean) => {
    const matchingContacts = contacts.filter(
      (c) => c.status === 'active' && (!newSegment || c.segment === newSegment),
    );
    const minD = Math.max(5, Math.min(3600, Math.round(Number(newMinDelaySec) || settings.minDelaySec)));
    const maxD = Math.max(minD, Math.min(3600, Math.round(Number(newMaxDelaySec) || settings.maxDelaySec)));
    const created = createCampaign({
      name: newName.trim() || `Outbound Sequence (${new Date().toLocaleDateString()})`,
      status: 'draft',
      segmentName: newSegment || undefined,
      senderAccountIds: newSelectedSenders.length
        ? newSelectedSenders
        : accounts.map((a) => a.id),
      contactIds: matchingContacts.map((c) => c.id),
      useAiVariation: newUseAiVar,
      minDelaySec: minD,
      maxDelaySec: maxD,
      sendingWindow: {
        enabled: true,
        startHour: 8,
        endHour: 18,
        weekdaysOnly: true,
        timezoneOffsetMinutes: localOffsetMin,
        timezoneLabel: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
      },
      steps: [
        {
          stepNumber: 1,
          delayDays: 0,
          subject: newSubject1,
          body: newBody1,
          enabled: true,
          variantB: newVariantBEnabled
            ? { enabled: true, subject: newSubject1B, body: newBody1 }
            : undefined,
        },
        ...(newBody2.trim()
          ? [
              {
                stepNumber: 2 as const,
                delayDays: Math.max(1, Math.min(60, Math.round(Number(newDelay2) || 4))),
                subject: `Re: ${newSubject1}`,
                body: newBody2,
                enabled: true,
              },
            ]
          : []),
      ],
    });
    setBuilderOpen(false);
    setFocusedCampaignId(created.id);
    setNewName('');
    if (launchNow) {
      try {
        await launchCampaign(created.id, newScheduleAt ? new Date(newScheduleAt).toISOString() : undefined);
      } catch (err: unknown) {
        pushToast({
          tone: 'error',
          title: 'Saved as draft',
          message: err instanceof Error ? err.message : 'Add active contacts or senders before launching.',
        });
      }
    }
  };

  const applyCampaignDelayBounds = (camp: Campaign, minVal: number, maxVal: number) => {
    const cleanMin = Math.max(5, Math.min(3600, Math.round(minVal)));
    const cleanMax = Math.max(cleanMin, Math.min(3600, Math.round(maxVal)));
    updateCampaign(camp.id, { minDelaySec: cleanMin, maxDelaySec: cleanMax });
  };

  const updateCampaignWindow = (camp: Campaign, patch: Partial<NonNullable<Campaign['sendingWindow']>>) => {
    const current = camp.sendingWindow ?? {
      enabled: false,
      startHour: 8,
      endHour: 18,
      weekdaysOnly: true,
      timezoneOffsetMinutes: localOffsetMin,
      timezoneLabel: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
    };
    const nextStart = patch.startHour !== undefined ? Math.min(23, Math.max(0, patch.startHour)) : current.startHour;
    const nextEndRaw = patch.endHour !== undefined ? Math.min(24, Math.max(1, patch.endHour)) : current.endHour;
    const nextEnd = Math.max(nextStart + 1, nextEndRaw);
    updateCampaign(camp.id, {
      sendingWindow: {
        ...current,
        ...patch,
        startHour: nextStart,
        endHour: nextEnd,
        timezoneOffsetMinutes:
          patch.timezoneOffsetMinutes ?? current.timezoneOffsetMinutes ?? localOffsetMin,
      },
    });
  };

  const addFollowUpStep = (camp: Campaign) => {
    const existingNums = new Set(camp.steps.map((s) => s.stepNumber));
    const nextNum = !existingNums.has(2) ? 2 : !existingNums.has(3) ? 3 : null;
    if (!nextNum) return;
    const step1Subj = camp.steps[0]?.subject || 'Quick question';
    const nextStep: SequenceStep = {
      stepNumber: nextNum as 2 | 3,
      delayDays: nextNum === 2 ? 4 : 7,
      subject: `Re: ${step1Subj}`,
      body:
        nextNum === 2
          ? 'Quick follow-up {first_name} — wanted to float this back to the top of your inbox in case timing makes sense for {company}.'
          : 'Last note from me {first_name} — happy to reconnect whenever outbound or pipeline routing is back on the radar.',
      enabled: true,
    };
    updateCampaign(camp.id, { steps: [...camp.steps, nextStep] });
    setEditingStepKey(`${camp.id}:${nextNum}`);
  };

  // =========================================================================
  // CAMPAIGN DETAIL VIEW (Enter running / scheduled / paused / draft campaign)
  // =========================================================================
  if (focusedCampaign) {
    const camp = focusedCampaign;
    const campJobs = queueJobs.filter((j) => j.campaignId === camp.id);
    const queuedJobs = campJobs.filter((j) => j.status === 'queued' || j.status === 'sending');
    const sentJobs = campJobs.filter((j) => j.status === 'sent');
    const failedJobs = campJobs.filter((j) => j.status === 'failed' || j.status === 'halted');
    const activeJobSending = campJobs.find((j) => j.status === 'sending');

    const replyRate = camp.sentCount > 0 ? Math.round((camp.repliedCount / camp.sentCount) * 100) : 0;
    const effMinDelay = camp.minDelaySec ?? settings.minDelaySec;
    const effMaxDelay = Math.max(effMinDelay, camp.maxDelaySec ?? settings.maxDelaySec);
    const windowOpenNow = isWithinSendingWindow(camp.sendingWindow);
    const activeSenderObj = accounts.find((a) => a.id === activeSenderId);
    const spamInfo = spamResultByCamp[camp.id];
    const ab = camp.abStats;
    const rateA = ab && ab.variantASent > 0 ? Math.round((ab.variantAReplied / ab.variantASent) * 100) : 0;
    const rateB = ab && ab.variantBSent > 0 ? Math.round((ab.variantBReplied / ab.variantBSent) * 100) : 0;

    const filteredJobs = campJobs.filter((j) => {
      if (jobFilter === 'queued' && j.status !== 'queued' && j.status !== 'sending') return false;
      if (jobFilter === 'sent' && j.status !== 'sent') return false;
      if (jobFilter === 'failed' && j.status !== 'failed' && j.status !== 'halted') return false;
      if (jobSearch.trim()) {
        const q = jobSearch.trim().toLowerCase();
        const hay = `${j.contactName} ${j.contactEmail} ${j.company} ${j.subjectTemplate}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const tzValue = camp.sendingWindow?.timezoneOffsetMinutes ?? localOffsetMin;
    const hasCustomTz = !TIMEZONE_PRESETS.some((p) => p.offsetMinutes === tzValue);

    return (
      <div className="space-y-6">
        {/* Top Back + Action Header */}
        <header className="flex flex-col gap-4 pb-5 border-b border-[#23262b]">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setFocusedCampaignId(null)}
              className="inline-flex items-center gap-1.5 text-xs text-[#8a8f98] hover:text-[#e8e9eb] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              All campaigns
            </button>
            <span className="mono text-[11px] text-[#5b6068]">
              {camp.segmentName || 'All active leads'} · Created {new Date(camp.createdAt).toLocaleDateString()}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#e8e9eb] truncate">
                  {camp.name}
                </h1>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#17191d] border border-[#2c2f35] mono text-[11px] text-[#e8e9eb] shrink-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      camp.status === 'running'
                        ? 'bg-[#c6f432] pulse'
                        : camp.status === 'paused'
                          ? 'bg-[#f2b33d]'
                          : camp.status === 'scheduled'
                            ? 'bg-[#6ba4ff]'
                            : 'bg-[#5b6068]'
                    }`}
                  />
                  {camp.status}
                </span>
              </div>

              <div className="mono text-xs text-[#8a8f98] flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span>Delay {effMinDelay}–{effMaxDelay}s</span>
                <span className="text-[#363a42]">·</span>
                <span>
                  {camp.sendingWindow?.enabled
                    ? `${String(camp.sendingWindow.startHour).padStart(2, '0')}:00–${String(camp.sendingWindow.endHour).padStart(2, '0')}:00${camp.sendingWindow.weekdaysOnly ? ' Mon–Fri' : ' Daily'}`
                    : 'Sending window: 24/7'}
                </span>
                {camp.sendingWindow?.enabled && (
                  <span className={windowOpenNow ? 'text-[#c6f432]' : 'text-[#f2b33d]'}>
                    ({windowOpenNow ? 'Open now' : 'Outside window'})
                  </span>
                )}
                {camp.status === 'running' && queuedJobs.length > 0 && (
                  <>
                    <span className="text-[#363a42]">·</span>
                    <span className="text-[#c6f432]">
                      {activeJobSending
                        ? `Sending to ${activeJobSending.contactEmail}…`
                        : !windowOpenNow
                          ? 'Waiting for sending window'
                          : queueStatus === 'running'
                            ? `Next send in ${countdownSeconds}s${activeSenderObj ? ` via ${activeSenderObj.email}` : ''}`
                            : `Engine ${queueStatus}`}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {camp.status === 'draft' && (
                <button
                  type="button"
                  onClick={() =>
                    void launchCampaign(camp.id).catch((err: unknown) =>
                      pushToast({
                        tone: 'error',
                        title: 'Cannot launch',
                        message: err instanceof Error ? err.message : 'Check contacts and senders.',
                      }),
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold whitespace-nowrap"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  Launch campaign
                </button>
              )}
              {camp.status === 'running' && (
                <button
                  type="button"
                  onClick={() => void pauseCampaign(camp.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#17191d] border border-[#2c2f35] text-[#f2b33d] hover:bg-[#1d2026] text-xs font-medium whitespace-nowrap"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Pause
                </button>
              )}
              {(camp.status === 'paused' || camp.status === 'scheduled') && (
                <button
                  type="button"
                  onClick={() => void resumeCampaign(camp.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  {camp.status === 'scheduled' ? 'Start now' : 'Resume'}
                </button>
              )}
              {failedJobs.length > 0 && (
                <button
                  type="button"
                  disabled={retryingId === camp.id}
                  onClick={() => {
                    setRetryingId(camp.id);
                    void retryCampaignFailedJobs(camp.id).finally(() => setRetryingId(null));
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#17191d] border border-[#2c2f35] text-[#e8e9eb] hover:border-[#c6f432]/50 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                >
                  <RotateCcw className={`w-3.5 h-3.5 text-[#c6f432] ${retryingId === camp.id ? 'animate-spin' : ''}`} />
                  Retry {failedJobs.length} failed
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  deleteCampaign(camp.id);
                  setFocusedCampaignId(null);
                }}
                className="p-2 rounded-lg bg-[#17191d] border border-[#23262b] text-[#5b6068] hover:text-[#f16b6b]"
                title="Delete campaign"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 4 Live Stat Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            <div className="rounded-lg bg-[#121316] border border-[#23262b] px-3.5 py-2.5">
              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">Sent</div>
              <div className="mono text-lg font-semibold text-[#e8e9eb] mt-0.5">{camp.sentCount}</div>
            </div>
            <div className="rounded-lg bg-[#121316] border border-[#23262b] px-3.5 py-2.5">
              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">In Queue</div>
              <div className="mono text-lg font-semibold text-[#c6f432] mt-0.5">{queuedJobs.length}</div>
            </div>
            <div className="rounded-lg bg-[#121316] border border-[#23262b] px-3.5 py-2.5">
              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">Failed / Halted</div>
              <div className={`mono text-lg font-semibold mt-0.5 ${failedJobs.length > 0 ? 'text-[#f16b6b]' : 'text-[#8a8f98]'}`}>
                {failedJobs.length}
              </div>
            </div>
            <div className="rounded-lg bg-[#121316] border border-[#23262b] px-3.5 py-2.5">
              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">Replied</div>
              <div className="mono text-lg font-semibold text-[#e8e9eb] mt-0.5">
                {camp.repliedCount} <span className="text-xs text-[#8a8f98]">({replyRate}%)</span>
              </div>
            </div>
          </div>
        </header>

        {/* Main 2-Column Layout: Left Workspace Tabs + Right Live Delay & Window Controls */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.55fr)_minmax(290px,1fr)] gap-6 items-start">
          {/* Left Panel: Queue Inspector vs Sequence Editor */}
          <div className="space-y-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23262b] pb-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDetailTab('queue')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    detailTab === 'queue'
                      ? 'bg-[#17191d] border border-[#2c2f35] text-[#e8e9eb]'
                      : 'text-[#8a8f98] hover:text-[#e8e9eb]'
                  }`}
                >
                  Live queue &amp; recipients ({campJobs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('sequence')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    detailTab === 'sequence'
                      ? 'bg-[#17191d] border border-[#2c2f35] text-[#e8e9eb]'
                      : 'text-[#8a8f98] hover:text-[#e8e9eb]'
                  }`}
                >
                  Sequence steps ({camp.steps.length})
                </button>
              </div>
              {ab && (ab.variantASent > 0 || ab.variantBSent > 0) && (
                <span className="mono text-[11px] text-[#8a8f98]">
                  A: {rateA}% ({ab.variantASent}) · B: {rateB}% ({ab.variantBSent})
                </span>
              )}
            </div>

            {detailTab === 'queue' ? (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      ['all', `All (${campJobs.length})`],
                      ['queued', `Queued (${queuedJobs.length})`],
                      ['sent', `Sent (${sentJobs.length})`],
                      ['failed', `Failed (${failedJobs.length})`],
                    ] as Array<[JobFilter, string]>).map(([f, label]) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setJobFilter(f)}
                        className={`px-2.5 py-1 rounded-md text-[11px] mono border transition-colors ${
                          jobFilter === f
                            ? 'bg-[#c6f432]/15 border-[#c6f432]/45 text-[#c6f432]'
                            : 'bg-[#121316] border-[#23262b] text-[#8a8f98] hover:text-[#e8e9eb]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="relative sm:w-56">
                    <Search className="w-3.5 h-3.5 text-[#5b6068] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={jobSearch}
                      onChange={(e) => setJobSearch(e.target.value)}
                      placeholder="Filter recipients…"
                      className="w-full h-8 pl-8 pr-2.5 rounded-md bg-[#121316] border border-[#23262b] text-xs text-[#e8e9eb] placeholder-[#5b6068] focus:outline-none focus:border-[#c6f432]/60"
                    />
                  </div>
                </div>

                <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b] overflow-hidden">
                  {filteredJobs.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#8a8f98] space-y-1.5">
                      <p className="text-[#e8e9eb] font-medium">
                        {campJobs.length === 0
                          ? 'No queued emails yet for this campaign'
                          : 'No recipients match that filter'}
                      </p>
                      <p>
                        {campJobs.length === 0 && camp.status === 'draft'
                          ? 'Click "Launch campaign" above to generate and send the queue.'
                          : 'Try switching filter tabs or clearing your search.'}
                      </p>
                    </div>
                  ) : (
                    filteredJobs.map((job: QueueJob) => {
                      const isExpanded = expandedJobId === job.id;
                      return (
                        <div key={job.id} className="transition-colors">
                          <button
                            type="button"
                            onClick={() => setExpandedJobId(isExpanded ? null : job.id)}
                            className="w-full px-4 py-3 text-left hover:bg-[#17191d] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                                  {job.contactName || job.contactEmail}
                                </span>
                                <span className="mono text-[11px] text-[#8a8f98] truncate">
                                  {job.contactEmail}
                                </span>
                                {job.company && (
                                  <span className="text-[11px] text-[#5b6068] truncate">· {job.company}</span>
                                )}
                              </div>
                              <div className="text-xs text-[#8a8f98] truncate">
                                {job.subjectTemplate || '(no subject)'}
                              </div>
                            </div>

                            <div className="flex items-center gap-2.5 shrink-0">
                              <span className="mono text-[10px] text-[#5b6068]">
                                Step {job.stepNumber}{job.variantUsed ? `·${job.variantUsed}` : ''}
                              </span>
                              <span
                                className={`mono text-[11px] px-2 py-0.5 rounded border ${
                                  job.status === 'sent'
                                    ? 'bg-[#c6f432]/12 border-[#c6f432]/35 text-[#c6f432]'
                                    : job.status === 'sending'
                                      ? 'bg-[#6ba4ff]/15 border-[#6ba4ff]/40 text-[#6ba4ff]'
                                      : job.status === 'queued'
                                        ? 'bg-[#17191d] border-[#2c2f35] text-[#e8e9eb]'
                                        : 'bg-[#f16b6b]/12 border-[#f16b6b]/35 text-[#f16b6b]'
                                }`}
                              >
                                {job.status}
                              </span>
                            </div>
                          </button>

                          {isExpanded && (
                            <div className="px-4 pb-3.5 pt-2 bg-[#0e1013] border-t border-[#23262b] space-y-2 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px] text-[#8a8f98]">
                                <span>
                                  {job.senderEmail ? `Sender: ${job.senderEmail}` : 'Sender assigned on dispatch'}
                                </span>
                                <span>
                                  {job.sentAt
                                    ? `Sent ${new Date(job.sentAt).toLocaleString()}`
                                    : job.scheduledFor
                                      ? `Due ${new Date(job.scheduledFor).toLocaleString()}`
                                      : 'Ready in queue'}
                                </span>
                              </div>
                              {job.error && (
                                <div className="px-2.5 py-1.5 rounded bg-[#f16b6b]/10 border border-[#f16b6b]/30 text-[11px] text-[#f16b6b]">
                                  {job.error}
                                </div>
                              )}
                              <div className="rounded-lg bg-[#121316] border border-[#23262b] p-3 space-y-1.5">
                                <div className="font-medium text-[#e8e9eb] break-words">
                                  Subject: {job.subjectTemplate}
                                </div>
                                <p className="text-[#8a8f98] whitespace-pre-wrap leading-relaxed break-words">
                                  {job.bodyTemplate}
                                </p>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="border-l border-[#23262b] pl-4 sm:pl-5 ml-1.5 space-y-3">
                  {camp.steps.map((step) => {
                    const sKey = `${camp.id}:${step.stepNumber}`;
                    const isEditing = editingStepKey === sKey;
                    const isRewriting = rewritingStepKey === sKey;
                    return (
                      <div
                        key={step.stepNumber}
                        className="relative rounded-lg bg-[#121316] border border-[#23262b] p-4 space-y-2.5"
                      >
                        <span className="w-2 h-2 rounded-full bg-[#c6f432] absolute -left-[21px] sm:-left-[25px] top-5" />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="mono text-[11px] font-semibold text-[#c6f432]">
                              Step {step.stepNumber}
                            </span>
                            {step.stepNumber === 1 ? (
                              <span className="mono text-[11px] text-[#5b6068]">Day 0</span>
                            ) : (
                              <label className="inline-flex items-center gap-1.5 mono text-[11px] text-[#8a8f98]">
                                <span>+</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={60}
                                  value={stepDelayDrafts[step.stepNumber] ?? String(step.delayDays)}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setStepDelayDrafts((prev) => ({ ...prev, [step.stepNumber]: raw }));
                                    const parsed = Number(raw);
                                    if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 1) {
                                      const nextDays = Math.min(60, Math.round(parsed));
                                      const nextSteps = camp.steps.map((s) =>
                                        s.stepNumber === step.stepNumber ? { ...s, delayDays: nextDays } : s,
                                      );
                                      updateCampaign(camp.id, { steps: nextSteps });
                                    }
                                  }}
                                  onBlur={() => {
                                    const parsed = Number(stepDelayDrafts[step.stepNumber]);
                                    const safeDays = Number.isFinite(parsed)
                                      ? Math.min(60, Math.max(1, Math.round(parsed)))
                                      : step.delayDays;
                                    setStepDelayDrafts((prev) => ({ ...prev, [step.stepNumber]: String(safeDays) }));
                                    if (safeDays !== step.delayDays) {
                                      const nextSteps = camp.steps.map((s) =>
                                        s.stepNumber === step.stepNumber ? { ...s, delayDays: safeDays } : s,
                                      );
                                      updateCampaign(camp.id, { steps: nextSteps });
                                    }
                                  }}
                                  className="w-12 px-1.5 py-0.5 rounded bg-[#0b0c0e] border border-[#23262b] text-center text-[#e8e9eb]"
                                />
                                <span>days if silent</span>
                              </label>
                            )}
                            {step.stepNumber > 1 && (
                              <label className="inline-flex items-center gap-1 text-[11px] text-[#8a8f98] cursor-pointer ml-1">
                                <input
                                  type="checkbox"
                                  checked={step.enabled}
                                  onChange={(e) => {
                                    const nextSteps = camp.steps.map((s) =>
                                      s.stepNumber === step.stepNumber ? { ...s, enabled: e.target.checked } : s,
                                    );
                                    updateCampaign(camp.id, { steps: nextSteps });
                                  }}
                                  className="accent-[#c6f432]"
                                />
                                Enabled
                              </label>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={isRewriting}
                              onClick={() => void handleRewriteStep(camp, step)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#17191d] hover:bg-[#1d2026] border border-[#2c2f35] text-[11px] text-[#e8e9eb] whitespace-nowrap"
                            >
                              {isRewriting ? (
                                <Loader2 className="w-3 h-3 animate-spin text-[#c6f432]" />
                              ) : (
                                <Sparkles className="w-3 h-3 text-[#c6f432]" />
                              )}
                              Rewrite with Dmail
                              <span className="kbd hidden sm:inline-flex">⌘J</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingStepKey(isEditing ? null : sKey)}
                              className="text-[11px] text-[#8a8f98] hover:text-[#e8e9eb] px-1.5 py-1"
                            >
                              {isEditing ? 'Done' : 'Edit'}
                            </button>
                          </div>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2 pt-1">
                            <input
                              type="text"
                              value={step.subject}
                              onChange={(e) => {
                                const nextSteps = camp.steps.map((s) =>
                                  s.stepNumber === step.stepNumber ? { ...s, subject: e.target.value } : s,
                                );
                                updateCampaign(camp.id, { steps: nextSteps });
                              }}
                              className="w-full px-3 py-2 rounded bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                            />
                            <textarea
                              rows={4}
                              value={step.body}
                              onChange={(e) => {
                                const nextSteps = camp.steps.map((s) =>
                                  s.stepNumber === step.stepNumber ? { ...s, body: e.target.value } : s,
                                );
                                updateCampaign(camp.id, { steps: nextSteps });
                              }}
                              className="w-full px-3 py-2 rounded bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                            />
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <div className="text-xs font-medium text-[#e8e9eb] break-words">
                              {step.subject}
                            </div>
                            <p className="text-xs text-[#8a8f98] whitespace-pre-wrap leading-relaxed break-words">
                              {step.body}
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {camp.steps.length < 3 && (
                  <button
                    type="button"
                    onClick={() => addFollowUpStep(camp)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#121316] border border-dashed border-[#2c2f35] hover:border-[#c6f432]/50 text-xs text-[#e8e9eb]"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#c6f432]" />
                    Add follow-up step {camp.steps.length + 1}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right Panel: Live Delay Cadence, Sending Window, Senders & Spam Check */}
          <div className="space-y-4 min-w-0">
            {/* Live Send Delay Card — Editable While Running */}
            <div className="rounded-xl bg-[#121316] border border-[#23262b] p-4 space-y-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-[#c6f432]" />
                  <span className="font-semibold text-[#e8e9eb]">Live delay &amp; sending window</span>
                </div>
                {camp.status === 'running' && (
                  <span className="mono text-[10px] text-[#c6f432]">Applies live</span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-[#8a8f98] mb-1">Min delay (sec)</label>
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    value={minDelayDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setMinDelayDraft(raw);
                      const parsed = Number(raw);
                      if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 5) {
                        applyCampaignDelayBounds(camp, parsed, effMaxDelay);
                      }
                    }}
                    onBlur={() => {
                      const parsed = Number(minDelayDraft);
                      const cleanMin = Number.isFinite(parsed) ? Math.max(5, Math.min(3600, Math.round(parsed))) : effMinDelay;
                      applyCampaignDelayBounds(camp, cleanMin, Math.max(cleanMin, effMaxDelay));
                      setMinDelayDraft(String(cleanMin));
                    }}
                    className="w-full h-8 px-2.5 rounded bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#8a8f98] mb-1">Max delay (sec)</label>
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    value={maxDelayDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setMaxDelayDraft(raw);
                      const parsed = Number(raw);
                      if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= effMinDelay) {
                        applyCampaignDelayBounds(camp, effMinDelay, parsed);
                      }
                    }}
                    onBlur={() => {
                      const parsed = Number(maxDelayDraft);
                      const cleanMax = Number.isFinite(parsed)
                        ? Math.max(effMinDelay, Math.min(3600, Math.round(parsed)))
                        : effMaxDelay;
                      applyCampaignDelayBounds(camp, effMinDelay, cleanMax);
                      setMaxDelayDraft(String(cleanMax));
                    }}
                    className="w-full h-8 px-2.5 rounded bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Fast 10–25s', min: 10, max: 25 },
                  { label: 'Normal 30–90s', min: 30, max: 90 },
                  { label: 'Careful 120–300s', min: 120, max: 300 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyCampaignDelayBounds(camp, preset.min, preset.max)}
                    className={`px-2 py-1 rounded text-[10px] mono border transition-colors ${
                      effMinDelay === preset.min && effMaxDelay === preset.max
                        ? 'bg-[#c6f432]/15 border-[#c6f432]/40 text-[#c6f432]'
                        : 'bg-[#17191d] border-[#23262b] text-[#8a8f98] hover:text-[#e8e9eb]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                {(camp.minDelaySec !== undefined || camp.maxDelaySec !== undefined) && (
                  <button
                    type="button"
                    onClick={() => updateCampaign(camp.id, { minDelaySec: undefined, maxDelaySec: undefined })}
                    className="px-2 py-1 rounded text-[10px] mono border bg-[#17191d] border-[#23262b] text-[#5b6068] hover:text-[#e8e9eb]"
                  >
                    Default ({settings.minDelaySec}–{settings.maxDelaySec}s)
                  </button>
                )}
              </div>

              <div className="pt-2.5 border-t border-[#23262b] space-y-2.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-[#e8e9eb]">Restrict sending window</span>
                  <input
                    type="checkbox"
                    checked={Boolean(camp.sendingWindow?.enabled)}
                    onChange={(e) => updateCampaignWindow(camp, { enabled: e.target.checked })}
                    className="accent-[#c6f432]"
                  />
                </label>

                {camp.sendingWindow?.enabled ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-[#8a8f98] mb-1">Start hour</label>
                        <select
                          value={camp.sendingWindow.startHour}
                          onChange={(e) => updateCampaignWindow(camp, { startHour: Number(e.target.value) })}
                          className="w-full h-8 px-2 rounded bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                        >
                          {Array.from({ length: 24 }, (_, h) => (
                            <option key={h} value={h}>
                              {String(h).padStart(2, '0')}:00
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[#8a8f98] mb-1">End hour</label>
                        <select
                          value={camp.sendingWindow.endHour}
                          onChange={(e) => updateCampaignWindow(camp, { endHour: Number(e.target.value) })}
                          className="w-full h-8 px-2 rounded bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                        >
                          {Array.from({ length: 24 }, (_, idx) => idx + 1).map((h) => (
                            <option key={h} value={h}>
                              {String(h).padStart(2, '0')}:00
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-[#8a8f98] mb-1">Timezone</label>
                      <select
                        value={tzValue}
                        onChange={(e) => {
                          const off = Number(e.target.value);
                          const hit = TIMEZONE_PRESETS.find((p) => p.offsetMinutes === off);
                          updateCampaignWindow(camp, {
                            timezoneOffsetMinutes: off,
                            timezoneLabel: hit?.label || `GMT${off >= 0 ? '+' : ''}${Math.round(off / 60)}`,
                          });
                        }}
                        className="w-full h-8 px-2 rounded bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                      >
                        {hasCustomTz && (
                          <option value={tzValue}>
                            Browser Local (GMT{tzValue >= 0 ? '+' : ''}{(tzValue / 60).toFixed(1).replace(/\.0$/, '')})
                          </option>
                        )}
                        {TIMEZONE_PRESETS.map((tz) => (
                          <option key={tz.label} value={tz.offsetMinutes}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex items-center justify-between gap-2 cursor-pointer text-[11px] text-[#8a8f98]">
                      <span>Weekdays only (Mon–Fri)</span>
                      <input
                        type="checkbox"
                        checked={camp.sendingWindow.weekdaysOnly}
                        onChange={(e) => updateCampaignWindow(camp, { weekdaysOnly: e.target.checked })}
                        className="accent-[#c6f432]"
                      />
                    </label>
                  </div>
                ) : (
                  <p className="text-[11px] text-[#5b6068]">
                    Sending 24/7 whenever recipients are queued. Enable to restrict hours, timezone, or weekdays.
                  </p>
                )}
                <label className="flex items-center justify-between gap-2 cursor-pointer pt-2 border-t border-[#23262b]">
                  <span className="text-[#e8e9eb]">AI unique phrasing per recipient</span>
                  <input
                    type="checkbox"
                    checked={camp.useAiVariation}
                    onChange={(e) => updateCampaign(camp.id, { useAiVariation: e.target.checked })}
                    className="accent-[#c6f432]"
                  />
                </label>
              </div>
            </div>

            {/* Rotating Senders & Target */}
            <div className="rounded-xl bg-[#121316] border border-[#23262b] p-4 space-y-3 text-xs">
              <div className="mono text-[10px] uppercase tracking-wider text-[#5b6068]">
                Audience &amp; Rotating Senders
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8a8f98]">Audience</span>
                <span className="mono text-[#e8e9eb] truncate">
                  {camp.segmentName || 'All active'} ({camp.contactIds.length})
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {accounts.map((acc) => {
                  const checked = camp.senderAccountIds.includes(acc.id);
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => {
                        const nextIds = checked
                          ? camp.senderAccountIds.filter((id) => id !== acc.id)
                          : [...camp.senderAccountIds, acc.id];
                        updateCampaign(camp.id, { senderAccountIds: nextIds });
                      }}
                      className={`px-2 py-1 rounded text-[11px] mono border transition-colors max-w-full truncate ${
                        checked
                          ? 'bg-[#c6f432]/15 border-[#c6f432]/40 text-[#c6f432]'
                          : 'bg-[#17191d] border-[#23262b] text-[#5b6068]'
                      }`}
                    >
                      {acc.email}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Spam Check */}
            <div className="rounded-xl bg-[#121316] border border-[#23262b] p-4 space-y-3 text-xs">
              <button
                type="button"
                onClick={() => void handleRunSpamCheck(camp)}
                disabled={checkingSpamId === camp.id}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#2c2f35] text-xs font-medium text-[#e8e9eb]"
              >
                {checkingSpamId === camp.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#c6f432]" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-[#c6f432]" />
                )}
                Run live spam check
              </button>
              {spamInfo && (
                <div className="pt-2 border-t border-[#23262b] text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[#8a8f98]">{spamInfo.riskLevel}</span>
                    <span
                      className={`mono font-semibold ${
                        spamInfo.score >= 80 ? 'text-[#c6f432]' : 'text-[#f2b33d]'
                      }`}
                    >
                      {spamInfo.score}/100
                    </span>
                  </div>
                  {spamInfo.triggers.length > 0 && (
                    <p className="text-[11px] text-[#f2b33d]">
                      Triggers: {spamInfo.triggers.join(', ')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // CAMPAIGNS LIST VIEW (Click any campaign to enter its live workspace)
  // =========================================================================
  const openNewCampaignModal = () => {
    const bypass = Boolean(settings.rotationRules?.bypassHealthCheck);
    setNewSelectedSenders(accounts.filter((a) => (bypass ? a.health !== 'paused' : a.health === 'healthy')).map((a) => a.id));
    setNewMinDelaySec(String(settings.minDelaySec));
    setNewMaxDelaySec(String(settings.maxDelaySec));
    setNewDelay2('4');
    setBuilderOpen(true);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#23262b]">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#e8e9eb]">
            Campaigns
          </h1>
          <p className="text-xs sm:text-[13px] text-[#8a8f98] mt-1">
            Open any running or draft campaign to inspect recipients live, adjust send delays, and tune sending windows.
          </p>
        </div>
        <button
          type="button"
          onClick={openNewCampaignModal}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#c6f432] hover:brightness-105 text-[#0b0c0e] text-xs font-semibold transition-all whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          New campaign
        </button>
      </header>

      <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b] overflow-hidden">
        {campaigns.length === 0 ? (
          <div className="p-10 sm:p-12 text-center space-y-3">
            <p className="text-sm font-medium text-[#e8e9eb]">No campaigns created yet</p>
            <p className="text-xs text-[#8a8f98] max-w-sm mx-auto leading-relaxed">
              Create your first multi-step sequence with live delay controls, automatic follow-ups, and reply-rate tracking.
            </p>
            <button
              type="button"
              onClick={openNewCampaignModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" />
              Create sequence
            </button>
          </div>
        ) : (
          campaigns.map((camp) => {
            const replyRate = camp.sentCount > 0 ? Math.round((camp.repliedCount / camp.sentCount) * 100) : 0;
            const campJobs = queueJobs.filter((j) => j.campaignId === camp.id);
            const queuedCount = campJobs.filter((j) => j.status === 'queued' || j.status === 'sending').length;
            const minD = camp.minDelaySec ?? settings.minDelaySec;
            const maxD = Math.max(minD, camp.maxDelaySec ?? settings.maxDelaySec);

            return (
              <div
                key={camp.id}
                role="button"
                tabIndex={0}
                onClick={() => setFocusedCampaignId(camp.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setFocusedCampaignId(camp.id);
                }}
                className="px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 hover:bg-[#17191d] cursor-pointer transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#e8e9eb] truncate">{camp.name}</span>
                    <span className="inline-flex items-center gap-1.5 mono text-[11px] text-[#8a8f98] shrink-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          camp.status === 'running'
                            ? 'bg-[#c6f432] pulse'
                            : camp.status === 'paused'
                              ? 'bg-[#f2b33d]'
                              : camp.status === 'scheduled'
                                ? 'bg-[#6ba4ff]'
                                : 'bg-[#5b6068]'
                        }`}
                      />
                      {camp.status}
                    </span>
                  </div>
                  <div className="mono text-[11px] text-[#5b6068] truncate">
                    {camp.segmentName || 'All active leads'} · {camp.steps.length} steps ·{' '}
                    {camp.senderAccountIds.length} senders · {minD}–{maxD}s delay
                    {camp.sendingWindow?.enabled
                      ? ` · ${String(camp.sendingWindow.startHour).padStart(2, '0')}:00–${String(camp.sendingWindow.endHour).padStart(2, '0')}:00`
                      : ' · 24/7'}
                  </div>
                </div>

                <div
                  className="flex items-center justify-between sm:justify-end gap-4 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-5">
                    {queuedCount > 0 && (
                      <div className="sm:text-right">
                        <div className="mono text-xs text-[#c6f432]">{queuedCount}</div>
                        <div className="mono text-[10px] text-[#5b6068]">queued</div>
                      </div>
                    )}
                    <div className="sm:text-right">
                      <div className="mono text-xs text-[#e8e9eb]">
                        {camp.sentCount}/{camp.contactIds.length}
                      </div>
                      <div className="mono text-[10px] text-[#5b6068]">sent</div>
                    </div>
                    <div className="sm:text-right">
                      <div className="mono text-xs text-[#c6f432]">{replyRate}%</div>
                      <div className="mono text-[10px] text-[#5b6068]">reply</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setFocusedCampaignId(camp.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#17191d] border border-[#2c2f35] hover:border-[#c6f432]/50 text-xs font-medium text-[#e8e9eb] whitespace-nowrap"
                    >
                      Open
                      <ArrowUpRight className="w-3 h-3 text-[#c6f432]" />
                    </button>
                    {camp.status === 'draft' && (
                      <button
                        type="button"
                        onClick={() =>
                          void launchCampaign(camp.id).catch((err: unknown) =>
                            pushToast({
                              tone: 'error',
                              title: 'Cannot launch',
                              message: err instanceof Error ? err.message : 'Check contacts and senders.',
                            }),
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold whitespace-nowrap"
                      >
                        <Rocket className="w-3 h-3" />
                        Launch
                      </button>
                    )}
                    {camp.status === 'running' && (
                      <button
                        type="button"
                        onClick={() => void pauseCampaign(camp.id)}
                        className="p-2 rounded-md bg-[#17191d] border border-[#2c2f35] text-[#f2b33d] hover:bg-[#1d2026]"
                        title="Pause campaign"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {camp.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => void resumeCampaign(camp.id)}
                        className="p-2 rounded-md bg-[#17191d] border border-[#2c2f35] text-[#c6f432] hover:bg-[#1d2026]"
                        title="Resume campaign"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => deleteCampaign(camp.id)}
                      className="p-2 rounded-md text-[#5b6068] hover:text-[#f16b6b]"
                      title="Delete campaign"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* New Campaign Modal */}
      {builderOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-xl bg-[#121316] border border-[#23262b] p-5 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto scroll-dark">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#e8e9eb]">New outbound campaign</h2>
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="p-1 text-[#8a8f98] hover:text-[#e8e9eb]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1">Campaign name</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Q2 Series A SaaS Founders"
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1">Audience segment</label>
                <select
                  value={newSegment}
                  onChange={(e) => setNewSegment(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                >
                  <option value="">All active contacts ({contacts.filter((c) => c.status === 'active').length})</option>
                  {segments.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1">Min delay (seconds)</label>
                <input
                  type="number"
                  min={5}
                  max={3600}
                  value={newMinDelaySec}
                  onChange={(e) => setNewMinDelaySec(e.target.value)}
                  onBlur={() => {
                    const clean = Math.max(5, Math.min(3600, Math.round(Number(newMinDelaySec) || settings.minDelaySec)));
                    setNewMinDelaySec(String(clean));
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb] mono"
                />
              </div>
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1">Max delay (seconds)</label>
                <input
                  type="number"
                  min={5}
                  max={3600}
                  value={newMaxDelaySec}
                  onChange={(e) => setNewMaxDelaySec(e.target.value)}
                  onBlur={() => {
                    const lo = Math.max(5, Math.round(Number(newMinDelaySec) || settings.minDelaySec));
                    const clean = Math.max(lo, Math.min(3600, Math.round(Number(newMaxDelaySec) || settings.maxDelaySec)));
                    setNewMaxDelaySec(String(clean));
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb] mono"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs text-[#8a8f98]">Step 1 Subject</label>
              <input
                type="text"
                value={newSubject1}
                onChange={(e) => setNewSubject1(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
              />
              <label className="block text-xs text-[#8a8f98] pt-1">Step 1 Body</label>
              <textarea
                rows={4}
                value={newBody1}
                onChange={(e) => setNewBody1(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[#8a8f98]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newUseAiVar}
                  onChange={(e) => setNewUseAiVar(e.target.checked)}
                  className="accent-[#c6f432]"
                />
                AI unique phrasing per recipient
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newVariantBEnabled}
                  onChange={(e) => setNewVariantBEnabled(e.target.checked)}
                  className="accent-[#c6f432]"
                />
                A/B test subject line
              </label>
            </div>

            {newVariantBEnabled && (
              <div>
                <label className="block text-xs text-[#8a8f98] mb-1">Variant B Subject</label>
                <input
                  type="text"
                  value={newSubject1B}
                  onChange={(e) => setNewSubject1B(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                />
              </div>
            )}

            <div className="space-y-2 pt-2 border-t border-[#23262b]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs text-[#8a8f98]">Step 2 Auto Follow-Up</label>
                <span className="mono text-[11px] text-[#5b6068]">
                  After{' '}
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={newDelay2}
                    onChange={(e) => setNewDelay2(e.target.value)}
                    onBlur={() => {
                      const clean = Math.max(1, Math.min(30, Math.round(Number(newDelay2) || 4)));
                      setNewDelay2(String(clean));
                    }}
                    className="w-12 px-1.5 py-0.5 rounded bg-[#0b0c0e] border border-[#23262b] text-center text-[#e8e9eb]"
                  />{' '}
                  days silent
                </span>
              </div>
              <textarea
                rows={2}
                value={newBody2}
                onChange={(e) => setNewBody2(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[#23262b]">
              <div className="flex items-center gap-2 text-xs text-[#8a8f98]">
                <span className="shrink-0">Schedule:</span>
                <input
                  type="datetime-local"
                  value={newScheduleAt}
                  onChange={(e) => setNewScheduleAt(e.target.value)}
                  className="w-full sm:w-auto px-2.5 py-1.5 rounded bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleCreateCampaign(false)}
                  className="px-3.5 py-2 rounded-lg bg-[#17191d] border border-[#2c2f35] text-xs font-medium text-[#e8e9eb]"
                >
                  Save draft
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateCampaign(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  {newScheduleAt ? 'Schedule launch' : 'Launch now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
