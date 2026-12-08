// Google Sheets Secure Database & Two-Way Sync Service
import type {
  ActivityEvent,
  AiChatMessage,
  AiChatSession,
  AiMemoryItem,
  AwayAutoReplyItem,
  Campaign,
  Contact,
  DncEntry,
  DomainDeliverabilityReport,
  InboxThread,
  LeadSegment,
  QueueJob,
  RotationSettings,
  SenderAccount,
  SentEmailRecord,
  WarmupLogRecord,
  WorkspaceOnboardingState,
  WorkspaceStateData,
} from '../types/outreach';


export interface GoogleSheetSyncResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  syncedRows: number;
  updatedExisting: boolean;
}

export interface GoogleSheetRestoreResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  state: Partial<WorkspaceStateData>;
  restoredCounts: {
    contacts: number;
    campaigns: number;
    accounts: number;
    dnc: number;
  };
}

const SHEET_CONTACTS = 'Contacts & Leads';
const SHEET_CAMPAIGNS = 'Campaigns';
const SHEET_SENDERS = 'Senders';
const SHEET_META = 'DNC & Settings';

function getSheetStorageKey(userEmail: string, workspaceId: string): string {
  return `dmail_sheet_db_${userEmail.trim().toLowerCase()}_${workspaceId.trim()}`;
}

export function getSavedSpreadsheetId(userEmail?: string | null, workspaceId?: string | null): string | null {
  if (!userEmail || !workspaceId) return null;
  try {
    return localStorage.getItem(getSheetStorageKey(userEmail, workspaceId));
  } catch {
    return null;
  }
}

export function saveSpreadsheetId(userEmail: string, workspaceId: string, spreadsheetId: string): void {
  try {
    localStorage.setItem(getSheetStorageKey(userEmail, workspaceId), spreadsheetId);
  } catch {
    // ignore storage quota errors
  }
}

export function clearSavedSpreadsheetId(userEmail: string, workspaceId: string): void {
  try {
    localStorage.removeItem(getSheetStorageKey(userEmail, workspaceId));
  } catch {
    // ignore
  }
}

function getExpectedTitle(workspaceName: string): string {
  return `Dmail Database - ${workspaceName || 'Workspace'}`;
}

export async function findExistingDmailSpreadsheet(
  accessToken: string,
  workspaceName: string,
): Promise<{ id: string; url: string } | null> {
  const title = getExpectedTitle(workspaceName).replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `name = '${title}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&orderBy=modifiedTime desc&pageSize=1`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as {
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  };
  const file = data.files?.[0];
  if (!file?.id) return null;
  return {
    id: file.id,
    url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}/edit`,
  };
}

async function verifySpreadsheetAccessible(accessToken: string, spreadsheetId: string): Promise<string[] | null> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as {
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  return (data.sheets || []).map((s) => s.properties?.title || '').filter(Boolean);
}

async function ensureRequiredTabs(accessToken: string, spreadsheetId: string, existingTabs: string[]): Promise<void> {
  const required = [SHEET_CONTACTS, SHEET_CAMPAIGNS, SHEET_SENDERS, SHEET_META];
  const missing = required.filter((t) => !existingTabs.includes(t));
  if (missing.length === 0) return;

  await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requests: missing.map((title) => ({
        addSheet: { properties: { title } },
      })),
    }),
  });
}

async function clearAndWriteSheetTab(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  rows: Array<Array<string | number | boolean>>,
): Promise<void> {
  const encodedTab = encodeURIComponent(`'${tabName}'`);
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedTab}:clear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    },
  );

  const range = encodeURIComponent(`'${tabName}'!A1`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range: `'${tabName}'!A1`,
        majorDimension: 'ROWS',
        values: rows,
      }),
    },
  );

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Failed to write ${tabName} to Google Sheet.`);
  }
}

export async function syncWorkspaceToGoogleSheet(params: {
  accessToken: string;
  userEmail: string;
  workspaceId: string;
  workspaceName: string;
  state: WorkspaceStateData;
}): Promise<GoogleSheetSyncResult> {
  const { accessToken, userEmail, workspaceId, workspaceName, state } = params;

  let spreadsheetId = getSavedSpreadsheetId(userEmail, workspaceId);
  let updatedExisting = false;

  if (spreadsheetId) {
    const tabs = await verifySpreadsheetAccessible(accessToken, spreadsheetId);
    if (tabs) {
      await ensureRequiredTabs(accessToken, spreadsheetId, tabs);
      updatedExisting = true;
    } else {
      spreadsheetId = null;
    }
  }

  if (!spreadsheetId) {
    const existing = await findExistingDmailSpreadsheet(accessToken, workspaceName);
    if (existing) {
      const tabs = await verifySpreadsheetAccessible(accessToken, existing.id);
      if (tabs) {
        await ensureRequiredTabs(accessToken, existing.id, tabs);
        spreadsheetId = existing.id;
        updatedExisting = true;
      }
    }
  }

  if (!spreadsheetId) {
    const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        properties: {
          title: getExpectedTitle(workspaceName),
        },
        sheets: [
          { properties: { title: SHEET_CONTACTS } },
          { properties: { title: SHEET_CAMPAIGNS } },
          { properties: { title: SHEET_SENDERS } },
          { properties: { title: SHEET_META } },
        ],
      }),
    });
    const sheetJson = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !sheetJson.spreadsheetId) {
      throw new Error(sheetJson.error?.message || 'Failed to create Google Sheet database.');
    }
    spreadsheetId = String(sheetJson.spreadsheetId);
  }

  saveSpreadsheetId(userEmail, workspaceId, spreadsheetId);
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  const contactRows: Array<Array<string | number>> = [
    [
      'ID',
      'Email',
      'First Name',
      'Last Name',
      'Role',
      'Company',
      'Website',
      'Custom 1',
      'Why Fit',
      'Offer',
      'Segment',
      'Tags',
      'Industry',
      'Location',
      'Lead Source',
      'Status',
      'Validation Status',
      'Validation Score',
      'Created At',
    ],
    ...(state.contacts || []).map((c) => [
      c.id || '',
      c.email || '',
      c.first_name || '',
      c.last_name || '',
      c.role || '',
      c.company || '',
      c.website || '',
      c.custom_1 || '',
      c.why_fit || '',
      c.offer || '',
      c.segment || '',
      Array.isArray(c.tags) ? c.tags.join(', ') : '',
      c.industry || '',
      c.location || '',
      c.lead_source || 'manual',
      c.status || 'new',
      c.validationStatus || '',
      c.validationScore ?? '',
      c.createdAt || '',
    ]),
  ];

  const campaignRows: Array<Array<string | number>> = [
    [
      'ID',
      'Name',
      'Status',
      'Sender IDs',
      'Segment Name',
      'Subject',
      'Body',
      'Sent Count',
      'Replied Count',
      'Created At',
      'Full JSON',
    ],
    ...(state.campaigns || []).map((cp) => [
      cp.id || '',
      cp.name || '',
      cp.status || 'draft',
      Array.isArray(cp.senderAccountIds) ? cp.senderAccountIds.join(', ') : '',
      cp.segmentName || '',
      cp.steps?.[0]?.subject || '',
      cp.steps?.[0]?.body || '',
      cp.sentCount ?? 0,
      cp.repliedCount ?? 0,
      cp.createdAt || '',
      JSON.stringify({
        contactIds: cp.contactIds || [],
        useAiVariation: Boolean(cp.useAiVariation),
        steps: cp.steps || [],
        sendingWindow: cp.sendingWindow,
        minDelaySec: cp.minDelaySec,
        maxDelaySec: cp.maxDelaySec,
      }),
    ]),
  ];

  const senderRows: Array<Array<string | number>> = [
    ['ID', 'Email', 'Display Name', 'Provider', 'Daily Limit', 'Batch Cap', 'Health'],
    ...(state.accounts || []).map((a) => [
      a.id || '',
      a.email || '',
      a.displayName || '',
      a.provider || 'gmail_oauth',
      a.dailyLimit ?? 50,
      a.batchCap ?? 20,
      a.health || 'healthy',
    ]),
  ];

  function serializeMetaChunks(type: string, data: unknown, maxChunk = 40000): Array<Array<string>> {
    if (data === undefined || data === null) return [];
    const json = JSON.stringify(data);
    if (json.length <= maxChunk) {
      return [[type, 'chunk_000', json]];
    }
    const rows: Array<Array<string>> = [];
    let idx = 0;
    for (let i = 0; i < json.length; i += maxChunk) {
      const chunk = json.slice(i, i + maxChunk);
      const key = `chunk_${String(idx).padStart(3, '0')}`;
      rows.push([type, key, chunk]);
      idx++;
    }
    return rows;
  }

  const metaRows: Array<Array<string>> = [
    ['Type', 'Key', 'JSON Payload'],
    ['synced_at', 'timestamp', JSON.stringify({ workspaceId, workspaceName, timestamp: new Date().toISOString() })],
    ...serializeMetaChunks('settings', state.settings || {}),
    ...serializeMetaChunks('segments', state.segments || []),
    ...serializeMetaChunks('dnc', state.dncList || []),
    ...serializeMetaChunks('inbox_threads', state.inboxThreads || []),
    ...serializeMetaChunks('sent_messages', state.sentMessages || []),
    ...serializeMetaChunks('queue_jobs', state.queueJobs || []),
    ...serializeMetaChunks('chat_sessions', state.chatSessions || []),
    ...serializeMetaChunks('chat_messages', state.chatMessages || []),
    ...serializeMetaChunks('active_chat_session_id', state.activeChatSessionId ?? null),
    ...serializeMetaChunks('ai_memories', state.aiMemories || []),
    ...serializeMetaChunks('warmup_logs', state.warmupLogs || []),
    ...serializeMetaChunks('activity_feed', state.activityFeed || []),
    ...serializeMetaChunks('away_auto_replies', state.awayAutoReplies || []),
    ...serializeMetaChunks('domain_reports', state.domainReports || {}),
    ...serializeMetaChunks('onboarding', state.onboarding || {}),
  ];

  await Promise.all([
    clearAndWriteSheetTab(accessToken, spreadsheetId, SHEET_CONTACTS, contactRows),
    clearAndWriteSheetTab(accessToken, spreadsheetId, SHEET_CAMPAIGNS, campaignRows),
    clearAndWriteSheetTab(accessToken, spreadsheetId, SHEET_SENDERS, senderRows),
    clearAndWriteSheetTab(accessToken, spreadsheetId, SHEET_META, metaRows),
  ]);

  return {
    spreadsheetId,
    spreadsheetUrl,
    syncedRows: contactRows.length - 1 + (campaignRows.length - 1) + (senderRows.length - 1) + (metaRows.length - 1),
    updatedExisting,
  };
}


export async function restoreWorkspaceFromGoogleSheet(params: {
  accessToken: string;
  userEmail: string;
  workspaceId: string;
  workspaceName: string;
  spreadsheetIdOverride?: string;
}): Promise<GoogleSheetRestoreResult> {
  const { accessToken, userEmail, workspaceId, workspaceName, spreadsheetIdOverride } = params;

  let spreadsheetId = spreadsheetIdOverride?.trim() || getSavedSpreadsheetId(userEmail, workspaceId);
  if (!spreadsheetId) {
    const found = await findExistingDmailSpreadsheet(accessToken, workspaceName);
    if (!found) {
      throw new Error(`No "Dmail Database - ${workspaceName}" spreadsheet found in your Google Drive.`);
    }
    spreadsheetId = found.id;
  }

  saveSpreadsheetId(userEmail, workspaceId, spreadsheetId);
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  const ranges = [
    `'${SHEET_CONTACTS}'!A1:S10000`,
    `'${SHEET_CAMPAIGNS}'!A1:K2000`,
    `'${SHEET_SENDERS}'!A1:G500`,
    `'${SHEET_META}'!A1:C3000`,
  ]

    .map((r) => `ranges=${encodeURIComponent(r)}`)
    .join('&');

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${ranges}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.valueRanges)) {
    throw new Error(json?.error?.message || 'Unable to read records from Google Sheet.');
  }

  const contactValues: string[][] = json.valueRanges[0]?.values || [];
  const campaignValues: string[][] = json.valueRanges[1]?.values || [];
  const senderValues: string[][] = json.valueRanges[2]?.values || [];
  const metaValues: string[][] = json.valueRanges[3]?.values || [];

  const contacts: Contact[] = contactValues
    .slice(1)
    .filter((row) => row[1] && String(row[1]).includes('@'))
    .map((row, idx) => ({
      id: String(row[0] || `cnt_sheet_${Date.now()}_${idx}`),
      email: String(row[1] || '').trim().toLowerCase(),
      first_name: String(row[2] || ''),
      last_name: row[3] ? String(row[3]) : undefined,
      role: row[4] ? String(row[4]) : undefined,
      company: String(row[5] || ''),
      website: String(row[6] || ''),
      custom_1: String(row[7] || ''),
      why_fit: row[8] ? String(row[8]) : undefined,
      offer: row[9] ? String(row[9]) : undefined,
      segment: row[10] ? String(row[10]) : undefined,
      tags: row[11]
        ? String(row[11])
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined,
      industry: String(row[12] || ''),
      location: String(row[13] || ''),
      lead_source: String(row[14] || 'google_sheet'),
      status: (row[15] as Contact['status']) || 'new',
      validationStatus: (row[16] as Contact['validationStatus']) || undefined,
      validationScore: row[17] ? Number(row[17]) : undefined,
      enriched_data: {},
      createdAt: String(row[18] || new Date().toISOString()),
    }));

  const campaigns: Campaign[] = campaignValues
    .slice(1)
    .filter((row) => row[1])
    .map((row, idx) => {
      let extra: Partial<Campaign> = {};
      if (row[10]) {
        try {
          extra = JSON.parse(String(row[10])) as Partial<Campaign>;
        } catch {
          extra = {};
        }
      }
      const fallbackSteps: Campaign['steps'] = [
        {
          stepNumber: 1,
          delayDays: 0,
          subject: String(row[5] || ''),
          body: String(row[6] || ''),
          enabled: true,
        },
      ];
      return {
        id: String(row[0] || `cmp_sheet_${Date.now()}_${idx}`),
        name: String(row[1] || 'Restored Campaign'),
        status: (row[2] as Campaign['status']) || 'paused',
        senderAccountIds: row[3]
          ? String(row[3])
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        segmentName: row[4] ? String(row[4]) : undefined,
        contactIds: Array.isArray(extra.contactIds) ? extra.contactIds : [],
        useAiVariation: Boolean(extra.useAiVariation),
        steps: Array.isArray(extra.steps) && extra.steps.length > 0 ? extra.steps : fallbackSteps,
        sendingWindow: extra.sendingWindow,
        minDelaySec: extra.minDelaySec,
        maxDelaySec: extra.maxDelaySec,
        sentCount: Number(row[7]) || 0,
        repliedCount: Number(row[8]) || 0,
        createdAt: String(row[9] || new Date().toISOString()),
      };
    });

  const accounts: SenderAccount[] = senderValues
    .slice(1)
    .filter((row) => row[1] && String(row[1]).includes('@'))
    .map((row, idx) => ({
      id: String(row[0] || `acc_sheet_${Date.now()}_${idx}`),
      email: String(row[1] || '').trim().toLowerCase(),
      displayName: String(row[2] || row[1] || ''),
      provider: (row[3] as SenderAccount['provider']) || 'gmail_oauth',
      dailyLimit: Number(row[4]) || 50,
      batchCap: Number(row[5]) || 20,
      health: (row[6] as SenderAccount['health']) || 'needs_reauth',
      sentToday: 0,
      batchSentCount: 0,
      warmupStage: 'Day 1-7 (Ramp)',
      warmupScore: 78,
    }));

  const groupedMetaRows: Record<string, Array<{ key: string; chunk: string }>> = {};
  for (const row of metaValues.slice(1)) {
    const type = String(row[0] || '').trim().toLowerCase();
    const key = String(row[1] || '0').trim();
    const chunk = String(row[2] || '');
    if (!type || !chunk) continue;
    if (!groupedMetaRows[type]) groupedMetaRows[type] = [];
    groupedMetaRows[type].push({ key, chunk });
  }

  function deserializeChunks<T>(type: string): T | undefined {
    const list = groupedMetaRows[type];
    if (!list || list.length === 0) return undefined;
    list.sort((a, b) => a.key.localeCompare(b.key));
    const combined = list.map((item) => item.chunk).join('');
    try {
      return JSON.parse(combined) as T;
    } catch {
      return undefined;
    }
  }

  const settings = deserializeChunks<RotationSettings>('settings');
  const segments = deserializeChunks<LeadSegment[]>('segments');
  const dncList = deserializeChunks<DncEntry[]>('dnc');
  const inboxThreads = deserializeChunks<InboxThread[]>('inbox_threads');
  const sentMessages = deserializeChunks<SentEmailRecord[]>('sent_messages');
  const queueJobs = deserializeChunks<QueueJob[]>('queue_jobs');
  const chatSessions = deserializeChunks<AiChatSession[]>('chat_sessions');
  const chatMessages = deserializeChunks<AiChatMessage[]>('chat_messages');
  const activeChatSessionId = deserializeChunks<string | null>('active_chat_session_id');
  const aiMemories = deserializeChunks<AiMemoryItem[]>('ai_memories');
  const warmupLogs = deserializeChunks<WarmupLogRecord[]>('warmup_logs');
  const activityFeed = deserializeChunks<ActivityEvent[]>('activity_feed');
  const awayAutoReplies = deserializeChunks<AwayAutoReplyItem[]>('away_auto_replies');
  const domainReports = deserializeChunks<Record<string, DomainDeliverabilityReport>>('domain_reports');
  const onboarding = deserializeChunks<WorkspaceOnboardingState>('onboarding');

  return {
    spreadsheetId,
    spreadsheetUrl,
    state: {
      contacts,
      campaigns,
      accounts,
      ...(settings ? { settings } : {}),
      ...(segments ? { segments } : {}),
      ...(dncList ? { dncList } : {}),
      ...(Array.isArray(inboxThreads) ? { inboxThreads } : {}),
      ...(Array.isArray(sentMessages) ? { sentMessages } : {}),
      ...(Array.isArray(queueJobs) ? { queueJobs } : {}),
      ...(Array.isArray(chatSessions) ? { chatSessions } : {}),
      ...(Array.isArray(chatMessages) ? { chatMessages } : {}),
      ...(activeChatSessionId !== undefined ? { activeChatSessionId } : {}),
      ...(Array.isArray(aiMemories) ? { aiMemories } : {}),
      ...(Array.isArray(warmupLogs) ? { warmupLogs } : {}),
      ...(Array.isArray(activityFeed) ? { activityFeed } : {}),
      ...(Array.isArray(awayAutoReplies) ? { awayAutoReplies } : {}),
      ...(domainReports ? { domainReports } : {}),
      ...(onboarding ? { onboarding } : {}),
    },
    restoredCounts: {
      contacts: contacts.length,
      campaigns: campaigns.length,
      accounts: accounts.length,
      dnc: dncList?.length ?? 0,
    },
  };
}

