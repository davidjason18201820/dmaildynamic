import {
  AiChatSession,
  AiMemoryCategory,
  AiMemoryItem,
  AiProviderId,
  AiRoutingSettings,
  ChatAttachmentMeta,
  Contact,
  DomainDeliverabilityReport,
  PersonalKeyMode,
  PersonalKeysStatusResponse,
  ProviderTokenStatus,
  ReplyCategory,
  SalesTechnique,
  SpamAnalysisResult,
  TeamWorkspaceSummary,
  UserProfile,
  WorkspaceInvite,
  WorkspaceStateData,
} from '../types/outreach';
import { authFetch } from './sessionAuth';

export interface HealthStatus {
  ok: boolean;
  authenticated?: boolean;
  encryptionConfigured?: boolean;
  persistentEnvEncryption?: boolean;
  googleOAuthConfigured?: boolean;
  sessionSecretConfigured?: boolean;
  geminiConfigured?: boolean;
  groqConfigured?: boolean;
  opencodeConfigured?: boolean;
  ollamaConfigured?: boolean;
  ollamaBaseUrl?: string;
  openRouterConfigured?: boolean;
  liveOpenRouterModels?: string[];
  liveOpenCodeModels?: string[];
  liveOllamaModels?: string[];
  recommendedModels?: Partial<Record<AiProviderId, string[]>>;
  openRouterLastSyncAt?: string | null;
  activeCooldowns?: Array<{ key: string; remainingSec: number; reason: string }>;
  providerTokenStatuses?: ProviderTokenStatus[];
  smtpReady?: boolean;
  timestamp: string;
}

export interface VariationResponse {
  subject: string;
  body: string;
  changesSummary: string;
}

export interface ClassifyReplyResponse {
  category: ReplyCategory;
  confidence: number;
  reason: string;
  isUnsubscribeOrOptOut: boolean;
  suggestedReply: string;
}

export interface EmailValidationResponse {
  email: string;
  validSyntax: boolean;
  hasMxRecords: boolean;
  mxProvider: string;
  mxHosts: string[];
  hasSpf: boolean;
  isDisposable: boolean;
  isRoleBased: boolean;
  status: 'valid' | 'risky_role' | 'disposable' | 'no_mx' | 'invalid_syntax';
  score: number;
  reason: string;
}

export interface DiscoveredLeadItem {
  email: string;
  first_name: string;
  last_name: string;
  company: string;
  website: string;
  custom_1: string;
  offer?: string;
  offerSubject?: string;
  lead_source: string;
  industry: string;
  location: string;
  enriched_data: Record<string, string>;
  validation: EmailValidationResponse;
}

export interface DiscoverLeadsResponse {
  leads: DiscoveredLeadItem[];
  sourcesQueried: string[];
  companiesScanned: number;
}

export interface LeadDiscoveryJobSnapshot {
  id: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  targetLimit: number;
  companiesScanned: number;
  sourcesQueried: string[];
  totalFound: number;
  newLeads: DiscoveredLeadItem[];
  nextCursor: number;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export type LeadDiscoverySource =
  | 'auto'
  | 'overpass_bulk'
  | 'nominatim_osm'
  | 'github_orgs'
  | 'gemini_search';

export interface AgentAction {
  type:
    | 'research_sales_techniques'
    | 'toggle_sales_technique'
    | 'queue_custom_emails'
    | 'generate_leads'
    | 'generate_offers'
    | 'enrich_leads'
    | 'segment_leads'
    | 'create_segment'
    | 'delete_segment'
    | 'add_contacts'
    | 'delete_contacts'
    | 'validate_contacts'
    | 'create_campaign'
    | 'update_campaign'
    | 'launch_campaign'
    | 'pause_campaign'
    | 'resume_campaign'
    | 'delete_campaign'
    | 'pause_queue'
    | 'resume_queue'
    | 'retry_failed_jobs'
    | 'clear_completed_queue'
    | 'sync_inbox'
    | 'reply_inbox_thread'
    | 'triage_inbox_thread'
    | 'send_direct_followup'
    | 'run_auto_closer'
    | 'followup_quiet_leads'
    | 'add_dnc'
    | 'remove_dnc'
    | 'check_domain_dns'
    | 'run_warmup_cycle'
    | 'manage_sender'
    | 'navigate_view'
    | 'update_settings';
  params: Record<string, unknown>;
}

export interface AgentCommandResponse {
  reply: string;
  actions: AgentAction[];
  memoriesSaved?: Array<{ id: string; category: AiMemoryCategory; fact: string }>;
  aiMemories?: AiMemoryItem[];
  suggestedTitle?: string;
  providerUsed: string;
  modelUsed: string;
  tokensUsed?: number;
  failoverAttempts: Array<{ model: string; error: string }>;
}

async function postJson<T>(url: string, payload?: unknown): Promise<T> {
  const res = await authFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new Error(
      'Backend server is not connected on this static preview host. Run or connect server.ts (via VITE_API_BASE_URL) for sending & server AI.',
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed with status ${res.status}`);
  }
  return data as T;
}

export async function fetchApiHealth(force = false): Promise<HealthStatus> {
  const res = await authFetch(force ? '/api/health?refresh=1' : '/api/health');
  const ct = res.headers.get('content-type') || '';
  if (!res.ok || !ct.includes('application/json')) {
    throw new Error('Unable to reach backend health endpoint');
  }
  return res.json();
}

export async function fetchAuthMeApi(): Promise<{
  user: UserProfile | null;
  activeWorkspaceId: string | null;
  workspaces: TeamWorkspaceSummary[];
  pendingInvites: WorkspaceInvite[];
  backendOffline?: boolean;
}> {
  try {
    const res = await authFetch('/api/auth/me');
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return {
        user: null,
        activeWorkspaceId: null,
        workspaces: [],
        pendingInvites: [],
        backendOffline: true,
      };
    }
    const data = await res.json();
    return { ...data, backendOffline: false };
  } catch {
    return {
      user: null,
      activeWorkspaceId: null,
      workspaces: [],
      pendingInvites: [],
      backendOffline: true,
    };
  }
}

export async function registerUserApi(params: {
  email: string;
  password: string;
  name?: string;
}): Promise<{ user: UserProfile; token: string; activeWorkspaceId: string }> {
  return postJson('/api/auth/register', params);
}

export async function loginUserApi(params: {
  email: string;
  password: string;
}): Promise<{ user: UserProfile; token: string; activeWorkspaceId: string }> {
  return postJson('/api/auth/login', params);
}

export async function loginWithFirebaseIdTokenApi(
  idToken: string,
): Promise<{ user: UserProfile; token: string; activeWorkspaceId: string }> {
  return postJson('/api/auth/firebase', { idToken });
}

export async function fetchGoogleAuthStatusApi(): Promise<{ configured: boolean }> {
  try {
    const res = await authFetch('/api/auth/google/status');
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return { configured: false };
    return res.json();
  } catch {
    return { configured: false };
  }
}

export async function getGoogleLoginUrlApi(): Promise<string> {
  const res = await authFetch(`/api/auth/google/url?origin=${encodeURIComponent(window.location.origin)}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new Error('Backend server is not connected. Run server.ts to enable Google OAuth.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || 'Unable to start Google sign-in.');
  }
  return String(data.url);
}

export async function exchangeGoogleLoginCodeApi(
  code: string,
): Promise<{ user: UserProfile; token: string; activeWorkspaceId: string }> {
  return postJson('/api/auth/google/exchange', { code });
}

export async function logoutUserApi(): Promise<void> {
  await authFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
}

// Team Workspace Management APIs
export async function fetchWorkspacesApi(): Promise<{
  activeWorkspaceId: string;
  workspaces: TeamWorkspaceSummary[];
  pendingInvites: WorkspaceInvite[];
}> {
  const res = await authFetch('/api/workspaces');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to load workspaces');
  return data;
}

export async function createTeamWorkspaceApi(name: string): Promise<{ workspace: TeamWorkspaceSummary }> {
  return postJson('/api/workspaces', { name });
}

export async function selectTeamWorkspaceApi(workspaceId: string): Promise<{ workspace: TeamWorkspaceSummary }> {
  return postJson(`/api/workspaces/${encodeURIComponent(workspaceId)}/select`, {});
}

export async function inviteTeamMemberApi(
  workspaceId: string,
  email: string,
  role: 'admin' | 'member',
): Promise<{ invite: WorkspaceInvite }> {
  return postJson(`/api/workspaces/${encodeURIComponent(workspaceId)}/invite`, { email, role });
}

export async function acceptTeamInviteApi(inviteId: string): Promise<{ workspace: TeamWorkspaceSummary }> {
  return postJson(`/api/workspaces/invites/${encodeURIComponent(inviteId)}/accept`, {});
}

export async function revokeTeamInviteApi(workspaceId: string, inviteId: string): Promise<{ workspace: TeamWorkspaceSummary }> {
  return postJson(`/api/workspaces/${encodeURIComponent(workspaceId)}/invites/${encodeURIComponent(inviteId)}/revoke`, {});
}

export async function removeTeamMemberApi(workspaceId: string, userId: string): Promise<{ workspace: TeamWorkspaceSummary }> {
  const res = await authFetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to remove teammate');
  return data;
}

// 24/7 Server Engine & Workspace Persistence APIs
export async function fetchWorkspaceStateApi(): Promise<{ workspaceId: string; data: WorkspaceStateData }> {
  const res = await authFetch('/api/workspace');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to load workspace state');
  return data;
}

export async function saveWorkspaceStateApi(payload: Partial<WorkspaceStateData>): Promise<{ data: WorkspaceStateData }> {
  const res = await authFetch('/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to save workspace state');
  return data;
}

export async function restoreWorkspaceFromBackupApi(params: {
  workspaceId: string;
  name?: string;
  setActive?: boolean;
  state: Partial<WorkspaceStateData>;
}): Promise<{
  ok: boolean;
  restored: boolean;
  workspace: TeamWorkspaceSummary;
  state: WorkspaceStateData;
}> {
  return postJson('/api/workspaces/restore', params);
}

export interface SealedVaultEnvelope {
  v: number;
  alg: string;
  iv: string;
  tag: string;
  data: string;
}

export async function fetchWorkspaceVaultBackupApi(): Promise<{
  ok: boolean;
  sealedVault: SealedVaultEnvelope | null;
  count: number;
  persistentEnvEncryption?: boolean;
}> {
  const res = await authFetch('/api/workspace/vault-backup');
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to export sealed sender vault');
  return data;
}

export async function restoreWorkspaceVaultApi(
  sealedVault: SealedVaultEnvelope,
): Promise<{
  ok: boolean;
  restoredCount: number;
  emails: string[];
  data: WorkspaceStateData;
}> {
  return postJson('/api/workspace/vault-restore', { sealedVault });
}

export async function launchCampaignServerApi(
  campaignId: string,
  scheduledStartAt?: string,
): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/campaigns/${encodeURIComponent(campaignId)}/launch`, { scheduledStartAt });
}

export async function pauseCampaignServerApi(campaignId: string): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/campaigns/${encodeURIComponent(campaignId)}/pause`);
}

export async function resumeCampaignServerApi(campaignId: string): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/campaigns/${encodeURIComponent(campaignId)}/resume`);
}

export async function retryCampaignFailedJobsApi(campaignId: string): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/campaigns/${encodeURIComponent(campaignId)}/retry-failed`);
}

export async function toggleQueueServerApi(): Promise<{ data: WorkspaceStateData }> {
  return postJson('/api/queue/toggle');
}

export async function clearCompletedQueueServerApi(): Promise<{ data: WorkspaceStateData }> {
  return postJson('/api/queue/clear');
}

export async function queueCustomEmailsServerApi(params: {
  items: Array<{ email: string; first_name?: string; company?: string; subject: string; body: string }>;
  campaignName?: string;
  senderAccountIds?: string[];
  scheduleAt?: string;
  launchImmediately?: boolean;
}): Promise<{ data: WorkspaceStateData; campaignId: string; queuedCount: number; skippedCount: number }> {
  return postJson('/api/queue/custom', params);
}

export async function syncInboxServerApi(): Promise<{
  newThreadsCount: number;
  autoClosedCount: number;
  data: WorkspaceStateData;
}> {
  return postJson('/api/inbox/sync');
}

export async function sendInboxReplyServerApi(threadId: string, body: string): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/inbox/${encodeURIComponent(threadId)}/reply`, { body });
}

export async function sendDirectFollowUpServerApi(params: {
  senderAccountId: string;
  toEmail: string;
  toName: string;
  company?: string;
  subject: string;
  body: string;
  threadId?: string;
}): Promise<{ data: WorkspaceStateData }> {
  return postJson('/api/inbox/direct-followup', params);
}

export async function performInboxThreadActionApi(
  threadId: string,
  action:
    | { type: 'read' }
    | { type: 'category'; category: ReplyCategory }
    | { type: 'snooze'; hours: number }
    | { type: 'won' }
    | { type: 'dnc'; reason?: string },
): Promise<{ data: WorkspaceStateData }> {
  return postJson(`/api/inbox/${encodeURIComponent(threadId)}/action`, action);
}

export async function runAutoCloserServerApi(): Promise<{ sentCount: number; data: WorkspaceStateData }> {
  return postJson('/api/auto-closer/run');
}

export async function followUpQuietLeadsServerApi(daysThreshold?: number): Promise<{
  sentCount: number;
  data: WorkspaceStateData;
}> {
  return postJson('/api/auto-closer/quiet-followups', { daysThreshold });
}

// AI Provider & Playbook APIs
export async function fetchTokenLimits(): Promise<{
  providers: ProviderTokenStatus[];
  activeCooldowns: Array<{ key: string; remainingSec: number; reason: string }>;
}> {
  const res = await authFetch('/api/ai/limits');
  if (!res.ok) throw new Error('Unable to fetch provider token limits');
  return res.json();
}

export async function discoverProviderModelsApi(ollamaBaseUrl?: string): Promise<{
  ok: boolean;
  ollamaBaseUrl: string;
  liveOpenCodeModels: string[];
  liveOllamaModels: string[];
}> {
  return postJson('/api/ai/discover-models', { ollamaBaseUrl });
}

export async function generateEmailVariation(params: {
  subject: string;
  body: string;
  contact: Pick<Contact, 'first_name' | 'company' | 'website' | 'custom_1'> & { offer?: string };
  variationIndex: number;
  routing?: AiRoutingSettings;
}): Promise<VariationResponse> {
  return postJson<VariationResponse>('/api/ai/variation', params);
}

export async function analyzeDraftSpam(params: {
  subject: string;
  body: string;
  routing?: AiRoutingSettings;
}): Promise<SpamAnalysisResult> {
  return postJson<SpamAnalysisResult>('/api/ai/analyze-spam', params);
}

export async function classifyIncomingReply(params: {
  fromName: string;
  fromEmail: string;
  company: string;
  originalSubject: string;
  replyText: string;
  routing?: AiRoutingSettings;
}): Promise<ClassifyReplyResponse> {
  return postJson<ClassifyReplyResponse>('/api/ai/classify-reply', params);
}

export async function draftSmartReply(params: {
  fromName: string;
  company: string;
  replyText: string;
  category: ReplyCategory;
  toneInstruction?: string;
  currentDraft?: string;
  originalSentBody?: string;
  closingTechnique?: string;
  routing?: AiRoutingSettings;
}): Promise<{ draft: string; providerUsed: string; modelUsed: string }> {
  return postJson<{ draft: string; providerUsed: string; modelUsed: string }>('/api/ai/draft-reply', params);
}

export async function fetchSalesPlaybookApi(): Promise<{ techniques: SalesTechnique[] }> {
  const res = await authFetch('/api/ai/sales-training');
  if (!res.ok) throw new Error('Unable to load sales playbook');
  return res.json();
}

export async function researchSalesTechniquesApi(params: {
  topic?: string;
  routing?: AiRoutingSettings;
}): Promise<{
  addedCount: number;
  updatedCount: number;
  researchedTechniques: SalesTechnique[];
  allTechniques: SalesTechnique[];
  sourceUrls: Array<{ title: string; uri: string }>;
  researchSummary: string;
  providerUsed: string;
  modelUsed: string;
}> {
  return postJson('/api/ai/sales-training/research', params);
}

export async function toggleSalesTechniqueApi(
  id: string,
  enabled: boolean,
): Promise<{ techniques: SalesTechnique[] }> {
  const res = await authFetch(`/api/ai/sales-training/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to update technique');
  return data;
}

export async function deleteSalesTechniqueApi(id: string): Promise<{ techniques: SalesTechnique[] }> {
  const res = await authFetch(`/api/ai/sales-training/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to delete technique');
  return data;
}

export async function generateLeadOffersApi(params: {
  leads: Array<{
    email: string;
    first_name?: string;
    company: string;
    website?: string;
    industry?: string;
    location?: string;
    custom_1?: string;
  }>;
  offerContext: string;
  routing?: AiRoutingSettings;
}): Promise<{
  offers: Array<{ email: string; offerSubject: string; offer: string }>;
  providerUsed: string;
  modelUsed: string;
}> {
  return postJson('/api/ai/generate-offers', params);
}

export async function sendAgentCommand(params: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  workspaceSummary: Record<string, unknown>;
  routing?: AiRoutingSettings;
  attachmentsMeta?: ChatAttachmentMeta[];
  parsedBatchItems?: Array<{
    email: string;
    first_name?: string;
    company?: string;
    subject: string;
    body: string;
  }>;
}): Promise<AgentCommandResponse> {
  return postJson<AgentCommandResponse>('/api/ai/agent', params);
}

export async function fetchAiMemoriesApi(): Promise<{ memories: AiMemoryItem[] }> {
  const res = await authFetch('/api/ai/memories');
  if (!res.ok) throw new Error('Unable to load AI memories');
  return res.json();
}

export async function addAiMemoryApi(params: {
  category: AiMemoryCategory;
  fact: string;
  pinned?: boolean;
}): Promise<{ ok: boolean; memories: AiMemoryItem[] }> {
  return postJson('/api/ai/memories', params);
}

export async function updateAiMemoryApi(
  id: string,
  params: { fact?: string; category?: AiMemoryCategory; pinned?: boolean },
): Promise<{ ok: boolean; memories: AiMemoryItem[] }> {
  const res = await authFetch(`/api/ai/memories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to update memory');
  return data;
}

export async function deleteAiMemoryApi(id: string): Promise<{ ok: boolean; memories: AiMemoryItem[] }> {
  const res = await authFetch(`/api/ai/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to delete memory');
  return data;
}

export async function clearAiMemoriesApi(): Promise<{ ok: boolean; memories: AiMemoryItem[] }> {
  const res = await authFetch('/api/ai/memories', { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to clear memories');
  return data;
}

export async function createChatSessionApi(
  title?: string,
): Promise<{ ok: boolean; session: AiChatSession; data: WorkspaceStateData }> {
  return postJson('/api/ai/chats', { title });
}

export async function selectChatSessionApi(id: string): Promise<{ ok: boolean; data: WorkspaceStateData }> {
  return postJson(`/api/ai/chats/${encodeURIComponent(id)}/select`, {});
}

export async function renameChatSessionApi(
  id: string,
  title: string,
): Promise<{ ok: boolean; data: WorkspaceStateData }> {
  const res = await authFetch(`/api/ai/chats/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to rename chat');
  return data;
}

export async function deleteChatSessionApi(id: string): Promise<{ ok: boolean; data: WorkspaceStateData }> {
  const res = await authFetch(`/api/ai/chats/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to delete chat');
  return data;
}

export async function discoverLeadsApi(params: {
  query: string;
  industry: string;
  location: string;
  limit?: number;
  source?: LeadDiscoverySource;
  routing?: AiRoutingSettings;
}): Promise<DiscoverLeadsResponse> {
  return postJson<DiscoverLeadsResponse>('/api/leads/discover', params);
}

export async function startLeadDiscoveryJobApi(params: {
  query: string;
  industry: string;
  location: string;
  limit: number;
  source?: LeadDiscoverySource;
  generateOffers?: boolean;
  offerContext?: string;
  routing?: AiRoutingSettings;
}): Promise<{ id: string; status: string; targetLimit: number }> {
  return postJson('/api/leads/jobs', params);
}

export async function pollLeadDiscoveryJobApi(
  jobId: string,
  since: number,
): Promise<LeadDiscoveryJobSnapshot> {
  const res = await authFetch(`/api/leads/jobs/${encodeURIComponent(jobId)}?since=${since}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to poll lead discovery job');
  return data as LeadDiscoveryJobSnapshot;
}

export async function cancelLeadDiscoveryJobApi(jobId: string): Promise<void> {
  await authFetch(`/api/leads/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
}

export async function validateSingleEmailApi(email: string): Promise<EmailValidationResponse> {
  return postJson<EmailValidationResponse>('/api/leads/validate-email', { email });
}

export async function validateBatchEmailsApi(emails: string[]): Promise<{ results: EmailValidationResponse[] }> {
  return postJson<{ results: EmailValidationResponse[] }>('/api/leads/validate-batch', { emails });
}

export async function enrichLeadWebsitesApi(params: {
  leads: Array<{
    id: string;
    email: string;
    company: string;
    website?: string;
    industry?: string;
    location?: string;
  }>;
  routing?: AiRoutingSettings;
}): Promise<{
  enrichments: Array<{
    id: string;
    email: string;
    companySummary: string;
    techStack: string;
    painPoints: string;
    decisionMakerHint: string;
    customHook: string;
  }>;
  providerUsed: string;
  modelUsed: string;
}> {
  return postJson('/api/leads/enrich', params);
}

export async function fetchPersonalKeysStatusApi(): Promise<PersonalKeysStatusResponse> {
  const res = await authFetch('/api/user/keys');
  if (!res.ok) throw new Error('Unable to load API key status');
  return res.json();
}

export async function savePersonalKeysApi(params: {
  keyMode?: PersonalKeyMode;
  geminiApiKey?: string | null;
  groqApiKey?: string | null;
  opencodeApiKey?: string | null;
  ollamaApiKey?: string | null;
  ollamaBaseUrl?: string | null;
  openrouterApiKey?: string | null;
}): Promise<{ keys: PersonalKeysStatusResponse; health: HealthStatus }> {
  const res = await authFetch('/api/user/keys', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to save personal API keys');
  return data;
}

export async function checkDomainDeliverabilityApi(
  domain: string,
  selectors?: string[],
): Promise<DomainDeliverabilityReport> {
  return postJson<DomainDeliverabilityReport>('/api/deliverability/check', { domain, selectors });
}

export async function runWarmupCycleApi(params: {
  accounts: Array<{ id: string; email: string; displayName: string }>;
  routing?: AiRoutingSettings;
}): Promise<{
  logs: Array<{
    id: string;
    timestamp: string;
    fromEmail: string;
    toEmail: string;
    subject: string;
    status: 'sent' | 'failed';
    detail: string;
    fromAccountId: string;
  }>;
}> {
  return postJson('/api/warmup/run', params);
}

export async function pushCrmWebhookApi(params: {
  url: string;
  event: string;
  payload: Record<string, unknown>;
}): Promise<{ status: number; ok: boolean; responseSnippet: string }> {
  return postJson('/api/webhooks/push', params);
}
