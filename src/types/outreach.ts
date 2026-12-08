export type NavSection =
  | 'today'
  | 'inbox'
  | 'campaigns'
  | 'audience'
  | 'senders'
  | 'settings';

export type AccountHealth = 'healthy' | 'cooldown' | 'rate_limited' | 'paused' | 'needs_reauth';

export type WarmupStage =
  | 'Day 1-7 (Ramp)'
  | 'Day 8-14 (Warming)'
  | 'Day 15-30 (Established)'
  | 'Fully Warmed';

export type SenderProviderType = 'gmail_oauth' | 'gmail_app_password' | 'custom_smtp';

export interface SenderAccount {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  provider: SenderProviderType;
  smtpHost?: string;
  smtpPort?: number;
  imapHost?: string;
  imapPort?: number;
  health: AccountHealth;
  dailyLimit: number;
  batchCap: number;
  sentToday: number;
  batchSentCount: number;
  warmupStage: WarmupStage;
  warmupScore: number;
  warmupEnabled?: boolean;
  warmupDailyTarget?: number;
  warmupSentToday?: number;
  bounceCountHour?: number;
  bounceWindowStartedAt?: string;
  lastSentAt?: string;
  lastError?: string;
  cooldownUntil?: string;
}

export type ContactStatus = 'active' | 'replied' | 'bounced' | 'unsubscribed' | 'dnc' | 'won';

export type EmailValidationStatus =
  | 'unverified'
  | 'valid'
  | 'risky_role'
  | 'disposable'
  | 'no_mx'
  | 'invalid_syntax';

export interface Contact {
  id: string;
  email: string;
  first_name: string;
  last_name?: string;
  role?: string;
  company: string;
  website: string;
  custom_1: string;
  why_fit?: string;
  offer?: string;
  offerSubject?: string;
  segment?: string;
  tags?: string[];
  lead_source: string;
  industry: string;
  location: string;
  enriched_data: Record<string, string>;
  validationStatus?: EmailValidationStatus;
  validationReason?: string;
  validationScore?: number;
  mxProvider?: string;
  status: ContactStatus;
  assignedSenderAccountId?: string;
  lastThreadId?: string;
  lastMessageId?: string;
  lastContactedAt?: string;
  createdAt: string;
}

export interface LeadSegment {
  id: string;
  name: string;
  description?: string;
  filters: {
    status?: string;
    validationStatus?: string;
    industry?: string;
    location?: string;
    leadSource?: string;
    tag?: string;
    search?: string;
  };
  createdAt: string;
}

export interface SequenceStep {
  stepNumber: 1 | 2 | 3;
  delayDays: number;
  subject: string;
  body: string;
  enabled: boolean;
  variantB?: {
    enabled: boolean;
    subject: string;
    body: string;
  };
}

export interface SendingWindowConfig {
  enabled: boolean;
  startHour: number;
  endHour: number;
  weekdaysOnly: boolean;
  timezoneOffsetMinutes?: number;
  timezoneLabel?: string;
}

export interface CampaignAbStats {
  variantASent: number;
  variantAReplied: number;
  variantBSent: number;
  variantBReplied: number;
}

export interface Campaign {
  id: string;
  name: string;
  status: 'draft' | 'scheduled' | 'running' | 'paused' | 'completed';
  scheduledStartAt?: string;
  segmentName?: string;
  senderAccountIds: string[];
  contactIds: string[];
  useAiVariation: boolean;
  minDelaySec?: number;
  maxDelaySec?: number;
  sendingWindow?: SendingWindowConfig;
  abStats?: CampaignAbStats;
  steps: SequenceStep[];
  sentCount: number;
  repliedCount: number;
  createdAt: string;
}

export interface QueueJob {
  id: string;
  campaignId: string;
  campaignName: string;
  contactId: string;
  contactEmail: string;
  contactName: string;
  company: string;
  website: string;
  custom_1: string;
  offer?: string;
  stepNumber: 1 | 2 | 3;
  variantUsed?: 'A' | 'B';
  pinnedSenderAccountId?: string;
  subjectTemplate: string;
  bodyTemplate: string;
  useAiVariation: boolean;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'halted';
  scheduledFor?: string;
  sentAt?: string;
  senderEmail?: string;
  gmailThreadId?: string;
  gmailMessageId?: string;
  retryCount?: number;
  error?: string;
}

export type ReplyCategory =
  | 'Hot Buyer / Interested'
  | 'Interested'
  | 'Meeting'
  | 'Question'
  | 'Not now'
  | 'Needs Info'
  | 'Not Interested'
  | 'Bounce/Auto-Reply';

export interface InboxThread {
  id: string;
  gmailMessageId?: string;
  gmailThreadId?: string;
  inReplyToHeader?: string;
  contactId: string;
  contactName: string;
  contactRole?: string;
  contactEmail: string;
  company: string;
  companyWebsite?: string;
  companyLocation?: string;
  companyTeamSize?: string;
  senderAccountId: string;
  senderAccountEmail: string;
  campaignId?: string;
  campaignName?: string;
  stepNumber?: number;
  variantUsed?: 'A' | 'B';
  subject: string;
  originalSentBody: string;
  originalSentAt?: string;
  replyBody: string;
  receivedAt: string;
  unread: boolean;
  category: ReplyCategory;
  confidence: number;
  classificationReason: string;
  suggestedReply: string;
  repliedBack?: boolean;
  repliedBackAt?: string;
  repliedBackBody?: string;
  autoClosedByAi?: boolean;
  repliedByTag?: 'Replied by Dmail';
  snoozedUntil?: string;
  won?: boolean;
  wonAt?: string;
  isAutomatedPlatform?: boolean;
}

export interface AwayAutoReplyItem {
  id: string;
  timestamp: string;
  contactName: string;
  company: string;
  contactEmail: string;
  threadId: string;
  summary: string;
  confidence: number;
  repliedByTag: 'Replied by Dmail';
}

export interface SentEmailRecord {
  id: string;
  gmailMessageId?: string;
  gmailThreadId?: string;
  toName: string;
  toEmail: string;
  company: string;
  senderAccountId: string;
  senderAccountEmail: string;
  campaignId?: string;
  campaignName?: string;
  stepNumber?: number;
  variantUsed?: 'A' | 'B';
  subject: string;
  body: string;
  sentAt: string;
  source: 'campaign' | 'reply' | 'direct' | 'imap_sent' | 'warmup' | 'auto_closer' | 'quiet_followup';
}

export interface ActivityEvent {
  id: string;
  timestamp: string;
  type:
    | 'sent'
    | 'variation'
    | 'rotation'
    | 'failover'
    | 'reply'
    | 'hot_buyer'
    | 'dnc'
    | 'followup_scheduled'
    | 'warmup'
    | 'webhook';
  title: string;
  detail: string;
  accountEmail?: string;
  contactEmail?: string;
}

export interface DncEntry {
  email: string;
  reason: string;
  addedAt: string;
  source: 'auto_reply' | 'manual' | 'bounce' | 'unsubscribe_link';
}

export type AiProviderId =
  | 'gemini'
  | 'groq'
  | 'opencode'
  | 'ollama'
  | 'openrouter';

export type PersonalKeyMode =
  | 'personal_with_server_fallback'
  | 'personal_only'
  | 'server_only';

export interface PersonalProviderKeyMeta {
  configured: boolean;
  masked?: string;
}

export interface PersonalKeysStatusResponse {
  userId: string;
  keyMode: PersonalKeyMode;
  ollamaBaseUrl: string;
  providers: Record<AiProviderId, PersonalProviderKeyMeta>;
}

export type WorkspaceRole = 'owner' | 'admin' | 'member';

export interface WorkspaceMember {
  userId: string;
  email: string;
  name: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceInvite {
  id: string;
  workspaceId: string;
  workspaceName: string;
  email: string;
  role: 'admin' | 'member';
  invitedByUserId: string;
  invitedByEmail: string;
  status: 'pending' | 'accepted' | 'revoked';
  createdAt: string;
}

export interface TeamWorkspaceSummary {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
  role: WorkspaceRole;
  members: WorkspaceMember[];
  invites: WorkspaceInvite[];
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  photoUrl?: string;
  authProvider?: 'password' | 'google';
  firebaseUid?: string;
  activeWorkspaceId?: string;
  createdAt: string;
}

export interface ProviderRateLimits {
  limitTokens?: number;
  remainingTokens?: number;
  resetTokens?: string;
  limitRequests?: number;
  remainingRequests?: number;
  resetRequests?: string;
  windowLabel?: string;
  creditsLimit?: number;
  creditsRemaining?: number;
  dailyUsageUsd?: number;
  isFreeTier?: boolean;
  note?: string;
}

export interface ProviderTokenStatus {
  provider: AiProviderId;
  label: string;
  secretVar: string;
  configured: boolean;
  keySource?: 'personal' | 'server' | 'none';
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  requestsCount: number;
  lastModelUsed?: string;
  lastUsedAt?: string;
  rateLimits?: ProviderRateLimits;
}

export interface AiRoutingSettings {
  providerOrder: AiProviderId[];
  geminiModel?: string;
  geminiThinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';
  groqModel?: string;
  openRouterAutoSwitch?: boolean;
  openRouterModels: string[];
  opencodeModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
}

export interface NotificationSettings {
  notifyOnNewReply: boolean;
  notifyOnHotBuyerOnly: boolean;
  notifyOnCampaignComplete: boolean;
  browserPushEnabled: boolean;
  soundOnCampaignComplete: boolean;
  phoneNumber?: string;
  smsWebhookUrl?: string;
}

export interface AutoCloserSettings {
  enabled: boolean;
  mode: 'draft_only' | 'auto_send_hot_buyers';
  bookingUrl: string;
  minConfidence: number;
  defaultClosingTechnique: string;
  autoFollowUpQuietDays: number;
}

export interface WebhookSettings {
  enabled: boolean;
  url: string;
  pushHotBuyers: boolean;
  pushAllReplies: boolean;
}

export interface DeliverabilitySettings {
  includeUnsubscribeLink: boolean;
  unsubscribeLabel: string;
  autoWarmupEnabled: boolean;
  warmupDailyTargetPerAccount: number;
}

export interface RotationRuleSettings {
  bouncesPerHourLimit: number;
  rotationStrategy: 'round_robin_health' | 'lowest_daily_usage';
  bypassHealthCheck?: boolean;
}

export interface RotationSettings {
  globalDailyCap: number;
  globalBatchCap: number;
  minDelaySec: number;
  maxDelaySec: number;
  soundAlertsEnabled: boolean;
  autoHaltOnOptOut: boolean;
  aiRouting: AiRoutingSettings;
  notifications?: NotificationSettings;
  autoCloser?: AutoCloserSettings;
  webhooks?: WebhookSettings;
  deliverability?: DeliverabilitySettings;
  rotationRules?: RotationRuleSettings;
}

export interface DomainDeliverabilityReport {
  domain: string;
  checkedAt: string;
  overallScore: number;
  status: 'healthy' | 'warning' | 'critical';
  mx: {
    valid: boolean;
    provider: string;
    hosts: string[];
  };
  spf: {
    present: boolean;
    record: string | null;
    strictness: 'strict (-all)' | 'soft (~all)' | 'permissive' | 'missing';
    recommendation: string;
  };
  dmarc: {
    present: boolean;
    record: string | null;
    policy: 'reject' | 'quarantine' | 'none' | 'missing';
    recommendation: string;
  };
  dkim: {
    present: boolean;
    selectorsFound: Array<{ selector: string; record: string }>;
    recommendation: string;
  };
}

export interface WarmupLogEntry {
  id: string;
  timestamp: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  status: 'sent' | 'failed';
  detail: string;
}
export type WarmupLogRecord = WarmupLogEntry;
export type WorkspaceOnboardingState = OnboardingChecklistState;

export interface SpamAnalysisResult {
  score: number;
  riskLevel: string;
  spamTriggers: string[];
  recommendations: string[];
  subjectAlternatives: string[];
}

export interface ChatActionLog {
  id?: string;
  type: string;
  summary: string;
  success: boolean;
  reversible?: boolean;
  undone?: boolean;
  undoPayload?: Record<string, unknown>;
}

export type AiMemoryCategory =
  | 'voice_tone'
  | 'offer_icp'
  | 'company_context'
  | 'user_preference'
  | 'learned_fact'
  | 'rule';

export interface AiMemoryItem {
  id: string;
  category: AiMemoryCategory;
  fact: string;
  source: 'auto' | 'manual' | 'chat';
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChatAttachmentMeta {
  name: string;
  kind: 'personalized_batch' | 'contacts' | 'document';
  itemsCount?: number;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  attachments?: ChatAttachmentMeta[];
  providerUsed?: string;
  modelUsed?: string;
  tokensUsed?: number;
  actionsExecuted?: ChatActionLog[];
  memoriesSaved?: Array<{
    id: string;
    category: AiMemoryCategory;
    fact: string;
  }>;
  pendingConfirmation?: {
    id: string;
    title: string;
    detail: string;
    actionType: string;
    params: Record<string, unknown>;
    status: 'pending' | 'confirmed' | 'cancelled';
  };
}

export interface AiChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: AiChatMessage[];
}

export type SalesTechniqueCategory =
  | 'Cold Outreach'
  | 'Discovery & Qualification'
  | 'Objection Handling'
  | 'Closing'
  | 'Follow-Up';

export interface SalesTechnique {
  id: string;
  name: string;
  category: SalesTechniqueCategory;
  summary: string;
  whenToUse: string;
  closingTactics: string[];
  exampleScripts: string[];
  avoidMistakes?: string[];
  sourceUrls?: Array<{ title: string; uri: string }>;
  origin: 'core' | 'researched';
  enabled: boolean;
  researchedAt: string;
}

export interface OnboardingChecklistState {
  dismissed: boolean;
  dnsChecked: boolean;
}

export interface EngineRuntimeState {
  queueStatus: 'idle' | 'running' | 'paused';
  countdownSeconds: number;
  activeSenderId: string | null;
  lastInboxSyncAt: string | null;
}

export interface WorkspaceStateData {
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
  chatMessages: AiChatMessage[];
  chatSessions?: AiChatSession[];
  activeChatSessionId?: string | null;
  aiMemories?: AiMemoryItem[];
  domainReports?: Record<string, DomainDeliverabilityReport>;
  onboarding?: OnboardingChecklistState;
  settings: RotationSettings;
  engine?: EngineRuntimeState;
  updatedAt?: string;
}
