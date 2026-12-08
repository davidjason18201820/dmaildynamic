import fs from 'node:fs';
import { type Response } from 'express';
import { Type } from '@google/genai';
import {
  parseAiJson,
  runWithAiFailover,
  runWithPersonalKeys,
} from '../aiRouter.ts';
import {
  pushCrmWebhook,
  runWarmupExchangeCycle,
} from '../deliverabilityService.ts';
import { getActivePlaybookPromptContext } from '../salesTrainer.ts';
import {
  fetchInboxMessagesViaImap,
  getActiveSmtpAccountEmails,
  getActiveSmtpAccountIds,
  hasSmtpCredentials,
  sendViaSmtpAccount,
  SmtpServiceError,
} from '../smtpService.ts';
import {
  getWorkspaceFilePath,
  isValidSafeId,
  listAllWorkspaces,
  loadWorkspaceApiKeys,
} from '../teamWorkspaceService.ts';
import {
  formatWorkspaceMemoryContext,
  HUMAN_WRITING_CONSTITUTION,
  mergeAiMemoryUpdates,
  normalizeAiMemoryCategory,
  polishHumanEmailCopy,
  type AgentMemoryUpdateInput,
} from '../humanVoiceEngine.ts';
import type {
  ActivityEvent,
  AiChatMessage,
  AiChatSession,
  AiMemoryCategory,
  AiMemoryItem,
  AutoCloserSettings,
  AwayAutoReplyItem,
  Campaign,
  Contact,
  DeliverabilitySettings,
  EngineRuntimeState,
  InboxThread,
  NotificationSettings,
  QueueJob,
  ReplyCategory,
  RotationRuleSettings,
  RotationSettings,
  SenderAccount,
  SendingWindowConfig,
  SentEmailRecord,
  WebhookSettings,
  WorkspaceStateData,
} from '../../src/types/outreach.ts';

const DEFAULT_OPENROUTER_MODELS = [
  'openrouter/free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
  'deepseek/deepseek-r1:free',
  'qwen/qwen-2.5-72b-instruct:free',
];

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  notifyOnNewReply: true,
  notifyOnHotBuyerOnly: false,
  notifyOnCampaignComplete: true,
  browserPushEnabled: false,
  soundOnCampaignComplete: true,
};

export const DEFAULT_AUTO_CLOSER: AutoCloserSettings = {
  enabled: true,
  mode: 'draft_only',
  bookingUrl: '',
  minConfidence: 85,
  defaultClosingTechnique: 'Assumptive Two-Slot',
  autoFollowUpQuietDays: 4,
};

export const DEFAULT_WEBHOOKS: WebhookSettings = {
  enabled: false,
  url: '',
  pushHotBuyers: true,
  pushAllReplies: false,
};

const LEGACY_UNSUB_LABEL = "If you'd prefer not to hear from me again, opt out here";
const DEFAULT_PLAIN_OPT_OUT = "Reply stop anytime if you'd rather not hear from me.";

export const DEFAULT_DELIVERABILITY: DeliverabilitySettings = {
  includeUnsubscribeLink: true,
  unsubscribeLabel: DEFAULT_PLAIN_OPT_OUT,
  autoWarmupEnabled: false,
  warmupDailyTargetPerAccount: 10,
};

export const DEFAULT_ROTATION_RULES: RotationRuleSettings = {
  bouncesPerHourLimit: 3,
  rotationStrategy: 'round_robin_health',
  bypassHealthCheck: false,
};

export const DEFAULT_SETTINGS: RotationSettings = {
  globalDailyCap: 600,
  globalBatchCap: 50,
  minDelaySec: 30,
  maxDelaySec: 120,
  soundAlertsEnabled: true,
  autoHaltOnOptOut: true,
  aiRouting: {
    providerOrder: ['gemini', 'groq', 'opencode', 'ollama', 'openrouter'],
    geminiModel: 'gemini-4-hydrogen',
    geminiThinkingLevel: 'HIGH',
    groqModel: 'openai/gpt-oss-120b',
    openRouterAutoSwitch: true,
    openRouterModels: DEFAULT_OPENROUTER_MODELS,
    opencodeModel: '',
    ollamaBaseUrl: '',
    ollamaModel: '',
  },
  notifications: DEFAULT_NOTIFICATIONS,
  autoCloser: DEFAULT_AUTO_CLOSER,
  webhooks: DEFAULT_WEBHOOKS,
  deliverability: DEFAULT_DELIVERABILITY,
  rotationRules: DEFAULT_ROTATION_RULES,
};

interface WorkspaceRuntime {
  workspaceId: string;
  state: WorkspaceStateData;
  rotationCursor: number;
  isExecutingJob: boolean;
  isSyncingInbox: boolean;
  pausedByDailyCap: boolean;
  lastQuietScanAt: number;
  lastWarmupRunAt: number;
  lastImapPollAt: number;
  lastDailyResetDate: string;
  sseClients: Set<Response>;
}

const runtimeMap = new Map<string, WorkspaceRuntime>();
let engineStarted = false;

function currentUtcDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function randomBetween(min: number, max: number): number {
  const lo = Math.max(5, Math.min(min, max));
  const hi = Math.max(lo, max);
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

export function renderTemplateVariablesServer(
  template: string,
  contact: Pick<Contact, 'first_name' | 'company' | 'website' | 'custom_1' | 'email'> & {
    offer?: string;
    offerSubject?: string;
  },
): string {
  return String(template || '')
    .replace(/\{first_name\}/gi, contact.first_name || 'there')
    .replace(/\{company\}/gi, contact.company || 'your team')
    .replace(/\{website\}/gi, contact.website || '')
    .replace(/\{custom_1\}/gi, contact.custom_1 || '')
    .replace(/\{offer\}/gi, contact.offer || contact.custom_1 || '')
    .replace(/\{offer_subject\}/gi, contact.offerSubject || '')
    .replace(/\{email\}/gi, contact.email || '');
}

export function isWithinSendingWindow(win?: SendingWindowConfig): boolean {
  if (!win || !win.enabled) return true;
  const targetOffsetMin =
    typeof win.timezoneOffsetMinutes === 'number' && Number.isFinite(win.timezoneOffsetMinutes)
      ? win.timezoneOffsetMinutes
      : 0;
  const shifted = new Date(Date.now() + targetOffsetMin * 60_000);
  const day = shifted.getUTCDay();
  if (win.weekdaysOnly && (day === 0 || day === 6)) {
    return false;
  }
  const hour = shifted.getUTCHours();
  const start = Math.min(23, Math.max(0, Number(win.startHour) || 0));
  const end = Math.min(24, Math.max(start + 1, Number(win.endHour) || 24));
  return hour >= start && hour < end;
}

function normalizeReplyCategory(raw: unknown): ReplyCategory {
  const s = String(raw || '').toLowerCase();
  if (s.includes('meeting') || s.includes('book') || s.includes('schedule') || s.includes('calendar')) {
    return 'Meeting';
  }
  if (s.includes('hot') || s.includes('interested')) {
    if (s.includes('not interested') || s.includes('unsubscribe')) return 'Not now';
    return 'Interested';
  }
  if (s.includes('question') || s.includes('needs info') || s.includes('info') || s.includes('clarif')) {
    return 'Question';
  }
  if (s.includes('bounce') || s.includes('auto-reply') || s.includes('out of office')) {
    return 'Bounce/Auto-Reply';
  }
  if (s.includes('not now') || s.includes('not interested') || s.includes('decline')) {
    return 'Not now';
  }
  return 'Question';
}

export function isAutomatedPlatformEmail(params: {
  fromEmail: string;
  fromName?: string;
  subject: string;
  body: string;
  hasMatchedSent?: boolean;
  isKnownContact?: boolean;
}): boolean {
  const from = String(params.fromEmail || '').trim().toLowerCase();
  const subject = String(params.subject || '');
  const body = String(params.body || '');
  const combined = `${subject}\n${body}`;

  // Never drop explicit mailer-daemon or system no-reply senders
  if (
    /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|notifications?|alerts?|automated|system|daemon|updates?|receipts?|billing|invoice|security-noreply)@/i.test(
      from,
    )
  ) {
    return true;
  }

  // Known SaaS / platform / receipt / security / social notifications (unless from an existing prospect thread)
  const isKnownThread = Boolean(params.hasMatchedSent || params.isKnownContact);
  if (!isKnownThread) {
    if (
      /@(mail|mg|em|email|notify|alerts|bounce|news|mailer|updates)\./i.test(from) ||
      /(?:github\.com|gitlab\.com|vercel\.com|netlify\.com|heroku\.com|stripe\.com|paypal\.com|square\.com|shopify\.com|slack\.com|notion\.so|figma\.com|linear\.app|atlassian\.com|jira|asana\.com|trello\.com|zoom\.us|calendly\.com|loom\.com|accounts\.google\.com|googlemail\.com|apple\.com|microsoft\.com|linkedin\.com|twitter\.com|x\.com|facebookmail\.com|instagram\.com|discord\.com|redditmail\.com|medium\.com|substack\.com|hubspot\.com|mailchimp\.com|sendgrid\.net|amazonses\.com|intercom\.io|zendesk\.com|freshdesk\.com|typeform\.com|canva\.com|dropbox\.com|docusign\.net|openai\.com|anthropic\.com|cloudflare\.com|digitalocean\.com|aws\.amazon\.com|render\.com|railway\.app|supabase\.io|firebase\.google\.com|sentry\.io)$/i.test(
        from.split('@')[1] || '',
      )
    ) {
      return true;
    }

    if (
      /^(support|billing|accounts|newsletter|digest|marketing|promo|verify|verification|security|feedback|survey|team)@/i.test(
        from,
      ) &&
      /\b(unsubscribe|manage preferences|view in browser|verification code|one-time password|\botp\b|receipt|invoice|newsletter|digest|security alert)\b/i.test(
        combined,
      )
    ) {
      return true;
    }

    if (
      /\b(verification code|one-time password|two-factor|2fa code|sign-in attempt|new sign-in|new login|reset your password|confirm your email|verify your email address|payment receipt|order confirmation|subscription renewed|billing statement|weekly digest|monthly newsletter|daily digest|pull request|deploy succeeded|deployment failed|security alert|terms of service update|privacy policy update)\b/i.test(
        combined,
      )
    ) {
      return true;
    }

    if (
      /you(?:'re| are) receiving this email because/i.test(body) ||
      (/\b(manage your email preferences|unsubscribe from this list|view this email in your browser|update notification settings)\b/i.test(
        body,
      ) &&
        !/\b(hi |hello |hey |thanks|thank you|interested|call|meeting|schedule|pricing|quote)\b/i.test(
          body.slice(0, 320),
        ))
    ) {
      return true;
    }
  }

  return false;
}

function normalizeWorkspaceState(raw: Partial<WorkspaceStateData> | null | undefined): WorkspaceStateData {
  const settingsRaw = (raw?.settings ?? {}) as Partial<RotationSettings>;
  const minDelaySec = Math.max(5, Number(settingsRaw.minDelaySec) || DEFAULT_SETTINGS.minDelaySec);
  const maxDelaySec = Math.max(minDelaySec, Number(settingsRaw.maxDelaySec) || DEFAULT_SETTINGS.maxDelaySec);
  const mergedSettings: RotationSettings = {
    globalDailyCap: Math.max(1, Number(settingsRaw.globalDailyCap) || DEFAULT_SETTINGS.globalDailyCap),
    globalBatchCap: Math.max(1, Number(settingsRaw.globalBatchCap) || DEFAULT_SETTINGS.globalBatchCap),
    minDelaySec,
    maxDelaySec,
    soundAlertsEnabled: settingsRaw.soundAlertsEnabled ?? DEFAULT_SETTINGS.soundAlertsEnabled,
    autoHaltOnOptOut: settingsRaw.autoHaltOnOptOut ?? DEFAULT_SETTINGS.autoHaltOnOptOut,
    aiRouting: {
      ...DEFAULT_SETTINGS.aiRouting,
      ...(settingsRaw.aiRouting ?? {}),
      providerOrder: Array.isArray(settingsRaw.aiRouting?.providerOrder) && settingsRaw.aiRouting.providerOrder.length
        ? settingsRaw.aiRouting.providerOrder
        : DEFAULT_SETTINGS.aiRouting.providerOrder,
      openRouterModels: Array.isArray(settingsRaw.aiRouting?.openRouterModels) && settingsRaw.aiRouting.openRouterModels.length
        ? settingsRaw.aiRouting.openRouterModels
        : DEFAULT_SETTINGS.aiRouting.openRouterModels,
    },
    notifications: { ...DEFAULT_NOTIFICATIONS, ...(settingsRaw.notifications ?? {}) },
    autoCloser: { ...DEFAULT_AUTO_CLOSER, ...(settingsRaw.autoCloser ?? {}) },
    webhooks: { ...DEFAULT_WEBHOOKS, ...(settingsRaw.webhooks ?? {}) },
    deliverability: (() => {
      const merged = { ...DEFAULT_DELIVERABILITY, ...(settingsRaw.deliverability ?? {}) };
      if (!merged.unsubscribeLabel?.trim() || merged.unsubscribeLabel.trim() === LEGACY_UNSUB_LABEL) {
        merged.unsubscribeLabel = DEFAULT_PLAIN_OPT_OUT;
      }
      return merged;
    })(),
    rotationRules: { ...DEFAULT_ROTATION_RULES, ...(settingsRaw.rotationRules ?? {}) },
  };

  const bounceLimit = mergedSettings.rotationRules?.bouncesPerHourLimit || 3;
  const nowMs = Date.now();
  const accounts = Array.isArray(raw?.accounts)
    ? raw.accounts.map((acc) => {
        const clean = { ...(acc as unknown as Record<string, unknown>) };
        delete clean.accessToken;
        delete clean.password;
        delete clean.appPassword;
        const typed = clean as unknown as SenderAccount;
        // Heal non-bounce batch cooldown freezes so strong senders keep delivering smoothly
        if (typed.health === 'cooldown') {
          const winStart = typed.bounceWindowStartedAt ? Date.parse(typed.bounceWindowStartedAt) : 0;
          const activeBouncePause =
            Boolean(winStart && nowMs - winStart < 3600_000) &&
            (typed.bounceCountHour || 0) >= bounceLimit;
          if (!activeBouncePause) {
            return {
              ...typed,
              health: 'healthy' as const,
              cooldownUntil: undefined,
            };
          }
        }
        return typed;
      })
    : [];

  const rawCampaigns = Array.isArray(raw?.campaigns) ? raw.campaigns : [];
  const campaignIdSet = new Set(rawCampaigns.map((c) => c.id));
  const rawJobs = Array.isArray(raw?.queueJobs) ? raw.queueJobs : [];
  const queueJobs = rawJobs.map((j) =>
    (j.status === 'queued' || j.status === 'sending') && !campaignIdSet.has(j.campaignId)
      ? { ...j, status: 'halted' as const, error: j.error || 'Campaign removed' }
      : j,
  );
  const campaigns = rawCampaigns.map((c) => {
    const sentJobs = queueJobs.filter((j) => j.campaignId === c.id && j.status === 'sent').length;
    const pendingJobs = queueJobs.filter(
      (j) => j.campaignId === c.id && (j.status === 'queued' || j.status === 'sending'),
    ).length;
    const reconciledSent = Math.max(Number(c.sentCount) || 0, sentJobs);
    const reconciledStatus =
      c.status === 'running' && pendingJobs === 0 && reconciledSent > 0 ? 'completed' : c.status;
    return {
      ...c,
      sentCount: reconciledSent,
      status: reconciledStatus,
    };
  });
  const activeCampaignIds = new Set(
    campaigns.filter((c) => c.status === 'running' || c.status === 'scheduled').map((c) => c.id),
  );
  const hasQueued = queueJobs.some(
    (j) => (j.status === 'queued' || j.status === 'sending') && activeCampaignIds.has(j.campaignId),
  );
  const rawEngine = (raw?.engine ?? {}) as Partial<EngineRuntimeState>;

  const rawMemories = Array.isArray(raw?.aiMemories) ? raw.aiMemories : [];
  const aiMemories: AiMemoryItem[] = rawMemories
    .filter((m): m is AiMemoryItem => Boolean(m && typeof m.fact === 'string' && m.fact.trim()))
    .map((m) => ({
      id: String(m.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      category: normalizeAiMemoryCategory(m.category),
      fact: String(m.fact).trim().slice(0, 360),
      source: (m.source === 'manual' || m.source === 'chat' ? m.source : 'auto') as AiMemoryItem['source'],
      pinned: Boolean(m.pinned),
      createdAt: m.createdAt || new Date().toISOString(),
      updatedAt: m.updatedAt || m.createdAt || new Date().toISOString(),
    }))
    .slice(0, 80);

  const legacyMessages: AiChatMessage[] = Array.isArray(raw?.chatMessages) ? raw.chatMessages.slice(-100) : [];
  let chatSessions: AiChatSession[] = Array.isArray(raw?.chatSessions)
    ? raw.chatSessions
        .filter((s): s is AiChatSession => Boolean(s && typeof s.id === 'string'))
        .map((s) => ({
          id: s.id,
          title: String(s.title || 'New chat').trim().slice(0, 80) || 'New chat',
          createdAt: s.createdAt || new Date().toISOString(),
          updatedAt: s.updatedAt || s.createdAt || new Date().toISOString(),
          messages: Array.isArray(s.messages) ? s.messages.slice(-100) : [],
        }))
        .slice(0, 40)
    : [];

  if (chatSessions.length === 0 && legacyMessages.length > 0) {
    const firstUser = legacyMessages.find((m) => m.role === 'user');
    const derivedTitle = firstUser
      ? firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 48)
      : 'Previous conversation';
    chatSessions = [
      {
        id: 'chat_default',
        title: derivedTitle || 'Previous conversation',
        createdAt: legacyMessages[0]?.timestamp || new Date().toISOString(),
        updatedAt: legacyMessages[legacyMessages.length - 1]?.timestamp || new Date().toISOString(),
        messages: legacyMessages,
      },
    ];
  }

  let activeChatSessionId: string | null =
    typeof raw?.activeChatSessionId === 'string' &&
    chatSessions.some((s) => s.id === raw.activeChatSessionId)
      ? raw.activeChatSessionId
      : chatSessions[0]?.id ?? null;

  const activeSession = chatSessions.find((s) => s.id === activeChatSessionId);
  const syncedChatMessages = activeSession ? activeSession.messages : legacyMessages;

  const normalizedContacts = Array.isArray(raw?.contacts) ? raw.contacts : [];
  const normalizedSent = Array.isArray(raw?.sentMessages) ? raw.sentMessages.slice(0, 1200) : [];
  const sentToSet = new Set(normalizedSent.map((s) => s.toEmail.toLowerCase()));
  const contactEmailSet = new Set(normalizedContacts.map((c) => c.email.toLowerCase()));
  const normalizedThreads: InboxThread[] = Array.isArray(raw?.inboxThreads)
    ? raw.inboxThreads.map((t) => {
        if (t.isAutomatedPlatform) {
          return t.category === 'Bounce/Auto-Reply' ? t : { ...t, category: 'Bounce/Auto-Reply', unread: false };
        }
        if (!t.repliedBack && !t.won) {
          const emailLower = (t.contactEmail || '').toLowerCase();
          const hasMatchedSent = sentToSet.has(emailLower);
          const isKnownContact = contactEmailSet.has(emailLower);
          if (
            isAutomatedPlatformEmail({
              fromEmail: emailLower,
              fromName: t.contactName,
              subject: t.subject,
              body: t.replyBody,
              hasMatchedSent,
              isKnownContact,
            })
          ) {
            return {
              ...t,
              isAutomatedPlatform: true,
              category: 'Bounce/Auto-Reply' as const,
              unread: false,
            };
          }
        }
        return t;
      })
    : [];

  return {
    accounts,
    contacts: normalizedContacts,
    segments: Array.isArray(raw?.segments) ? raw.segments : [],
    campaigns,
    queueJobs,
    inboxThreads: normalizedThreads,
    sentMessages: normalizedSent,
    dncList: Array.isArray(raw?.dncList) ? raw.dncList : [],
    warmupLogs: Array.isArray(raw?.warmupLogs) ? raw.warmupLogs.slice(0, 200) : [],
    activityFeed: Array.isArray(raw?.activityFeed) ? raw.activityFeed.slice(0, 120) : [],
    awayAutoReplies: Array.isArray(raw?.awayAutoReplies) ? raw.awayAutoReplies.slice(0, 50) : [],
    chatMessages: syncedChatMessages,
    chatSessions,
    activeChatSessionId,
    aiMemories,
    domainReports: typeof raw?.domainReports === 'object' && raw.domainReports ? raw.domainReports : {},
    onboarding: raw?.onboarding ?? { dismissed: false, dnsChecked: false },
    settings: mergedSettings,
    engine: {
      queueStatus:
        rawEngine.queueStatus === 'paused'
          ? 'paused'
          : rawEngine.queueStatus === 'running'
            ? hasQueued
              ? 'running'
              : 'idle'
            : hasQueued
              ? 'running'
              : 'idle',
      countdownSeconds: hasQueued ? Number(rawEngine.countdownSeconds) || 0 : 0,
      activeSenderId: hasQueued ? (rawEngine.activeSenderId ?? null) : null,
      lastInboxSyncAt: rawEngine.lastInboxSyncAt ?? null,
    },
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

function persistRuntime(rt: WorkspaceRuntime): void {
  rt.state.updatedAt = new Date().toISOString();
  const wsFile = getWorkspaceFilePath(rt.workspaceId);
  const tmp = `${wsFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rt.state, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, wsFile);
}

function broadcastSse(rt: WorkspaceRuntime, event: string, payload: unknown): void {
  if (rt.sseClients.size === 0) return;
  const line = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of Array.from(rt.sseClients)) {
    try {
      res.write(line);
    } catch {
      rt.sseClients.delete(res);
    }
  }
}

function broadcastState(rt: WorkspaceRuntime): void {
  broadcastSse(rt, 'state', rt.state);
}

function broadcastTick(rt: WorkspaceRuntime): void {
  broadcastSse(rt, 'tick', rt.state.engine ?? {
    queueStatus: 'idle',
    countdownSeconds: 0,
    activeSenderId: null,
    lastInboxSyncAt: null,
  });
}

function getOrLoadRuntime(workspaceId: string): WorkspaceRuntime {
  if (!isValidSafeId(workspaceId)) {
    throw new Error('Invalid workspace id.');
  }
  const existing = runtimeMap.get(workspaceId);
  if (existing) return existing;

  let loaded: Partial<WorkspaceStateData> | null = null;
  try {
    const wsFile = getWorkspaceFilePath(workspaceId);
    if (fs.existsSync(wsFile)) {
      loaded = JSON.parse(fs.readFileSync(wsFile, 'utf-8')) as Partial<WorkspaceStateData>;
    }
  } catch {
    loaded = null;
  }

  const state = normalizeWorkspaceState(loaded);
  if (state.accounts.length > 0) {
    state.accounts = state.accounts.map((acc) =>
      acc.health === 'needs_reauth' && hasSmtpCredentials(workspaceId, acc.id, acc.email)
        ? { ...acc, health: 'healthy' as const, lastError: undefined }
        : acc,
    );
  }
  const rt: WorkspaceRuntime = {
    workspaceId,
    state,
    rotationCursor: 0,
    isExecutingJob: false,
    isSyncingInbox: false,
    pausedByDailyCap: false,
    lastQuietScanAt: 0,
    lastWarmupRunAt: 0,
    lastImapPollAt: 0,
    lastDailyResetDate: currentUtcDateStr(),
    sseClients: new Set(),
  };
  runtimeMap.set(workspaceId, rt);
  return rt;
}

export function getWorkspaceState(workspaceId: string): WorkspaceStateData {
  return getOrLoadRuntime(workspaceId).state;
}

export function subscribeWorkspaceSse(workspaceId: string, res: Response): () => void {
  const rt = getOrLoadRuntime(workspaceId);
  rt.sseClients.add(res);
  res.write(`event: state\ndata: ${JSON.stringify(rt.state)}\n\n`);
  return () => {
    rt.sseClients.delete(res);
  };
}

function pushActivity(rt: WorkspaceRuntime, event: Omit<ActivityEvent, 'id' | 'timestamp'>): void {
  const entry: ActivityEvent = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...event,
  };
  rt.state.activityFeed = [entry, ...rt.state.activityFeed].slice(0, 120);
}

export function updateWorkspaceState(
  workspaceId: string,
  incoming: Partial<WorkspaceStateData>,
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const current = rt.state;

  let mergedCampaigns = current.campaigns;
  let mergedJobs = Array.isArray(incoming.queueJobs) ? incoming.queueJobs : current.queueJobs;

  if (Array.isArray(incoming.campaigns)) {
    const curMap = new Map(current.campaigns.map((c) => [c.id, c]));
    const incIds = new Set(incoming.campaigns.map((c) => c.id));
    mergedCampaigns = incoming.campaigns.map((incC) => {
      const curC = curMap.get(incC.id);
      if (!curC) return incC;
      const sentCount = Math.max(Number(curC.sentCount) || 0, Number(incC.sentCount) || 0);
      const repliedCount = Math.max(Number(curC.repliedCount) || 0, Number(incC.repliedCount) || 0);
      const status =
        incC.status === 'draft' &&
        (curC.status === 'running' || curC.status === 'completed' || curC.status === 'scheduled')
          ? curC.status
          : incC.status;
      const curAb = curC.abStats;
      const incAb = incC.abStats;
      const abStats =
        curAb &&
        (!incAb ||
          curAb.variantASent + curAb.variantBSent >= incAb.variantASent + incAb.variantBSent)
          ? curAb
          : incAb;
      return {
        ...incC,
        status,
        sentCount,
        repliedCount,
        ...(abStats ? { abStats } : {}),
      };
    });

    const deletedIds = new Set(
      current.campaigns.filter((c) => !incIds.has(c.id)).map((c) => c.id),
    );
    if (deletedIds.size > 0) {
      mergedJobs = mergedJobs.map((j) =>
        deletedIds.has(j.campaignId) && (j.status === 'queued' || j.status === 'sending')
          ? { ...j, status: 'halted' as const, error: 'Campaign deleted' }
          : j,
      );
    }
  }

  // Preserve server-owned runtime engine countdown and live sent records unless explicitly cleared
  const nextRaw: Partial<WorkspaceStateData> = {
    ...current,
    ...incoming,
    campaigns: mergedCampaigns,
    queueJobs: mergedJobs,
    sentMessages: Array.isArray(incoming.sentMessages)
      ? incoming.sentMessages
      : current.sentMessages,
    engine: current.engine,
    awayAutoReplies: Array.isArray(incoming.awayAutoReplies)
      ? incoming.awayAutoReplies
      : current.awayAutoReplies,
    chatSessions: Array.isArray(incoming.chatSessions)
      ? incoming.chatSessions
      : current.chatSessions,
    activeChatSessionId:
      incoming.activeChatSessionId !== undefined
        ? incoming.activeChatSessionId
        : current.activeChatSessionId,
    aiMemories: Array.isArray(incoming.aiMemories)
      ? incoming.aiMemories
      : current.aiMemories,
    domainReports: incoming.domainReports
      ? { ...(current.domainReports ?? {}), ...incoming.domainReports }
      : current.domainReports,
  };

  rt.state = normalizeWorkspaceState(nextRaw);

  // Immediately honor shortened delay cadence on any live running campaign
  if (rt.state.engine?.queueStatus === 'running') {
    const runningCamps = rt.state.campaigns.filter((c) => c.status === 'running');
    const maxAllowedDelay = runningCamps.reduce((best, c) => {
      const cMax = Math.max(5, Number(c.maxDelaySec ?? rt.state.settings.maxDelaySec) || 120);
      return Math.min(best, cMax);
    }, Math.max(5, Number(rt.state.settings.maxDelaySec) || 120));
    if (rt.state.engine.countdownSeconds > maxAllowedDelay) {
      rt.state.engine = {
        ...rt.state.engine,
        countdownSeconds: maxAllowedDelay,
      };
    }
  }

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function upsertGmailOAuthSenderAccountServer(
  workspaceId: string,
  params: {
    accountId: string;
    email: string;
    displayName: string;
    avatarUrl?: string;
    dailyLimit?: number;
    batchCap?: number;
  },
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const emailLower = params.email.trim().toLowerCase();
  const dailyLimit = Math.max(10, Math.min(250, Number(params.dailyLimit) || 50));
  const batchCap = Math.max(5, Math.min(100, Number(params.batchCap) || 20));
  const existing = rt.state.accounts.find(
    (a) => a.id === params.accountId || a.email.toLowerCase() === emailLower,
  );

  if (existing) {
    rt.state.accounts = rt.state.accounts.map((a) =>
      a.id === existing.id
        ? {
            ...a,
            id: params.accountId,
            email: emailLower,
            displayName: params.displayName || existing.displayName,
            ...(params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
            provider: 'gmail_oauth',
            smtpHost: undefined,
            smtpPort: undefined,
            imapHost: undefined,
            imapPort: undefined,
            dailyLimit: params.dailyLimit ? dailyLimit : a.dailyLimit,
            health: 'healthy',
            cooldownUntil: undefined,
            lastError: undefined,
          }
        : a,
    );
  } else {
    const added: SenderAccount = {
      id: params.accountId,
      email: emailLower,
      displayName: params.displayName || emailLower.split('@')[0] || 'Sender',
      ...(params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
      provider: 'gmail_oauth',
      health: 'healthy',
      dailyLimit,
      batchCap,
      sentToday: 0,
      batchSentCount: 0,
      warmupStage: 'Day 1-7 (Ramp)',
      warmupScore: 78,
      warmupEnabled: true,
      warmupDailyTarget: 10,
      warmupSentToday: 0,
    };
    rt.state.accounts = [added, ...rt.state.accounts];
  }

  pushActivity(rt, {
    type: 'rotation',
    title: `Connected Gmail OAuth mailbox ${emailLower}`,
    detail: 'Sending & reply sync active over HTTPS (Gmail API).',
    accountEmail: emailLower,
  });

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function isWorkspaceEffectivelyEmpty(workspaceId: string): boolean {
  const rt = getOrLoadRuntime(workspaceId);
  const s = rt.state;
  const hasMessagesInChats = Array.isArray(s.chatSessions)
    ? s.chatSessions.some((c) => Array.isArray(c.messages) && c.messages.length > 0)
    : false;
  return (
    s.accounts.length === 0 &&
    s.contacts.length === 0 &&
    s.segments.length === 0 &&
    s.campaigns.length === 0 &&
    s.inboxThreads.length === 0 &&
    s.sentMessages.length === 0 &&
    s.dncList.length === 0 &&
    (s.aiMemories?.length ?? 0) === 0 &&
    !hasMessagesInChats
  );
}

export function restoreWorkspaceStateFromBackup(
  workspaceId: string,
  backup: Partial<WorkspaceStateData>,
): { restored: boolean; state: WorkspaceStateData } {
  const rt = getOrLoadRuntime(workspaceId);
  const serverWasEmpty = isWorkspaceEffectivelyEmpty(workspaceId);

  const activeSmtp = new Set(getActiveSmtpAccountIds(workspaceId));
  const activeEmails = new Set(getActiveSmtpAccountEmails(workspaceId));
  const hasAnyActiveCreds = activeSmtp.size > 0;
  const mapAccounts = (list: WorkspaceStateData['accounts']) =>
    list.map((acc) => {
      const hasCreds = activeSmtp.has(acc.id) || activeEmails.has(acc.email.toLowerCase());
      if (hasCreds) {
        return {
          ...acc,
          health:
            acc.health === 'needs_reauth' || acc.health === 'cooldown'
              ? ('healthy' as const)
              : acc.health,
          lastError: acc.health === 'needs_reauth' ? undefined : acc.lastError,
        };
      }
      return {
        ...acc,
        health: acc.health === 'paused' ? acc.health : ('needs_reauth' as const),
      };
    });

  const mapCampaigns = (list: WorkspaceStateData['campaigns']) =>
    list.map((cmp) => ({
      ...cmp,
      status:
        cmp.status === 'running' && !hasAnyActiveCreds ? ('paused' as const) : cmp.status,
    }));

  if (!serverWasEmpty) {
    // Non-destructive additive merge for any collections that are currently empty on the server
    let mergedAny = false;
    const nextState: WorkspaceStateData = { ...rt.state };

    if (nextState.accounts.length === 0 && Array.isArray(backup.accounts) && backup.accounts.length > 0) {
      nextState.accounts = mapAccounts(backup.accounts);
      mergedAny = true;
    }
    if (nextState.contacts.length === 0 && Array.isArray(backup.contacts) && backup.contacts.length > 0) {
      nextState.contacts = backup.contacts;
      mergedAny = true;
    }
    if (nextState.segments.length === 0 && Array.isArray(backup.segments) && backup.segments.length > 0) {
      nextState.segments = backup.segments;
      mergedAny = true;
    }
    if (nextState.campaigns.length === 0 && Array.isArray(backup.campaigns) && backup.campaigns.length > 0) {
      nextState.campaigns = mapCampaigns(backup.campaigns);
      mergedAny = true;
    }
    if (nextState.inboxThreads.length === 0 && Array.isArray(backup.inboxThreads) && backup.inboxThreads.length > 0) {
      nextState.inboxThreads = backup.inboxThreads;
      mergedAny = true;
    }
    if (nextState.sentMessages.length === 0 && Array.isArray(backup.sentMessages) && backup.sentMessages.length > 0) {
      nextState.sentMessages = backup.sentMessages;
      mergedAny = true;
    }
    if (nextState.dncList.length === 0 && Array.isArray(backup.dncList) && backup.dncList.length > 0) {
      nextState.dncList = backup.dncList;
      mergedAny = true;
    }
    if ((nextState.aiMemories?.length ?? 0) === 0 && Array.isArray(backup.aiMemories) && backup.aiMemories.length > 0) {
      nextState.aiMemories = backup.aiMemories;
      mergedAny = true;
    }
    if ((nextState.chatSessions?.length ?? 0) === 0 && Array.isArray(backup.chatSessions) && backup.chatSessions.length > 0) {
      nextState.chatSessions = backup.chatSessions;
      nextState.chatMessages = Array.isArray(backup.chatMessages) ? backup.chatMessages : nextState.chatMessages;
      nextState.activeChatSessionId = backup.activeChatSessionId ?? nextState.activeChatSessionId;
      mergedAny = true;
    }

    if (!mergedAny) {
      return { restored: false, state: rt.state };
    }
    rt.state = normalizeWorkspaceState(nextState);
    persistRuntime(rt);
    broadcastState(rt);
    return { restored: true, state: rt.state };
  }

  const incomingAccounts = Array.isArray(backup.accounts)
    ? mapAccounts(backup.accounts)
    : rt.state.accounts;

  const incomingCampaigns = Array.isArray(backup.campaigns)
    ? mapCampaigns(backup.campaigns)
    : rt.state.campaigns;

  const mergedRaw: Partial<WorkspaceStateData> = {
    ...rt.state,
    ...backup,
    accounts: incomingAccounts,
    campaigns: incomingCampaigns,
    settings: {
      ...rt.state.settings,
      ...(backup.settings ?? {}),
      aiRouting: {
        ...rt.state.settings.aiRouting,
        ...(backup.settings?.aiRouting ?? {}),
      },
      notifications: {
        ...(rt.state.settings.notifications ?? DEFAULT_NOTIFICATIONS),
        ...(backup.settings?.notifications ?? {}),
      },
      autoCloser: {
        ...(rt.state.settings.autoCloser ?? DEFAULT_AUTO_CLOSER),
        ...(backup.settings?.autoCloser ?? {}),
      },
      webhooks: {
        ...(rt.state.settings.webhooks ?? DEFAULT_WEBHOOKS),
        ...(backup.settings?.webhooks ?? {}),
      },
      deliverability: {
        ...(rt.state.settings.deliverability ?? DEFAULT_DELIVERABILITY),
        ...(backup.settings?.deliverability ?? {}),
      },
      rotationRules: {
        ...(rt.state.settings.rotationRules ?? DEFAULT_ROTATION_RULES),
        ...(backup.settings?.rotationRules ?? {}),
      },
    },
    engine: rt.state.engine,
  };

  rt.state = normalizeWorkspaceState(mergedRaw);
  persistRuntime(rt);
  broadcastState(rt);
  return { restored: true, state: rt.state };
}

export function refreshWorkspaceAccountsAfterVaultRestoreServer(workspaceId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  let changed = false;
  const nextAccounts = rt.state.accounts.map((acc) => {
    const hasCreds = hasSmtpCredentials(workspaceId, acc.id, acc.email);
    if (hasCreds && acc.health === 'needs_reauth') {
      changed = true;
      return {
        ...acc,
        health: 'healthy' as const,
        lastError: undefined,
      };
    }
    return acc;
  });

  if (changed) {
    rt.state = {
      ...rt.state,
      accounts: nextAccounts,
    };
    persistRuntime(rt);
    broadcastState(rt);
  }
  return rt.state;
}

export function getWorkspaceMemoryPrompt(workspaceId: string): string {
  const rt = getOrLoadRuntime(workspaceId);
  return formatWorkspaceMemoryContext(rt.state.aiMemories);
}

export function applyAgentMemoryUpdatesServer(
  workspaceId: string,
  updates: AgentMemoryUpdateInput[],
  source: 'auto' | 'manual' | 'chat' = 'auto',
): {
  aiMemories: AiMemoryItem[];
  savedItems: Array<{ id: string; category: AiMemoryCategory; fact: string }>;
  removedIds: string[];
} {
  const rt = getOrLoadRuntime(workspaceId);
  const existing = rt.state.aiMemories ?? [];
  const merged = mergeAiMemoryUpdates(existing, updates, source);
  rt.state.aiMemories = merged.nextMemories;
  if (merged.savedItems.length > 0 || merged.removedIds.length > 0) {
    persistRuntime(rt);
    broadcastState(rt);
  }
  return {
    aiMemories: rt.state.aiMemories,
    savedItems: merged.savedItems,
    removedIds: merged.removedIds,
  };
}

export function addOrUpdateWorkspaceMemoryServer(
  workspaceId: string,
  params: { id?: string; category?: string; fact: string; pinned?: boolean; source?: 'auto' | 'manual' | 'chat' },
): AiMemoryItem[] {
  const res = applyAgentMemoryUpdatesServer(
    workspaceId,
    [{ op: params.id ? 'update' : 'add', id: params.id, category: params.category, fact: params.fact, pinned: params.pinned }],
    params.source || 'manual',
  );
  return res.aiMemories;
}

export function togglePinWorkspaceMemoryServer(workspaceId: string, memoryId: string): AiMemoryItem[] {
  const rt = getOrLoadRuntime(workspaceId);
  rt.state.aiMemories = (rt.state.aiMemories ?? []).map((m) =>
    m.id === memoryId ? { ...m, pinned: !m.pinned, updatedAt: new Date().toISOString() } : m,
  );
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state.aiMemories;
}

export function deleteWorkspaceMemoryServer(workspaceId: string, memoryId: string): AiMemoryItem[] {
  const rt = getOrLoadRuntime(workspaceId);
  rt.state.aiMemories = (rt.state.aiMemories ?? []).filter((m) => m.id !== memoryId);
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state.aiMemories;
}

export function clearWorkspaceMemoriesServer(workspaceId: string): AiMemoryItem[] {
  const rt = getOrLoadRuntime(workspaceId);
  rt.state.aiMemories = [];
  persistRuntime(rt);
  broadcastState(rt);
  return [];
}

export function createWorkspaceChatSessionServer(
  workspaceId: string,
  title?: string,
): { session: AiChatSession; state: WorkspaceStateData } {
  const rt = getOrLoadRuntime(workspaceId);
  const now = new Date().toISOString();
  const session: AiChatSession = {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: String(title || 'New chat').trim().slice(0, 80) || 'New chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  const nextSessions = [session, ...(rt.state.chatSessions ?? [])].slice(0, 40);
  rt.state.chatSessions = nextSessions;
  rt.state.activeChatSessionId = session.id;
  rt.state.chatMessages = [];
  persistRuntime(rt);
  broadcastState(rt);
  return { session, state: rt.state };
}

export function selectWorkspaceChatSessionServer(
  workspaceId: string,
  sessionId: string,
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const found = (rt.state.chatSessions ?? []).find((s) => s.id === sessionId);
  if (!found) {
    throw new Error('Chat session not found.');
  }
  rt.state.activeChatSessionId = found.id;
  rt.state.chatMessages = found.messages;
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function renameWorkspaceChatSessionServer(
  workspaceId: string,
  sessionId: string,
  title: string,
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const cleanTitle = String(title || '').trim().slice(0, 80);
  if (!cleanTitle) throw new Error('Title cannot be empty.');
  rt.state.chatSessions = (rt.state.chatSessions ?? []).map((s) =>
    s.id === sessionId ? { ...s, title: cleanTitle, updatedAt: new Date().toISOString() } : s,
  );
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function deleteWorkspaceChatSessionServer(
  workspaceId: string,
  sessionId: string,
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const remaining = (rt.state.chatSessions ?? []).filter((s) => s.id !== sessionId);
  rt.state.chatSessions = remaining;
  if (rt.state.activeChatSessionId === sessionId) {
    const nextActive = remaining[0] ?? null;
    rt.state.activeChatSessionId = nextActive?.id ?? null;
    rt.state.chatMessages = nextActive?.messages ?? [];
  }
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

function isEmailDnc(rt: WorkspaceRuntime, email: string): boolean {
  const lower = email.trim().toLowerCase();
  return rt.state.dncList.some((d) => d.email.toLowerCase() === lower);
}

function getEligibleHealthyAccounts(rt: WorkspaceRuntime, allowedIds?: string[]): SenderAccount[] {
  const activeSmtp = new Set(getActiveSmtpAccountIds(rt.workspaceId));
  const activeEmails = new Set(getActiveSmtpAccountEmails(rt.workspaceId));
  const bypassHealth = Boolean(rt.state.settings.rotationRules?.bypassHealthCheck);
  const now = Date.now();
  const candidates = rt.state.accounts.filter((acc) => {
    if (allowedIds && allowedIds.length > 0 && !allowedIds.includes(acc.id)) return false;
    if (!activeSmtp.has(acc.id) && !activeEmails.has(acc.email.toLowerCase())) return false;
    if (acc.health === 'paused') return false;
    if (!bypassHealth) {
      if (acc.health === 'needs_reauth' || acc.health === 'rate_limited') return false;
      if (acc.health === 'cooldown' && acc.cooldownUntil && Date.parse(acc.cooldownUntil) > now) {
        return false;
      }
    }
    if (acc.sentToday >= acc.dailyLimit) return false;
    return true;
  });

  if (rt.state.settings.rotationRules?.rotationStrategy === 'lowest_daily_usage') {
    return [...candidates].sort((a, b) => a.sentToday - b.sentToday);
  }
  return candidates;
}

function pickSenderForJob(rt: WorkspaceRuntime, job: QueueJob): SenderAccount | null {
  const campaign = rt.state.campaigns.find((c) => c.id === job.campaignId);
  const eligible = getEligibleHealthyAccounts(rt, campaign?.senderAccountIds);
  if (eligible.length === 0) return null;

  if (job.pinnedSenderAccountId) {
    const pinned = eligible.find((a) => a.id === job.pinnedSenderAccountId);
    if (pinned) return pinned;
  }

  if (rt.state.settings.rotationRules?.rotationStrategy === 'lowest_daily_usage') {
    return eligible[0];
  }

  const idx = rt.rotationCursor % eligible.length;
  rt.rotationCursor = (idx + 1) % Math.max(1, eligible.length);
  return eligible[idx];
}

function recordSenderBounce(rt: WorkspaceRuntime, senderId: string, detail: string): void {
  const now = Date.now();
  const bypassHealth = Boolean(rt.state.settings.rotationRules?.bypassHealthCheck);
  const limit = rt.state.settings.rotationRules?.bouncesPerHourLimit || 3;
  rt.state.accounts = rt.state.accounts.map((acc) => {
    if (acc.id !== senderId) return acc;
    const winStart = acc.bounceWindowStartedAt ? Date.parse(acc.bounceWindowStartedAt) : 0;
    const withinHour = winStart && now - winStart < 3600_000;
    const nextCount = withinHour ? (acc.bounceCountHour || 0) + 1 : 1;
    const shouldPause = !bypassHealth && nextCount >= limit;
    if (shouldPause) {
      pushActivity(rt, {
        type: 'rotation',
        title: `Auto-paused ${acc.email}`,
        detail: `${nextCount} bounces in 1h exceeded threshold (${limit}/h). Cooldown activated for 60m.`,
        accountEmail: acc.email,
      });
    }
    return {
      ...acc,
      bounceCountHour: nextCount,
      bounceWindowStartedAt: withinHour ? acc.bounceWindowStartedAt : new Date().toISOString(),
      ...(shouldPause
        ? {
            health: 'cooldown' as const,
            cooldownUntil: new Date(now + 60 * 60_000).toISOString(),
            lastError: detail.slice(0, 180),
          }
        : {}),
    };
  });
}

async function notifyExternalAlerts(
  rt: WorkspaceRuntime,
  title: string,
  message: string,
  meta: Record<string, unknown>,
): Promise<void> {
  const notif = rt.state.settings.notifications;
  if (notif?.smsWebhookUrl && /^https?:\/\//i.test(notif.smsWebhookUrl.trim())) {
    try {
      await pushCrmWebhook(notif.smsWebhookUrl.trim(), 'dmail.alert', {
        title,
        message,
        phoneNumber: notif.phoneNumber || undefined,
        ...meta,
      });
    } catch {
      // non-fatal alert webhook failure
    }
  }
}

function reconcileCampaignCompletion(rt: WorkspaceRuntime): boolean {
  const engine = rt.state.engine ?? {
    queueStatus: 'idle',
    countdownSeconds: 0,
    activeSenderId: null,
    lastInboxSyncAt: null,
  };
  rt.state.engine = engine;
  rt.state.campaigns = rt.state.campaigns.map((c) => {
    if (c.status !== 'running') return c;
    const stillPending = rt.state.queueJobs.some(
      (j) => j.campaignId === c.id && (j.status === 'queued' || j.status === 'sending'),
    );
    return stillPending ? c : { ...c, status: 'completed' };
  });
  const activeCampIds = new Set(
    rt.state.campaigns
      .filter((c) => c.status === 'running' || c.status === 'scheduled')
      .map((c) => c.id),
  );
  const anyPending = rt.state.queueJobs.some(
    (j) => (j.status === 'queued' || j.status === 'sending') && activeCampIds.has(j.campaignId),
  );
  if (!anyPending && engine.queueStatus === 'running') {
    engine.queueStatus = 'idle';
    engine.countdownSeconds = 0;
    engine.activeSenderId = null;
    return true;
  }
  return !anyPending;
}

async function executeNextDueJob(rt: WorkspaceRuntime): Promise<void> {
  if (rt.isExecutingJob) return;
  const engine = rt.state.engine ?? {
    queueStatus: 'idle',
    countdownSeconds: 0,
    activeSenderId: null,
    lastInboxSyncAt: null,
  };
  rt.state.engine = engine;
  if (engine.queueStatus !== 'running') return;

  const now = Date.now();
  const totalSentToday = rt.state.accounts.reduce((sum, a) => sum + (a.sentToday || 0), 0);
  if (totalSentToday >= rt.state.settings.globalDailyCap) {
    rt.pausedByDailyCap = true;
    engine.queueStatus = 'paused';
    engine.countdownSeconds = 0;
    pushActivity(rt, {
      type: 'rotation',
      title: 'Daily global cap reached',
      detail: `Reached ${rt.state.settings.globalDailyCap} sends today. Paused until midnight UTC reset.`,
    });
    persistRuntime(rt);
    broadcastState(rt);
    return;
  }

  const nextJob = rt.state.queueJobs.find((j) => {
    if (j.status !== 'queued') return false;
    if (j.scheduledFor && Date.parse(j.scheduledFor) > now) return false;
    const camp = rt.state.campaigns.find((c) => c.id === j.campaignId);
    if (!camp || camp.status !== 'running') return false;
    if (!isWithinSendingWindow(camp.sendingWindow)) return false;
    return true;
  });

  if (!nextJob) {
    const queueIdle = reconcileCampaignCompletion(rt);
    if (queueIdle) {
      persistRuntime(rt);
      broadcastState(rt);
    } else {
      // Queued jobs exist for future follow-ups or outside sending window; poll cleanly instead of tight 1s loop
      engine.countdownSeconds = 15;
      broadcastTick(rt);
    }
    return;
  }

  // DNC check before consuming a sender
  if (isEmailDnc(rt, nextJob.contactEmail)) {
    rt.state.queueJobs = rt.state.queueJobs.map((j) =>
      j.id === nextJob.id ? { ...j, status: 'halted', error: 'Recipient on Do-Not-Contact list' } : j,
    );
    reconcileCampaignCompletion(rt);
    persistRuntime(rt);
    broadcastState(rt);
    return;
  }

  const sender = pickSenderForJob(rt, nextJob);
  if (!sender) {
    engine.countdownSeconds = 15;
    broadcastTick(rt);
    return;
  }

  rt.isExecutingJob = true;
  engine.activeSenderId = sender.id;
  rt.state.queueJobs = rt.state.queueJobs.map((j) =>
    j.id === nextJob.id ? { ...j, status: 'sending', senderEmail: sender.email } : j,
  );
  broadcastTick(rt);

  const contact = rt.state.contacts.find((c) => c.id === nextJob.contactId) ?? {
    id: nextJob.contactId,
    email: nextJob.contactEmail,
    first_name: nextJob.contactName.split(' ')[0] || 'there',
    company: nextJob.company,
    website: nextJob.website,
    custom_1: nextJob.custom_1,
    offer: nextJob.offer,
  };

  let subject = renderTemplateVariablesServer(nextJob.subjectTemplate, contact);
  let body = renderTemplateVariablesServer(nextJob.bodyTemplate, contact);
  const liveCampaign = rt.state.campaigns.find((c) => c.id === nextJob.campaignId);
  const shouldUseAiVariation = liveCampaign?.useAiVariation ?? nextJob.useAiVariation;

  const keys = loadWorkspaceApiKeys(rt.workspaceId);
  try {
    await runWithPersonalKeys(keys, async () => {
      if (shouldUseAiVariation) {
        try {
          const playbookContext = getActivePlaybookPromptContext('Cold Outreach');
          const memoryContext = formatWorkspaceMemoryContext(rt.state.aiMemories);
          const res = await runWithAiFailover({
            systemInstruction: [
              'Rewrite this cold outreach email so it reads like a sharp, real human sending a one-to-one note—natural contractions, varied sentence rhythm, fresh opening cadence—while preserving 100% of the core offer, facts, links, and call-to-action.',
              HUMAN_WRITING_CONSTITUTION,
              memoryContext,
              playbookContext,
              'Return JSON: { "subject": string, "body": string }.',
            ]
              .filter(Boolean)
              .join('\n\n'),
            prompt: [
              `Sender Name: ${sender.displayName || sender.email.split('@')[0]}`,
              `Recipient: ${contact.first_name} at ${contact.company}`,
              `Original Subject: ${subject}`,
              `Original Body:\n${body}`,
            ].join('\n'),
            expectJson: true,
            routing: rt.state.settings.aiRouting,
            geminiSchema: {
              type: Type.OBJECT,
              properties: {
                subject: { type: Type.STRING },
                body: { type: Type.STRING },
              },
              required: ['subject', 'body'],
            },
          });
          const parsed = parseAiJson<{ subject?: string; body?: string }>(res.text);
          if (parsed.subject?.trim()) subject = parsed.subject.trim();
          if (parsed.body?.trim()) body = polishHumanEmailCopy(parsed.body.trim(), sender.displayName);
        } catch {
          // Non-fatal: send clean personalized template if AI variation fails
        }
      }
      body = polishHumanEmailCopy(body, sender.displayName);

      // Gmail header-only mailto: List-Unsubscribe + clean plain-text opt-out line (no URL in body)
      const deliv = rt.state.settings.deliverability ?? DEFAULT_DELIVERABILITY;
      let finalBody = body;
      let listUnsubscribeUrl: string | undefined;
      if (deliv.includeUnsubscribeLink) {
        listUnsubscribeUrl = `mailto:${sender.email}?subject=Unsubscribe`;
        const rawLabel = (deliv.unsubscribeLabel || '').trim();
        const optOutLine =
          !rawLabel || rawLabel === LEGACY_UNSUB_LABEL ? DEFAULT_PLAIN_OPT_OUT : rawLabel;
        finalBody = `${finalBody.trimEnd()}\n\n---\n${optOutLine}`;
      }

      const sendResult = await sendViaSmtpAccount({
        workspaceId: rt.workspaceId,
        accountId: sender.id,
        senderEmail: sender.email,
        to: nextJob.contactEmail,
        subject,
        body: finalBody,
        threadId: contact && 'lastThreadId' in contact ? contact.lastThreadId : undefined,
        inReplyTo: contact && 'lastMessageId' in contact ? contact.lastMessageId : undefined,
        listUnsubscribeUrl,
      });

      const sentAt = new Date().toISOString();
      rt.state.queueJobs = rt.state.queueJobs.map((j) =>
        j.id === nextJob.id
          ? {
              ...j,
              status: 'sent',
              sentAt,
              senderEmail: sender.email,
              gmailThreadId: sendResult.threadId,
              gmailMessageId: sendResult.id,
              error: undefined,
            }
          : j,
      );

      // Update sender counters smoothly without halting mid-campaign for batch cooldowns
      rt.state.accounts = rt.state.accounts.map((acc) => {
        if (acc.id !== sender.id) return acc;
        const nextSent = acc.sentToday + 1;
        const nextBatch = acc.batchSentCount + 1;
        const batchThreshold = Math.max(1, acc.batchCap || rt.state.settings.globalBatchCap || 50);
        const hitBatch = nextBatch >= batchThreshold;
        return {
          ...acc,
          health: 'healthy' as const,
          cooldownUntil: undefined,
          lastError: undefined,
          sentToday: nextSent,
          batchSentCount: hitBatch ? 0 : nextBatch,
          lastSentAt: sentAt,
        };
      });

      // Update contact
      rt.state.contacts = rt.state.contacts.map((c) =>
        c.id === nextJob.contactId
          ? {
              ...c,
              assignedSenderAccountId: sender.id,
              lastThreadId: sendResult.threadId,
              lastMessageId: sendResult.id,
              lastContactedAt: sentAt,
            }
          : c,
      );

      // Record SentEmailRecord
      const sentRecord: SentEmailRecord = {
        id: `sent_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        gmailMessageId: sendResult.id,
        gmailThreadId: sendResult.threadId,
        toName: nextJob.contactName,
        toEmail: nextJob.contactEmail,
        company: nextJob.company,
        senderAccountId: sender.id,
        senderAccountEmail: sender.email,
        campaignId: nextJob.campaignId,
        campaignName: nextJob.campaignName,
        stepNumber: nextJob.stepNumber,
        variantUsed: nextJob.variantUsed,
        subject,
        body: finalBody,
        sentAt,
        source: 'campaign',
      };
      rt.state.sentMessages = [sentRecord, ...rt.state.sentMessages].slice(0, 1200);

      // Schedule follow-up step & update campaign stats
      const campaign = rt.state.campaigns.find((c) => c.id === nextJob.campaignId);
      if (campaign) {
        const nextStepNum = nextJob.stepNumber === 1 ? 2 : nextJob.stepNumber === 2 ? 3 : null;
        const nextStep = nextStepNum
          ? campaign.steps.find((s) => s.stepNumber === nextStepNum && s.enabled)
          : undefined;
        if (nextStep && nextStepNum) {
          const delayMs = Math.max(1, nextStep.delayDays || 3) * 86400_000;
          const useB =
            nextStep.variantB?.enabled &&
            Boolean(nextStep.variantB.subject?.trim()) &&
            Math.random() < 0.5;
          const followJob: QueueJob = {
            id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            campaignId: campaign.id,
            campaignName: campaign.name,
            contactId: nextJob.contactId,
            contactEmail: nextJob.contactEmail,
            contactName: nextJob.contactName,
            company: nextJob.company,
            website: nextJob.website,
            custom_1: nextJob.custom_1,
            offer: nextJob.offer,
            stepNumber: nextStepNum as 2 | 3,
            variantUsed: useB ? 'B' : 'A',
            pinnedSenderAccountId: sender.id,
            subjectTemplate: useB && nextStep.variantB ? nextStep.variantB.subject : nextStep.subject,
            bodyTemplate: useB && nextStep.variantB ? nextStep.variantB.body : nextStep.body,
            useAiVariation: campaign.useAiVariation,
            status: 'queued',
            scheduledFor: new Date(Date.now() + delayMs).toISOString(),
          };
          rt.state.queueJobs = [...rt.state.queueJobs, followJob];
        }

        const stillPending = rt.state.queueJobs.some(
          (j) => j.campaignId === campaign.id && (j.status === 'queued' || j.status === 'sending'),
        );
        rt.state.campaigns = rt.state.campaigns.map((c) => {
          if (c.id !== campaign.id) return c;
          const ab = c.abStats ?? { variantASent: 0, variantAReplied: 0, variantBSent: 0, variantBReplied: 0 };
          return {
            ...c,
            sentCount: c.sentCount + 1,
            status: stillPending ? c.status : 'completed',
            abStats: {
              ...ab,
              variantASent: ab.variantASent + (nextJob.variantUsed === 'B' ? 0 : 1),
              variantBSent: ab.variantBSent + (nextJob.variantUsed === 'B' ? 1 : 0),
            },
          };
        });
      }

      pushActivity(rt, {
        type: 'sent',
        title: `Sent Step ${nextJob.stepNumber} to ${nextJob.contactEmail}`,
        detail: `${subject} · via ${sender.email}`,
        accountEmail: sender.email,
        contactEmail: nextJob.contactEmail,
      });

      const effectiveMinDelay = Math.max(
        5,
        Number(campaign?.minDelaySec ?? rt.state.settings.minDelaySec) || 30,
      );
      const effectiveMaxDelay = Math.max(
        effectiveMinDelay,
        Number(campaign?.maxDelaySec ?? rt.state.settings.maxDelaySec) || 120,
      );
      const delay = randomBetween(effectiveMinDelay, effectiveMaxDelay);
      engine.countdownSeconds = delay;
      engine.activeSenderId = null;
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'SMTP delivery failed.';
    const isPermanentBounce =
      /550\s*5\.1\.1|553|user unknown|mailbox unavailable|recipient address rejected|does not exist/i.test(
        msg,
      );
    const isRevokedAuth = /invalid_grant|535|revoked|bad credentials|authentication failed/i.test(msg);
    const currentRetry = nextJob.retryCount || 0;

    if (!isPermanentBounce && !isRevokedAuth && currentRetry < 3) {
      const nextRetry = currentRetry + 1;
      rt.state.queueJobs = rt.state.queueJobs.map((j) =>
        j.id === nextJob.id
          ? {
              ...j,
              status: 'queued',
              retryCount: nextRetry,
              pinnedSenderAccountId: undefined,
              scheduledFor: new Date(Date.now() + 30_000 * nextRetry).toISOString(),
              error: `Retry ${nextRetry}/3 scheduled (${msg.slice(0, 100)})`,
            }
          : j,
      );
      pushActivity(rt, {
        type: 'rotation',
        title: `Auto-retrying send to ${nextJob.contactEmail}`,
        detail: `Transient delivery issue on ${sender.email}; rotating/retrying (attempt ${nextRetry}/3).`,
        accountEmail: sender.email,
        contactEmail: nextJob.contactEmail,
      });
    } else {
      rt.state.queueJobs = rt.state.queueJobs.map((j) =>
        j.id === nextJob.id ? { ...j, status: 'failed', error: msg } : j,
      );
      if (isRevokedAuth) {
        rt.state.accounts = rt.state.accounts.map((a) =>
          a.id === sender.id ? { ...a, health: 'needs_reauth', lastError: msg } : a,
        );
      } else if (isPermanentBounce) {
        recordSenderBounce(rt, sender.id, msg);
      }
    }
    engine.countdownSeconds = 10;
    engine.activeSenderId = null;
    reconcileCampaignCompletion(rt);
  } finally {
    rt.isExecutingJob = false;
    persistRuntime(rt);
    broadcastState(rt);
  }
}

export async function syncWorkspaceInboxServer(workspaceId: string): Promise<{
  newThreadsCount: number;
  autoClosedCount: number;
}> {
  const rt = getOrLoadRuntime(workspaceId);
  if (rt.isSyncingInbox) {
    return { newThreadsCount: 0, autoClosedCount: 0 };
  }
  const activeSmtp = new Set(getActiveSmtpAccountIds(workspaceId));
  const activeEmails = new Set(getActiveSmtpAccountEmails(workspaceId));
  const accounts = rt.state.accounts.filter(
    (a) =>
      (activeSmtp.has(a.id) || activeEmails.has(a.email.toLowerCase())) &&
      (a.provider === 'gmail_oauth' || Boolean(a.imapHost)),
  );
  if (accounts.length === 0) {
    rt.state.engine = {
      ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
      lastInboxSyncAt: new Date().toISOString(),
    };
    return { newThreadsCount: 0, autoClosedCount: 0 };
  }

  rt.isSyncingInbox = true;
  let newThreadsCount = 0;
  let autoClosedCount = 0;
  const keys = loadWorkspaceApiKeys(workspaceId);

  try {
    await runWithPersonalKeys(keys, async () => {
      for (const acc of accounts) {
        try {
          const messages = await fetchInboxMessagesViaImap(workspaceId, acc.id, 15, acc.email);
          for (const msg of messages) {
            if (msg.folder === 'sent') {
              const already = rt.state.sentMessages.some(
                (s) => s.gmailMessageId === msg.messageIdHeader || s.id === msg.id,
              );
              if (!already && msg.toEmail) {
                rt.state.sentMessages = [
                  {
                    id: msg.id,
                    gmailMessageId: msg.messageIdHeader,
                    gmailThreadId: msg.threadId,
                    toName: msg.toName || msg.toEmail,
                    toEmail: msg.toEmail,
                    company: '',
                    senderAccountId: acc.id,
                    senderAccountEmail: acc.email,
                    subject: msg.subject,
                    body: msg.body,
                    sentAt: msg.date,
                    source: 'imap_sent' as const,
                  },
                  ...rt.state.sentMessages,
                ].slice(0, 1200);
              }
              continue;
            }

            const msgKey = msg.messageIdHeader || msg.id;
            const duplicate = rt.state.inboxThreads.some(
              (t) =>
                (t.gmailMessageId && t.gmailMessageId === msgKey) ||
                (t.contactEmail.toLowerCase() === msg.fromEmail.toLowerCase() &&
                  t.receivedAt === msg.date &&
                  t.subject === msg.subject),
            );
            if (duplicate) continue;

            const isBounceDaemon =
              /mailer-daemon|postmaster@/i.test(msg.fromEmail) ||
              /delivery status notification|undeliverable|address rejected|550\s/i.test(
                `${msg.subject} ${msg.body}`,
              );

            if (isBounceDaemon) {
              const bouncedMatch = msg.body.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
              const bouncedEmail = bouncedMatch?.[0]?.toLowerCase();
              if (bouncedEmail && bouncedEmail !== acc.email.toLowerCase()) {
                recordSenderBounce(rt, acc.id, `Bounce notice for ${bouncedEmail}`);
                rt.state.contacts = rt.state.contacts.map((c) =>
                  c.email.toLowerCase() === bouncedEmail ? { ...c, status: 'bounced' } : c,
                );
                rt.state.queueJobs = rt.state.queueJobs.map((j) =>
                  j.contactEmail.toLowerCase() === bouncedEmail && j.status === 'queued'
                    ? { ...j, status: 'halted', error: 'Recipient hard bounced' }
                    : j,
                );
              }
              continue;
            }

            const contact = rt.state.contacts.find(
              (c) => c.email.toLowerCase() === msg.fromEmail.toLowerCase(),
            );
            const matchedSent = rt.state.sentMessages.find(
              (s) =>
                s.toEmail.toLowerCase() === msg.fromEmail.toLowerCase() ||
                (msg.threadId && s.gmailThreadId === msg.threadId),
            );

            // Drop random automated platform/SaaS/newsletter emails before classification
            if (
              isAutomatedPlatformEmail({
                fromEmail: msg.fromEmail,
                fromName: msg.fromName,
                subject: msg.subject,
                body: msg.body,
                hasMatchedSent: Boolean(matchedSent),
                isKnownContact: Boolean(contact),
              })
            ) {
              continue;
            }

            // Classify with deterministic mailto:/opt-out fast path + AI failover
            let category: ReplyCategory = 'Question';
            let confidence = 78;
            let reason = 'Inbound buyer reply awaiting triage.';
            let isUnsubscribe = false;
            let isMailtoHeaderUnsub = false;
            let suggestedReply = '';

            const subjectTrim = msg.subject.trim();
            const bodyTrim = msg.body.trim();
            const subjectUnsubMatch =
              /^(re:\s*)?(unsubscribe|opt[\s-]?out|remove(\s+me)?|stop)(\b|$)/i.test(subjectTrim) ||
              /\b(unsubscribe request|unsubscribe from|auto-?unsubscribe)\b/i.test(subjectTrim);
            const bodyShortOptOut =
              bodyTrim.length <= 160 &&
              /^(unsubscribe|stop|remove(\s+me)?(\s+from\s+(this\s+)?list)?|opt[\s-]?out|take me off(\s+your\s+list)?|do not (contact|email)|don't email)(\.|!|,|\s|$)/i.test(
                bodyTrim,
              );
            const gmailAutoUnsubBody =
              /automatically generated by gmail|clicked unsubscribe|unsubscribe request/i.test(bodyTrim) &&
              /unsubscribe|opt[\s-]?out/i.test(`${subjectTrim} ${bodyTrim}`);

            if (subjectUnsubMatch || gmailAutoUnsubBody || bodyShortOptOut) {
              isMailtoHeaderUnsub = subjectUnsubMatch || gmailAutoUnsubBody;
              isUnsubscribe = true;
              category = 'Not now';
              confidence = 99;
              reason = isMailtoHeaderUnsub
                ? 'Unsubscribed via Gmail List-Unsubscribe mailto: header.'
                : 'Replied with explicit opt-out / stop request.';
              suggestedReply = '';
            } else {
              try {
                const playbookContext = getActivePlaybookPromptContext();
                const memoryContext = formatWorkspaceMemoryContext(rt.state.aiMemories);
                const bookingUrl = rt.state.settings.autoCloser?.bookingUrl?.trim();
                const aiRes = await runWithAiFailover({
                  systemInstruction: [
                    `Classify the B2B email reply strictly as one of: "Interested", "Meeting", "Question", "Not now", or "Bounce/Auto-Reply". For suggestedReply, write like a real thoughtful human colleague replying directly—under 80 words, plain-spoken, warm, direct next step${bookingUrl ? ` (include booking link ${bookingUrl} naturally when helpful)` : ''}.`,
                    HUMAN_WRITING_CONSTITUTION,
                    memoryContext,
                    playbookContext,
                    'Return JSON: { "category": string, "confidence": integer 1-100, "reason": string, "isUnsubscribeOrOptOut": boolean, "suggestedReply": string }.',
                  ]
                    .filter(Boolean)
                    .join('\n\n'),
                  prompt: [
                    `Sender Identity: ${acc.displayName || acc.email.split('@')[0]} <${acc.email}>`,
                    `Prospect: ${msg.fromName} <${msg.fromEmail}> (${contact?.company || 'Unknown company'})`,
                    `Subject: ${msg.subject}`,
                    `Original sent:\n${(matchedSent?.body || '').slice(0, 600)}`,
                    '',
                    `Incoming Reply:\n${msg.body.slice(0, 3000)}`,
                  ].join('\n'),
                  expectJson: true,
                  routing: rt.state.settings.aiRouting,
                  geminiSchema: {
                    type: Type.OBJECT,
                    properties: {
                      category: { type: Type.STRING },
                      confidence: { type: Type.INTEGER },
                      reason: { type: Type.STRING },
                      isUnsubscribeOrOptOut: { type: Type.BOOLEAN },
                      suggestedReply: { type: Type.STRING },
                    },
                    required: ['category', 'confidence', 'reason', 'isUnsubscribeOrOptOut', 'suggestedReply'],
                  },
                });
                const parsed = parseAiJson<{
                  category?: string;
                  confidence?: number;
                  reason?: string;
                  isUnsubscribeOrOptOut?: boolean;
                  suggestedReply?: string;
                }>(aiRes.text);
                category = normalizeReplyCategory(parsed.category);
                confidence = Math.min(100, Math.max(1, Math.round(Number(parsed.confidence) || 80)));
                reason = String(parsed.reason || reason);
                isUnsubscribe = Boolean(parsed.isUnsubscribeOrOptOut);
                suggestedReply = polishHumanEmailCopy(String(parsed.suggestedReply || '').trim(), acc.displayName);
              } catch {
                // Lightweight keyword fallback if AI unavailable
                const combined = `${msg.subject}\n${msg.body}`.toLowerCase();
                if (/\b(out of office|auto-reply|automatic reply|on vacation|away from (my )?desk)\b/.test(combined)) {
                  category = 'Bounce/Auto-Reply';
                  confidence = 92;
                } else if (/\b(unsubscribe|stop|remove me|opt out|not interested)\b/.test(combined)) {
                  category = 'Not now';
                  isUnsubscribe = /\b(unsubscribe|stop|remove me|opt out)\b/.test(combined);
                } else if (/\b(calendar|book|tuesday|wednesday|thursday|monday|friday|slot|meet|call at)\b/.test(combined)) {
                  category = 'Meeting';
                  confidence = 88;
                } else if (/\b(yes|interested|sounds good|send over|love to|keen|let's talk)\b/.test(combined)) {
                  category = 'Interested';
                  confidence = 86;
                }
              }
            }

            if (category === 'Bounce/Auto-Reply') {
              continue;
            }

            if (isUnsubscribe && rt.state.settings.autoHaltOnOptOut) {
              if (!isEmailDnc(rt, msg.fromEmail)) {
                rt.state.dncList = [
                  {
                    email: msg.fromEmail.toLowerCase(),
                    reason: isMailtoHeaderUnsub
                      ? 'Unsubscribed via Gmail mailto: header'
                      : 'Replied with unsubscribe / opt-out intent',
                    addedAt: new Date().toISOString(),
                    source: isMailtoHeaderUnsub ? 'unsubscribe_link' : 'auto_reply',
                  },
                  ...rt.state.dncList,
                ];
              }
              rt.state.queueJobs = rt.state.queueJobs.map((j) =>
                j.contactEmail.toLowerCase() === msg.fromEmail.toLowerCase() && j.status === 'queued'
                  ? { ...j, status: 'halted', error: 'Recipient opted out in reply' }
                  : j,
              );
            } else {
              // Stop scheduled follow-ups since prospect replied
              rt.state.queueJobs = rt.state.queueJobs.map((j) =>
                j.contactEmail.toLowerCase() === msg.fromEmail.toLowerCase() && j.status === 'queued'
                  ? { ...j, status: 'halted', error: 'Prospect replied to thread' }
                  : j,
              );
            }

            if (contact) {
              rt.state.contacts = rt.state.contacts.map((c) =>
                c.id === contact.id
                  ? {
                      ...c,
                      status: isUnsubscribe ? 'unsubscribed' : 'replied',
                      lastThreadId: msg.threadId,
                    }
                  : c,
              );
            }

            if (matchedSent?.campaignId) {
              rt.state.campaigns = rt.state.campaigns.map((c) => {
                if (c.id !== matchedSent.campaignId) return c;
                const ab = c.abStats ?? {
                  variantASent: c.sentCount,
                  variantAReplied: 0,
                  variantBSent: 0,
                  variantBReplied: 0,
                };
                return {
                  ...c,
                  repliedCount: c.repliedCount + 1,
                  abStats: {
                    ...ab,
                    variantAReplied: ab.variantAReplied + (matchedSent.variantUsed === 'B' ? 0 : 1),
                    variantBReplied: ab.variantBReplied + (matchedSent.variantUsed === 'B' ? 1 : 0),
                  },
                };
              });
            }

            const newThread: InboxThread = {
              id: `thr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              gmailMessageId: msgKey,
              gmailThreadId: msg.threadId,
              inReplyToHeader: msg.messageIdHeader || msg.threadId,
              contactId: contact?.id || `ext_${msg.fromEmail}`,
              contactName: contact ? `${contact.first_name} ${contact.last_name || ''}`.trim() : msg.fromName,
              contactRole: contact?.role,
              contactEmail: msg.fromEmail,
              company: contact?.company || msg.fromEmail.split('@')[1] || '',
              companyWebsite: contact?.website,
              companyLocation: contact?.location,
              senderAccountId: acc.id,
              senderAccountEmail: acc.email,
              campaignId: matchedSent?.campaignId,
              campaignName: matchedSent?.campaignName,
              stepNumber: matchedSent?.stepNumber,
              variantUsed: matchedSent?.variantUsed,
              subject: msg.subject,
              originalSentBody: matchedSent?.body || '',
              originalSentAt: matchedSent?.sentAt,
              replyBody: msg.body,
              receivedAt: msg.date,
              unread: msg.unread,
              category,
              confidence,
              classificationReason: reason,
              suggestedReply,
            };

            // 24/7 Confidence-Gated Auto-Closer for Interested / Meeting
            const ac = rt.state.settings.autoCloser ?? DEFAULT_AUTO_CLOSER;
            const isHot = category === 'Interested' || category === 'Meeting';
            if (
              ac.enabled &&
              ac.mode === 'auto_send_hot_buyers' &&
              isHot &&
              confidence >= (ac.minConfidence || 85) &&
              !isUnsubscribe &&
              suggestedReply
            ) {
              try {
                const replySubject = newThread.subject.toLowerCase().startsWith('re:')
                  ? newThread.subject
                  : `Re: ${newThread.subject}`;
                const sentAuto = await sendViaSmtpAccount({
                  workspaceId,
                  accountId: acc.id,
                  senderEmail: acc.email,
                  to: newThread.contactEmail,
                  subject: replySubject,
                  body: suggestedReply,
                  threadId: newThread.gmailThreadId,
                  inReplyTo: newThread.inReplyToHeader,
                });
                const repliedAt = new Date().toISOString();
                newThread.repliedBack = true;
                newThread.repliedBackAt = repliedAt;
                newThread.repliedBackBody = suggestedReply;
                newThread.autoClosedByAi = true;
                newThread.repliedByTag = 'Replied by Dmail';
                newThread.unread = false;

                rt.state.sentMessages = [
                  {
                    id: `auto_${Date.now()}`,
                    gmailMessageId: sentAuto.id,
                    gmailThreadId: sentAuto.threadId,
                    toName: newThread.contactName,
                    toEmail: newThread.contactEmail,
                    company: newThread.company,
                    senderAccountId: acc.id,
                    senderAccountEmail: acc.email,
                    campaignId: newThread.campaignId,
                    campaignName: newThread.campaignName,
                    subject: replySubject,
                    body: suggestedReply,
                    sentAt: repliedAt,
                    source: 'auto_closer' as const,
                  },
                  ...rt.state.sentMessages,
                ].slice(0, 1200);

                const awayEntry: AwayAutoReplyItem = {
                  id: `away_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                  timestamp: repliedAt,
                  contactName: newThread.contactName,
                  company: newThread.company,
                  contactEmail: newThread.contactEmail,
                  threadId: newThread.id,
                  summary: reason,
                  confidence,
                  repliedByTag: 'Replied by Dmail',
                };
                rt.state.awayAutoReplies = [awayEntry, ...(rt.state.awayAutoReplies ?? [])].slice(0, 50);
                autoClosedCount++;

                pushActivity(rt, {
                  type: 'hot_buyer',
                  title: `Replied by Dmail · ${newThread.contactName}`,
                  detail: `Auto-closed ${category} (${confidence}% confidence): ${reason}`,
                  accountEmail: acc.email,
                  contactEmail: newThread.contactEmail,
                });
              } catch {
                // Leave as draft for human review if send fails
              }
            } else {
              pushActivity(rt, {
                type: isHot ? 'hot_buyer' : 'reply',
                title: `${category} · ${newThread.contactName}`,
                detail: msg.snippet || reason,
                accountEmail: acc.email,
                contactEmail: newThread.contactEmail,
              });
            }

            rt.state.inboxThreads = [newThread, ...rt.state.inboxThreads];
            newThreadsCount++;

            // CRM webhook push & phone/SMS alert webhook
            const wh = rt.state.settings.webhooks;
            if (wh?.enabled && wh.url && (wh.pushAllReplies || (wh.pushHotBuyers && isHot))) {
              void pushCrmWebhook(wh.url, isHot ? 'dmail.hot_buyer' : 'dmail.reply', {
                threadId: newThread.id,
                category,
                confidence,
                contactName: newThread.contactName,
                contactEmail: newThread.contactEmail,
                company: newThread.company,
                replyBody: newThread.replyBody,
                autoReplied: Boolean(newThread.repliedByTag),
              }).catch(() => {});
            }

            if (isHot || !rt.state.settings.notifications?.notifyOnHotBuyerOnly) {
              void notifyExternalAlerts(
                rt,
                `${category} from ${newThread.contactName}`,
                msg.snippet || reason,
                { contactEmail: newThread.contactEmail, company: newThread.company },
              );
            }
          }
        } catch (accErr: unknown) {
          if (accErr instanceof SmtpServiceError && accErr.status === 401) {
            rt.state.accounts = rt.state.accounts.map((a) =>
              a.id === acc.id
                ? { ...a, health: 'needs_reauth', lastError: accErr.message.slice(0, 180) }
                : a,
            );
            persistRuntime(rt);
            broadcastState(rt);
          }
          // Non-fatal single-account sync failure
        }
      }
    });

    rt.state.engine = {
      ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
      lastInboxSyncAt: new Date().toISOString(),
    };
    if (newThreadsCount > 0 || autoClosedCount > 0) {
      persistRuntime(rt);
      broadcastState(rt);
    } else {
      broadcastTick(rt);
    }
    return { newThreadsCount, autoClosedCount };
  } finally {
    rt.isSyncingInbox = false;
  }
}

export async function runAutoCloserServer(workspaceId: string): Promise<number> {
  const rt = getOrLoadRuntime(workspaceId);
  const ac = rt.state.settings.autoCloser ?? DEFAULT_AUTO_CLOSER;
  const activeSmtp = new Set(getActiveSmtpAccountIds(workspaceId));
  const activeEmails = new Set(getActiveSmtpAccountEmails(workspaceId));
  let sentCount = 0;

  for (const thread of rt.state.inboxThreads) {
    if (thread.isAutomatedPlatform || thread.repliedBack || thread.won || thread.snoozedUntil) continue;
    const isHot =
      thread.category === 'Interested' ||
      thread.category === 'Meeting' ||
      thread.category === 'Hot Buyer / Interested';
    if (!isHot || thread.confidence < (ac.minConfidence || 85)) continue;
    const hasCreds =
      activeSmtp.has(thread.senderAccountId) ||
      activeEmails.has(thread.senderAccountEmail.toLowerCase());
    if (!thread.suggestedReply.trim() || !hasCreds) continue;
    if (isEmailDnc(rt, thread.contactEmail)) continue;

    try {
      const replySubject = thread.subject.toLowerCase().startsWith('re:')
        ? thread.subject
        : `Re: ${thread.subject}`;
      const res = await sendViaSmtpAccount({
        workspaceId,
        accountId: thread.senderAccountId,
        senderEmail: thread.senderAccountEmail,
        to: thread.contactEmail,
        subject: replySubject,
        body: thread.suggestedReply,
        threadId: thread.gmailThreadId,
        inReplyTo: thread.inReplyToHeader,
      });
      const now = new Date().toISOString();
      thread.repliedBack = true;
      thread.repliedBackAt = now;
      thread.repliedBackBody = thread.suggestedReply;
      thread.autoClosedByAi = true;
      thread.repliedByTag = 'Replied by Dmail';
      thread.unread = false;

      rt.state.sentMessages = [
        {
          id: `auto_${Date.now()}_${sentCount}`,
          gmailMessageId: res.id,
          gmailThreadId: res.threadId,
          toName: thread.contactName,
          toEmail: thread.contactEmail,
          company: thread.company,
          senderAccountId: thread.senderAccountId,
          senderAccountEmail: thread.senderAccountEmail,
          campaignId: thread.campaignId,
          campaignName: thread.campaignName,
          subject: replySubject,
          body: thread.suggestedReply,
          sentAt: now,
          source: 'auto_closer' as const,
        },
        ...rt.state.sentMessages,
      ].slice(0, 1200);

      rt.state.awayAutoReplies = [
        {
          id: `away_${Date.now()}_${sentCount}`,
          timestamp: now,
          contactName: thread.contactName,
          company: thread.company,
          contactEmail: thread.contactEmail,
          threadId: thread.id,
          summary: thread.classificationReason,
          confidence: thread.confidence,
          repliedByTag: 'Replied by Dmail' as const,
        },
        ...(rt.state.awayAutoReplies ?? []),
      ].slice(0, 50);
      sentCount++;
    } catch {
      // skip failing single send
    }
  }

  if (sentCount > 0) {
    persistRuntime(rt);
    broadcastState(rt);
  }
  return sentCount;
}

export async function followUpQuietLeadsServer(
  workspaceId: string,
  daysThreshold?: number,
): Promise<number> {
  const rt = getOrLoadRuntime(workspaceId);
  const days = daysThreshold ?? rt.state.settings.autoCloser?.autoFollowUpQuietDays ?? 4;
  const cutoff = Date.now() - Math.max(1, days) * 86400_000;
  const activeSmtp = new Set(getActiveSmtpAccountIds(workspaceId));
  if (activeSmtp.size === 0) return 0;

  const repliedEmails = new Set(rt.state.inboxThreads.map((t) => t.contactEmail.toLowerCase()));
  const queuedEmails = new Set(
    rt.state.queueJobs.filter((j) => j.status === 'queued').map((j) => j.contactEmail.toLowerCase()),
  );
  const alreadyBumpedRecently = new Set(
    rt.state.sentMessages
      .filter((s) => s.source === 'quiet_followup' && Date.parse(s.sentAt) > cutoff)
      .map((s) => s.toEmail.toLowerCase()),
  );

  // Pick oldest eligible silent outbound leads (max 5 per sweep to keep reputation natural)
  const candidates = rt.state.sentMessages.filter((s) => {
    const email = s.toEmail.toLowerCase();
    if (s.source === 'warmup' || s.source === 'quiet_followup') return false;
    if (Date.parse(s.sentAt) > cutoff) return false;
    if (repliedEmails.has(email) || queuedEmails.has(email) || alreadyBumpedRecently.has(email)) return false;
    if (isEmailDnc(rt, email)) return false;
    if (!activeSmtp.has(s.senderAccountId)) return false;
    return true;
  });

  const keys = loadWorkspaceApiKeys(workspaceId);
  let sentCount = 0;

  await runWithPersonalKeys(keys, async () => {
    for (const orig of candidates.slice(0, 5)) {
      if (alreadyBumpedRecently.has(orig.toEmail.toLowerCase())) continue;
      alreadyBumpedRecently.add(orig.toEmail.toLowerCase());

      const senderAccount = rt.state.accounts.find((a) => a.id === orig.senderAccountId);
      const senderFirst = senderAccount?.displayName?.split(/\s+/)[0] || '';
      let bumpBody = `Hi ${orig.toName.split(' ')[0] || 'there'},\n\nWanted to float one quick thought back up for ${orig.company || 'your team'}. Happy to send over a quick 2-line breakdown if it's useful right now, or just let me know if timing is off.\n\n${senderFirst || 'Best'}`;
      try {
        const playbook = getActivePlaybookPromptContext('Value-Add Follow-Up');
        const memoryContext = formatWorkspaceMemoryContext(rt.state.aiMemories);
        const aiRes = await runWithAiFailover({
          systemInstruction: [
            'Write a natural 2–3 sentence 4-day silent-lead follow-up email that brings a grounded point of value instead of nagging ("just checking in" / "bumping this"). Keep it under 60 words and sound like a real human.',
            HUMAN_WRITING_CONSTITUTION,
            memoryContext,
            playbook,
          ]
            .filter(Boolean)
            .join('\n\n'),
          prompt: `Sender: ${senderAccount?.displayName || orig.senderAccountEmail}\nProspect: ${orig.toName} at ${orig.company}\nOriginal Subject: ${orig.subject}\nOriginal Email:\n${orig.body.slice(0, 800)}`,
          expectJson: false,
          routing: rt.state.settings.aiRouting,
        });
        if (aiRes.text.trim()) {
          bumpBody = polishHumanEmailCopy(aiRes.text.trim(), senderAccount?.displayName);
        }
      } catch {
        // use clean fallback
      }

      try {
        const subject = orig.subject.toLowerCase().startsWith('re:') ? orig.subject : `Re: ${orig.subject}`;
        const deliv = rt.state.settings.deliverability ?? DEFAULT_DELIVERABILITY;
        let finalBumpBody = bumpBody;
        let listUnsubscribeUrl: string | undefined;
        if (deliv.includeUnsubscribeLink && orig.senderAccountEmail) {
          listUnsubscribeUrl = `mailto:${orig.senderAccountEmail}?subject=Unsubscribe`;
          const rawLabel = (deliv.unsubscribeLabel || '').trim();
          const optOutLine =
            !rawLabel || rawLabel === LEGACY_UNSUB_LABEL ? DEFAULT_PLAIN_OPT_OUT : rawLabel;
          finalBumpBody = `${finalBumpBody.trimEnd()}\n\n---\n${optOutLine}`;
        }
        const sendRes = await sendViaSmtpAccount({
          workspaceId,
          accountId: orig.senderAccountId,
          senderEmail: orig.senderAccountEmail,
          to: orig.toEmail,
          subject,
          body: finalBumpBody,
          threadId: orig.gmailThreadId,
          inReplyTo: orig.gmailMessageId,
          listUnsubscribeUrl,
        });
        const now = new Date().toISOString();
        rt.state.sentMessages = [
          {
            id: `quiet_${Date.now()}_${sentCount}`,
            gmailMessageId: sendRes.id,
            gmailThreadId: sendRes.threadId,
            toName: orig.toName,
            toEmail: orig.toEmail,
            company: orig.company,
            senderAccountId: orig.senderAccountId,
            senderAccountEmail: orig.senderAccountEmail,
            campaignId: orig.campaignId,
            campaignName: orig.campaignName,
            subject,
            body: finalBumpBody,
            sentAt: now,
            source: 'quiet_followup' as const,
          },
          ...rt.state.sentMessages,
        ].slice(0, 1200);
        pushActivity(rt, {
          type: 'followup_scheduled',
          title: `4-day quiet follow-up sent to ${orig.toEmail}`,
          detail: subject,
          accountEmail: orig.senderAccountEmail,
          contactEmail: orig.toEmail,
        });
        sentCount++;
      } catch {
        // skip failing lead
      }
    }
  });

  if (sentCount > 0) {
    persistRuntime(rt);
    broadcastState(rt);
  }
  return sentCount;
}

export function launchCampaignServer(
  workspaceId: string,
  campaignId: string,
  scheduledStartAt?: string,
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const campaign = rt.state.campaigns.find((c) => c.id === campaignId);
  if (!campaign) throw new Error('Campaign not found.');

  const step1 = campaign.steps.find((s) => s.stepNumber === 1 && s.enabled) ?? campaign.steps[0];
  if (!step1) throw new Error('Campaign has no active steps.');

  const eligibleContacts = rt.state.contacts.filter((c) => {
    if (!campaign.contactIds.includes(c.id)) return false;
    if (c.status !== 'active') return false;
    if (isEmailDnc(rt, c.email)) return false;
    return true;
  });

  if (eligibleContacts.length === 0) {
    throw new Error('No active non-DNC contacts selected for this campaign.');
  }

  const existingJobContactIds = new Set(
    rt.state.queueJobs
      .filter(
        (j) =>
          j.campaignId === campaign.id &&
          (j.status === 'queued' || j.status === 'sending' || j.status === 'sent'),
      )
      .map((j) => j.contactId),
  );

  const contactsToQueue = eligibleContacts.filter((c) => !existingJobContactIds.has(c.id));

  const isFuture = scheduledStartAt && Date.parse(scheduledStartAt) > Date.now() + 5000;
  const newJobs: QueueJob[] = contactsToQueue.map((c, idx) => {
    const useB =
      step1.variantB?.enabled &&
      Boolean(step1.variantB.subject?.trim()) &&
      idx % 2 === 1;
    return {
      id: `job_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
      campaignId: campaign.id,
      campaignName: campaign.name,
      contactId: c.id,
      contactEmail: c.email,
      contactName: `${c.first_name} ${c.last_name || ''}`.trim() || c.email,
      company: c.company,
      website: c.website,
      custom_1: c.custom_1,
      offer: c.offer,
      stepNumber: 1,
      variantUsed: useB ? 'B' : 'A',
      subjectTemplate: useB && step1.variantB ? step1.variantB.subject : step1.subject,
      bodyTemplate: useB && step1.variantB ? step1.variantB.body : step1.body,
      useAiVariation: campaign.useAiVariation,
      status: 'queued',
      scheduledFor: isFuture ? scheduledStartAt : undefined,
    };
  });

  if (newJobs.length === 0) {
    const hasPendingExisting = rt.state.queueJobs.some(
      (j) => j.campaignId === campaign.id && (j.status === 'queued' || j.status === 'sending'),
    );
    if (!hasPendingExisting) {
      throw new Error('All active contacts in this campaign have already been queued or contacted.');
    }
  }

  rt.state.queueJobs = [...rt.state.queueJobs, ...newJobs];
  rt.state.campaigns = rt.state.campaigns.map((c) =>
    c.id === campaignId
      ? {
          ...c,
          status: isFuture ? 'scheduled' : 'running',
          scheduledStartAt: isFuture ? scheduledStartAt : undefined,
        }
      : c,
  );

  rt.pausedByDailyCap = false;
  rt.state.engine = {
    ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
    queueStatus: 'running',
    countdownSeconds: isFuture ? 0 : 2,
  };

  pushActivity(rt, {
    type: 'sent',
    title: `${isFuture ? 'Scheduled' : 'Launched'} "${campaign.name}"`,
    detail: `Queued ${newJobs.length} recipients across ${campaign.senderAccountIds.length} senders.`,
  });

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function pauseCampaignServer(workspaceId: string, campaignId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  rt.state.campaigns = rt.state.campaigns.map((c) =>
    c.id === campaignId ? { ...c, status: 'paused' } : c,
  );
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function resumeCampaignServer(workspaceId: string, campaignId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  rt.pausedByDailyCap = false;
  rt.state.campaigns = rt.state.campaigns.map((c) =>
    c.id === campaignId ? { ...c, status: 'running' } : c,
  );
  rt.state.engine = {
    ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
    queueStatus: 'running',
    countdownSeconds: 2,
  };
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function retryCampaignFailedJobsServer(workspaceId: string, campaignId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  let requeued = 0;
  rt.state.queueJobs = rt.state.queueJobs.map((j) => {
    if (j.campaignId === campaignId && (j.status === 'failed' || j.status === 'halted') && !isEmailDnc(rt, j.contactEmail)) {
      requeued++;
      return {
        ...j,
        status: 'queued' as const,
        error: undefined,
        scheduledFor: undefined,
      };
    }
    return j;
  });
  if (requeued > 0) {
    rt.state.campaigns = rt.state.campaigns.map((c) =>
      c.id === campaignId && c.status !== 'paused' ? { ...c, status: 'running' } : c,
    );
    const camp = rt.state.campaigns.find((c) => c.id === campaignId);
    if (camp?.status === 'running') {
      rt.pausedByDailyCap = false;
      rt.state.engine = {
        ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
        queueStatus: 'running',
        countdownSeconds: 2,
      };
    }
    pushActivity(rt, {
      type: 'rotation',
      title: `Requeued ${requeued} failed job(s)`,
      detail: `Retrying failed deliveries for campaign "${camp?.name || campaignId}".`,
    });
    persistRuntime(rt);
    broadcastState(rt);
  }
  return rt.state;
}

export function toggleQueueServer(workspaceId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  rt.pausedByDailyCap = false;
  const engine = rt.state.engine ?? {
    queueStatus: 'idle',
    countdownSeconds: 0,
    activeSenderId: null,
    lastInboxSyncAt: null,
  };
  if (engine.queueStatus === 'running') {
    engine.queueStatus = 'paused';
    engine.countdownSeconds = 0;
  } else {
    const hasQueued = rt.state.queueJobs.some((j) => j.status === 'queued');
    engine.queueStatus = hasQueued ? 'running' : 'idle';
    engine.countdownSeconds = hasQueued ? 2 : 0;
  }
  rt.state.engine = engine;
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function clearCompletedQueueServer(workspaceId: string): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  rt.state.queueJobs = rt.state.queueJobs.filter((j) => j.status === 'queued' || j.status === 'sending');
  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function queueCustomEmailsServer(
  workspaceId: string,
  params: {
    items: Array<{
      email: string;
      first_name?: string;
      company?: string;
      subject: string;
      body: string;
    }>;
    campaignName?: string;
    senderAccountIds?: string[];
    scheduleAt?: string;
    launchImmediately?: boolean;
  },
): { state: WorkspaceStateData; campaignId: string; queuedCount: number; skippedCount: number } {
  const rt = getOrLoadRuntime(workspaceId);
  const campaignId = `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const name = params.campaignName?.trim() || `Direct Batch (${new Date().toLocaleDateString()})`;
  const bypassHealth = Boolean(rt.state.settings.rotationRules?.bypassHealthCheck);
  const senderIds =
    params.senderAccountIds && params.senderAccountIds.length > 0
      ? params.senderAccountIds
      : rt.state.accounts
          .filter((a) => (bypassHealth ? a.health !== 'paused' : a.health === 'healthy'))
          .map((a) => a.id);

  let queuedCount = 0;
  let skippedCount = 0;
  const newJobs: QueueJob[] = [];
  const contactIds: string[] = [];

  for (const item of params.items) {
    const email = String(item.email || '').trim().toLowerCase();
    if (!email || isEmailDnc(rt, email)) {
      skippedCount++;
      continue;
    }
    let contact = rt.state.contacts.find((c) => c.email.toLowerCase() === email);
    if (!contact) {
      contact = {
        id: `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        email,
        first_name: item.first_name?.trim() || email.split('@')[0] || 'there',
        company: item.company?.trim() || email.split('@')[1]?.split('.')[0] || 'Team',
        website: '',
        custom_1: '',
        lead_source: 'Ask Dmail',
        industry: '',
        location: '',
        enriched_data: {},
        status: 'active',
        createdAt: new Date().toISOString(),
      };
      rt.state.contacts = [contact, ...rt.state.contacts];
    }
    contactIds.push(contact.id);
    newJobs.push({
      id: `job_${Date.now()}_${queuedCount}_${Math.random().toString(36).slice(2, 5)}`,
      campaignId,
      campaignName: name,
      contactId: contact.id,
      contactEmail: contact.email,
      contactName: `${contact.first_name} ${contact.last_name || ''}`.trim(),
      company: contact.company,
      website: contact.website,
      custom_1: contact.custom_1,
      stepNumber: 1,
      variantUsed: 'A',
      subjectTemplate: item.subject,
      bodyTemplate: item.body,
      useAiVariation: false,
      status: 'queued',
      scheduledFor: params.scheduleAt,
    });
    queuedCount++;
  }

  const campaign: Campaign = {
    id: campaignId,
    name,
    status: params.launchImmediately === false ? 'paused' : params.scheduleAt ? 'scheduled' : 'running',
    scheduledStartAt: params.scheduleAt,
    senderAccountIds: senderIds,
    contactIds,
    useAiVariation: false,
    steps: [
      {
        stepNumber: 1,
        delayDays: 0,
        subject: params.items[0]?.subject || '',
        body: params.items[0]?.body || '',
        enabled: true,
      },
    ],
    sentCount: 0,
    repliedCount: 0,
    createdAt: new Date().toISOString(),
  };

  rt.state.campaigns = [campaign, ...rt.state.campaigns];
  rt.state.queueJobs = [...rt.state.queueJobs, ...newJobs];
  if (params.launchImmediately !== false && queuedCount > 0) {
    rt.pausedByDailyCap = false;
    rt.state.engine = {
      ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
      queueStatus: 'running',
      countdownSeconds: 2,
    };
  }
  persistRuntime(rt);
  broadcastState(rt);
  return { state: rt.state, campaignId, queuedCount, skippedCount };
}

export async function sendInboxReplyServer(
  workspaceId: string,
  threadId: string,
  body: string,
): Promise<WorkspaceStateData> {
  const rt = getOrLoadRuntime(workspaceId);
  const thread = rt.state.inboxThreads.find((t) => t.id === threadId);
  if (!thread) throw new Error('Thread not found.');

  // Resolve exact sender or active vault fallback so renamed/reconnected senders never fail unnecessarily
  const resolvedSender =
    rt.state.accounts.find(
      (a) =>
        (a.id === thread.senderAccountId ||
          a.email.toLowerCase() === thread.senderAccountEmail.toLowerCase()) &&
        hasSmtpCredentials(workspaceId, a.id, a.email),
    ) ??
    rt.state.accounts.find((a) => hasSmtpCredentials(workspaceId, a.id, a.email)) ??
    rt.state.accounts.find(
      (a) =>
        a.id === thread.senderAccountId ||
        a.email.toLowerCase() === thread.senderAccountEmail.toLowerCase(),
    );

  const effectiveAccountId = resolvedSender?.id || thread.senderAccountId;
  const effectiveSenderEmail = resolvedSender?.email || thread.senderAccountEmail;

  const replySubject = thread.subject.toLowerCase().startsWith('re:')
    ? thread.subject
    : `Re: ${thread.subject}`;
  const res = await sendViaSmtpAccount({
    workspaceId,
    accountId: effectiveAccountId,
    senderEmail: effectiveSenderEmail,
    to: thread.contactEmail,
    subject: replySubject,
    body,
    threadId: thread.gmailThreadId,
    inReplyTo: thread.inReplyToHeader,
  });

  if (resolvedSender) {
    rt.state.accounts = rt.state.accounts.map((a) =>
      a.id === resolvedSender.id
        ? { ...a, health: 'healthy' as const, cooldownUntil: undefined, lastError: undefined }
        : a,
    );
  }

  const now = new Date().toISOString();
  rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
    t.id === threadId
      ? {
          ...t,
          repliedBack: true,
          repliedBackAt: now,
          repliedBackBody: body,
          unread: false,
          snoozedUntil: undefined,
        }
      : t,
  );
  rt.state.sentMessages = [
    {
      id: `rpl_${Date.now()}`,
      gmailMessageId: res.id,
      gmailThreadId: res.threadId,
      toName: thread.contactName,
      toEmail: thread.contactEmail,
      company: thread.company,
      senderAccountId: effectiveAccountId,
      senderAccountEmail: effectiveSenderEmail,
      campaignId: thread.campaignId,
      campaignName: thread.campaignName,
      subject: replySubject,
      body,
      sentAt: now,
      source: 'reply' as const,
    },
    ...rt.state.sentMessages,
  ].slice(0, 1200);

  pushActivity(rt, {
    type: 'reply',
    title: `Replied to ${thread.contactName}`,
    detail: replySubject,
    accountEmail: effectiveSenderEmail,
    contactEmail: thread.contactEmail,
  });

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export async function sendDirectFollowUpServer(
  workspaceId: string,
  params: {
    senderAccountId: string;
    toEmail: string;
    toName: string;
    company?: string;
    subject: string;
    body: string;
    threadId?: string;
  },
): Promise<WorkspaceStateData> {
  const rt = getOrLoadRuntime(workspaceId);
  const requested = rt.state.accounts.find((a) => a.id === params.senderAccountId);
  const sender =
    (requested && hasSmtpCredentials(workspaceId, requested.id, requested.email)
      ? requested
      : undefined) ??
    rt.state.accounts.find(
      (a) => a.health !== 'paused' && hasSmtpCredentials(workspaceId, a.id, a.email),
    ) ??
    rt.state.accounts.find((a) => hasSmtpCredentials(workspaceId, a.id, a.email)) ??
    requested;

  const activeVaultIds = getActiveSmtpAccountIds(workspaceId);
  const activeVaultEmails = getActiveSmtpAccountEmails(workspaceId);
  const effectiveAccountId = sender?.id || params.senderAccountId || activeVaultIds[0];
  const effectiveSenderEmail = sender?.email || activeVaultEmails[0] || '';
  if (!effectiveAccountId) {
    throw new Error('Sender account not found. Please connect a Gmail or SMTP sender first.');
  }

  const res = await sendViaSmtpAccount({
    workspaceId,
    accountId: effectiveAccountId,
    senderEmail: effectiveSenderEmail || undefined,
    to: params.toEmail,
    subject: params.subject,
    body: params.body,
    threadId: params.threadId,
  });

  if (sender) {
    rt.state.accounts = rt.state.accounts.map((a) =>
      a.id === sender.id
        ? {
            ...a,
            health: 'healthy' as const,
            cooldownUntil: undefined,
            lastError: undefined,
            sentToday: (a.sentToday || 0) + 1,
            lastSentAt: new Date().toISOString(),
          }
        : a,
    );
  }

  const now = new Date().toISOString();
  rt.state.sentMessages = [
    {
      id: `dir_${Date.now()}`,
      gmailMessageId: res.id,
      gmailThreadId: res.threadId,
      toName: params.toName,
      toEmail: params.toEmail,
      company: params.company || '',
      senderAccountId: effectiveAccountId,
      senderAccountEmail: effectiveSenderEmail,
      subject: params.subject,
      body: params.body,
      sentAt: now,
      source: 'direct' as const,
    },
    ...rt.state.sentMessages,
  ].slice(0, 1200);

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

export function updateThreadActionServer(
  workspaceId: string,
  threadId: string,
  action:
    | { type: 'read' }
    | { type: 'category'; category: ReplyCategory }
    | { type: 'snooze'; hours: number }
    | { type: 'won' }
    | { type: 'dnc'; reason?: string },
): WorkspaceStateData {
  const rt = getOrLoadRuntime(workspaceId);
  const thread = rt.state.inboxThreads.find((t) => t.id === threadId);
  if (!thread) throw new Error('Thread not found.');

  if (action.type === 'read') {
    rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
      t.id === threadId ? { ...t, unread: false } : t,
    );
  } else if (action.type === 'category') {
    rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
      t.id === threadId ? { ...t, category: action.category, unread: false } : t,
    );
  } else if (action.type === 'snooze') {
    const until = new Date(Date.now() + Math.max(1, action.hours) * 3600_000).toISOString();
    rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
      t.id === threadId ? { ...t, snoozedUntil: until, unread: false } : t,
    );
  } else if (action.type === 'won') {
    const now = new Date().toISOString();
    rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
      t.id === threadId ? { ...t, won: true, wonAt: now, unread: false } : t,
    );
    rt.state.contacts = rt.state.contacts.map((c) =>
      c.email.toLowerCase() === thread.contactEmail.toLowerCase() ? { ...c, status: 'won' } : c,
    );
    pushActivity(rt, {
      type: 'hot_buyer',
      title: `Marked Won · ${thread.contactName}`,
      detail: thread.company || thread.contactEmail,
      contactEmail: thread.contactEmail,
    });
  } else if (action.type === 'dnc') {
    const lower = thread.contactEmail.toLowerCase();
    if (!isEmailDnc(rt, lower)) {
      rt.state.dncList = [
        {
          email: lower,
          reason: action.reason || 'Marked Do Not Contact from Inbox',
          addedAt: new Date().toISOString(),
          source: 'manual',
        },
        ...rt.state.dncList,
      ];
    }
    rt.state.contacts = rt.state.contacts.map((c) =>
      c.email.toLowerCase() === lower ? { ...c, status: 'dnc' } : c,
    );
    rt.state.queueJobs = rt.state.queueJobs.map((j) =>
      j.contactEmail.toLowerCase() === lower && j.status === 'queued'
        ? { ...j, status: 'halted', error: 'Marked Do Not Contact' }
        : j,
    );
    rt.state.inboxThreads = rt.state.inboxThreads.map((t) =>
      t.id === threadId ? { ...t, category: 'Not now', unread: false } : t,
    );
  }

  persistRuntime(rt);
  broadcastState(rt);
  return rt.state;
}

async function runWorkspaceTick(rt: WorkspaceRuntime): Promise<void> {
  const now = Date.now();

  // 1. Daily counter & batch cooldown reset
  const today = currentUtcDateStr();
  if (rt.lastDailyResetDate !== today) {
    rt.lastDailyResetDate = today;
    rt.state.accounts = rt.state.accounts.map((a) => ({
      ...a,
      sentToday: 0,
      warmupSentToday: 0,
      batchSentCount: 0,
      health: a.health === 'cooldown' ? 'healthy' : a.health,
      cooldownUntil: undefined,
    }));
    if (rt.pausedByDailyCap) {
      rt.pausedByDailyCap = false;
      const runningIds = new Set(rt.state.campaigns.filter((c) => c.status === 'running').map((c) => c.id));
      const hasRunningQueued = rt.state.queueJobs.some(
        (j) => j.status === 'queued' && runningIds.has(j.campaignId),
      );
      if (hasRunningQueued) {
        rt.state.engine = {
          ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
          queueStatus: 'running',
          countdownSeconds: 2,
        };
      }
    }
    persistRuntime(rt);
    broadcastState(rt);
  }

  // Wake expired cooldowns & snoozes
  let wokeAny = false;
  rt.state.accounts = rt.state.accounts.map((a) => {
    if (a.health === 'cooldown' && a.cooldownUntil && Date.parse(a.cooldownUntil) <= now) {
      wokeAny = true;
      return { ...a, health: 'healthy', cooldownUntil: undefined };
    }
    return a;
  });
  rt.state.inboxThreads = rt.state.inboxThreads.map((t) => {
    if (t.snoozedUntil && Date.parse(t.snoozedUntil) <= now) {
      wokeAny = true;
      return { ...t, snoozedUntil: undefined, unread: true };
    }
    return t;
  });
  if (wokeAny) {
    persistRuntime(rt);
    broadcastState(rt);
  }

  // 2. Promote scheduled campaigns whose start time has arrived
  let promoted = false;
  rt.state.campaigns = rt.state.campaigns.map((c) => {
    if (c.status === 'scheduled' && c.scheduledStartAt && Date.parse(c.scheduledStartAt) <= now) {
      promoted = true;
      return { ...c, status: 'running' };
    }
    return c;
  });
  if (promoted) {
    rt.state.engine = {
      ...(rt.state.engine ?? { queueStatus: 'idle', countdownSeconds: 0, activeSenderId: null, lastInboxSyncAt: null }),
      queueStatus: 'running',
      countdownSeconds: 2,
    };
    persistRuntime(rt);
    broadcastState(rt);
  }

  // 3. Countdown & dispatch
  const engine = rt.state.engine ?? {
    queueStatus: 'idle',
    countdownSeconds: 0,
    activeSenderId: null,
    lastInboxSyncAt: null,
  };
  rt.state.engine = engine;
  if (engine.queueStatus === 'running') {
    if (engine.countdownSeconds > 1) {
      engine.countdownSeconds -= 1;
      broadcastTick(rt);
    } else {
      engine.countdownSeconds = 0;
      void executeNextDueJob(rt);
    }
  }

  // 4. Background IMAP sync every 60s
  if (now - rt.lastImapPollAt >= 60_000) {
    rt.lastImapPollAt = now;
    void syncWorkspaceInboxServer(rt.workspaceId);
  }

  // 5. Background 4-day quiet-lead follow-up sweep every 15m
  if (now - rt.lastQuietScanAt >= 15 * 60_000) {
    rt.lastQuietScanAt = now;
    if (rt.state.settings.autoCloser?.enabled) {
      void followUpQuietLeadsServer(rt.workspaceId);
    }
  }

  // 6. Background peer warmup sweep every 4h when enabled
  if (now - rt.lastWarmupRunAt >= 4 * 3600_000) {
    rt.lastWarmupRunAt = now;
    if (rt.state.settings.deliverability?.autoWarmupEnabled) {
      const target = rt.state.settings.deliverability.warmupDailyTargetPerAccount || 10;
      const eligible = rt.state.accounts.filter((a) => (a.warmupSentToday || 0) < target);
      if (eligible.length >= 2) {
        const keys = loadWorkspaceApiKeys(rt.workspaceId);
        void runWithPersonalKeys(keys, async () => {
          try {
            const res = await runWarmupExchangeCycle({
              workspaceId: rt.workspaceId,
              accounts: eligible.map((a) => ({
                id: a.id,
                email: a.email,
                displayName: a.displayName,
              })),
              routing: rt.state.settings.aiRouting,
            });
            rt.state.warmupLogs = [...res.logs, ...rt.state.warmupLogs].slice(0, 200);
            const sentFromIds = new Set(res.logs.filter((l) => l.status === 'sent').map((l) => l.fromAccountId));
            rt.state.accounts = rt.state.accounts.map((a) =>
              sentFromIds.has(a.id)
                ? {
                    ...a,
                    warmupSentToday: (a.warmupSentToday || 0) + 1,
                    warmupScore: Math.min(100, (a.warmupScore || 75) + 1),
                  }
                : a,
            );
            persistRuntime(rt);
            broadcastState(rt);
          } catch {
            // ignore transient warmup failure
          }
        });
      }
    }
  }
}

export function startAutonomousOutreachEngine(): void {
  if (engineStarted) return;
  engineStarted = true;

  // Bootstrap all existing workspaces so autonomous loops resume on server startup
  try {
    const workspaces = listAllWorkspaces();
    for (const ws of workspaces) {
      getOrLoadRuntime(ws.id);
    }
  } catch {
    // ignore startup bootstrap errors
  }

  setInterval(() => {
    for (const rt of Array.from(runtimeMap.values())) {
      void runWorkspaceTick(rt);
    }
  }, 1000);
}
