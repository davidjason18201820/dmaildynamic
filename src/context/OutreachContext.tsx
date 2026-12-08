import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  ActivityEvent,
  AiChatMessage,
  AiChatSession,
  AiMemoryCategory,
  AiMemoryItem,
  AutoCloserSettings,
  AwayAutoReplyItem,
  Campaign,
  ChatActionLog,
  ChatAttachmentMeta,
  Contact,
  DeliverabilitySettings,
  DncEntry,
  DomainDeliverabilityReport,
  InboxThread,
  LeadSegment,
  NavSection,
  NotificationSettings,
  OnboardingChecklistState,
  PersonalKeyMode,
  PersonalKeysStatusResponse,
  ProviderTokenStatus,
  QueueJob,
  ReplyCategory,
  RotationRuleSettings,
  RotationSettings,
  SalesTechnique,
  SenderAccount,
  SendingWindowConfig,
  SentEmailRecord,
  TeamWorkspaceSummary,
  UserProfile,
  WarmupLogEntry,
  WebhookSettings,
  WorkspaceInvite,
  WorkspaceStateData,
} from '../types/outreach';
import { signOut } from 'firebase/auth';
import { auth, getInMemorySheetsAccessToken, setInMemorySheetsAccessToken } from '../firebase';
import {
  acceptTeamInviteApi,
  addAiMemoryApi,
  analyzeDraftSpam,
  cancelLeadDiscoveryJobApi,
  checkDomainDeliverabilityApi,
  clearAiMemoriesApi,
  clearCompletedQueueServerApi,
  createChatSessionApi,
  createTeamWorkspaceApi,
  deleteAiMemoryApi,
  deleteChatSessionApi,
  deleteSalesTechniqueApi,
  discoverLeadsApi,
  draftSmartReply,
  enrichLeadWebsitesApi,
  fetchApiHealth,
  fetchAuthMeApi,
  fetchPersonalKeysStatusApi,
  fetchSalesPlaybookApi,
  fetchTokenLimits,
  fetchWorkspacesApi,
  fetchWorkspaceStateApi,
  fetchWorkspaceVaultBackupApi,
  followUpQuietLeadsServerApi,
  generateLeadOffersApi,
  HealthStatus,
  inviteTeamMemberApi,
  launchCampaignServerApi,
  LeadDiscoveryJobSnapshot,
  LeadDiscoverySource,
  loginUserApi,
  loginWithFirebaseIdTokenApi,
  logoutUserApi,
  pauseCampaignServerApi,
  performInboxThreadActionApi,
  pollLeadDiscoveryJobApi,
  pushCrmWebhookApi,
  queueCustomEmailsServerApi,
  registerUserApi,
  removeTeamMemberApi,
  renameChatSessionApi,
  researchSalesTechniquesApi,
  restoreWorkspaceFromBackupApi,
  restoreWorkspaceVaultApi,
  resumeCampaignServerApi,
  retryCampaignFailedJobsApi,
  revokeTeamInviteApi,
  runAutoCloserServerApi,
  runWarmupCycleApi,
  savePersonalKeysApi,
  saveWorkspaceStateApi,
  SealedVaultEnvelope,
  selectChatSessionApi,
  selectTeamWorkspaceApi,
  sendAgentCommand,
  sendDirectFollowUpServerApi,
  sendInboxReplyServerApi,
  startLeadDiscoveryJobApi,
  syncInboxServerApi,
  toggleQueueServerApi,
  toggleSalesTechniqueApi,
  updateAiMemoryApi,
  validateBatchEmailsApi,
} from '../services/aiService';
import {
  clearAccountAccessToken,
  markSmtpAccountActive,
  syncSmtpStatusFromServer,
} from '../services/gmailService';
import { restoreWorkspaceFromGoogleSheet } from '../services/googleSheetsService';
import {
  ensureFirestoreWorkspaceBootstrap,
  findFirestoreWorkspaceIdForUser,
  getDeterministicFirebaseWorkspaceId,
  loadWorkspaceFromFirestore,
  loadWorkspaceSealedVaultFromFirestore,
  resetFirestoreSyncCaches,
  saveWorkspaceSealedVaultToFirestore,
  syncWorkspaceToFirestore,
} from '../services/firestoreSyncService';
import {
  attemptSilentSessionRefresh,
  getAuthHeaders,
  getMemoryWorkspaceId,
  registerSessionRefreshHandler,
  resolveApiUrl,
  setMemorySessionToken,
  setMemoryWorkspaceId,
} from '../services/sessionAuth';
import {
  playCampaignCompleteChime,
  playHotBuyerChime,
  triggerBrowserNotification,
} from '../utils/sound';

export const DEFAULT_OPENROUTER_MODELS = [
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

export const DEFAULT_DELIVERABILITY: DeliverabilitySettings = {
  includeUnsubscribeLink: true,
  unsubscribeLabel: "Reply stop anytime if you'd rather not hear from me.",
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

export interface ToastNotification {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'error' | 'hot_buyer';
  title: string;
  message: string;
  threadId?: string;
}

export interface CustomEmailItem {
  email: string;
  first_name?: string;
  company?: string;
  subject: string;
  body: string;
}

interface OutreachContextValue {
  authReady: boolean;
  backendOffline: boolean;
  currentUser: UserProfile | null;
  workspaces: TeamWorkspaceSummary[];
  activeWorkspace: TeamWorkspaceSummary | null;
  pendingInvites: WorkspaceInvite[];

  activeNav: NavSection;
  setActiveNav: (nav: NavSection) => void;
  focusedCampaignId: string | null;
  setFocusedCampaignId: (id: string | null) => void;
  openCampaign: (campaignId: string) => void;
  findLeadsOpen: boolean;
  setFindLeadsOpen: (open: boolean) => void;
  askDmailOpen: boolean;
  setAskDmailOpen: (open: boolean) => void;
  askDmailExpanded: boolean;
  setAskDmailExpanded: (expanded: boolean) => void;

  workspaceLoaded: boolean;
  aiHealth: HealthStatus | null;
  tokenLimits: ProviderTokenStatus[];
  personalKeysStatus: PersonalKeysStatusResponse | null;
  refreshAiHealth: (force?: boolean) => Promise<void>;
  refreshTokenLimits: () => Promise<void>;
  refreshPersonalKeysStatus: () => Promise<void>;

  registerAccount: (params: { email: string; password: string; name?: string }) => Promise<UserProfile>;
  loginAccount: (params: { email: string; password: string }) => Promise<UserProfile>;
  loginWithFirebaseToken: (idToken: string) => Promise<UserProfile>;
  refreshWorkspaceState: () => Promise<void>;
  restoreWorkspaceBackup: (backup: Partial<WorkspaceStateData>) => Promise<void>;
  logoutAccount: () => Promise<void>;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<TeamWorkspaceSummary>;
  inviteTeammate: (email: string, role: 'admin' | 'member') => Promise<WorkspaceInvite>;
  acceptInvite: (inviteId: string) => Promise<void>;
  revokeInvite: (inviteId: string) => Promise<void>;
  removeMember: (userId: string) => Promise<void>;

  savePersonalKeys: (params: {
    keyMode?: PersonalKeyMode;
    geminiApiKey?: string | null;
    groqApiKey?: string | null;
    opencodeApiKey?: string | null;
    ollamaApiKey?: string | null;
    ollamaBaseUrl?: string | null;
    openrouterApiKey?: string | null;
  }) => Promise<void>;

  accounts: SenderAccount[];
  contacts: Contact[];
  segments: LeadSegment[];
  campaigns: Campaign[];
  queueJobs: QueueJob[];
  inboxThreads: InboxThread[];
  sentMessages: SentEmailRecord[];
  dncList: DncEntry[];
  warmupLogs: WarmupLogEntry[];
  activityFeed: ActivityEvent[];
  awayAutoReplies: AwayAutoReplyItem[];
  domainReports: Record<string, DomainDeliverabilityReport>;
  onboarding: OnboardingChecklistState;
  chatMessages: AiChatMessage[];
  chatSessions: AiChatSession[];
  activeChatSessionId: string | null;
  aiMemories: AiMemoryItem[];
  chatBusy: boolean;
  salesPlaybook: SalesTechnique[];
  researchingSales: boolean;
  settings: RotationSettings;
  activeLeadJob: LeadDiscoveryJobSnapshot | null;

  queueStatus: 'idle' | 'running' | 'paused';
  countdownSeconds: number;
  activeSenderId: string | null;
  selectedThreadId: string | null;
  setSelectedThreadId: (id: string | null) => void;
  syncingInbox: boolean;
  lastInboxSyncAt: string | null;
  toasts: ToastNotification[];
  dismissToast: (id: string) => void;
  pushToast: (toast: Omit<ToastNotification, 'id'>) => void;

  dismissOnboarding: () => void;
  updateSettings: (partial: Partial<RotationSettings>) => void;
  connectSmtpAccount: (params: {
    accountId: string;
    email: string;
    displayName: string;
    avatarUrl?: string;
    provider: 'gmail_oauth' | 'gmail_app_password' | 'custom_smtp';
    smtpHost?: string;
    smtpPort?: number;
    imapHost?: string;
    imapPort?: number;
    dailyLimit?: number;
    batchCap?: number;
  }) => void;
  updateAccount: (id: string, partial: Partial<SenderAccount>) => void;
  removeAccount: (id: string) => void;
  resetAccountHealth: (id: string) => void;
  checkAccountDns: (domainOrEmail: string, selectors?: string[]) => Promise<DomainDeliverabilityReport>;
  runWarmupCycle: (onlyAccountIds?: string[]) => Promise<WarmupLogEntry[]>;

  addContacts: (newContacts: Contact[]) => void;
  removeContact: (id: string) => void;
  bulkDeleteContacts: (contactIds: string[]) => void;
  bulkAddToDnc: (contactIds: string[], reason: string) => void;
  addToDnc: (email: string, reason: string, source?: DncEntry['source']) => void;
  removeFromDnc: (email: string) => void;

  saveSegment: (segment: Omit<LeadSegment, 'id' | 'createdAt'>) => LeadSegment;
  deleteSegment: (segmentId: string) => void;
  assignSegmentToContacts: (contactIds: string[], segmentName: string, tag?: string) => void;

  discoverAndAddLeads: (params: {
    query: string;
    industry: string;
    location: string;
    limit?: number;
    source?: LeadDiscoverySource;
    generateOffers?: boolean;
    offerContext?: string;
  }) => Promise<{ addedCount: number; totalFound: number; sourcesQueried: string[]; companiesScanned: number }>;
  startHighVolumeLeadDiscovery: (params: {
    query: string;
    industry: string;
    location: string;
    limit: number;
    source?: LeadDiscoverySource;
    generateOffers?: boolean;
    offerContext?: string;
  }) => Promise<void>;
  cancelHighVolumeLeadDiscovery: () => Promise<void>;
  generateOffersForContacts: (
    contactIds: string[],
    offerContext: string,
  ) => Promise<{ updatedCount: number; providerUsed?: string }>;
  enrichContactsWithWebsites: (contactIds: string[]) => Promise<{ enrichedCount: number; providerUsed?: string }>;
  pushContactsToWebhook: (contactIds: string[], event?: string) => Promise<void>;
  validateWorkspaceContacts: (onlyUnvalidated?: boolean) => Promise<{
    validatedCount: number;
    validCount: number;
    riskyCount: number;
    invalidCount: number;
  }>;

  createCampaign: (campaign: Omit<Campaign, 'id' | 'sentCount' | 'repliedCount' | 'createdAt'>) => Campaign;
  updateCampaign: (campaignId: string, partial: Partial<Campaign>) => void;
  pauseCampaign: (campaignId: string) => Promise<void>;
  resumeCampaign: (campaignId: string) => Promise<void>;
  retryCampaignFailedJobs: (campaignId: string) => Promise<void>;
  launchCampaign: (campaignId: string, scheduledStartAt?: string) => Promise<void>;
  deleteCampaign: (campaignId: string) => void;
  queueCustomEmails: (params: {
    items: CustomEmailItem[];
    campaignName?: string;
    senderAccountIds?: string[];
    scheduleAt?: string;
    launchImmediately?: boolean;
  }) => Promise<{ campaignId: string; queuedCount: number; skippedCount: number }>;
  toggleQueuePauseResume: () => Promise<void>;
  clearCompletedQueue: () => Promise<void>;

  syncInboxMessages: (manual?: boolean) => Promise<void>;
  markThreadRead: (threadId: string) => void;
  sendInboxReply: (threadId: string, body: string) => Promise<void>;
  sendDirectFollowUp: (params: {
    senderAccountId: string;
    toEmail: string;
    toName: string;
    company?: string;
    subject: string;
    body: string;
    threadId?: string;
  }) => Promise<void>;
  overrideThreadCategory: (threadId: string, category: ReplyCategory) => void;
  snoozeThread: (threadId: string, hours?: number) => Promise<void>;
  markThreadWon: (threadId: string) => Promise<void>;
  markThreadDnc: (threadId: string, reason?: string) => Promise<void>;
  runAutoCloserOnUnreplied: () => Promise<number>;
  followUpQuietLeads: (daysThreshold?: number) => Promise<number>;
  rewriteDraftWithDmail: (params: {
    fromName?: string;
    company?: string;
    replyText: string;
    category?: ReplyCategory;
    toneInstruction?: string;
    currentDraft?: string;
    originalSentBody?: string;
  }) => Promise<string>;
  checkSpamScore: (subject: string, body: string) => Promise<number>;

  sendChatCommand: (
    message: string,
    viewContext?: string,
    options?: {
      attachments?: ChatAttachmentMeta[];
      parsedBatchItems?: CustomEmailItem[];
      displayContent?: string;
    },
  ) => Promise<void>;
  confirmPendingAction: (msgId: string) => Promise<void>;
  cancelPendingAction: (msgId: string) => void;
  undoChatAction: (msgId: string, actionId: string) => Promise<void>;
  clearChatHistory: () => void;
  createNewChatSession: (title?: string) => Promise<void>;
  selectChatSession: (sessionId: string) => Promise<void>;
  renameChatSession: (sessionId: string, title: string) => Promise<void>;
  deleteChatSession: (sessionId: string) => Promise<void>;
  addAiMemory: (params: { category: AiMemoryCategory; fact: string; pinned?: boolean }) => Promise<void>;
  togglePinAiMemory: (id: string) => Promise<void>;
  deleteAiMemory: (id: string) => Promise<void>;
  clearAiMemories: () => Promise<void>;
  refreshSalesPlaybook: () => Promise<void>;
  researchAndTrainSales: (topic?: string) => Promise<{
    addedCount: number;
    updatedCount: number;
    researchSummary: string;
    sourceUrls: Array<{ title: string; uri: string }>;
  }>;
  toggleSalesTechnique: (id: string, enabled: boolean) => Promise<void>;
  deleteSalesTechnique: (id: string) => Promise<void>;
}

const OutreachContext = createContext<OutreachContextValue | null>(null);

export function isWithinSendingWindow(win?: SendingWindowConfig): boolean {
  if (!win || !win.enabled) return true;
  const localOffsetMin = -new Date().getTimezoneOffset();
  const targetOffsetMin =
    typeof win.timezoneOffsetMinutes === 'number' && Number.isFinite(win.timezoneOffsetMinutes)
      ? win.timezoneOffsetMinutes
      : localOffsetMin;
  const shifted = new Date(Date.now() + targetOffsetMin * 60_000);
  const day = shifted.getUTCDay();
  if (win.weekdaysOnly && (day === 0 || day === 6)) return false;
  const hour = shifted.getUTCHours();
  const start = Math.min(23, Math.max(0, Number(win.startHour) || 0));
  const end = Math.min(24, Math.max(start + 1, Number(win.endHour) || 24));
  return hour >= start && hour < end;
}

export function OutreachProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [backendOffline, setBackendOffline] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [workspaces, setWorkspaces] = useState<TeamWorkspaceSummary[]>([]);
  const [pendingInvites, setPendingInvites] = useState<WorkspaceInvite[]>([]);

  const [activeNav, setActiveNav] = useState<NavSection>('today');
  const [focusedCampaignId, setFocusedCampaignId] = useState<string | null>(null);
  const [findLeadsOpen, setFindLeadsOpen] = useState(false);
  const [askDmailOpen, setAskDmailOpen] = useState(false);
  const [askDmailExpanded, setAskDmailExpanded] = useState(false);

  const openCampaign = useCallback((campaignId: string) => {
    setFocusedCampaignId(campaignId);
    setActiveNav('campaigns');
  }, []);

  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [aiHealth, setAiHealth] = useState<HealthStatus | null>(null);
  const [tokenLimits, setTokenLimits] = useState<ProviderTokenStatus[]>([]);
  const [personalKeysStatus, setPersonalKeysStatus] = useState<PersonalKeysStatusResponse | null>(null);

  const currentUserEmailRef = useRef<string | null>(null);

  const isWorkspaceDataEmpty = (data?: Partial<WorkspaceStateData> | null): boolean => {
    if (!data) return true;
    const hasMessagesInChats = Array.isArray(data.chatSessions)
      ? data.chatSessions.some((c) => Array.isArray(c.messages) && c.messages.length > 0)
      : false;
    return (
      (!data.accounts || data.accounts.length === 0) &&
      (!data.contacts || data.contacts.length === 0) &&
      (!data.segments || data.segments.length === 0) &&
      (!data.campaigns || data.campaigns.length === 0) &&
      (!data.inboxThreads || data.inboxThreads.length === 0) &&
      (!data.sentMessages || data.sentMessages.length === 0) &&
      (!data.dncList || data.dncList.length === 0) &&
      (!data.aiMemories || data.aiMemories.length === 0) &&
      !hasMessagesInChats
    );
  };

  const hasMissingBackupSections = (
    serverState?: Partial<WorkspaceStateData> | null,
    backupState?: Partial<WorkspaceStateData> | null,
  ): boolean => {
    if (!backupState) return false;
    if (!serverState) return !isWorkspaceDataEmpty(backupState);
    const hasLen = (arr: unknown) => Array.isArray(arr) && arr.length > 0;
    const isEmptyArr = (arr: unknown) => !Array.isArray(arr) || arr.length === 0;
    return (
      (isEmptyArr(serverState.accounts) && hasLen(backupState.accounts)) ||
      (isEmptyArr(serverState.contacts) && hasLen(backupState.contacts)) ||
      (isEmptyArr(serverState.segments) && hasLen(backupState.segments)) ||
      (isEmptyArr(serverState.campaigns) && hasLen(backupState.campaigns)) ||
      (isEmptyArr(serverState.inboxThreads) && hasLen(backupState.inboxThreads)) ||
      (isEmptyArr(serverState.sentMessages) && hasLen(backupState.sentMessages)) ||
      (isEmptyArr(serverState.dncList) && hasLen(backupState.dncList)) ||
      (isEmptyArr(serverState.aiMemories) && hasLen(backupState.aiMemories)) ||
      (isEmptyArr(serverState.chatSessions) && hasLen(backupState.chatSessions))
    );
  };

  const getClientCacheKey = (email?: string | null) =>
    email?.trim() ? `dmail_client_cache_v4_${email.trim().toLowerCase()}` : 'dmail_client_cache_v3';

  const getSealedVaultCacheKey = (email?: string | null, workspaceId?: string | null) =>
    `dmail_sealed_vault_v1_${(email || 'anon').trim().toLowerCase()}_${workspaceId || 'default'}`;

  const readLocalSealedVault = (
    email?: string | null,
    workspaceId?: string | null,
  ): SealedVaultEnvelope | null => {
    try {
      const raw = localStorage.getItem(getSealedVaultCacheKey(email, workspaceId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SealedVaultEnvelope;
      return parsed?.v === 1 && parsed?.alg === 'aes-256-gcm' && parsed?.iv && parsed?.tag && parsed?.data
        ? parsed
        : null;
    } catch {
      return null;
    }
  };

  const writeLocalSealedVault = (
    vault: SealedVaultEnvelope,
    email?: string | null,
    workspaceId?: string | null,
  ) => {
    try {
      localStorage.setItem(getSealedVaultCacheKey(email, workspaceId), JSON.stringify(vault));
    } catch {
      // ignore storage quota errors
    }
  };

  const readClientCache = (email?: string | null): Partial<WorkspaceStateData> | null => {
    try {
      const normalized = email?.trim().toLowerCase();
      if (normalized) {
        const scoped = localStorage.getItem(getClientCacheKey(normalized));
        if (scoped) return JSON.parse(scoped) as Partial<WorkspaceStateData>;
        const legacyOwner = localStorage.getItem('dmail_cache_owner_email')?.trim().toLowerCase();
        if (legacyOwner && legacyOwner !== normalized) {
          return null;
        }
      }
      const raw = localStorage.getItem('dmail_client_cache_v3');
      if (!raw) return null;
      return JSON.parse(raw) as Partial<WorkspaceStateData>;
    } catch {
      return null;
    }
  };

  const writeClientCache = (data: Partial<WorkspaceStateData>, email?: string | null) => {
    try {
      const serialized = JSON.stringify(data);
      const targetEmail = (email ?? currentUserEmailRef.current)?.trim().toLowerCase();
      if (targetEmail) {
        localStorage.setItem(getClientCacheKey(targetEmail), serialized);
        localStorage.setItem('dmail_cache_owner_email', targetEmail);
      }
      localStorage.setItem('dmail_client_cache_v3', serialized);
    } catch {
      // ignore quota errors
    }
  };

  interface CachedPersonalKeysPayload {
    keyMode?: PersonalKeyMode;
    geminiApiKey?: string;
    groqApiKey?: string;
    opencodeApiKey?: string;
    ollamaApiKey?: string;
    ollamaBaseUrl?: string;
    openrouterApiKey?: string;
  }

  const getClientKeysCacheKey = (email?: string | null) =>
    email?.trim() ? `dmail_client_keys_v1_${email.trim().toLowerCase()}` : null;

  const readClientKeysCache = (email?: string | null): CachedPersonalKeysPayload | null => {
    const key = getClientKeysCacheKey(email);
    if (!key) return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CachedPersonalKeysPayload;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  const writeClientKeysCache = (
    email: string | null | undefined,
    updates: {
      keyMode?: PersonalKeyMode;
      geminiApiKey?: string | null;
      groqApiKey?: string | null;
      opencodeApiKey?: string | null;
      ollamaApiKey?: string | null;
      ollamaBaseUrl?: string | null;
      openrouterApiKey?: string | null;
    },
  ) => {
    const key = getClientKeysCacheKey(email);
    if (!key) return;
    try {
      const current = readClientKeysCache(email) || {};
      const next: CachedPersonalKeysPayload = { ...current };
      if (updates.keyMode) next.keyMode = updates.keyMode;
      const applyKeyField = (
        field:
          | 'geminiApiKey'
          | 'groqApiKey'
          | 'opencodeApiKey'
          | 'ollamaApiKey'
          | 'ollamaBaseUrl'
          | 'openrouterApiKey',
        val: string | null | undefined,
      ) => {
        if (val === undefined) return;
        if (val === null || !val.trim()) {
          delete next[field];
        } else {
          next[field] = val.trim();
        }
      };
      applyKeyField('geminiApiKey', updates.geminiApiKey);
      applyKeyField('groqApiKey', updates.groqApiKey);
      applyKeyField('opencodeApiKey', updates.opencodeApiKey);
      applyKeyField('ollamaApiKey', updates.ollamaApiKey);
      applyKeyField('ollamaBaseUrl', updates.ollamaBaseUrl);
      applyKeyField('openrouterApiKey', updates.openrouterApiKey);
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  };

  const hasCachedPersonalKeys = (cachedKeys?: CachedPersonalKeysPayload | null): boolean => {
    if (!cachedKeys) return false;
    return Boolean(
      cachedKeys.geminiApiKey ||
        cachedKeys.groqApiKey ||
        cachedKeys.opencodeApiKey ||
        cachedKeys.ollamaApiKey ||
        cachedKeys.ollamaBaseUrl ||
        cachedKeys.openrouterApiKey ||
        (cachedKeys.keyMode && cachedKeys.keyMode !== 'personal_with_server_fallback'),
    );
  };

  const isServerPersonalKeysEmpty = (status?: PersonalKeysStatusResponse | null): boolean => {
    if (!status) return true;
    const p = status.providers;
    return (
      !p?.gemini?.configured &&
      !p?.groq?.configured &&
      !p?.opencode?.configured &&
      !p?.ollama?.configured &&
      !p?.openrouter?.configured &&
      !status.ollamaBaseUrl &&
      status.keyMode === 'personal_with_server_fallback'
    );
  };

  const cached = readClientCache(null);

  const [accounts, setAccounts] = useState<SenderAccount[]>(cached?.accounts || []);
  const [contacts, setContacts] = useState<Contact[]>(cached?.contacts || []);
  const [segments, setSegments] = useState<LeadSegment[]>(cached?.segments || []);
  const [campaigns, setCampaigns] = useState<Campaign[]>(cached?.campaigns || []);
  const [queueJobs, setQueueJobs] = useState<QueueJob[]>(cached?.queueJobs || []);
  const [inboxThreads, setInboxThreads] = useState<InboxThread[]>(cached?.inboxThreads || []);
  const [sentMessages, setSentMessages] = useState<SentEmailRecord[]>(cached?.sentMessages || []);
  const [dncList, setDncList] = useState<DncEntry[]>(cached?.dncList || []);
  const [warmupLogs, setWarmupLogs] = useState<WarmupLogEntry[]>(cached?.warmupLogs || []);
  const [activityFeed, setActivityFeed] = useState<ActivityEvent[]>(cached?.activityFeed || []);
  const [awayAutoReplies, setAwayAutoReplies] = useState<AwayAutoReplyItem[]>(cached?.awayAutoReplies || []);
  const [domainReports, setDomainReports] = useState<Record<string, DomainDeliverabilityReport>>(cached?.domainReports || {});
  const [onboarding, setOnboarding] = useState<OnboardingChecklistState>(cached?.onboarding || {
    dismissed: false,
    dnsChecked: false,
  });
  const [chatMessages, setChatMessages] = useState<AiChatMessage[]>(cached?.chatMessages || []);
  const [chatSessions, setChatSessions] = useState<AiChatSession[]>(cached?.chatSessions || []);
  const [activeChatSessionId, setActiveChatSessionId] = useState<string | null>(cached?.activeChatSessionId || null);
  const [aiMemories, setAiMemories] = useState<AiMemoryItem[]>(cached?.aiMemories || []);
  const [chatBusy, setChatBusy] = useState(false);
  const [salesPlaybook, setSalesPlaybook] = useState<SalesTechnique[]>([]);
  const [researchingSales, setResearchingSales] = useState(false);
  const [settings, setSettings] = useState<RotationSettings>(cached?.settings || DEFAULT_SETTINGS);
  const [activeLeadJob, setActiveLeadJob] = useState<LeadDiscoveryJobSnapshot | null>(null);

  const [queueStatus, setQueueStatus] = useState<'idle' | 'running' | 'paused'>('idle');
  const [countdownSeconds, setCountdownSeconds] = useState<number>(0);
  const [activeSenderId, setActiveSenderId] = useState<string | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [syncingInbox, setSyncingInbox] = useState(false);
  const [lastInboxSyncAt, setLastInboxSyncAt] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);

  const sseAbortRef = useRef<AbortController | null>(null);
  const sseReconnectTimerRef = useRef<number | null>(null);
  const leadJobTimerRef = useRef<number | null>(null);
  const prevUnreadHotIdsRef = useRef<Set<string>>(new Set());
  const stateRef = useRef<WorkspaceStateData | null>(null);
  const workspaceLoadedRef = useRef(false);
  const pendingPersistPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const hydratePromiseRef = useRef<Promise<void> | null>(null);
  const confirmingActionIdsRef = useRef<Set<string>>(new Set());
  const inFlightUserMsgRef = useRef<{ sessionId: string; msg: AiChatMessage } | null>(null);
  const firestoreSyncTimerRef = useRef<number | null>(null);
  const activeWorkspaceNameRef = useRef<string>('Workspace');

  const syncSealedVaultBackup = useCallback(async (workspaceId: string, email?: string | null) => {
    if (!workspaceId) return;
    try {
      const res = await fetchWorkspaceVaultBackupApi();
      if (!res?.sealedVault || res.count <= 0) return;
      writeLocalSealedVault(res.sealedVault, email, workspaceId);
      const latestUser = auth.currentUser;
      if (latestUser) {
        await saveWorkspaceSealedVaultToFirestore(latestUser, workspaceId, res.sealedVault, res.count);
      }
    } catch {
      // ignore if user is non-admin or backend offline
    }
  }, []);

  const scheduleFirestoreSync = useCallback((nextData: WorkspaceStateData) => {
    const fbUser = auth.currentUser;
    if (!fbUser || !workspaceLoadedRef.current) return;
    const wsId = getMemoryWorkspaceId() || getDeterministicFirebaseWorkspaceId(fbUser.uid);
    if (!wsId) return;
    if (firestoreSyncTimerRef.current !== null) {
      window.clearTimeout(firestoreSyncTimerRef.current);
    }
    firestoreSyncTimerRef.current = window.setTimeout(() => {
      firestoreSyncTimerRef.current = null;
      const latestUser = auth.currentUser;
      if (!latestUser) return;
      void syncWorkspaceToFirestore(
        latestUser,
        wsId,
        activeWorkspaceNameRef.current || 'Workspace',
        nextData,
      );
      if (Array.isArray(nextData.accounts) && nextData.accounts.some((a) => a.health !== 'needs_reauth')) {
        void syncSealedVaultBackup(wsId, currentUserEmailRef.current);
      }
    }, 1500);
  }, [syncSealedVaultBackup]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastNotification, 'id'>) => {
    const id = `tst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [{ id, ...toast }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6500);
  }, []);

  const applyServerState = useCallback(
    (data: WorkspaceStateData) => {
      stateRef.current = data;
      const existingCache = readClientCache(currentUserEmailRef.current);
      const shouldPreserveExistingCache =
        !workspaceLoadedRef.current && hasMissingBackupSections(data, existingCache);
      if ((!isWorkspaceDataEmpty(data) || isWorkspaceDataEmpty(existingCache)) && !shouldPreserveExistingCache) {
        writeClientCache(data, currentUserEmailRef.current);
      }
      const nextAccounts = Array.isArray(data.accounts) ? data.accounts : [];
      setAccounts(nextAccounts);
      void syncSmtpStatusFromServer(nextAccounts);
      setContacts(Array.isArray(data.contacts) ? data.contacts : []);
      setSegments(Array.isArray(data.segments) ? data.segments : []);
      setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
      setQueueJobs(Array.isArray(data.queueJobs) ? data.queueJobs : []);
      const nextThreads = Array.isArray(data.inboxThreads) ? data.inboxThreads : [];
      setInboxThreads(nextThreads);
      setSentMessages(Array.isArray(data.sentMessages) ? data.sentMessages : []);
      setDncList(Array.isArray(data.dncList) ? data.dncList : []);
      setWarmupLogs(Array.isArray(data.warmupLogs) ? data.warmupLogs : []);
      setActivityFeed(Array.isArray(data.activityFeed) ? data.activityFeed : []);
      setAwayAutoReplies(Array.isArray(data.awayAutoReplies) ? data.awayAutoReplies : []);
      setDomainReports(data.domainReports ?? {});
      setOnboarding(data.onboarding ?? { dismissed: false, dnsChecked: false });
      const nextSessions = Array.isArray(data.chatSessions) ? data.chatSessions : [];
      const nextActiveId =
        data.activeChatSessionId && nextSessions.some((s) => s.id === data.activeChatSessionId)
          ? data.activeChatSessionId
          : nextSessions[0]?.id ?? null;
      const activeSess = nextSessions.find((s) => s.id === nextActiveId);
      let resolvedMsgs = activeSess
        ? activeSess.messages
        : Array.isArray(data.chatMessages)
          ? data.chatMessages
          : [];
      const inFlight = inFlightUserMsgRef.current;
      if (inFlight && inFlight.sessionId === (nextActiveId || inFlight.sessionId)) {
        if (!resolvedMsgs.some((m) => m.id === inFlight.msg.id)) {
          resolvedMsgs = [...resolvedMsgs, inFlight.msg];
        }
      }
      setChatSessions(nextSessions);
      setActiveChatSessionId(nextActiveId);
      setChatMessages(resolvedMsgs);
      setAiMemories(Array.isArray(data.aiMemories) ? data.aiMemories : []);
      if (data.settings) setSettings(data.settings);
      if (data.engine) {
        setQueueStatus(data.engine.queueStatus);
        setCountdownSeconds(data.engine.countdownSeconds);
        setActiveSenderId(data.engine.activeSenderId);
        setLastInboxSyncAt(data.engine.lastInboxSyncAt);
      }

      // Chime & toast on newly arrived hot buyers
      const soundOn = data.settings?.soundAlertsEnabled ?? true;
      const notifOn = data.settings?.notifications?.browserPushEnabled ?? false;
      for (const thr of nextThreads) {
        const isHot =
          thr.unread &&
          !thr.repliedBack &&
          (thr.category === 'Interested' || thr.category === 'Meeting' || thr.category === 'Hot Buyer / Interested');
        if (isHot && !prevUnreadHotIdsRef.current.has(thr.id)) {
          prevUnreadHotIdsRef.current.add(thr.id);
          if (workspaceLoadedRef.current) {
            if (soundOn) playHotBuyerChime();
            if (notifOn) {
              void triggerBrowserNotification(`${thr.category}: ${thr.contactName}`, thr.replyBody.slice(0, 120));
            }
            pushToast({
              tone: 'hot_buyer',
              title: `${thr.category} · ${thr.contactName}`,
              message: `${thr.company ? `${thr.company} — ` : ''}${thr.classificationReason}`,
              threadId: thr.id,
            });
          }
        }
      }

      workspaceLoadedRef.current = true;
      setWorkspaceLoaded(true);
      scheduleFirestoreSync(data);
    },
    [pushToast, scheduleFirestoreSync],
  );

  const persistPartialState = useCallback(
    (patch: Partial<WorkspaceStateData>) => {
      const currentFull: WorkspaceStateData = stateRef.current || {
        accounts,
        contacts,
        segments,
        campaigns,
        queueJobs,
        inboxThreads,
        sentMessages,
        dncList,
        warmupLogs,
        activityFeed,
        awayAutoReplies,
        domainReports,
        onboarding,
        chatMessages,
        chatSessions,
        activeChatSessionId,
        aiMemories,
        settings,
      };
      const merged = { ...currentFull, ...patch };
      stateRef.current = merged;
      writeClientCache(merged, currentUserEmailRef.current);
      scheduleFirestoreSync(merged);

      if (backendOffline) return Promise.resolve();
      const next = pendingPersistPromiseRef.current
        .catch(() => {})
        .then(async () => {
          try {
            const res = await saveWorkspaceStateApi(patch);
            if (res?.data) {
              stateRef.current = res.data;
            }
          } catch {
            // Transient save failure; SSE keeps state consistent
          }
        });
      pendingPersistPromiseRef.current = next;
      return next;
    },
    [
      accounts,
      activityFeed,
      aiMemories,
      activeChatSessionId,
      awayAutoReplies,
      backendOffline,
      campaigns,
      chatMessages,
      chatSessions,
      contacts,
      dncList,
      domainReports,
      onboarding,
      queueJobs,
      segments,
      sentMessages,
      settings,
      warmupLogs,
    ],
  );

  const refreshAiHealth = useCallback(async (force = false) => {
    try {
      const res = await fetchApiHealth(force);
      setAiHealth(res);
    } catch {
      // ignore offline
    }
  }, []);

  const refreshTokenLimits = useCallback(async () => {
    if (!getMemoryWorkspaceId()) return;
    try {
      const res = await fetchTokenLimits();
      if (Array.isArray(res.providers)) setTokenLimits(res.providers);
    } catch {
      // ignore
    }
  }, []);

  const refreshPersonalKeysStatus = useCallback(async (userEmail?: string | null) => {
    if (!getMemoryWorkspaceId()) {
      setPersonalKeysStatus(null);
      return;
    }
    try {
      const status = await fetchPersonalKeysStatusApi();
      const targetEmail = userEmail ?? currentUserEmailRef.current;
      const localKeys = readClientKeysCache(targetEmail);
      if (isServerPersonalKeysEmpty(status) && localKeys && hasCachedPersonalKeys(localKeys)) {
        try {
          const restored = await savePersonalKeysApi(localKeys);
          setPersonalKeysStatus(restored.keys);
          setAiHealth(restored.health);
          if (Array.isArray(restored.health?.providerTokenStatuses)) {
            setTokenLimits(restored.health.providerTokenStatuses);
          }
          return;
        } catch {
          // Fall back to server status if restore fails (e.g. non-admin role)
        }
      }
      setPersonalKeysStatus(status);
    } catch {
      // ignore
    }
  }, []);

  const refreshSalesPlaybook = useCallback(async () => {
    if (!getMemoryWorkspaceId()) return;
    try {
      const res = await fetchSalesPlaybookApi();
      if (Array.isArray(res.techniques)) setSalesPlaybook(res.techniques);
    } catch {
      // ignore
    }
  }, []);

  const stopSseStream = useCallback(() => {
    if (sseReconnectTimerRef.current !== null) {
      window.clearTimeout(sseReconnectTimerRef.current);
      sseReconnectTimerRef.current = null;
    }
    if (sseAbortRef.current) {
      sseAbortRef.current.abort();
      sseAbortRef.current = null;
    }
  }, []);

  const startSseStream = useCallback(() => {
    stopSseStream();
    if (!getMemoryWorkspaceId()) return;

    const controller = new AbortController();
    sseAbortRef.current = controller;

    const scheduleReconnect = () => {
      if (controller.signal.aborted || !getMemoryWorkspaceId() || backendOffline) return;
      if (sseReconnectTimerRef.current !== null) {
        window.clearTimeout(sseReconnectTimerRef.current);
      }
      sseReconnectTimerRef.current = window.setTimeout(() => {
        sseReconnectTimerRef.current = null;
        if (getMemoryWorkspaceId()) startSseStream();
      }, 3000);
    };

    void (async () => {
      try {
        const res = await fetch(resolveApiUrl('/api/workspace/stream'), {
          credentials: 'include',
          headers: getAuthHeaders(),
          signal: controller.signal,
        });
        const ct = res.headers.get('content-type') || '';
        if (res.status === 401) {
          const recovered = await attemptSilentSessionRefresh();
          if (recovered && !controller.signal.aborted) {
            scheduleReconnect();
          }
          return;
        }
        if (res.status === 403 || res.status === 404 || res.status === 405 || !ct.includes('text/event-stream')) {
          return;
        }
        if (!res.ok || !res.body) {
          scheduleReconnect();
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let eventName = 'message';
            let dataLine = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) continue;
            try {
              const payload = JSON.parse(dataLine);
              if (eventName === 'state') {
                applyServerState(payload as WorkspaceStateData);
              } else if (eventName === 'tick') {
                const eng = payload as {
                  queueStatus: 'idle' | 'running' | 'paused';
                  countdownSeconds: number;
                  activeSenderId: string | null;
                  lastInboxSyncAt: string | null;
                };
                setQueueStatus(eng.queueStatus);
                setCountdownSeconds(eng.countdownSeconds);
                setActiveSenderId(eng.activeSenderId);
                setLastInboxSyncAt(eng.lastInboxSyncAt);
              }
            } catch {
              // ignore malformed SSE JSON frame
            }
          }
        }
        scheduleReconnect();
      } catch {
        scheduleReconnect();
      }
    })();
  }, [applyServerState, backendOffline, stopSseStream]);

  const recoverSessionFromFirebase = useCallback(async (): Promise<boolean> => {
    try {
      await auth.authStateReady();
      const fbUser = auth.currentUser;
      if (!fbUser) return false;
      const idToken = await fbUser.getIdToken(true);
      const fbSession = await loginWithFirebaseIdTokenApi(idToken);
      setMemorySessionToken(fbSession.token);
      setMemoryWorkspaceId(fbSession.activeWorkspaceId);
      setBackendOffline(false);

      const userEmail = fbSession.user?.email || fbUser.email || currentUserEmailRef.current;
      if (userEmail) {
        currentUserEmailRef.current = userEmail;
        const localBackup = stateRef.current || readClientCache(userEmail);
        if (localBackup && !isWorkspaceDataEmpty(localBackup)) {
          try {
            await restoreWorkspaceFromBackupApi({
              workspaceId: fbSession.activeWorkspaceId,
              setActive: true,
              state: localBackup,
            });
          } catch {
            // ignore non-fatal background restore error
          }
        }
        const localKeys = readClientKeysCache(userEmail);
        if (localKeys && hasCachedPersonalKeys(localKeys)) {
          try {
            const status = await fetchPersonalKeysStatusApi();
            if (isServerPersonalKeysEmpty(status)) {
              await savePersonalKeysApi(localKeys);
            }
          } catch {
            // ignore non-fatal key restore error
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  const hydrateAuthenticatedSession = useCallback(async () => {
    if (hydratePromiseRef.current) {
      return hydratePromiseRef.current;
    }

    const task = (async () => {
      let me = await fetchAuthMeApi();
      let isOffline = Boolean(me.backendOffline);
      setBackendOffline(isOffline);

      await auth.authStateReady();
      const fbUser = auth.currentUser;

      if (!me.user && fbUser) {
        const tryExchange = async (): Promise<boolean> => {
          const idToken = await fbUser.getIdToken(true);
          const fbSession = await loginWithFirebaseIdTokenApi(idToken);
          setMemorySessionToken(fbSession.token);
          setMemoryWorkspaceId(fbSession.activeWorkspaceId);
          me = await fetchAuthMeApi();
          isOffline = Boolean(me.backendOffline);
          setBackendOffline(isOffline);
          return Boolean(me.user);
        };

        try {
          const ok = await tryExchange();
          if (!ok && isOffline) {
            // Retry once briefly if Cloud Run / server container is waking from cold start
            await new Promise((r) => window.setTimeout(r, 1200));
            await tryExchange();
          }
        } catch {
          if (isOffline) {
            await new Promise((r) => window.setTimeout(r, 1200));
            try {
              await tryExchange();
            } catch {
              // Still offline/waking; keep Firebase user signed in locally below
            }
          }
        }
      }

      if (!me.user) {
        // Never kick a signed-in Firebase user (e.g. phone PWA waking offline/cold-start) to SignInView
        if (fbUser && fbUser.email) {
          const fallbackEmail = fbUser.email.trim().toLowerCase();
          currentUserEmailRef.current = fallbackEmail;
          setCurrentUser({
            id: `usr_${fbUser.uid}`,
            email: fallbackEmail,
            name: fbUser.displayName || fallbackEmail.split('@')[0] || 'User',
            ...(fbUser.photoURL ? { photoUrl: fbUser.photoURL } : {}),
            authProvider: 'google',
            createdAt: new Date().toISOString(),
          });
          let localBackup = readClientCache(fallbackEmail);
          if (!localBackup || isWorkspaceDataEmpty(localBackup)) {
            const fsWsId = await findFirestoreWorkspaceIdForUser(fbUser);
            const cloudBackup = await loadWorkspaceFromFirestore(fbUser, fsWsId, DEFAULT_SETTINGS);
            if (cloudBackup && !isWorkspaceDataEmpty(cloudBackup)) {
              localBackup = cloudBackup;
            }
          }
          if (localBackup) {
            applyServerState({
              accounts: localBackup.accounts || [],
              contacts: localBackup.contacts || [],
              segments: localBackup.segments || [],
              campaigns: localBackup.campaigns || [],
              queueJobs: localBackup.queueJobs || [],
              inboxThreads: localBackup.inboxThreads || [],
              sentMessages: localBackup.sentMessages || [],
              dncList: localBackup.dncList || [],
              warmupLogs: localBackup.warmupLogs || [],
              activityFeed: localBackup.activityFeed || [],
              awayAutoReplies: localBackup.awayAutoReplies || [],
              domainReports: localBackup.domainReports || {},
              onboarding: localBackup.onboarding || { dismissed: false, dnsChecked: false },
              chatMessages: localBackup.chatMessages || [],
              chatSessions: localBackup.chatSessions || [],
              activeChatSessionId: localBackup.activeChatSessionId ?? null,
              aiMemories: localBackup.aiMemories || [],
              settings: localBackup.settings || DEFAULT_SETTINGS,
            });
          } else {
            setWorkspaceLoaded(true);
          }
          setAuthReady(true);
          return;
        }

        setMemoryWorkspaceId(null);
        setCurrentUser(null);
        setWorkspaces([]);
        setPendingInvites([]);
        setWorkspaceLoaded(true);
        setAuthReady(true);
        return;
      }

      const activeWsId = me.activeWorkspaceId || me.workspaces[0]?.id || null;
      const activeWsObj = (me.workspaces || []).find((w) => w.id === activeWsId);
      activeWorkspaceNameRef.current = activeWsObj?.name || 'Workspace';
      currentUserEmailRef.current = me.user.email;
      setCurrentUser(me.user);
      setWorkspaces(me.workspaces || []);
      setPendingInvites(me.pendingInvites || []);
      setMemoryWorkspaceId(activeWsId);

      if (activeWsId) {
        const wsData = await fetchWorkspaceStateApi();
        let stateToApply = wsData.data;

        let fsWsIdForVault: string | null = null;
        if (fbUser) {
          fsWsIdForVault = await findFirestoreWorkspaceIdForUser(fbUser);
          await ensureFirestoreWorkspaceBootstrap(
            fbUser,
            activeWsId,
            activeWsObj?.name || `${me.user.name || 'My'}'s Workspace`,
          );
        }

        // Restore sealed Gmail OAuth / SMTP credentials onto fresh/restarted server before state recovery
        const serverVaultCheck = await fetchWorkspaceVaultBackupApi().catch(() => null);
        if (serverVaultCheck && serverVaultCheck.count === 0) {
          let sealedVaultBackup: SealedVaultEnvelope | null = null;
          if (fbUser) {
            sealedVaultBackup = await loadWorkspaceSealedVaultFromFirestore(fbUser, activeWsId);
            if (!sealedVaultBackup && fsWsIdForVault && fsWsIdForVault !== activeWsId) {
              sealedVaultBackup = await loadWorkspaceSealedVaultFromFirestore(fbUser, fsWsIdForVault);
            }
          }
          if (!sealedVaultBackup) {
            sealedVaultBackup = readLocalSealedVault(me.user.email, activeWsId);
          }
          if (sealedVaultBackup) {
            try {
              const vaultRestored = await restoreWorkspaceVaultApi(sealedVaultBackup);
              if (vaultRestored?.restoredCount > 0 && vaultRestored.data) {
                stateToApply = vaultRestored.data;
              }
            } catch {
              // Key mismatch or offline: continue with state restore and let user re-auth if needed
            }
          }
        }

        // Ensure Firestore cloud persistence is bootstrapped and restore any sections wiped by server republish/restart
        if (fbUser) {
          const fsWsId = fsWsIdForVault || (await findFirestoreWorkspaceIdForUser(fbUser));
          let cloudBackup = await loadWorkspaceFromFirestore(
            fbUser,
            activeWsId,
            stateToApply.settings || DEFAULT_SETTINGS,
          );
          if ((!cloudBackup || isWorkspaceDataEmpty(cloudBackup)) && fsWsId !== activeWsId) {
            cloudBackup = await loadWorkspaceFromFirestore(
              fbUser,
              fsWsId,
              stateToApply.settings || DEFAULT_SETTINGS,
            );
          }
          if (
            cloudBackup &&
            !isWorkspaceDataEmpty(cloudBackup) &&
            (isWorkspaceDataEmpty(stateToApply) || hasMissingBackupSections(stateToApply, cloudBackup))
          ) {
            try {
              const restored = await restoreWorkspaceFromBackupApi({
                workspaceId: activeWsId,
                name: activeWsObj?.name,
                setActive: true,
                state: cloudBackup,
              });
              if (restored?.state) {
                stateToApply = restored.state;
              }
            } catch {
              // ignore transient cloud restore error
            }
          }
        }

        // If the server container restarted & wiped ephemeral disk (completely or partially),
        // also check browser cache or Google Sheet database!
        const localBackup = readClientCache(me.user.email);
        if (
          localBackup &&
          !isWorkspaceDataEmpty(localBackup) &&
          (isWorkspaceDataEmpty(stateToApply) || hasMissingBackupSections(stateToApply, localBackup))
        ) {
          try {
            const restored = await restoreWorkspaceFromBackupApi({
              workspaceId: activeWsId,
              name: activeWsObj?.name,
              setActive: true,
              state: localBackup,
            });
            if (restored?.state) {
              stateToApply = restored.state;
            }
          } catch {
            // ignore transient restore error
          }
        }

        if (isWorkspaceDataEmpty(stateToApply)) {
          const sheetsToken = getInMemorySheetsAccessToken();
          if (sheetsToken) {
            try {
              const sheetBackup = await restoreWorkspaceFromGoogleSheet({
                accessToken: sheetsToken,
                userEmail: me.user.email,
                workspaceId: activeWsId,
                workspaceName: activeWsObj?.name || 'Workspace',
              });
              if (!isWorkspaceDataEmpty(sheetBackup.state)) {
                const restored = await restoreWorkspaceFromBackupApi({
                  workspaceId: activeWsId,
                  name: activeWsObj?.name,
                  setActive: true,
                  state: sheetBackup.state,
                });
                if (restored?.state) {
                  stateToApply = restored.state;
                }
              }
            } catch {
              // No existing Google Sheet database found yet; proceed cleanly
            }
          }
        }

        applyServerState(stateToApply);
        startSseStream();
        if (Array.isArray(stateToApply.accounts) && stateToApply.accounts.some((a) => a.health !== 'needs_reauth')) {
          void syncSealedVaultBackup(activeWsId, me.user.email);
        }
      }

      await refreshPersonalKeysStatus(me.user.email);
      void Promise.all([
        refreshAiHealth(false),
        refreshTokenLimits(),
        refreshSalesPlaybook(),
      ]);
      setAuthReady(true);
    })();

    hydratePromiseRef.current = task.finally(() => {
      hydratePromiseRef.current = null;
    });
    return hydratePromiseRef.current;
  }, [
    applyServerState,
    refreshAiHealth,
    refreshPersonalKeysStatus,
    refreshSalesPlaybook,
    refreshTokenLimits,
    startSseStream,
    syncSealedVaultBackup,
  ]);

  // Register global 401 session recovery handler for all API calls
  useEffect(() => {
    registerSessionRefreshHandler(recoverSessionFromFirebase);
    return () => {
      registerSessionRefreshHandler(null);
    };
  }, [recoverSessionFromFirebase]);

  // Keep mobile PWA & browser tabs authenticated and synced across sleep/wake & reconnects
  useEffect(() => {
    const handleWakeOrOnline = () => {
      if (document.visibilityState === 'hidden') return;
      if (auth.currentUser || currentUserEmailRef.current) {
        if (!getMemoryWorkspaceId() || backendOffline) {
          void hydrateAuthenticatedSession();
        } else {
          startSseStream();
        }
      }
    };
    document.addEventListener('visibilitychange', handleWakeOrOnline);
    window.addEventListener('online', handleWakeOrOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleWakeOrOnline);
      window.removeEventListener('online', handleWakeOrOnline);
    };
  }, [backendOffline, hydrateAuthenticatedSession, startSseStream]);

  // Restore active session on mount via HttpOnly session cookie & handle OAuth redirect params
  useEffect(() => {
    void hydrateAuthenticatedSession();
    try {
      const url = new URL(window.location.href);
      const navParam = url.searchParams.get('nav');
      const gmailConnected = url.searchParams.get('gmail_connected');
      const oauthError = url.searchParams.get('oauth_error');
      const googleLogin = url.searchParams.get('google_login');

      if (
        navParam === 'today' ||
        navParam === 'inbox' ||
        navParam === 'campaigns' ||
        navParam === 'audience' ||
        navParam === 'senders' ||
        navParam === 'settings'
      ) {
        setActiveNav(navParam);
      }
      if (gmailConnected) {
        const wsIdNow = getMemoryWorkspaceId();
        if (wsIdNow) {
          void syncSealedVaultBackup(wsIdNow, currentUserEmailRef.current);
        }
        pushToast({
          tone: 'success',
          title: `Gmail connected: ${gmailConnected}`,
          message: 'Encrypted OAuth tokens backed up for automatic recovery across restarts.',
        });
      }
      if (oauthError && getMemoryWorkspaceId()) {
        pushToast({
          tone: 'error',
          title: 'Google connection failed',
          message: oauthError,
        });
      }
      if (navParam || gmailConnected || googleLogin || (oauthError && getMemoryWorkspaceId())) {
        url.searchParams.delete('nav');
        url.searchParams.delete('gmail_connected');
        url.searchParams.delete('google_login');
        if (getMemoryWorkspaceId()) {
          url.searchParams.delete('oauth_error');
        }
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore URL parse error
    }
    return () => {
      stopSseStream();
    };
  }, [hydrateAuthenticatedSession, pushToast, stopSseStream, syncSealedVaultBackup]);

  const registerAccount = useCallback(
    async (params: { email: string; password: string; name?: string }) => {
      const res = await registerUserApi(params);
      setMemorySessionToken(res.token);
      setMemoryWorkspaceId(res.activeWorkspaceId);
      await hydrateAuthenticatedSession();
      pushToast({
        tone: 'success',
        title: 'Workspace ready',
        message: `Signed in as ${res.user.email}.`,
      });
      return res.user;
    },
    [hydrateAuthenticatedSession, pushToast],
  );

  const loginAccount = useCallback(
    async (params: { email: string; password: string }) => {
      const res = await loginUserApi(params);
      setMemorySessionToken(res.token);
      setMemoryWorkspaceId(res.activeWorkspaceId);
      await hydrateAuthenticatedSession();
      pushToast({
        tone: 'success',
        title: 'Signed in',
        message: `Welcome back, ${res.user.name}.`,
      });
      return res.user;
    },
    [hydrateAuthenticatedSession, pushToast],
  );

  const loginWithFirebaseToken = useCallback(
    async (idToken: string) => {
      const res = await loginWithFirebaseIdTokenApi(idToken);
      setMemorySessionToken(res.token);
      setMemoryWorkspaceId(res.activeWorkspaceId);
      await hydrateAuthenticatedSession();
      pushToast({
        tone: 'success',
        title: 'Signed in with Google',
        message: `Welcome back, ${res.user.name}.`,
      });
      return res.user;
    },
    [hydrateAuthenticatedSession, pushToast],
  );

  const refreshWorkspaceState = useCallback(async () => {
    if (!getMemoryWorkspaceId()) return;
    const wsData = await fetchWorkspaceStateApi();
    applyServerState(wsData.data);
  }, [applyServerState]);

  const restoreWorkspaceBackup = useCallback(
    async (backup: Partial<WorkspaceStateData>) => {
      const wsId = getMemoryWorkspaceId();
      if (!wsId) throw new Error('No active workspace.');
      const wsObj = workspaces.find((w) => w.id === wsId);
      try {
        const res = await restoreWorkspaceFromBackupApi({
          workspaceId: wsId,
          name: wsObj?.name,
          setActive: true,
          state: backup,
        });
        if (res?.restored && res.state) {
          applyServerState(res.state);
          return;
        }
      } catch {
        // Fallback to partial patch save if workspace is already populated
      }
      const saved = await saveWorkspaceStateApi(backup);
      if (saved?.data) {
        applyServerState(saved.data);
      }
    },
    [applyServerState, workspaces],
  );

  const logoutAccount = useCallback(async () => {
    stopSseStream();
    if (firestoreSyncTimerRef.current !== null) {
      window.clearTimeout(firestoreSyncTimerRef.current);
      firestoreSyncTimerRef.current = null;
    }
    resetFirestoreSyncCaches();
    setInMemorySheetsAccessToken(null);
    currentUserEmailRef.current = null;
    stateRef.current = null;
    workspaceLoadedRef.current = false;
    await Promise.allSettled([logoutUserApi(), signOut(auth)]);
    setMemorySessionToken(null);
    setMemoryWorkspaceId(null);
    setCurrentUser(null);
    setWorkspaces([]);
    setPendingInvites([]);
    setAccounts([]);
    setContacts([]);
    setSegments([]);
    setCampaigns([]);
    setQueueJobs([]);
    setInboxThreads([]);
    setSentMessages([]);
    setDncList([]);
    setChatMessages([]);
    setChatSessions([]);
    setActiveChatSessionId(null);
    setAiMemories([]);
    setPersonalKeysStatus(null);
  }, [stopSseStream]);

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      resetFirestoreSyncCaches();
      const res = await selectTeamWorkspaceApi(workspaceId);
      activeWorkspaceNameRef.current = res.workspace.name || 'Workspace';
      setMemoryWorkspaceId(res.workspace.id);
      const wsState = await fetchWorkspaceStateApi();
      applyServerState(wsState.data);
      startSseStream();
      const wsMeta = await fetchWorkspacesApi();
      setWorkspaces(wsMeta.workspaces);
      setPendingInvites(wsMeta.pendingInvites);
      void refreshPersonalKeysStatus();
      void refreshAiHealth(false);
      pushToast({
        tone: 'info',
        title: `Switched to ${res.workspace.name}`,
        message: 'Live state synced.',
      });
    },
    [
      applyServerState,
      pushToast,
      refreshAiHealth,
      refreshPersonalKeysStatus,
      startSseStream,
    ],
  );

  const createWorkspace = useCallback(
    async (name: string) => {
      const res = await createTeamWorkspaceApi(name);
      await switchWorkspace(res.workspace.id);
      return res.workspace;
    },
    [switchWorkspace],
  );

  const inviteTeammate = useCallback(
    async (email: string, role: 'admin' | 'member') => {
      const wsId = getMemoryWorkspaceId();
      if (!wsId) throw new Error('No active workspace.');
      const res = await inviteTeamMemberApi(wsId, email, role);
      const wsMeta = await fetchWorkspacesApi();
      setWorkspaces(wsMeta.workspaces);
      setPendingInvites(wsMeta.pendingInvites);
      pushToast({
        tone: 'success',
        title: 'Teammate invited',
        message: `${email} will see the invitation when they sign in.`,
      });
      return res.invite;
    },
    [pushToast],
  );

  const acceptInvite = useCallback(
    async (inviteId: string) => {
      const res = await acceptTeamInviteApi(inviteId);
      await switchWorkspace(res.workspace.id);
    },
    [switchWorkspace],
  );

  const revokeInvite = useCallback(async (inviteId: string) => {
    const wsId = getMemoryWorkspaceId();
    if (!wsId) return;
    await revokeTeamInviteApi(wsId, inviteId);
    const wsMeta = await fetchWorkspacesApi();
    setWorkspaces(wsMeta.workspaces);
  }, []);

  const removeMember = useCallback(async (userId: string) => {
    const wsId = getMemoryWorkspaceId();
    if (!wsId) return;
    await removeTeamMemberApi(wsId, userId);
    const wsMeta = await fetchWorkspacesApi();
    setWorkspaces(wsMeta.workspaces);
  }, []);

  const savePersonalKeys = useCallback(
    async (params: {
      keyMode?: PersonalKeyMode;
      geminiApiKey?: string | null;
      groqApiKey?: string | null;
      opencodeApiKey?: string | null;
      ollamaApiKey?: string | null;
      ollamaBaseUrl?: string | null;
      openrouterApiKey?: string | null;
    }) => {
      const res = await savePersonalKeysApi(params);
      writeClientKeysCache(currentUserEmailRef.current, params);
      setPersonalKeysStatus(res.keys);
      setAiHealth(res.health);
      if (Array.isArray(res.health?.providerTokenStatuses)) {
        setTokenLimits(res.health.providerTokenStatuses);
      }
      pushToast({
        tone: 'success',
        title: 'API keys encrypted & saved',
        message: 'Stored in AES-256-GCM vault and backed up in your browser cache.',
      });
    },
    [pushToast],
  );

  const dismissOnboarding = useCallback(() => {
    const next = { ...onboarding, dismissed: true };
    setOnboarding(next);
    void persistPartialState({ onboarding: next });
  }, [onboarding, persistPartialState]);

  const updateSettings = useCallback(
    (partial: Partial<RotationSettings>) => {
      const next = { ...settings, ...partial };
      setSettings(next);
      void persistPartialState({ settings: next });
    },
    [persistPartialState, settings],
  );

  const connectSmtpAccount = useCallback(
    (params: {
      accountId: string;
      email: string;
      displayName: string;
      avatarUrl?: string;
      provider: 'gmail_oauth' | 'gmail_app_password' | 'custom_smtp';
      smtpHost?: string;
      smtpPort?: number;
      imapHost?: string;
      imapPort?: number;
      dailyLimit?: number;
      batchCap?: number;
    }) => {
      markSmtpAccountActive(params.accountId, params.provider);
      const resolvedAvatar =
        params.avatarUrl?.trim() ||
        (currentUser?.email?.toLowerCase() === params.email.toLowerCase() ? currentUser.photoUrl : undefined);
      const nextAccounts = (() => {
        const existing = accounts.find(
          (a) => a.id === params.accountId || a.email.toLowerCase() === params.email.toLowerCase(),
        );
        if (existing) {
          return accounts.map((a) =>
            a.id === existing.id
              ? {
                  ...a,
                  id: params.accountId,
                  displayName: params.displayName,
                  ...(resolvedAvatar ? { avatarUrl: resolvedAvatar } : {}),
                  provider: params.provider,
                  smtpHost: params.smtpHost,
                  smtpPort: params.smtpPort,
                  imapHost: params.imapHost,
                  imapPort: params.imapPort,
                  health: 'healthy' as const,
                  lastError: undefined,
                }
              : a,
          );
        }
        const added: SenderAccount = {
          id: params.accountId,
          email: params.email.toLowerCase(),
          displayName: params.displayName,
          ...(resolvedAvatar ? { avatarUrl: resolvedAvatar } : {}),
          provider: params.provider,
          smtpHost: params.smtpHost,
          smtpPort: params.smtpPort,
          imapHost: params.imapHost,
          imapPort: params.imapPort,
          health: 'healthy',
          dailyLimit: params.dailyLimit ?? 50,
          batchCap: params.batchCap ?? 20,
          sentToday: 0,
          batchSentCount: 0,
          warmupStage: 'Day 1-7 (Ramp)',
          warmupScore: 78,
          warmupEnabled: true,
          warmupDailyTarget: 10,
          warmupSentToday: 0,
        };
        return [added, ...accounts];
      })();

      setAccounts(nextAccounts);
      void persistPartialState({ accounts: nextAccounts });
      const wsIdNow = getMemoryWorkspaceId();
      if (wsIdNow) {
        void syncSealedVaultBackup(wsIdNow, currentUserEmailRef.current);
      }
      pushToast({
        tone: 'success',
        title: `Sender connected: ${params.email}`,
        message: 'Verified credentials encrypted & backed up in vault.',
      });
    },
    [accounts, currentUser, persistPartialState, pushToast, syncSealedVaultBackup],
  );

  const updateAccount = useCallback(
    (id: string, partial: Partial<SenderAccount>) => {
      const next = accounts.map((a) => (a.id === id ? { ...a, ...partial } : a));
      setAccounts(next);
      void persistPartialState({ accounts: next });
    },
    [accounts, persistPartialState],
  );

  const removeAccount = useCallback(
    (id: string) => {
      clearAccountAccessToken(id);
      const next = accounts.filter((a) => a.id !== id);
      setAccounts(next);
      void persistPartialState({ accounts: next });
    },
    [accounts, persistPartialState],
  );

  const resetAccountHealth = useCallback(
    (id: string) => {
      const next = accounts.map((a) =>
        a.id === id
          ? {
              ...a,
              health: 'healthy' as const,
              batchSentCount: 0,
              bounceCountHour: 0,
              cooldownUntil: undefined,
              lastError: undefined,
            }
          : a,
      );
      setAccounts(next);
      void persistPartialState({ accounts: next });
    },
    [accounts, persistPartialState],
  );

  const checkAccountDns = useCallback(
    async (domainOrEmail: string, selectors?: string[]) => {
      const report = await checkDomainDeliverabilityApi(domainOrEmail, selectors);
      const nextReports = { ...domainReports, [report.domain]: report };
      const nextOnboarding = { ...onboarding, dnsChecked: true };
      setDomainReports(nextReports);
      setOnboarding(nextOnboarding);
      void persistPartialState({ domainReports: nextReports, onboarding: nextOnboarding });
      return report;
    },
    [domainReports, onboarding, persistPartialState],
  );

  const runWarmupCycle = useCallback(
    async (onlyAccountIds?: string[]) => {
      const bypassHealth = Boolean(settings.rotationRules?.bypassHealthCheck);
      const targets = accounts.filter((a) =>
        onlyAccountIds && onlyAccountIds.length > 0
          ? onlyAccountIds.includes(a.id)
          : bypassHealth
            ? a.health !== 'paused'
            : a.health === 'healthy',
      );
      const res = await runWarmupCycleApi({
        accounts: targets.map((a) => ({ id: a.id, email: a.email, displayName: a.displayName })),
        routing: settings.aiRouting,
      });
      const nextLogs = [...res.logs, ...warmupLogs].slice(0, 200);
      const sentIds = new Set(res.logs.filter((l) => l.status === 'sent').map((l) => l.fromAccountId));
      const nextAccounts = accounts.map((a) =>
        sentIds.has(a.id)
          ? { ...a, warmupSentToday: (a.warmupSentToday || 0) + 1, warmupScore: Math.min(100, (a.warmupScore || 75) + 2) }
          : a,
      );
      setWarmupLogs(nextLogs);
      setAccounts(nextAccounts);
      void persistPartialState({ warmupLogs: nextLogs, accounts: nextAccounts });
      pushToast({
        tone: 'success',
        title: 'Warmup cycle completed',
        message: `${sentIds.size} peer check-ins delivered cleanly.`,
      });
      return nextLogs;
    },
    [accounts, persistPartialState, pushToast, settings.aiRouting, warmupLogs],
  );

  const addContacts = useCallback(
    (newContacts: Contact[]) => {
      const dncSet = new Set(dncList.map((d) => d.email.toLowerCase()));
      const existing = new Set(contacts.map((c) => c.email.toLowerCase()));
      const deduped = newContacts.filter((c) => {
        const lower = c.email.toLowerCase();
        if (existing.has(lower) || dncSet.has(lower)) return false;
        existing.add(lower);
        return true;
      });
      if (deduped.length === 0) return;
      const next = [...deduped, ...contacts];
      setContacts(next);
      void persistPartialState({ contacts: next });
    },
    [contacts, dncList, persistPartialState],
  );

  const removeContact = useCallback(
    (id: string) => {
      const target = contacts.find((c) => c.id === id);
      const next = contacts.filter((c) => c.id !== id);
      const nextJobs = queueJobs.map((j) =>
        (j.contactId === id ||
          (target && j.contactEmail.toLowerCase() === target.email.toLowerCase())) &&
        j.status === 'queued'
          ? { ...j, status: 'halted' as const, error: 'Contact deleted' }
          : j,
      );
      setContacts(next);
      setQueueJobs(nextJobs);
      void persistPartialState({ contacts: next, queueJobs: nextJobs });
    },
    [contacts, persistPartialState, queueJobs],
  );

  const bulkDeleteContacts = useCallback(
    (contactIds: string[]) => {
      const idSet = new Set(contactIds);
      const targetEmails = new Set(
        contacts.filter((c) => idSet.has(c.id)).map((c) => c.email.toLowerCase()),
      );
      const next = contacts.filter((c) => !idSet.has(c.id));
      const nextJobs = queueJobs.map((j) =>
        (idSet.has(j.contactId) || targetEmails.has(j.contactEmail.toLowerCase())) &&
        j.status === 'queued'
          ? { ...j, status: 'halted' as const, error: 'Contact deleted' }
          : j,
      );
      setContacts(next);
      setQueueJobs(nextJobs);
      void persistPartialState({ contacts: next, queueJobs: nextJobs });
    },
    [contacts, persistPartialState, queueJobs],
  );

  const addToDnc = useCallback(
    (email: string, reason: string, source: DncEntry['source'] = 'manual') => {
      const lower = email.trim().toLowerCase();
      if (!lower) return;
      const nextDnc = dncList.some((d) => d.email.toLowerCase() === lower)
        ? dncList
        : [{ email: lower, reason, addedAt: new Date().toISOString(), source }, ...dncList];
      const nextContacts = contacts.map((c) =>
        c.email.toLowerCase() === lower ? { ...c, status: 'dnc' as const } : c,
      );
      const nextJobs = queueJobs.map((j) =>
        j.contactEmail.toLowerCase() === lower && j.status === 'queued'
          ? { ...j, status: 'halted' as const, error: reason }
          : j,
      );
      setDncList(nextDnc);
      setContacts(nextContacts);
      setQueueJobs(nextJobs);
      void persistPartialState({ dncList: nextDnc, contacts: nextContacts, queueJobs: nextJobs });
    },
    [contacts, dncList, persistPartialState, queueJobs],
  );

  const bulkAddToDnc = useCallback(
    (contactIds: string[], reason: string) => {
      const idSet = new Set(contactIds);
      const targetEmails = new Set(
        contacts.filter((c) => idSet.has(c.id)).map((c) => c.email.toLowerCase()),
      );
      const existingDnc = new Set(dncList.map((d) => d.email.toLowerCase()));
      const additions: DncEntry[] = Array.from(targetEmails)
        .filter((e) => !existingDnc.has(e))
        .map((email) => ({
          email,
          reason,
          addedAt: new Date().toISOString(),
          source: 'manual',
        }));
      const nextDnc = [...additions, ...dncList];
      const nextContacts = contacts.map((c) =>
        idSet.has(c.id) ? { ...c, status: 'dnc' as const } : c,
      );
      const nextJobs = queueJobs.map((j) =>
        targetEmails.has(j.contactEmail.toLowerCase()) && j.status === 'queued'
          ? { ...j, status: 'halted' as const, error: reason }
          : j,
      );
      setDncList(nextDnc);
      setContacts(nextContacts);
      setQueueJobs(nextJobs);
      void persistPartialState({ dncList: nextDnc, contacts: nextContacts, queueJobs: nextJobs });
    },
    [contacts, dncList, persistPartialState, queueJobs],
  );

  const removeFromDnc = useCallback(
    (email: string) => {
      const lower = email.toLowerCase();
      const nextDnc = dncList.filter((d) => d.email.toLowerCase() !== lower);
      const nextContacts = contacts.map((c) =>
        c.email.toLowerCase() === lower && c.status === 'dnc' ? { ...c, status: 'active' as const } : c,
      );
      setDncList(nextDnc);
      setContacts(nextContacts);
      void persistPartialState({ dncList: nextDnc, contacts: nextContacts });
    },
    [contacts, dncList, persistPartialState],
  );

  const saveSegment = useCallback(
    (segment: Omit<LeadSegment, 'id' | 'createdAt'>): LeadSegment => {
      const created: LeadSegment = {
        ...segment,
        id: `seg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        createdAt: new Date().toISOString(),
      };
      const base = stateRef.current?.segments ?? segments;
      const next = [created, ...base];
      if (stateRef.current) {
        stateRef.current = { ...stateRef.current, segments: next };
      }
      setSegments(next);
      void persistPartialState({ segments: next });
      return created;
    },
    [persistPartialState, segments],
  );

  const deleteSegment = useCallback(
    (segmentId: string) => {
      const baseSegments = stateRef.current?.segments ?? segments;
      const target = baseSegments.find((s) => s.id === segmentId);
      const nextSegments = baseSegments.filter((s) => s.id !== segmentId);
      const baseContacts = stateRef.current?.contacts ?? contacts;
      const targetNameLower = target?.name.trim().toLowerCase();
      const nextContacts = targetNameLower
        ? baseContacts.map((c) =>
            (c.segment || '').trim().toLowerCase() === targetNameLower
              ? { ...c, segment: undefined }
              : c,
          )
        : baseContacts;
      if (stateRef.current) {
        stateRef.current = {
          ...stateRef.current,
          segments: nextSegments,
          contacts: nextContacts,
        };
      }
      setSegments(nextSegments);
      setContacts(nextContacts);
      void persistPartialState({ segments: nextSegments, contacts: nextContacts });
    },
    [contacts, persistPartialState, segments],
  );

  const assignSegmentToContacts = useCallback(
    (contactIds: string[], segmentName: string, tag?: string) => {
      const idSet = new Set(contactIds);
      const base = stateRef.current?.contacts ?? contacts;
      const next = base.map((c) => {
        if (!idSet.has(c.id)) return c;
        const nextTags = tag
          ? Array.from(new Set([...(c.tags ?? []), tag]))
          : c.tags;
        return { ...c, segment: segmentName, tags: nextTags };
      });
      if (stateRef.current) {
        stateRef.current = { ...stateRef.current, contacts: next };
      }
      setContacts(next);
      void persistPartialState({ contacts: next });
    },
    [contacts, persistPartialState],
  );

  const discoverAndAddLeads = useCallback(
    async (params: {
      query: string;
      industry: string;
      location: string;
      limit?: number;
      source?: LeadDiscoverySource;
      generateOffers?: boolean;
      offerContext?: string;
    }) => {
      const res = await discoverLeadsApi({ ...params, routing: settings.aiRouting });
      const newContacts: Contact[] = res.leads.map((l, idx) => ({
        id: `lead_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
        email: l.email,
        first_name: l.first_name,
        last_name: l.last_name,
        company: l.company,
        website: l.website,
        custom_1: l.custom_1,
        why_fit: l.custom_1 || `${l.industry || 'B2B'} · Verified ${l.validation.mxProvider}`,
        offer: l.offer,
        offerSubject: l.offerSubject,
        lead_source: l.lead_source,
        industry: l.industry,
        location: l.location,
        enriched_data: l.enriched_data,
        validationStatus: l.validation.status,
        validationReason: l.validation.reason,
        validationScore: l.validation.score,
        mxProvider: l.validation.mxProvider,
        status: 'active',
        createdAt: new Date().toISOString(),
      }));
      addContacts(newContacts);
      return {
        addedCount: newContacts.length,
        totalFound: res.leads.length,
        sourcesQueried: res.sourcesQueried,
        companiesScanned: res.companiesScanned,
      };
    },
    [addContacts, settings.aiRouting],
  );

  const startHighVolumeLeadDiscovery = useCallback(
    async (params: {
      query: string;
      industry: string;
      location: string;
      limit: number;
      source?: LeadDiscoverySource;
      generateOffers?: boolean;
      offerContext?: string;
    }) => {
      if (leadJobTimerRef.current) {
        window.clearInterval(leadJobTimerRef.current);
        leadJobTimerRef.current = null;
      }
      const started = await startLeadDiscoveryJobApi({ ...params, routing: settings.aiRouting });
      let cursor = 0;
      const poll = async () => {
        try {
          const snap = await pollLeadDiscoveryJobApi(started.id, cursor);
          setActiveLeadJob(snap);
          if (snap.newLeads.length > 0) {
            cursor = snap.nextCursor;
            const mapped: Contact[] = snap.newLeads.map((l, idx) => ({
              id: `lead_${Date.now()}_${cursor}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
              email: l.email,
              first_name: l.first_name,
              last_name: l.last_name,
              company: l.company,
              website: l.website,
              custom_1: l.custom_1,
              why_fit: l.custom_1 || `${l.industry} in ${l.location}`,
              offer: l.offer,
              offerSubject: l.offerSubject,
              lead_source: l.lead_source,
              industry: l.industry,
              location: l.location,
              enriched_data: l.enriched_data,
              validationStatus: l.validation.status,
              validationReason: l.validation.reason,
              validationScore: l.validation.score,
              mxProvider: l.validation.mxProvider,
              status: 'active',
              createdAt: new Date().toISOString(),
            }));
            addContacts(mapped);
          }
          if (snap.status !== 'running') {
            if (leadJobTimerRef.current) {
              window.clearInterval(leadJobTimerRef.current);
              leadJobTimerRef.current = null;
            }
          }
        } catch {
          // ignore single poll hiccup
        }
      };
      void poll();
      leadJobTimerRef.current = window.setInterval(() => void poll(), 900);
    },
    [addContacts, settings.aiRouting],
  );

  const cancelHighVolumeLeadDiscovery = useCallback(async () => {
    if (leadJobTimerRef.current) {
      window.clearInterval(leadJobTimerRef.current);
      leadJobTimerRef.current = null;
    }
    if (activeLeadJob?.id) {
      await cancelLeadDiscoveryJobApi(activeLeadJob.id);
      setActiveLeadJob((prev) => (prev ? { ...prev, status: 'cancelled' } : null));
    }
  }, [activeLeadJob]);

  const generateOffersForContacts = useCallback(
    async (contactIds: string[], offerContext: string) => {
      const idSet = new Set(contactIds);
      const targets = contacts.filter((c) => idSet.has(c.id)).slice(0, 30);
      if (targets.length === 0) return { updatedCount: 0 };
      const res = await generateLeadOffersApi({
        leads: targets.map((c) => ({
          email: c.email,
          first_name: c.first_name,
          company: c.company,
          website: c.website,
          industry: c.industry,
          location: c.location,
          custom_1: c.custom_1,
        })),
        offerContext,
        routing: settings.aiRouting,
      });
      const map = new Map(res.offers.map((o) => [o.email.toLowerCase(), o]));
      const next = contacts.map((c) => {
        const match = map.get(c.email.toLowerCase());
        return match ? { ...c, offer: match.offer, offerSubject: match.offerSubject } : c;
      });
      setContacts(next);
      void persistPartialState({ contacts: next });
      return { updatedCount: res.offers.length, providerUsed: res.providerUsed };
    },
    [contacts, persistPartialState, settings.aiRouting],
  );

  const enrichContactsWithWebsites = useCallback(
    async (contactIds: string[]) => {
      const idSet = new Set(contactIds);
      const targets = contacts.filter((c) => idSet.has(c.id)).slice(0, 15);
      if (targets.length === 0) return { enrichedCount: 0 };
      const res = await enrichLeadWebsitesApi({
        leads: targets.map((c) => ({
          id: c.id,
          email: c.email,
          company: c.company,
          website: c.website,
          industry: c.industry,
          location: c.location,
        })),
        routing: settings.aiRouting,
      });
      const byId = new Map(res.enrichments.map((e) => [e.id, e]));
      const next = contacts.map((c) => {
        const en = byId.get(c.id);
        if (!en) return c;
        return {
          ...c,
          role: c.role || en.decisionMakerHint,
          why_fit: `${en.companySummary} ${en.painPoints}`.trim(),
          custom_1: en.customHook || c.custom_1,
          enriched_data: {
            ...c.enriched_data,
            company_summary: en.companySummary,
            tech_stack: en.techStack,
            pain_points: en.painPoints,
            decision_maker_hint: en.decisionMakerHint,
          },
        };
      });
      setContacts(next);
      void persistPartialState({ contacts: next });
      return { enrichedCount: res.enrichments.length, providerUsed: res.providerUsed };
    },
    [contacts, persistPartialState, settings.aiRouting],
  );

  const pushContactsToWebhook = useCallback(
    async (contactIds: string[], event = 'dmail.contacts.export') => {
      if (!settings.webhooks?.url) throw new Error('Configure Webhook URL in Settings first.');
      const idSet = new Set(contactIds);
      const list = contacts.filter((c) => idSet.has(c.id));
      await pushCrmWebhookApi({ url: settings.webhooks.url, event, payload: { contacts: list } });
    },
    [contacts, settings.webhooks],
  );

  const validateWorkspaceContacts = useCallback(
    async (onlyUnvalidated = true) => {
      const targets = contacts.filter((c) =>
        onlyUnvalidated ? !c.validationStatus || c.validationStatus === 'unverified' : true,
      );
      if (targets.length === 0) {
        return { validatedCount: 0, validCount: 0, riskyCount: 0, invalidCount: 0 };
      }
      const chunks: Contact[][] = [];
      for (let i = 0; i < targets.length; i += 50) {
        chunks.push(targets.slice(i, i + 50));
      }
      const resultMap = new Map<string, { status: Contact['validationStatus']; reason: string; score: number; mxProvider: string }>();
      let validCount = 0;
      let riskyCount = 0;
      let invalidCount = 0;
      for (const ch of chunks) {
        const res = await validateBatchEmailsApi(ch.map((c) => c.email));
        for (const r of res.results) {
          resultMap.set(r.email.toLowerCase(), {
            status: r.status,
            reason: r.reason,
            score: r.score,
            mxProvider: r.mxProvider,
          });
          if (r.status === 'valid') validCount++;
          else if (r.status === 'risky_role') riskyCount++;
          else invalidCount++;
        }
      }
      const next = contacts.map((c) => {
        const hit = resultMap.get(c.email.toLowerCase());
        return hit
          ? {
              ...c,
              validationStatus: hit.status,
              validationReason: hit.reason,
              validationScore: hit.score,
              mxProvider: hit.mxProvider,
            }
          : c;
      });
      setContacts(next);
      void persistPartialState({ contacts: next });
      return { validatedCount: resultMap.size, validCount, riskyCount, invalidCount };
    },
    [contacts, persistPartialState],
  );

  const createCampaign = useCallback(
    (campaign: Omit<Campaign, 'id' | 'sentCount' | 'repliedCount' | 'createdAt'>): Campaign => {
      const created: Campaign = {
        ...campaign,
        id: `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sentCount: 0,
        repliedCount: 0,
        createdAt: new Date().toISOString(),
      };
      const base = stateRef.current?.campaigns ?? campaigns;
      const next = [created, ...base];
      if (stateRef.current) {
        stateRef.current = { ...stateRef.current, campaigns: next };
      }
      setCampaigns(next);
      void persistPartialState({ campaigns: next });
      return created;
    },
    [campaigns, persistPartialState],
  );

  const updateCampaign = useCallback(
    (campaignId: string, partial: Partial<Campaign>) => {
      const base = stateRef.current?.campaigns ?? campaigns;
      const next = base.map((c) => (c.id === campaignId ? { ...c, ...partial } : c));
      if (stateRef.current) {
        stateRef.current = { ...stateRef.current, campaigns: next };
      }
      setCampaigns(next);
      void persistPartialState({ campaigns: next });
    },
    [campaigns, persistPartialState],
  );

  const launchCampaign = useCallback(
    async (campaignId: string, scheduledStartAt?: string) => {
      await pendingPersistPromiseRef.current.catch(() => {});
      const res = await launchCampaignServerApi(campaignId, scheduledStartAt);
      applyServerState(res.data);
      pushToast({
        tone: 'success',
        title: scheduledStartAt ? 'Campaign scheduled' : 'Campaign live',
        message: 'Running 24/7 on background engine.',
      });
    },
    [applyServerState, pushToast],
  );

  const pauseCampaign = useCallback(
    async (campaignId: string) => {
      const res = await pauseCampaignServerApi(campaignId);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const resumeCampaign = useCallback(
    async (campaignId: string) => {
      const res = await resumeCampaignServerApi(campaignId);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const retryCampaignFailedJobs = useCallback(
    async (campaignId: string) => {
      const res = await retryCampaignFailedJobsApi(campaignId);
      applyServerState(res.data);
      pushToast({
        tone: 'success',
        title: 'Requeued failed recipients',
        message: 'Failed or halted items are back in the live send queue.',
      });
    },
    [applyServerState, pushToast],
  );

  const deleteCampaign = useCallback(
    (campaignId: string) => {
      const baseCampaigns = stateRef.current?.campaigns ?? campaigns;
      const baseJobs = stateRef.current?.queueJobs ?? queueJobs;
      const nextCampaigns = baseCampaigns.filter((c) => c.id !== campaignId);
      const nextJobs = baseJobs.filter((j) => j.campaignId !== campaignId || j.status === 'sent');
      if (stateRef.current) {
        stateRef.current = { ...stateRef.current, campaigns: nextCampaigns, queueJobs: nextJobs };
      }
      setCampaigns(nextCampaigns);
      setQueueJobs(nextJobs);
      setFocusedCampaignId((prev) => (prev === campaignId ? null : prev));
      void persistPartialState({ campaigns: nextCampaigns, queueJobs: nextJobs });
    },
    [campaigns, persistPartialState, queueJobs],
  );

  const queueCustomEmails = useCallback(
    async (params: {
      items: CustomEmailItem[];
      campaignName?: string;
      senderAccountIds?: string[];
      scheduleAt?: string;
      launchImmediately?: boolean;
    }) => {
      const res = await queueCustomEmailsServerApi(params);
      applyServerState(res.data);
      return {
        campaignId: res.campaignId,
        queuedCount: res.queuedCount,
        skippedCount: res.skippedCount,
      };
    },
    [applyServerState],
  );

  const toggleQueuePauseResume = useCallback(async () => {
    const res = await toggleQueueServerApi();
    applyServerState(res.data);
  }, [applyServerState]);

  const clearCompletedQueue = useCallback(async () => {
    const res = await clearCompletedQueueServerApi();
    applyServerState(res.data);
  }, [applyServerState]);

  const syncInboxMessages = useCallback(
    async (manual = false) => {
      if (syncingInbox) return;
      setSyncingInbox(true);
      try {
        const res = await syncInboxServerApi();
        applyServerState(res.data);
        if (manual) {
          pushToast({
            tone: 'info',
            title: 'Inbox synced',
            message: `${res.newThreadsCount} new replies · ${res.autoClosedCount} auto-closed.`,
          });
        }
      } catch (err: unknown) {
        if (manual) {
          pushToast({
            tone: 'error',
            title: 'Inbox sync failed',
            message: err instanceof Error ? err.message : 'Unable to sync connected mailboxes.',
          });
        }
      } finally {
        setSyncingInbox(false);
      }
    },
    [applyServerState, pushToast, syncingInbox],
  );

  const markThreadRead = useCallback(
    (threadId: string) => {
      setInboxThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, unread: false } : t)));
      void performInboxThreadActionApi(threadId, { type: 'read' }).catch(() => {});
    },
    [],
  );

  const sendInboxReply = useCallback(
    async (threadId: string, body: string) => {
      const res = await sendInboxReplyServerApi(threadId, body);
      applyServerState(res.data);
      pushToast({ tone: 'success', title: 'Reply sent', message: 'Delivered cleanly.' });
    },
    [applyServerState, pushToast],
  );

  const sendDirectFollowUp = useCallback(
    async (params: {
      senderAccountId: string;
      toEmail: string;
      toName: string;
      company?: string;
      subject: string;
      body: string;
      threadId?: string;
    }) => {
      const res = await sendDirectFollowUpServerApi(params);
      applyServerState(res.data);
      pushToast({ tone: 'success', title: 'Follow-up sent', message: `Delivered to ${params.toEmail}.` });
    },
    [applyServerState, pushToast],
  );

  const overrideThreadCategory = useCallback(
    (threadId: string, category: ReplyCategory) => {
      setInboxThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, category } : t)));
      void performInboxThreadActionApi(threadId, { type: 'category', category }).catch(() => {});
    },
    [],
  );

  const snoozeThread = useCallback(
    async (threadId: string, hours = 24) => {
      const res = await performInboxThreadActionApi(threadId, { type: 'snooze', hours });
      applyServerState(res.data);
      pushToast({ tone: 'info', title: 'Snoozed', message: `Hidden for ${hours}h.` });
    },
    [applyServerState, pushToast],
  );

  const markThreadWon = useCallback(
    async (threadId: string) => {
      const res = await performInboxThreadActionApi(threadId, { type: 'won' });
      applyServerState(res.data);
      if (settings.soundAlertsEnabled) playCampaignCompleteChime();
      pushToast({ tone: 'hot_buyer', title: 'Marked Won', message: 'Deal status recorded.' });
    },
    [applyServerState, pushToast, settings.soundAlertsEnabled],
  );

  const markThreadDnc = useCallback(
    async (threadId: string, reason?: string) => {
      const res = await performInboxThreadActionApi(threadId, { type: 'dnc', reason });
      applyServerState(res.data);
      pushToast({ tone: 'warning', title: 'Added to Do Not Contact', message: 'Future follow-ups halted.' });
    },
    [applyServerState, pushToast],
  );

  const runAutoCloserOnUnreplied = useCallback(async () => {
    const res = await runAutoCloserServerApi();
    applyServerState(res.data);
    return res.sentCount;
  }, [applyServerState]);

  const followUpQuietLeads = useCallback(
    async (daysThreshold?: number) => {
      const res = await followUpQuietLeadsServerApi(daysThreshold);
      applyServerState(res.data);
      return res.sentCount;
    },
    [applyServerState],
  );

  const rewriteDraftWithDmail = useCallback(
    async (params: {
      fromName?: string;
      company?: string;
      replyText: string;
      category?: ReplyCategory;
      toneInstruction?: string;
      currentDraft?: string;
      originalSentBody?: string;
    }) => {
      const res = await draftSmartReply({
        fromName: params.fromName || 'Prospect',
        company: params.company || '',
        replyText: params.replyText,
        category: params.category || 'Question',
        toneInstruction: params.toneInstruction,
        currentDraft: params.currentDraft,
        originalSentBody: params.originalSentBody,
        closingTechnique: settings.autoCloser?.defaultClosingTechnique,
        routing: settings.aiRouting,
      });
      return res.draft;
    },
    [settings.aiRouting, settings.autoCloser?.defaultClosingTechnique],
  );

  const checkSpamScore = useCallback(
    async (subject: string, body: string) => {
      const res = await analyzeDraftSpam({ subject, body, routing: settings.aiRouting });
      return res.score;
    },
    [settings.aiRouting],
  );

  const researchAndTrainSales = useCallback(
    async (topic?: string) => {
      setResearchingSales(true);
      try {
        const res = await researchSalesTechniquesApi({ topic, routing: settings.aiRouting });
        setSalesPlaybook(res.allTechniques);
        return {
          addedCount: res.addedCount,
          updatedCount: res.updatedCount,
          researchSummary: res.researchSummary,
          sourceUrls: res.sourceUrls,
        };
      } finally {
        setResearchingSales(false);
      }
    },
    [settings.aiRouting],
  );

  const toggleSalesTechnique = useCallback(async (id: string, enabled: boolean) => {
    const res = await toggleSalesTechniqueApi(id, enabled);
    setSalesPlaybook(res.techniques);
  }, []);

  const deleteSalesTechnique = useCallback(async (id: string) => {
    const res = await deleteSalesTechniqueApi(id);
    setSalesPlaybook(res.techniques);
  }, []);

  const executeSingleAction = useCallback(
    async (actionType: string, params: Record<string, unknown>): Promise<ChatActionLog> => {
      const actionId = `actlog_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const latestContacts = stateRef.current?.contacts ?? contacts;
      const latestCampaigns = stateRef.current?.campaigns ?? campaigns;
      const latestAccounts = stateRef.current?.accounts ?? accounts;
      const latestSegments = stateRef.current?.segments ?? segments;
      const latestThreads = stateRef.current?.inboxThreads ?? inboxThreads;
      const latestSettings = stateRef.current?.settings ?? settings;

      const findCampaignMatch = (id?: unknown, name?: unknown) => {
        const idStr = String(id || '').trim();
        if (idStr) {
          const byId = latestCampaigns.find((c) => c.id === idStr);
          if (byId) return byId;
        }
        const nameQuery = String(name || '').trim().toLowerCase();
        if (!nameQuery) return undefined;
        return (
          latestCampaigns.find((c) => c.name.trim().toLowerCase() === nameQuery) ||
          latestCampaigns.find((c) => c.name.toLowerCase().includes(nameQuery))
        );
      };

      const matchContactsForSegment = (segName: string) => {
        const clean = segName.trim().toLowerCase();
        return latestContacts.filter((c) => {
          if (c.status !== 'active') return false;
          if (!clean) return true;
          const segMatch = (c.segment || '').trim().toLowerCase() === clean;
          const tagMatch = Array.isArray(c.tags)
            ? c.tags.some((t) => t.trim().toLowerCase() === clean)
            : false;
          return segMatch || tagMatch;
        });
      };

      if (actionType === 'research_sales_techniques') {
        const res = await researchAndTrainSales(String(params.topic || ''));
        return {
          id: actionId,
          type: actionType,
          summary: `Added ${res.addedCount}, updated ${res.updatedCount} playbook frameworks.`,
          success: true,
        };
      }
      if (actionType === 'toggle_sales_technique') {
        const idStr = String(params.techniqueId || '').trim();
        const nameStr = String(params.techniqueName || '').trim().toLowerCase();
        const tech =
          salesPlaybook.find((t) => idStr && t.id === idStr) ||
          salesPlaybook.find((t) => nameStr && t.name.toLowerCase().includes(nameStr));
        if (!tech) {
          return { id: actionId, type: actionType, summary: 'Sales technique not found in playbook.', success: false };
        }
        const enabled = Boolean(params.enabled);
        await toggleSalesTechnique(tech.id, enabled);
        return {
          id: actionId,
          type: actionType,
          summary: `${enabled ? 'Enabled' : 'Disabled'} playbook technique "${tech.name}".`,
          success: true,
        };
      }
      if (actionType === 'generate_leads') {
        const limit = Number(params.limit) || 15;
        if (limit > 25) {
          await startHighVolumeLeadDiscovery({
            query: String(params.query || ''),
            industry: String(params.industry || ''),
            location: String(params.location || ''),
            limit,
            source: (params.source as LeadDiscoverySource) || 'auto',
            generateOffers: Boolean(params.generateOffers),
            offerContext: typeof params.offerContext === 'string' ? params.offerContext : undefined,
          });
          return { id: actionId, type: actionType, summary: `Started discovery job for up to ${limit} leads.`, success: true };
        }
        const res = await discoverAndAddLeads({
          query: String(params.query || ''),
          industry: String(params.industry || ''),
          location: String(params.location || ''),
          limit,
          source: (params.source as LeadDiscoverySource) || 'auto',
        });
        return { id: actionId, type: actionType, summary: `Found & verified ${res.addedCount} new leads.`, success: true };
      }
      if (actionType === 'generate_offers') {
        const emailSet = Array.isArray(params.emails)
          ? new Set(params.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))
          : null;
        const segFilter = String(params.segmentName || '').trim().toLowerCase();
        const indFilter = String(params.industry || '').trim().toLowerCase();
        const locFilter = String(params.location || '').trim().toLowerCase();
        const onlyMissing = Boolean(params.onlyMissing);
        const cap = Math.min(30, Math.max(1, Number(params.limit) || 20));
        const targets = latestContacts
          .filter((c) => {
            if (c.status !== 'active') return false;
            if (emailSet && emailSet.size > 0 && !emailSet.has(c.email.toLowerCase())) return false;
            if (segFilter && (c.segment || '').trim().toLowerCase() !== segFilter) return false;
            if (indFilter && !c.industry.toLowerCase().includes(indFilter)) return false;
            if (locFilter && !c.location.toLowerCase().includes(locFilter)) return false;
            if (onlyMissing && c.offer?.trim()) return false;
            return true;
          })
          .slice(0, cap);
        if (targets.length === 0) {
          return { id: actionId, type: actionType, summary: 'No matching contacts found for offer generation.', success: false };
        }
        const res = await generateOffersForContacts(
          targets.map((c) => c.id),
          String(params.offerContext || 'Personalized B2B outreach value proposition'),
        );
        return { id: actionId, type: actionType, summary: `Generated tailored offers for ${res.updatedCount} contacts.`, success: true };
      }
      if (actionType === 'segment_leads' || actionType === 'create_segment') {
        const segmentName = String(params.segmentName || params.name || '').trim();
        if (!segmentName) {
          return { id: actionId, type: actionType, summary: 'Segment name is required.', success: false };
        }
        const rawCriteria =
          (params.criteria && typeof params.criteria === 'object' ? params.criteria : params.filters) as
            | Record<string, unknown>
            | undefined;
        const criteria = rawCriteria && typeof rawCriteria === 'object' ? rawCriteria : {};
        const ind = String(criteria.industry || '').trim().toLowerCase();
        const loc = String(criteria.location || '').trim().toLowerCase();
        const valStatus = String(criteria.validationStatus || '').trim().toLowerCase();
        const st = String(criteria.status || '').trim().toLowerCase();
        const src = String(criteria.leadSource || '').trim().toLowerCase();
        const q = String(criteria.search || '').trim().toLowerCase();
        const tag =
          typeof (params.tag ?? criteria.tag) === 'string' && String(params.tag ?? criteria.tag).trim()
            ? String(params.tag ?? criteria.tag).trim()
            : undefined;
        const emailSet = Array.isArray(params.emails)
          ? new Set(params.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))
          : null;
        const hasAnyFilter = Boolean(
          ind || loc || valStatus || st || src || q || (emailSet && emailSet.size > 0),
        );

        const matched = hasAnyFilter
          ? latestContacts.filter((c) => {
              if (emailSet && emailSet.size > 0 && !emailSet.has(c.email.toLowerCase())) return false;
              if (ind && !c.industry.toLowerCase().includes(ind)) return false;
              if (loc && !c.location.toLowerCase().includes(loc)) return false;
              if (valStatus && (c.validationStatus || 'unverified').toLowerCase() !== valStatus) return false;
              if (st && c.status.toLowerCase() !== st) return false;
              if (src && !c.lead_source.toLowerCase().includes(src)) return false;
              if (q) {
                const hay = `${c.email} ${c.first_name} ${c.last_name || ''} ${c.company} ${c.industry} ${c.location}`.toLowerCase();
                if (!hay.includes(q)) return false;
              }
              return true;
            })
          : [];

        const existingSeg = latestSegments.find(
          (s) => s.name.trim().toLowerCase() === segmentName.toLowerCase(),
        );
        const createdSeg = existingSeg
          ? existingSeg
          : saveSegment({
              name: segmentName,
              filters: {
                ...(ind ? { industry: ind } : {}),
                ...(loc ? { location: loc } : {}),
                ...(valStatus ? { validationStatus: valStatus } : {}),
                ...(st ? { status: st } : {}),
                ...(src ? { leadSource: src } : {}),
                ...(tag ? { tag } : {}),
                ...(q ? { search: q } : {}),
              },
            });

        if (matched.length > 0) {
          assignSegmentToContacts(
            matched.map((c) => c.id),
            createdSeg.name,
            tag,
          );
          return {
            id: actionId,
            type: actionType,
            summary: `${existingSeg ? 'Updated' : 'Created'} segment "${createdSeg.name}" and assigned ${matched.length} lead${matched.length === 1 ? '' : 's'}.`,
            success: true,
            reversible: !existingSeg,
            undoPayload: !existingSeg ? { segmentId: createdSeg.id } : undefined,
          };
        }
        if (!existingSeg) {
          return {
            id: actionId,
            type: actionType,
            summary: `Created segment "${createdSeg.name}"${hasAnyFilter ? ' (0 existing contacts matched those filters yet)' : ''}.`,
            success: true,
            reversible: true,
            undoPayload: { segmentId: createdSeg.id },
          };
        }
        return {
          id: actionId,
          type: actionType,
          summary: `Segment "${createdSeg.name}" already exists and 0 additional contacts matched.`,
          success: false,
        };
      }
      if (actionType === 'delete_segment') {
        const idStr = String(params.segmentId || '').trim();
        const nameQuery = String(params.segmentName || params.name || '').trim().toLowerCase();
        const target =
          latestSegments.find((s) => idStr && s.id === idStr) ||
          latestSegments.find((s) => nameQuery && s.name.trim().toLowerCase() === nameQuery) ||
          latestSegments.find((s) => nameQuery && s.name.toLowerCase().includes(nameQuery));
        if (!target) {
          return { id: actionId, type: actionType, summary: 'Segment not found to delete.', success: false };
        }
        const affectedContactIds = latestContacts
          .filter((c) => (c.segment || '').trim().toLowerCase() === target.name.trim().toLowerCase())
          .map((c) => c.id);
        deleteSegment(target.id);
        return {
          id: actionId,
          type: actionType,
          summary: `Deleted segment "${target.name}"${affectedContactIds.length > 0 ? ` and unassigned ${affectedContactIds.length} lead(s)` : ''}.`,
          success: true,
          reversible: true,
          undoPayload: { segment: target, contactIds: affectedContactIds },
        };
      }
      if (actionType === 'add_contacts') {
        const rawList = Array.isArray(params.contacts) ? params.contacts : [];
        if (rawList.length === 0) {
          return { id: actionId, type: actionType, summary: 'No contacts provided to add.', success: false };
        }
        const existingSet = new Set(latestContacts.map((c) => c.email.toLowerCase()));
        const dncSet = new Set((stateRef.current?.dncList ?? dncList).map((d) => d.email.toLowerCase()));
        const toAdd: Contact[] = [];
        for (let i = 0; i < rawList.length && toAdd.length < 200; i++) {
          const item = rawList[i] as Record<string, unknown>;
          const email = String(item?.email || '').trim().toLowerCase();
          if (!email || !email.includes('@') || existingSet.has(email) || dncSet.has(email)) continue;
          existingSet.add(email);
          const domainPart = email.split('@')[1] || '';
          const segName = typeof item.segment === 'string' && item.segment.trim() ? item.segment.trim() : undefined;
          toAdd.push({
            id: `lead_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
            email,
            first_name: String(item.first_name || email.split('@')[0] || 'There').trim(),
            ...(typeof item.last_name === 'string' && item.last_name.trim() ? { last_name: item.last_name.trim() } : {}),
            company: String(item.company || domainPart.split('.')[0] || 'Company').trim(),
            ...(typeof item.role === 'string' && item.role.trim() ? { role: item.role.trim() } : {}),
            website: typeof item.website === 'string' ? item.website.trim() : '',
            industry: String(item.industry || 'B2B').trim(),
            location: String(item.location || 'Unspecified').trim(),
            lead_source: 'Ask Dmail',
            ...(segName ? { segment: segName } : {}),
            custom_1: typeof item.custom_1 === 'string' ? item.custom_1.trim() : '',
            enriched_data: {},
            status: 'active',
            createdAt: new Date().toISOString(),
          });
        }
        if (toAdd.length === 0) {
          return {
            id: actionId,
            type: actionType,
            summary: 'All provided contacts were already in Audience or on Do Not Contact.',
            success: false,
          };
        }
        addContacts(toAdd);
        return {
          id: actionId,
          type: actionType,
          summary: `Added ${toAdd.length} contact${toAdd.length === 1 ? '' : 's'} to Audience.`,
          success: true,
          reversible: true,
          undoPayload: { contactIds: toAdd.map((c) => c.id) },
        };
      }
      if (actionType === 'delete_contacts') {
        const emailSet = Array.isArray(params.emails)
          ? new Set(params.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))
          : null;
        const segFilter = String(params.segmentName || '').trim().toLowerCase();
        const companyFilter = String(params.company || '').trim().toLowerCase();
        if ((!emailSet || emailSet.size === 0) && !segFilter && !companyFilter) {
          return {
            id: actionId,
            type: actionType,
            summary: 'Specify contact email(s), company, or segment name to delete contacts.',
            success: false,
          };
        }
        const matched = latestContacts.filter((c) => {
          if (emailSet && emailSet.size > 0 && !emailSet.has(c.email.toLowerCase())) return false;
          if (segFilter && (c.segment || '').trim().toLowerCase() !== segFilter) return false;
          if (companyFilter && !c.company.toLowerCase().includes(companyFilter)) return false;
          return true;
        });
        if (matched.length === 0) {
          return { id: actionId, type: actionType, summary: 'No matching contacts found to delete.', success: false };
        }
        bulkDeleteContacts(matched.map((c) => c.id));
        return {
          id: actionId,
          type: actionType,
          summary: `Deleted ${matched.length} contact${matched.length === 1 ? '' : 's'} from Audience.`,
          success: true,
          reversible: true,
          undoPayload: { contacts: matched },
        };
      }
      if (actionType === 'enrich_leads') {
        const segFilter = String(params.segmentName || '').trim().toLowerCase();
        const cap = Math.min(15, Math.max(1, Number(params.limit) || 10));
        const targets = latestContacts
          .filter((c) => {
            if (!c.website?.trim()) return false;
            if (segFilter && (c.segment || '').trim().toLowerCase() !== segFilter) return false;
            return !c.enriched_data?.company_summary;
          })
          .slice(0, cap);
        if (targets.length === 0) {
          return { id: actionId, type: actionType, summary: 'No unenriched contacts with website URLs matched.', success: false };
        }
        const res = await enrichContactsWithWebsites(targets.map((c) => c.id));
        return { id: actionId, type: actionType, summary: `Enriched ${res.enrichedCount} contact websites.`, success: true };
      }
      if (actionType === 'pause_queue') {
        if (queueStatus === 'running') await toggleQueuePauseResume();
        return { id: actionId, type: actionType, summary: 'Paused outbound send queue.', success: true, reversible: true, undoPayload: { prev: 'running' } };
      }
      if (actionType === 'resume_queue') {
        if (queueStatus !== 'running') await toggleQueuePauseResume();
        return { id: actionId, type: actionType, summary: 'Resumed outbound send queue.', success: true, reversible: true, undoPayload: { prev: 'paused' } };
      }
      if (actionType === 'sync_inbox') {
        await syncInboxMessages(true);
        return { id: actionId, type: actionType, summary: 'Synced all connected inboxes.', success: true };
      }
      if (actionType === 'pause_campaign') {
        const camp = findCampaignMatch(params.campaignId, params.campaignName);
        if (!camp) return { id: actionId, type: actionType, summary: 'Campaign not found.', success: false };
        await pauseCampaign(camp.id);
        return { id: actionId, type: actionType, summary: `Paused "${camp.name}".`, success: true, reversible: true, undoPayload: { campaignId: camp.id } };
      }
      if (actionType === 'resume_campaign') {
        const camp = findCampaignMatch(params.campaignId, params.campaignName);
        if (!camp) return { id: actionId, type: actionType, summary: 'Campaign not found.', success: false };
        await resumeCampaign(camp.id);
        return { id: actionId, type: actionType, summary: `Resumed "${camp.name}".`, success: true, reversible: true, undoPayload: { campaignId: camp.id } };
      }
      if (actionType === 'delete_campaign') {
        const camp = findCampaignMatch(params.campaignId, params.campaignName);
        if (!camp) return { id: actionId, type: actionType, summary: 'Campaign not found to delete.', success: false };
        deleteCampaign(camp.id);
        return { id: actionId, type: actionType, summary: `Deleted campaign "${camp.name}".`, success: true };
      }
      if (actionType === 'launch_campaign') {
        const camp = findCampaignMatch(params.campaignId, params.campaignName);
        if (!camp) return { id: actionId, type: actionType, summary: 'Campaign not found to launch.', success: false };
        const bypassHealth = Boolean(latestSettings.rotationRules?.bypassHealthCheck);
        const healthyIds = latestAccounts
          .filter((a) => (bypassHealth ? a.health !== 'paused' : a.health === 'healthy'))
          .map((a) => a.id);
        if (healthyIds.length === 0) {
          return {
            id: actionId,
            type: actionType,
            summary: `Cannot launch "${camp.name}": no ${bypassHealth ? 'active' : 'healthy'} sender mailbox connected.`,
            success: false,
          };
        }
        if (camp.senderAccountIds.length === 0) {
          updateCampaign(camp.id, { senderAccountIds: healthyIds });
        }
        await launchCampaign(
          camp.id,
          typeof params.scheduledStartAt === 'string' ? params.scheduledStartAt : undefined,
        );
        return { id: actionId, type: actionType, summary: `Launched campaign "${camp.name}".`, success: true };
      }
      if (actionType === 'update_campaign') {
        const camp = findCampaignMatch(params.campaignId, params.campaignName);
        if (!camp) return { id: actionId, type: actionType, summary: 'Campaign not found to update.', success: false };
        const nextSteps = [...camp.steps];
        if (params.subject1 || params.body1) {
          const prev1 = nextSteps.find((s) => s.stepNumber === 1) ?? {
            stepNumber: 1 as const,
            delayDays: 0,
            subject: '',
            body: '',
            enabled: true,
          };
          const updated1 = {
            ...prev1,
            ...(params.subject1 ? { subject: String(params.subject1) } : {}),
            ...(params.body1 ? { body: String(params.body1) } : {}),
            enabled: true,
          };
          const idx1 = nextSteps.findIndex((s) => s.stepNumber === 1);
          if (idx1 >= 0) nextSteps[idx1] = updated1;
          else nextSteps.unshift(updated1);
        }
        if (params.subject2 || params.body2 || params.delayDays2 !== undefined) {
          const prev2 = nextSteps.find((s) => s.stepNumber === 2) ?? {
            stepNumber: 2 as const,
            delayDays: 4,
            subject: `Re: ${nextSteps[0]?.subject || 'Quick question'}`,
            body: '',
            enabled: true,
          };
          const updated2 = {
            ...prev2,
            ...(params.delayDays2 !== undefined ? { delayDays: Number(params.delayDays2) || 4 } : {}),
            ...(params.subject2 ? { subject: String(params.subject2) } : {}),
            ...(params.body2 ? { body: String(params.body2) } : {}),
            enabled: true,
          };
          const idx2 = nextSteps.findIndex((s) => s.stepNumber === 2);
          if (idx2 >= 0) nextSteps[idx2] = updated2;
          else nextSteps.push(updated2);
        }
        if (params.subject3 || params.body3 || params.delayDays3 !== undefined) {
          const prev3 = nextSteps.find((s) => s.stepNumber === 3) ?? {
            stepNumber: 3 as const,
            delayDays: 7,
            subject: `Re: ${nextSteps[0]?.subject || 'Quick question'}`,
            body: '',
            enabled: true,
          };
          const updated3 = {
            ...prev3,
            ...(params.delayDays3 !== undefined ? { delayDays: Number(params.delayDays3) || 7 } : {}),
            ...(params.subject3 ? { subject: String(params.subject3) } : {}),
            ...(params.body3 ? { body: String(params.body3) } : {}),
            enabled: true,
          };
          const idx3 = nextSteps.findIndex((s) => s.stepNumber === 3);
          if (idx3 >= 0) nextSteps[idx3] = updated3;
          else nextSteps.push(updated3);
        }
        const nextSeg =
          typeof params.segmentName === 'string' ? params.segmentName.trim() : camp.segmentName;
        const nextContactIds =
          typeof params.segmentName === 'string'
            ? matchContactsForSegment(nextSeg || '').map((c) => c.id)
            : camp.contactIds;
        const nextName = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : camp.name;
        const rawMinDelay = Number(params.minDelaySec);
        const rawMaxDelay = Number(params.maxDelaySec);
        const rawWindow =
          params.sendingWindow && typeof params.sendingWindow === 'object'
            ? (params.sendingWindow as Record<string, unknown>)
            : null;
        const nextWindow: SendingWindowConfig | undefined = rawWindow
          ? {
              enabled:
                typeof rawWindow.enabled === 'boolean'
                  ? rawWindow.enabled
                  : Boolean(camp.sendingWindow?.enabled),
              startHour: Number.isFinite(Number(rawWindow.startHour))
                ? Math.min(23, Math.max(0, Math.round(Number(rawWindow.startHour))))
                : camp.sendingWindow?.startHour ?? 8,
              endHour: Number.isFinite(Number(rawWindow.endHour))
                ? Math.min(24, Math.max(1, Math.round(Number(rawWindow.endHour))))
                : camp.sendingWindow?.endHour ?? 18,
              weekdaysOnly:
                typeof rawWindow.weekdaysOnly === 'boolean'
                  ? rawWindow.weekdaysOnly
                  : camp.sendingWindow?.weekdaysOnly ?? true,
              timezoneOffsetMinutes: Number.isFinite(Number(rawWindow.timezoneOffsetMinutes))
                ? Number(rawWindow.timezoneOffsetMinutes)
                : camp.sendingWindow?.timezoneOffsetMinutes ?? -new Date().getTimezoneOffset(),
              timezoneLabel:
                typeof rawWindow.timezoneLabel === 'string' && rawWindow.timezoneLabel.trim()
                  ? rawWindow.timezoneLabel.trim()
                  : camp.sendingWindow?.timezoneLabel,
            }
          : camp.sendingWindow;

        const hasDelayPatch =
          (Number.isFinite(rawMinDelay) && rawMinDelay >= 5) ||
          (Number.isFinite(rawMaxDelay) && rawMaxDelay >= 5);
        const effMinDelay = Number.isFinite(rawMinDelay) && rawMinDelay >= 5
          ? Math.min(3600, Math.round(rawMinDelay))
          : camp.minDelaySec ?? latestSettings.minDelaySec;
        const rawEffMax = Number.isFinite(rawMaxDelay) && rawMaxDelay >= 5
          ? Math.min(3600, Math.round(rawMaxDelay))
          : camp.maxDelaySec ?? latestSettings.maxDelaySec;
        const effMaxDelay = Math.max(effMinDelay, rawEffMax);

        updateCampaign(camp.id, {
          name: nextName,
          segmentName: nextSeg || undefined,
          contactIds: nextContactIds,
          steps: nextSteps,
          ...(hasDelayPatch ? { minDelaySec: effMinDelay, maxDelaySec: effMaxDelay } : {}),
          ...(nextWindow ? { sendingWindow: nextWindow } : {}),
          ...(typeof params.useAiVariation === 'boolean' ? { useAiVariation: params.useAiVariation } : {}),
        });
        return { id: actionId, type: actionType, summary: `Updated campaign "${nextName}".`, success: true };
      }
      if (actionType === 'add_dnc') {
        const email = String(params.email || '').trim().toLowerCase();
        if (!email) return { id: actionId, type: actionType, summary: 'Valid email is required for Do Not Contact.', success: false };
        addToDnc(email, String(params.reason || 'Added via Ask Dmail'), 'manual');
        return { id: actionId, type: actionType, summary: `Added ${email} to Do Not Contact.`, success: true, reversible: true, undoPayload: { email } };
      }
      if (actionType === 'create_campaign') {
        const rawName = String(params.name || 'Ask Dmail Campaign').trim() || 'Ask Dmail Campaign';
        const targetSegment = String(params.segmentName || '').trim();
        const matchingContacts = matchContactsForSegment(targetSegment);
        const bypassHealth = Boolean(latestSettings.rotationRules?.bypassHealthCheck);
        const healthySenderIds = latestAccounts
          .filter((a) => (bypassHealth ? a.health !== 'paused' : a.health === 'healthy'))
          .map((a) => a.id);
        const step1Subject = String(params.subject1 || 'Quick question for {company}');
        const step1Body = String(params.body1 || 'Hi {first_name},\n\nWanted to reach out briefly.');
        const builtSteps = [
          {
            stepNumber: 1 as const,
            delayDays: 0,
            subject: step1Subject,
            body: step1Body,
            enabled: true,
          },
          ...(params.body2
            ? [{
                stepNumber: 2 as const,
                delayDays: Number(params.delayDays2) || 4,
                subject: String(params.subject2 || `Re: ${step1Subject}`),
                body: String(params.body2),
                enabled: true,
              }]
            : []),
          ...(params.body3
            ? [{
                stepNumber: 3 as const,
                delayDays: Number(params.delayDays3) || 7,
                subject: String(params.subject3 || `Re: ${step1Subject}`),
                body: String(params.body3),
                enabled: true,
              }]
            : []),
        ];

        // Prevent duplicate creation if an identical or very recent draft with the same name already exists
        const recentDuplicate = latestCampaigns.find((c) => {
          const sameName = c.name.trim().toLowerCase() === rawName.toLowerCase();
          if (!sameName) return false;
          const ageMs = Date.now() - Date.parse(c.createdAt || '');
          return c.status === 'draft' || (Number.isFinite(ageMs) && ageMs < 60_000);
        });

        const rawMinDelayC = Number(params.minDelaySec);
        const rawMaxDelayC = Number(params.maxDelaySec);
        const hasDelayC =
          (Number.isFinite(rawMinDelayC) && rawMinDelayC >= 5) ||
          (Number.isFinite(rawMaxDelayC) && rawMaxDelayC >= 5);
        const resolvedMinC =
          Number.isFinite(rawMinDelayC) && rawMinDelayC >= 5
            ? Math.min(3600, Math.round(rawMinDelayC))
            : latestSettings.minDelaySec;
        const resolvedMaxC = Math.max(
          resolvedMinC,
          Number.isFinite(rawMaxDelayC) && rawMaxDelayC >= 5
            ? Math.min(3600, Math.round(rawMaxDelayC))
            : latestSettings.maxDelaySec,
        );
        const rawWinC =
          params.sendingWindow && typeof params.sendingWindow === 'object'
            ? (params.sendingWindow as Record<string, unknown>)
            : null;
        const resolvedWinC: SendingWindowConfig | undefined = rawWinC
          ? (() => {
              const sH = Number.isFinite(Number(rawWinC.startHour))
                ? Math.min(23, Math.max(0, Math.round(Number(rawWinC.startHour))))
                : 8;
              const eH = Math.max(
                sH + 1,
                Number.isFinite(Number(rawWinC.endHour))
                  ? Math.min(24, Math.max(1, Math.round(Number(rawWinC.endHour))))
                  : 18,
              );
              return {
                enabled: typeof rawWinC.enabled === 'boolean' ? rawWinC.enabled : true,
                startHour: sH,
                endHour: eH,
                weekdaysOnly: typeof rawWinC.weekdaysOnly === 'boolean' ? rawWinC.weekdaysOnly : true,
                timezoneOffsetMinutes: Number.isFinite(Number(rawWinC.timezoneOffsetMinutes))
                  ? Number(rawWinC.timezoneOffsetMinutes)
                  : -new Date().getTimezoneOffset(),
                timezoneLabel:
                  typeof rawWinC.timezoneLabel === 'string' && rawWinC.timezoneLabel.trim()
                    ? rawWinC.timezoneLabel.trim()
                    : Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
              };
            })()
          : undefined;

        const targetCampaign = recentDuplicate
          ? (() => {
              updateCampaign(recentDuplicate.id, {
                segmentName: targetSegment || undefined,
                senderAccountIds: healthySenderIds,
                contactIds: matchingContacts.map((c) => c.id),
                useAiVariation: Boolean(params.useAiVariation ?? true),
                ...(hasDelayC ? { minDelaySec: resolvedMinC, maxDelaySec: resolvedMaxC } : {}),
                ...(resolvedWinC ? { sendingWindow: resolvedWinC } : {}),
                steps: builtSteps,
              });
              return {
                ...recentDuplicate,
                segmentName: targetSegment || undefined,
                senderAccountIds: healthySenderIds,
                contactIds: matchingContacts.map((c) => c.id),
                steps: builtSteps,
              };
            })()
          : createCampaign({
              name: rawName,
              status: 'draft',
              segmentName: targetSegment || undefined,
              senderAccountIds: healthySenderIds,
              contactIds: matchingContacts.map((c) => c.id),
              useAiVariation: Boolean(params.useAiVariation ?? true),
              ...(hasDelayC ? { minDelaySec: resolvedMinC, maxDelaySec: resolvedMaxC } : {}),
              ...(resolvedWinC ? { sendingWindow: resolvedWinC } : {}),
              steps: builtSteps,
            });

        if (params.launchImmediately) {
          if (targetCampaign.contactIds.length === 0) {
            return {
              id: actionId,
              type: actionType,
              summary: `Saved draft "${targetCampaign.name}" (not launched: 0 matching active contacts).`,
              success: true,
              reversible: true,
              undoPayload: { campaignId: targetCampaign.id },
            };
          }
          if (healthySenderIds.length === 0) {
            return {
              id: actionId,
              type: actionType,
              summary: `Saved draft "${targetCampaign.name}" (not launched: connect a healthy sender mailbox first).`,
              success: true,
              reversible: true,
              undoPayload: { campaignId: targetCampaign.id },
            };
          }
          await launchCampaign(
            targetCampaign.id,
            typeof params.scheduledStartAt === 'string' ? params.scheduledStartAt : undefined,
          );
          return {
            id: actionId,
            type: actionType,
            summary: `Launched campaign "${targetCampaign.name}" (${targetCampaign.contactIds.length} contacts).`,
            success: true,
          };
        }

        return {
          id: actionId,
          type: actionType,
          summary: `${recentDuplicate ? 'Updated existing' : 'Created draft'} campaign "${targetCampaign.name}" (${targetCampaign.contactIds.length} contacts).`,
          success: true,
          reversible: !recentDuplicate,
          undoPayload: { campaignId: targetCampaign.id },
        };
      }
      if (actionType === 'queue_custom_emails') {
        const items = Array.isArray(params.items) ? (params.items as CustomEmailItem[]) : [];
        if (items.length === 0) {
          return { id: actionId, type: actionType, summary: 'No recipient emails provided to queue.', success: false };
        }
        const res = await queueCustomEmails({
          items,
          campaignName: typeof params.campaignName === 'string' ? params.campaignName : undefined,
          scheduleAt: typeof params.scheduleAt === 'string' ? params.scheduleAt : undefined,
          launchImmediately: params.launchImmediately !== false,
        });
        return { id: actionId, type: actionType, summary: `Queued ${res.queuedCount} custom emails.`, success: true };
      }
      if (actionType === 'reply_inbox_thread') {
        const thr = latestThreads.find(
          (t) => t.id === params.threadId || t.contactEmail.toLowerCase() === String(params.contactEmail || '').toLowerCase(),
        );
        if (!thr) return { id: actionId, type: actionType, summary: 'Inbox thread not found.', success: false };
        await sendInboxReply(thr.id, String(params.body || ''));
        return { id: actionId, type: actionType, summary: `Sent reply to ${thr.contactName}.`, success: true };
      }
      if (actionType === 'validate_contacts') {
        const res = await validateWorkspaceContacts(Boolean(params.onlyUnvalidated ?? true));
        return { id: actionId, type: actionType, summary: `Validated ${res.validatedCount} contacts (${res.validCount} valid).`, success: true };
      }
      if (actionType === 'update_settings') {
        const prev = { ...latestSettings };
        const sMin =
          Number.isFinite(Number(params.minDelaySec)) && Number(params.minDelaySec) >= 5
            ? Math.min(3600, Math.round(Number(params.minDelaySec)))
            : latestSettings.minDelaySec;
        const sMax = Math.max(
          sMin,
          Number.isFinite(Number(params.maxDelaySec)) && Number(params.maxDelaySec) >= 5
            ? Math.min(3600, Math.round(Number(params.maxDelaySec)))
            : latestSettings.maxDelaySec,
        );
        const nextRotationRules =
          typeof params.bypassHealthCheck === 'boolean'
            ? {
                bouncesPerHourLimit: latestSettings.rotationRules?.bouncesPerHourLimit ?? 3,
                rotationStrategy: latestSettings.rotationRules?.rotationStrategy ?? 'round_robin_health',
                bypassHealthCheck: params.bypassHealthCheck,
              }
            : undefined;
        updateSettings({
          ...(params.globalDailyCap ? { globalDailyCap: Math.max(10, Number(params.globalDailyCap)) } : {}),
          ...(params.globalBatchCap ? { globalBatchCap: Math.max(5, Number(params.globalBatchCap)) } : {}),
          ...(params.minDelaySec !== undefined || params.maxDelaySec !== undefined
            ? { minDelaySec: sMin, maxDelaySec: sMax }
            : {}),
          ...(nextRotationRules ? { rotationRules: nextRotationRules } : {}),
        });
        return { id: actionId, type: actionType, summary: 'Updated sending settings.', success: true, reversible: true, undoPayload: { prev } };
      }
      if (actionType === 'remove_dnc') {
        const email = String(params.email || '').trim().toLowerCase();
        if (!email) {
          return { id: actionId, type: actionType, summary: 'Email address is required to remove from DNC.', success: false };
        }
        removeFromDnc(email);
        return {
          id: actionId,
          type: actionType,
          summary: `Removed ${email} from Do Not Contact.`,
          success: true,
          reversible: true,
          undoPayload: { email },
        };
      }
      if (actionType === 'retry_failed_jobs') {
        const latestJobs = stateRef.current?.queueJobs ?? queueJobs;
        const camp =
          params.campaignId || params.campaignName
            ? findCampaignMatch(params.campaignId, params.campaignName)
            : latestCampaigns.find((c) =>
                latestJobs.some((j) => j.campaignId === c.id && (j.status === 'failed' || j.status === 'halted')),
              );
        if (!camp) {
          return { id: actionId, type: actionType, summary: 'No failed or halted campaign jobs found to retry.', success: false };
        }
        await retryCampaignFailedJobs(camp.id);
        return { id: actionId, type: actionType, summary: `Requeued failed recipients for "${camp.name}".`, success: true };
      }
      if (actionType === 'clear_completed_queue') {
        await clearCompletedQueue();
        return { id: actionId, type: actionType, summary: 'Cleared completed items from the send queue.', success: true };
      }
      if (actionType === 'send_direct_followup') {
        const toEmail = String(params.toEmail || '').trim();
        const subject = String(params.subject || '').trim();
        const body = String(params.body || '').trim();
        if (!toEmail || !body) {
          return { id: actionId, type: actionType, summary: 'Recipient email and message body are required.', success: false };
        }
        const preferredEmail = String(params.senderEmail || '').trim().toLowerCase();
        const bypassHealth = Boolean(latestSettings.rotationRules?.bypassHealthCheck);
        const sender =
          latestAccounts.find((a) => preferredEmail && a.email.toLowerCase() === preferredEmail) ||
          latestAccounts.find((a) => (bypassHealth ? a.health !== 'paused' : a.health === 'healthy')) ||
          latestAccounts[0];
        if (!sender) {
          return { id: actionId, type: actionType, summary: 'Connect a sender mailbox in Senders first.', success: false };
        }
        await sendDirectFollowUp({
          senderAccountId: sender.id,
          toEmail,
          toName: String(params.toName || toEmail.split('@')[0] || 'Prospect'),
          company: typeof params.company === 'string' ? params.company : undefined,
          subject: subject || 'Quick follow-up',
          body,
        });
        return { id: actionId, type: actionType, summary: `Sent direct follow-up to ${toEmail}.`, success: true };
      }
      if (actionType === 'run_auto_closer') {
        const count = await runAutoCloserOnUnreplied();
        return {
          id: actionId,
          type: actionType,
          summary: `Auto-Closer sent ${count} reply${count === 1 ? '' : 'ies'}.`,
          success: true,
        };
      }
      if (actionType === 'followup_quiet_leads') {
        const days = Number.isFinite(Number(params.daysThreshold)) ? Number(params.daysThreshold) : undefined;
        const count = await followUpQuietLeads(days);
        return {
          id: actionId,
          type: actionType,
          summary: `Sent ${count} follow-up${count === 1 ? '' : 's'} to quiet leads.`,
          success: true,
        };
      }
      if (actionType === 'triage_inbox_thread') {
        const thr = latestThreads.find(
          (t) =>
            (params.threadId && t.id === params.threadId) ||
            (params.contactEmail && t.contactEmail.toLowerCase() === String(params.contactEmail).toLowerCase()),
        );
        if (!thr) {
          return { id: actionId, type: actionType, summary: 'Inbox thread not found.', success: false };
        }
        const op = String(params.action || '').toLowerCase();
        if (op === 'won') {
          await markThreadWon(thr.id);
          return { id: actionId, type: actionType, summary: `Marked ${thr.contactName} as Won.`, success: true };
        }
        if (op === 'snooze') {
          const hrs = Math.max(1, Number(params.hours) || 24);
          await snoozeThread(thr.id, hrs);
          return { id: actionId, type: actionType, summary: `Snoozed ${thr.contactName} for ${hrs}h.`, success: true };
        }
        if (op === 'dnc') {
          await markThreadDnc(thr.id, typeof params.reason === 'string' ? params.reason : undefined);
          return { id: actionId, type: actionType, summary: `Added ${thr.contactEmail} to Do Not Contact.`, success: true };
        }
        if (op === 'category' && typeof params.category === 'string') {
          overrideThreadCategory(thr.id, params.category as ReplyCategory);
          return { id: actionId, type: actionType, summary: `Updated ${thr.contactName} category to ${params.category}.`, success: true };
        }
        return { id: actionId, type: actionType, summary: 'Specify triage action (won, snooze, dnc, or category).', success: false };
      }
      if (actionType === 'check_domain_dns') {
        const target = String(params.domainOrEmail || latestAccounts[0]?.email || '').trim();
        if (!target) {
          return { id: actionId, type: actionType, summary: 'Provide a domain or connect a sender first.', success: false };
        }
        const rep = await checkAccountDns(target);
        return {
          id: actionId,
          type: actionType,
          summary: `DNS ${rep.domain}: SPF ${rep.spf.strictness}, DKIM ${rep.dkim.present ? 'present' : 'missing'}, DMARC ${rep.dmarc.policy} (${rep.overallScore}/100).`,
          success: true,
        };
      }
      if (actionType === 'run_warmup_cycle') {
        const accEmail = String(params.accountEmail || '').trim().toLowerCase();
        const matchAcc = accEmail ? latestAccounts.find((a) => a.email.toLowerCase() === accEmail) : undefined;
        const logs = await runWarmupCycle(matchAcc ? [matchAcc.id] : undefined);
        return {
          id: actionId,
          type: actionType,
          summary: `Ran warmup cycle (${logs.length} check-in${logs.length === 1 ? '' : 's'}).`,
          success: true,
        };
      }
      if (actionType === 'manage_sender') {
        const idStr = String(params.accountId || '').trim();
        const emailStr = String(params.accountEmail || '').trim().toLowerCase();
        const acc =
          latestAccounts.find((a) => idStr && a.id === idStr) ||
          latestAccounts.find((a) => emailStr && a.email.toLowerCase() === emailStr);
        if (!acc) {
          return { id: actionId, type: actionType, summary: 'Sender account not found.', success: false };
        }
        const op = String(params.action || '').toLowerCase();
        if (op === 'reset_health') {
          resetAccountHealth(acc.id);
          return { id: actionId, type: actionType, summary: `Reset health & cleared cooldown for ${acc.email}.`, success: true };
        }
        if (op === 'pause') {
          updateAccount(acc.id, { health: 'paused' });
          return { id: actionId, type: actionType, summary: `Paused sender ${acc.email}.`, success: true };
        }
        if (op === 'resume') {
          updateAccount(acc.id, { health: 'healthy' });
          return { id: actionId, type: actionType, summary: `Resumed sender ${acc.email}.`, success: true };
        }
        return { id: actionId, type: actionType, summary: 'Specify sender action (pause, resume, or reset_health).', success: false };
      }
      if (actionType === 'navigate_view') {
        const validViews: NavSection[] = ['today', 'inbox', 'campaigns', 'audience', 'senders', 'settings'];
        const targetView = String(params.view || '').trim().toLowerCase() as NavSection;
        if (!validViews.includes(targetView)) {
          return { id: actionId, type: actionType, summary: 'Unknown destination screen.', success: false };
        }
        setActiveNav(targetView);
        return { id: actionId, type: actionType, summary: `Switched view to ${targetView}.`, success: true };
      }
      return { id: actionId, type: actionType, summary: `Unsupported action "${actionType}".`, success: false };
    },
    [
      accounts,
      addContacts,
      addToDnc,
      assignSegmentToContacts,
      bulkDeleteContacts,
      campaigns,
      checkAccountDns,
      clearCompletedQueue,
      contacts,
      createCampaign,
      deleteCampaign,
      deleteSegment,
      discoverAndAddLeads,
      dncList,
      enrichContactsWithWebsites,
      followUpQuietLeads,
      generateOffersForContacts,
      inboxThreads,
      launchCampaign,
      markThreadDnc,
      markThreadWon,
      overrideThreadCategory,
      pauseCampaign,
      queueCustomEmails,
      queueJobs,
      queueStatus,
      removeFromDnc,
      researchAndTrainSales,
      resetAccountHealth,
      resumeCampaign,
      retryCampaignFailedJobs,
      runAutoCloserOnUnreplied,
      runWarmupCycle,
      salesPlaybook,
      saveSegment,
      segments,
      sendDirectFollowUp,
      sendInboxReply,
      settings,
      snoozeThread,
      startHighVolumeLeadDiscovery,
      syncInboxMessages,
      toggleQueuePauseResume,
      toggleSalesTechnique,
      updateAccount,
      updateCampaign,
      updateSettings,
      validateWorkspaceContacts,
    ],
  );

  const syncActiveSessionMessages = useCallback(
    (
      nextMessages: AiChatMessage[],
      options?: { sessionId?: string | null; titleOverride?: string; persist?: boolean },
    ) => {
      const now = new Date().toISOString();
      const baseSessions = stateRef.current?.chatSessions ?? chatSessions;
      const targetId =
        options?.sessionId ||
        stateRef.current?.activeChatSessionId ||
        activeChatSessionId ||
        `chat_${Date.now()}`;
      const existing = baseSessions.find((s) => s.id === targetId);
      const firstUser = nextMessages.find((m) => m.role === 'user');
      const fallbackTitle = firstUser
        ? firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 48)
        : 'New chat';

      let nextTitle = existing?.title || 'New chat';
      if (options?.titleOverride?.trim() && (!existing || existing.title === 'New chat' || existing.messages.length <= 1)) {
        nextTitle = options.titleOverride.trim().slice(0, 60);
      } else if ((!existing || existing.title === 'New chat') && firstUser) {
        nextTitle = fallbackTitle;
      }

      const updatedSession: AiChatSession = {
        id: targetId,
        title: nextTitle,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        messages: nextMessages.slice(-100),
      };

      const nextSessions = [
        updatedSession,
        ...baseSessions.filter((s) => s.id !== targetId),
      ].slice(0, 40);

      if (stateRef.current) {
        stateRef.current = {
          ...stateRef.current,
          chatMessages: updatedSession.messages,
          chatSessions: nextSessions,
          activeChatSessionId: targetId,
        };
      }
      setActiveChatSessionId(targetId);
      setChatSessions(nextSessions);
      setChatMessages(updatedSession.messages);

      if (options?.persist !== false) {
        void persistPartialState({
          chatMessages: updatedSession.messages,
          chatSessions: nextSessions,
          activeChatSessionId: targetId,
        });
      }
      return targetId;
    },
    [activeChatSessionId, chatSessions, persistPartialState],
  );

  const sendChatCommand = useCallback(
    async (
      message: string,
      viewContext?: string,
      options?: {
        attachments?: ChatAttachmentMeta[];
        parsedBatchItems?: CustomEmailItem[];
        displayContent?: string;
      },
    ) => {
      const latest = stateRef.current;
      const latestAccounts = latest?.accounts ?? accounts;
      const latestContacts = latest?.contacts ?? contacts;
      const latestSegments = latest?.segments ?? segments;
      const latestCampaigns = latest?.campaigns ?? campaigns;
      const latestThreads = latest?.inboxThreads ?? inboxThreads;
      const latestJobs = latest?.queueJobs ?? queueJobs;
      const latestMemories = latest?.aiMemories ?? aiMemories;
      const latestSettings = latest?.settings ?? settings;

      const priorMessages = chatMessages;
      const userMsg: AiChatMessage = {
        id: `msg_${Date.now()}_u`,
        role: 'user',
        content: options?.displayContent ?? message,
        timestamp: new Date().toISOString(),
        ...(options?.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      };
      const withUser = [...priorMessages, userMsg].slice(-100);
      const sessionIdUsed = syncActiveSessionMessages(withUser, { persist: false });
      inFlightUserMsgRef.current = { sessionId: sessionIdUsed, msg: userMsg };
      setChatBusy(true);

      try {
        const activeContactsCount = latestContacts.filter((c) => c.status === 'active').length;
        const healthySendersCount = latestAccounts.filter((a) => a.health === 'healthy').length;
        const bypassHealthCheck = Boolean(latestSettings.rotationRules?.bypassHealthCheck);
        const sendEligibleSendersCount = latestAccounts.filter((a) =>
          bypassHealthCheck ? a.health !== 'paused' : a.health === 'healthy',
        ).length;
        const workspaceSummary = {
          lookingAtScreen: viewContext || activeNav,
          accountsCount: latestAccounts.length,
          healthySendersCount,
          sendEligibleSendersCount,
          bypassHealthCheck,
          senderAccounts: latestAccounts.map((a) => ({
            id: a.id,
            email: a.email,
            displayName: a.displayName,
            health: a.health,
            sentToday: a.sentToday,
            limit: a.dailyLimit,
          })),
          contactsCount: latestContacts.length,
          activeContactsCount,
          dncCount: (latest?.dncList ?? dncList).length,
          segments: latestSegments.map((s) => ({
            id: s.id,
            name: s.name,
            contactCount: latestContacts.filter(
              (c) => (c.segment || '').trim().toLowerCase() === s.name.trim().toLowerCase(),
            ).length,
          })),
          campaigns: latestCampaigns.slice(0, 15).map((c) => ({
            id: c.id,
            name: c.name,
            status: c.status,
            segmentName: c.segmentName || null,
            contactCount: c.contactIds.length,
            stepCount: c.steps.filter((s) => s.enabled).length,
            minDelaySec: c.minDelaySec ?? latestSettings.minDelaySec,
            maxDelaySec: c.maxDelaySec ?? latestSettings.maxDelaySec,
            sendingWindow: c.sendingWindow ?? null,
            sent: c.sentCount,
            replied: c.repliedCount,
            replyRatePct: c.sentCount > 0 ? Math.round((c.repliedCount / c.sentCount) * 100) : 0,
          })),
          unreadReplies: latestThreads
            .filter((t) => t.unread)
            .slice(0, 8)
            .map((t) => ({
              id: t.id,
              name: t.contactName,
              email: t.contactEmail,
              company: t.company,
              category: t.category,
              snippet: t.replyBody.slice(0, 180),
            })),
          queueStatus,
          queuedCount: latestJobs.filter((j) => j.status === 'queued').length,
          failedJobsCount: latestJobs.filter((j) => j.status === 'failed' || j.status === 'halted').length,
          salesPlaybook: salesPlaybook.slice(0, 12).map((t) => ({
            id: t.id,
            name: t.name,
            enabled: t.enabled,
          })),
          savedMemoriesCount: latestMemories.length,
          timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
          timezoneLabel: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
          settings: {
            globalDailyCap: latestSettings.globalDailyCap,
            minDelaySec: latestSettings.minDelaySec,
            maxDelaySec: latestSettings.maxDelaySec,
            autoCloser: latestSettings.autoCloser,
          },
        };

        const aiRes = await sendAgentCommand({
          message,
          history: priorMessages.slice(-20).map((m) => ({ role: m.role, content: m.content })),
          workspaceSummary,
          routing: latestSettings.aiRouting,
          attachmentsMeta: options?.attachments,
          parsedBatchItems: options?.parsedBatchItems,
        });

        if (Array.isArray(aiRes.aiMemories)) {
          setAiMemories(aiRes.aiMemories);
        }

        const isSendConfirmAction = (a: { type: string; params: Record<string, unknown> }) =>
          a.type === 'queue_custom_emails' ||
          a.type === 'reply_inbox_thread' ||
          a.type === 'send_direct_followup' ||
          a.type === 'run_auto_closer' ||
          a.type === 'followup_quiet_leads' ||
          a.type === 'launch_campaign' ||
          (a.type === 'create_campaign' && Boolean(a.params?.launchImmediately));

        const needsConfirmAction = aiRes.actions.find(isSendConfirmAction);
        const immediateActions = aiRes.actions.filter((a) => !isSendConfirmAction(a));

        const logs: ChatActionLog[] = [];
        for (const act of immediateActions) {
          logs.push(await executeSingleAction(act.type, act.params));
        }

        const pendingConfirmation = needsConfirmAction
          ? {
              id: `cnf_${Date.now()}`,
              title:
                needsConfirmAction.type === 'reply_inbox_thread'
                  ? `Confirm reply to ${String(needsConfirmAction.params?.contactEmail || 'prospect')}`
                  : needsConfirmAction.type === 'send_direct_followup'
                    ? `Send follow-up to ${String(needsConfirmAction.params?.toEmail || 'prospect')}`
                    : needsConfirmAction.type === 'run_auto_closer'
                      ? 'Run AI Auto-Closer on unreplied leads'
                      : needsConfirmAction.type === 'followup_quiet_leads'
                        ? 'Send quiet-lead follow-ups'
                        : needsConfirmAction.type === 'queue_custom_emails'
                          ? `Send ${Array.isArray(needsConfirmAction.params?.items) ? needsConfirmAction.params.items.length : 1} personalized email(s)`
                          : needsConfirmAction.type === 'launch_campaign'
                            ? `Launch campaign "${String(needsConfirmAction.params?.campaignName || needsConfirmAction.params?.campaignId || 'Selected campaign')}"`
                            : `Launch campaign "${String(needsConfirmAction.params?.name || 'New campaign')}"`,
              detail:
                needsConfirmAction.type === 'reply_inbox_thread' || needsConfirmAction.type === 'send_direct_followup'
                  ? String(needsConfirmAction.params?.body || '').slice(0, 140)
                  : needsConfirmAction.type === 'queue_custom_emails'
                    ? `${Array.isArray(needsConfirmAction.params?.items) ? needsConfirmAction.params.items.length : 1} recipient(s) -> campaign "${String(needsConfirmAction.params?.campaignName || 'Personalized Outreach')}"`
                    : 'Review before Dmail sends live mail.',
              actionType: needsConfirmAction.type,
              params: needsConfirmAction.params,
              status: 'pending' as const,
            }
          : undefined;

        const assistantMsg: AiChatMessage = {
          id: `msg_${Date.now()}_a`,
          role: 'assistant',
          content: aiRes.reply,
          timestamp: new Date().toISOString(),
          providerUsed: aiRes.providerUsed,
          modelUsed: aiRes.modelUsed,
          tokensUsed: aiRes.tokensUsed,
          actionsExecuted: logs,
          memoriesSaved:
            Array.isArray(aiRes.memoriesSaved) && aiRes.memoriesSaved.length > 0
              ? aiRes.memoriesSaved
              : undefined,
          pendingConfirmation,
        };

        inFlightUserMsgRef.current = null;
        const nextChat = [...withUser, assistantMsg].slice(-100);
        syncActiveSessionMessages(nextChat, {
          sessionId: sessionIdUsed,
          titleOverride: aiRes.suggestedTitle,
          persist: true,
        });
      } catch (err: unknown) {
        inFlightUserMsgRef.current = null;
        const errMsg: AiChatMessage = {
          id: `msg_${Date.now()}_err`,
          role: 'assistant',
          content: err instanceof Error ? err.message : 'Unable to reach AI provider.',
          timestamp: new Date().toISOString(),
        };
        const nextChat = [...withUser, errMsg].slice(-100);
        syncActiveSessionMessages(nextChat, { sessionId: sessionIdUsed, persist: true });
      } finally {
        inFlightUserMsgRef.current = null;
        setChatBusy(false);
      }
    },
    [
      accounts,
      activeNav,
      aiMemories,
      campaigns,
      chatMessages,
      contacts,
      executeSingleAction,
      inboxThreads,
      queueJobs,
      queueStatus,
      segments,
      settings,
      syncActiveSessionMessages,
    ],
  );

  const confirmPendingAction = useCallback(
    async (msgId: string) => {
      if (confirmingActionIdsRef.current.has(msgId)) return;
      const target = chatMessages.find((m) => m.id === msgId);
      if (!target?.pendingConfirmation || target.pendingConfirmation.status !== 'pending') return;
      confirmingActionIdsRef.current.add(msgId);
      try {
        const log = await executeSingleAction(
          target.pendingConfirmation.actionType,
          target.pendingConfirmation.params,
        );
        const latestMsgs =
          stateRef.current?.chatSessions?.find((s) => s.id === (stateRef.current?.activeChatSessionId || activeChatSessionId))
            ?.messages ?? chatMessages;
        const next = latestMsgs.map((m) =>
          m.id === msgId && m.pendingConfirmation
            ? {
                ...m,
                pendingConfirmation: { ...m.pendingConfirmation, status: 'confirmed' as const },
                actionsExecuted: [...(m.actionsExecuted ?? []), log],
              }
            : m,
        );
        syncActiveSessionMessages(next, { persist: true });
        if (!log.success) {
          pushToast({ tone: 'warning', title: 'Action incomplete', message: log.summary });
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to complete action.';
        pushToast({ tone: 'error', title: 'Action failed', message: msg });
        const latestMsgs =
          stateRef.current?.chatSessions?.find((s) => s.id === (stateRef.current?.activeChatSessionId || activeChatSessionId))
            ?.messages ?? chatMessages;
        const next = latestMsgs.map((m) =>
          m.id === msgId && m.pendingConfirmation
            ? {
                ...m,
                pendingConfirmation: { ...m.pendingConfirmation, status: 'cancelled' as const },
                actionsExecuted: [
                  ...(m.actionsExecuted ?? []),
                  {
                    id: `actlog_${Date.now()}`,
                    type: m.pendingConfirmation.actionType,
                    summary: msg,
                    success: false,
                  },
                ],
              }
            : m,
        );
        syncActiveSessionMessages(next, { persist: true });
      } finally {
        confirmingActionIdsRef.current.delete(msgId);
      }
    },
    [activeChatSessionId, chatMessages, executeSingleAction, pushToast, syncActiveSessionMessages],
  );

  const cancelPendingAction = useCallback(
    (msgId: string) => {
      const next = chatMessages.map((m) =>
        m.id === msgId && m.pendingConfirmation
          ? { ...m, pendingConfirmation: { ...m.pendingConfirmation, status: 'cancelled' as const } }
          : m,
      );
      syncActiveSessionMessages(next, { persist: true });
    },
    [chatMessages, syncActiveSessionMessages],
  );

  const undoChatAction = useCallback(
    async (msgId: string, actionId: string) => {
      const targetMsg = chatMessages.find((m) => m.id === msgId);
      const act = targetMsg?.actionsExecuted?.find((a) => a.id === actionId);
      if (!act || act.undone || !act.reversible) return;

      if (act.type === 'pause_queue' || act.type === 'resume_queue') {
        await toggleQueuePauseResume();
      } else if (act.type === 'pause_campaign' && act.undoPayload?.campaignId) {
        await resumeCampaign(String(act.undoPayload.campaignId));
      } else if (act.type === 'resume_campaign' && act.undoPayload?.campaignId) {
        await pauseCampaign(String(act.undoPayload.campaignId));
      } else if (act.type === 'add_dnc' && act.undoPayload?.email) {
        removeFromDnc(String(act.undoPayload.email));
      } else if (act.type === 'remove_dnc' && act.undoPayload?.email) {
        addToDnc(String(act.undoPayload.email), 'Restored via Undo', 'manual');
      } else if (act.type === 'create_campaign' && act.undoPayload?.campaignId) {
        deleteCampaign(String(act.undoPayload.campaignId));
      } else if ((act.type === 'create_segment' || act.type === 'segment_leads') && act.undoPayload?.segmentId) {
        deleteSegment(String(act.undoPayload.segmentId));
      } else if (act.type === 'delete_segment' && act.undoPayload?.segment) {
        const prevSeg = act.undoPayload.segment as LeadSegment;
        const restored = saveSegment({ name: prevSeg.name, filters: prevSeg.filters || {} });
        const ids = Array.isArray(act.undoPayload.contactIds)
          ? (act.undoPayload.contactIds as string[])
          : [];
        if (ids.length > 0) {
          assignSegmentToContacts(ids, restored.name);
        }
      } else if (act.type === 'add_contacts' && Array.isArray(act.undoPayload?.contactIds)) {
        bulkDeleteContacts(act.undoPayload.contactIds as string[]);
      } else if (act.type === 'delete_contacts' && Array.isArray(act.undoPayload?.contacts)) {
        addContacts(act.undoPayload.contacts as Contact[]);
      } else if (act.type === 'update_settings' && act.undoPayload?.prev) {
        updateSettings(act.undoPayload.prev as Partial<RotationSettings>);
      }

      const next = chatMessages.map((m) =>
        m.id === msgId
          ? {
              ...m,
              actionsExecuted: m.actionsExecuted?.map((a) =>
                a.id === actionId ? { ...a, undone: true } : a,
              ),
            }
          : m,
      );
      syncActiveSessionMessages(next, { persist: true });
      pushToast({ tone: 'info', title: 'Action undone', message: act.summary });
    },
    [
      addContacts,
      addToDnc,
      assignSegmentToContacts,
      bulkDeleteContacts,
      chatMessages,
      deleteCampaign,
      deleteSegment,
      pauseCampaign,
      pushToast,
      removeFromDnc,
      resumeCampaign,
      saveSegment,
      syncActiveSessionMessages,
      toggleQueuePauseResume,
      updateSettings,
    ],
  );

  const clearChatHistory = useCallback(() => {
    if (!activeChatSessionId) {
      setChatMessages([]);
      void persistPartialState({ chatMessages: [] });
      return;
    }
    const nextSessions = chatSessions.map((s) =>
      s.id === activeChatSessionId ? { ...s, messages: [], updatedAt: new Date().toISOString() } : s,
    );
    setChatSessions(nextSessions);
    setChatMessages([]);
    void persistPartialState({
      chatMessages: [],
      chatSessions: nextSessions,
      activeChatSessionId,
    });
  }, [activeChatSessionId, chatSessions, persistPartialState]);

  const createNewChatSession = useCallback(
    async (title?: string) => {
      const res = await createChatSessionApi(title);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const selectChatSession = useCallback(
    async (sessionId: string) => {
      const res = await selectChatSessionApi(sessionId);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const renameChatSession = useCallback(
    async (sessionId: string, title: string) => {
      const res = await renameChatSessionApi(sessionId, title);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const deleteChatSession = useCallback(
    async (sessionId: string) => {
      const res = await deleteChatSessionApi(sessionId);
      applyServerState(res.data);
    },
    [applyServerState],
  );

  const addAiMemory = useCallback(
    async (params: { category: AiMemoryCategory; fact: string; pinned?: boolean }) => {
      const res = await addAiMemoryApi(params);
      setAiMemories(res.memories);
    },
    [],
  );

  const togglePinAiMemory = useCallback(
    async (id: string) => {
      const res = await updateAiMemoryApi(id, {});
      setAiMemories(res.memories);
    },
    [],
  );

  const deleteAiMemory = useCallback(
    async (id: string) => {
      const res = await deleteAiMemoryApi(id);
      setAiMemories(res.memories);
    },
    [],
  );

  const clearAiMemories = useCallback(async () => {
    const res = await clearAiMemoriesApi();
    setAiMemories(res.memories);
  }, []);

  const activeWorkspace =
    workspaces.find((w) => w.id === (getMemoryWorkspaceId() || currentUser?.activeWorkspaceId)) ??
    workspaces[0] ??
    null;

  return (
    <OutreachContext.Provider
      value={{
        authReady,
        backendOffline,
        currentUser,
        workspaces,
        activeWorkspace,
        pendingInvites,
        activeNav,
        setActiveNav,
        focusedCampaignId,
        setFocusedCampaignId,
        openCampaign,
        findLeadsOpen,
        setFindLeadsOpen,
        askDmailOpen,
        setAskDmailOpen,
        askDmailExpanded,
        setAskDmailExpanded,
        workspaceLoaded,
        aiHealth,
        tokenLimits,
        personalKeysStatus,
        refreshAiHealth,
        refreshTokenLimits,
        refreshPersonalKeysStatus,
        registerAccount,
        loginAccount,
        loginWithFirebaseToken,
        refreshWorkspaceState,
        restoreWorkspaceBackup,
        logoutAccount,
        switchWorkspace,
        createWorkspace,
        inviteTeammate,
        acceptInvite,
        revokeInvite,
        removeMember,
        savePersonalKeys,
        accounts,
        contacts,
        segments,
        campaigns,
        queueJobs,
        inboxThreads,
        sentMessages,
        dncList,
        warmupLogs,
        activityFeed,
        awayAutoReplies,
        domainReports,
        onboarding,
        chatMessages,
        chatSessions,
        activeChatSessionId,
        aiMemories,
        chatBusy,
        salesPlaybook,
        researchingSales,
        settings,
        activeLeadJob,
        queueStatus,
        countdownSeconds,
        activeSenderId,
        selectedThreadId,
        setSelectedThreadId,
        syncingInbox,
        lastInboxSyncAt,
        toasts,
        dismissToast,
        pushToast,
        dismissOnboarding,
        updateSettings,
        connectSmtpAccount,
        updateAccount,
        removeAccount,
        resetAccountHealth,
        checkAccountDns,
        runWarmupCycle,
        addContacts,
        removeContact,
        bulkDeleteContacts,
        bulkAddToDnc,
        addToDnc,
        removeFromDnc,
        saveSegment,
        deleteSegment,
        assignSegmentToContacts,
        discoverAndAddLeads,
        startHighVolumeLeadDiscovery,
        cancelHighVolumeLeadDiscovery,
        generateOffersForContacts,
        enrichContactsWithWebsites,
        pushContactsToWebhook,
        validateWorkspaceContacts,
        createCampaign,
        updateCampaign,
        pauseCampaign,
        resumeCampaign,
        retryCampaignFailedJobs,
        launchCampaign,
        deleteCampaign,
        queueCustomEmails,
        toggleQueuePauseResume,
        clearCompletedQueue,
        syncInboxMessages,
        markThreadRead,
        sendInboxReply,
        sendDirectFollowUp,
        overrideThreadCategory,
        snoozeThread,
        markThreadWon,
        markThreadDnc,
        runAutoCloserOnUnreplied,
        followUpQuietLeads,
        rewriteDraftWithDmail,
        checkSpamScore,
        sendChatCommand,
        confirmPendingAction,
        cancelPendingAction,
        undoChatAction,
        clearChatHistory,
        createNewChatSession,
        selectChatSession,
        renameChatSession,
        deleteChatSession,
        addAiMemory,
        togglePinAiMemory,
        deleteAiMemory,
        clearAiMemories,
        refreshSalesPlaybook,
        researchAndTrainSales,
        toggleSalesTechnique,
        deleteSalesTechnique,
      }}
    >
      {children}
    </OutreachContext.Provider>
  );
}

export function useOutreach(): OutreachContextValue {
  const ctx = useContext(OutreachContext);
  if (!ctx) throw new Error('useOutreach must be used inside OutreachProvider');
  return ctx;
}
