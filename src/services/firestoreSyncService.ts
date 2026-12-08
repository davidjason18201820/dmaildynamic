import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  WriteBatch,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { auth, db } from '../firebase';
import {
  AiChatSession,
  AiMemoryItem,
  Campaign,
  Contact,
  DncEntry,
  InboxThread,
  LeadSegment,
  RotationSettings,
  SenderAccount,
  SentEmailRecord,
  WorkspaceStateData,
} from '../types/outreach';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val : val == null ? fallback : String(val);
  return s.length <= maxLen ? s : s.slice(0, maxLen);
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function sanitizeFirestoreId(raw: string, prefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleaned.length >= 1 && cleaned.length <= 120) {
    return cleaned;
  }
  if (cleaned.length > 120) {
    return `${cleaned.slice(0, 100)}_${fnv1aHash(raw)}`;
  }
  return `${prefix}_${fnv1aHash(raw || String(Date.now()))}`;
}

function dncDocId(email: string): string {
  const lower = email.trim().toLowerCase();
  const slug = lower.replace(/[^a-z0-9]/g, '_').slice(0, 72);
  return sanitizeFirestoreId(`dnc_${slug}_${fnv1aHash(lower)}`, 'dnc');
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Timestamp)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

// Per-workspace caches so incremental saves only write changed documents
// and updates preserve immutable createdAt Timestamps required by firestore.rules.
const createdAtCache = new Map<string, Timestamp>();
const docHashCache = new Map<string, Map<string, string>>();
const collectionIdsCache = new Map<string, Map<string, Set<string>>>();

function getDocHashMap(workspaceId: string): Map<string, string> {
  let map = docHashCache.get(workspaceId);
  if (!map) {
    map = new Map();
    docHashCache.set(workspaceId, map);
  }
  return map;
}

function getCollectionIdSet(workspaceId: string, colName: string): Set<string> {
  let wsMap = collectionIdsCache.get(workspaceId);
  if (!wsMap) {
    wsMap = new Map();
    collectionIdsCache.set(workspaceId, wsMap);
  }
  let set = wsMap.get(colName);
  if (!set) {
    set = new Set();
    wsMap.set(colName, set);
  }
  return set;
}

export function resetFirestoreSyncCaches(): void {
  createdAtCache.clear();
  docHashCache.clear();
  collectionIdsCache.clear();
}

export function getDeterministicFirebaseWorkspaceId(uid: string): string {
  return sanitizeFirestoreId(`ws_${uid}`, 'ws');
}

export async function ensureFirestoreWorkspaceBootstrap(
  fbUser: User,
  workspaceId: string,
  workspaceName: string,
): Promise<string> {
  const uid = sanitizeFirestoreId(fbUser.uid, 'usr');
  const wsId = sanitizeFirestoreId(workspaceId || getDeterministicFirebaseWorkspaceId(uid), 'ws');
  const displayName = clampStr(
    fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
    120,
    'User',
  );
  const email = clampStr((fbUser.email || '').trim().toLowerCase(), 254, 'user@example.com');
  const safeWsName = clampStr(workspaceName || `${displayName.split(' ')[0] || 'My'}'s Workspace`, 120, 'Workspace');

  const userRef = doc(db, 'users', uid);
  const userPrivRef = doc(db, 'users', uid, 'private', 'profile');
  const wsRef = doc(db, 'workspaces', wsId);
  const memberRef = doc(db, 'workspaces', wsId, 'members', uid);
  const wsRefIndex = doc(db, 'users', uid, 'workspaceRefs', wsId);

  try {
    const [userSnap, privSnap, wsSnap, memberSnap, refSnap] = await Promise.all([
      getDoc(userRef),
      getDoc(userPrivRef),
      getDoc(wsRef),
      getDoc(memberRef),
      getDoc(wsRefIndex),
    ]);

    const batch = writeBatch(db);
    let ops = 0;

    if (!userSnap.exists()) {
      batch.set(userRef, {
        uid,
        displayName,
        activeWorkspaceId: wsId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      ops++;
    } else {
      const data = userSnap.data();
      if (data.activeWorkspaceId !== wsId || data.displayName !== displayName) {
        batch.update(userRef, {
          displayName,
          activeWorkspaceId: wsId,
          updatedAt: serverTimestamp(),
        });
        ops++;
      }
    }

    if (!privSnap.exists()) {
      batch.set(userPrivRef, {
        uid,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      ops++;
    } else if (privSnap.data().email !== email) {
      batch.update(userPrivRef, {
        email,
        updatedAt: serverTimestamp(),
      });
      ops++;
    }

    if (!wsSnap.exists() && !memberSnap.exists()) {
      batch.set(wsRef, {
        id: wsId,
        name: safeWsName,
        ownerId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(memberRef, {
        uid,
        email,
        displayName,
        role: 'owner',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      ops += 2;
    }

    if (!refSnap.exists() && (memberSnap.exists() || !wsSnap.exists())) {
      batch.set(wsRefIndex, {
        workspaceId: wsId,
        workspaceName: safeWsName,
        role: (memberSnap.exists() ? memberSnap.data().role : 'owner') as 'owner' | 'admin' | 'member',
        addedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      ops++;
    }

    if (ops > 0) {
      await batch.commit();
    }
    return wsId;
  } catch (err) {
    // Non-fatal fallback: report cleanly without breaking offline/non-Firebase workflows
    console.warn('Firestore bootstrap warning:', err instanceof Error ? err.message : err);
    return wsId;
  }
}

export async function findFirestoreWorkspaceIdForUser(fbUser: User): Promise<string> {
  const uid = sanitizeFirestoreId(fbUser.uid, 'usr');
  const defaultWsId = getDeterministicFirebaseWorkspaceId(uid);
  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists()) {
      const activeId = userSnap.data()?.activeWorkspaceId;
      if (typeof activeId === 'string' && activeId.trim()) {
        return sanitizeFirestoreId(activeId, 'ws');
      }
    }
    const refsSnap = await getDocs(query(collection(db, 'users', uid, 'workspaceRefs'), limit(10)));
    if (!refsSnap.empty) {
      return refsSnap.docs[0].id;
    }
  } catch (err) {
    console.warn('Firestore workspace lookup warning:', err instanceof Error ? err.message : err);
  }
  return defaultWsId;
}

export async function loadWorkspaceFromFirestore(
  fbUser: User,
  workspaceId: string,
  defaultSettings: RotationSettings,
): Promise<Partial<WorkspaceStateData> | null> {
  const wsId = sanitizeFirestoreId(workspaceId || getDeterministicFirebaseWorkspaceId(fbUser.uid), 'ws');
  try {
    const memberSnap = await getDoc(doc(db, 'workspaces', wsId, 'members', sanitizeFirestoreId(fbUser.uid, 'usr')));
    if (!memberSnap.exists()) {
      return null;
    }

    const [
      configSnap,
      accountsSnap,
      contactsSnap,
      segmentsSnap,
      campaignsSnap,
      threadsSnap,
      dncSnap,
      chatsSnap,
      memoriesSnap,
      sentLogsSnap,
    ] = await Promise.all([
      getDoc(doc(db, 'workspaces', wsId, 'config', 'default')),
      getDocs(query(collection(db, 'workspaces', wsId, 'accounts'), limit(100))),
      getDocs(query(collection(db, 'workspaces', wsId, 'contacts'), limit(1500))),
      getDocs(query(collection(db, 'workspaces', wsId, 'segments'), limit(200))),
      getDocs(query(collection(db, 'workspaces', wsId, 'campaigns'), limit(200))),
      getDocs(query(collection(db, 'workspaces', wsId, 'threads'), limit(300))),
      getDocs(query(collection(db, 'workspaces', wsId, 'dnc'), limit(500))),
      getDocs(query(collection(db, 'workspaces', wsId, 'chats'), limit(40))),
      getDocs(query(collection(db, 'workspaces', wsId, 'memories'), limit(200))),
      getDocs(query(collection(db, 'workspaces', wsId, 'sentLogs'), limit(1000))),
    ]);

    const hashMap = getDocHashMap(wsId);
    const cacheDocMeta = (col: string, id: string, data: Record<string, unknown>, payloadForHash: unknown) => {
      const path = `workspaces/${wsId}/${col}/${id}`;
      if (data.createdAt instanceof Timestamp) {
        createdAtCache.set(path, data.createdAt);
      }
      hashMap.set(path, JSON.stringify(payloadForHash));
      getCollectionIdSet(wsId, col).add(id);
    };

    let settings: RotationSettings = defaultSettings;
    let activeChatSessionId: string | null = null;
    if (configSnap.exists()) {
      const c = configSnap.data();
      if (c.createdAt instanceof Timestamp) {
        createdAtCache.set(`workspaces/${wsId}/config/default`, c.createdAt);
      }
      activeChatSessionId = typeof c.activeChatSessionId === 'string' && c.activeChatSessionId ? c.activeChatSessionId : null;
      settings = {
        globalDailyCap: Number(c.globalDailyCap) || defaultSettings.globalDailyCap,
        globalBatchCap: Number(c.globalBatchCap) || defaultSettings.globalBatchCap,
        minDelaySec: Number(c.minDelaySec) || defaultSettings.minDelaySec,
        maxDelaySec: Number(c.maxDelaySec) || defaultSettings.maxDelaySec,
        soundAlertsEnabled: typeof c.soundAlertsEnabled === 'boolean' ? c.soundAlertsEnabled : defaultSettings.soundAlertsEnabled,
        autoHaltOnOptOut: typeof c.autoHaltOnOptOut === 'boolean' ? c.autoHaltOnOptOut : defaultSettings.autoHaltOnOptOut,
        aiRouting: {
          ...defaultSettings.aiRouting,
          providerOrder: Array.isArray(c.providerOrder) ? c.providerOrder : defaultSettings.aiRouting.providerOrder,
          openRouterAutoSwitch: typeof c.openRouterAutoSwitch === 'boolean' ? c.openRouterAutoSwitch : defaultSettings.aiRouting.openRouterAutoSwitch,
          openRouterModels: Array.isArray(c.openRouterModels) ? c.openRouterModels : defaultSettings.aiRouting.openRouterModels,
          opencodeModel: typeof c.opencodeModel === 'string' ? c.opencodeModel : defaultSettings.aiRouting.opencodeModel,
          ollamaBaseUrl: typeof c.ollamaBaseUrl === 'string' ? c.ollamaBaseUrl : defaultSettings.aiRouting.ollamaBaseUrl,
          ollamaModel: typeof c.ollamaModel === 'string' ? c.ollamaModel : defaultSettings.aiRouting.ollamaModel,
        },
        notifications: {
          notifyOnNewReply: typeof c.notifyOnNewReply === 'boolean' ? c.notifyOnNewReply : true,
          notifyOnHotBuyerOnly: typeof c.notifyOnHotBuyerOnly === 'boolean' ? c.notifyOnHotBuyerOnly : false,
          notifyOnCampaignComplete: typeof c.notifyOnCampaignComplete === 'boolean' ? c.notifyOnCampaignComplete : true,
          browserPushEnabled: typeof c.browserPushEnabled === 'boolean' ? c.browserPushEnabled : false,
          soundOnCampaignComplete: typeof c.soundOnCampaignComplete === 'boolean' ? c.soundOnCampaignComplete : true,
        },
        autoCloser: {
          enabled: typeof c.autoCloserEnabled === 'boolean' ? c.autoCloserEnabled : true,
          mode: c.autoCloserMode === 'auto_send_hot_buyers' ? 'auto_send_hot_buyers' : 'draft_only',
          bookingUrl: typeof c.bookingUrl === 'string' ? c.bookingUrl : '',
          minConfidence: Number(c.minConfidence) || 85,
          defaultClosingTechnique: typeof c.defaultClosingTechnique === 'string' ? c.defaultClosingTechnique : 'Assumptive Two-Slot',
          autoFollowUpQuietDays: Number(c.autoFollowUpQuietDays) || 4,
        },
        deliverability: {
          includeUnsubscribeLink: typeof c.includeUnsubscribeLink === 'boolean' ? c.includeUnsubscribeLink : true,
          unsubscribeLabel: typeof c.unsubscribeLabel === 'string' ? c.unsubscribeLabel : "Reply stop anytime if you'd rather not hear from me.",
          autoWarmupEnabled: typeof c.autoWarmupEnabled === 'boolean' ? c.autoWarmupEnabled : false,
          warmupDailyTargetPerAccount: Number(c.warmupDailyTargetPerAccount) || 10,
        },
        rotationRules: {
          bouncesPerHourLimit: Number(c.bouncesPerHourLimit) || 3,
          rotationStrategy: c.rotationStrategy === 'lowest_daily_usage' ? 'lowest_daily_usage' : 'round_robin_health',
          bypassHealthCheck: Boolean(c.bypassHealthCheck),
        },
      };
    }

    const accounts: SenderAccount[] = accountsSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('accounts', d.id, r, {
        email: r.email,
        displayName: r.displayName,
        provider: r.provider,
        health: r.health,
        dailyLimit: r.dailyLimit,
        batchCap: r.batchCap,
        sentToday: r.sentToday,
        batchSentCount: r.batchSentCount,
        warmupEnabled: r.warmupEnabled,
      });
      return {
        id: d.id,
        email: String(r.email || ''),
        displayName: String(r.displayName || ''),
        provider: r.provider || 'gmail_oauth',
        ...(r.smtpHost ? { smtpHost: String(r.smtpHost) } : {}),
        ...(r.smtpPort ? { smtpPort: Number(r.smtpPort) } : {}),
        ...(r.imapHost ? { imapHost: String(r.imapHost) } : {}),
        ...(r.imapPort ? { imapPort: Number(r.imapPort) } : {}),
        health: r.health || 'healthy',
        dailyLimit: Number(r.dailyLimit ?? 50),
        batchCap: Number(r.batchCap ?? 20),
        sentToday: Number(r.sentToday ?? 0),
        batchSentCount: Number(r.batchSentCount ?? 0),
        warmupStage: r.warmupStage || 'Day 1-7 (Ramp)',
        warmupScore: Number(r.warmupScore ?? 78),
        warmupEnabled: Boolean(r.warmupEnabled),
        warmupDailyTarget: Number(r.warmupDailyTarget ?? 10),
        warmupSentToday: Number(r.warmupSentToday ?? 0),
      };
    });

    const contacts: Contact[] = contactsSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('contacts', d.id, r, r.email);
      return {
        id: d.id,
        email: String(r.email || ''),
        first_name: String(r.first_name || ''),
        last_name: String(r.last_name || ''),
        role: String(r.role || ''),
        company: String(r.company || ''),
        website: String(r.website || ''),
        custom_1: String(r.custom_1 || ''),
        why_fit: String(r.why_fit || ''),
        offer: String(r.offer || ''),
        offerSubject: String(r.offerSubject || ''),
        ...(r.segment ? { segment: String(r.segment) } : {}),
        tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
        lead_source: String(r.lead_source || ''),
        industry: String(r.industry || ''),
        location: String(r.location || ''),
        enriched_data: {},
        validationStatus: (r.validationStatus || 'unverified') as Contact['validationStatus'],
        validationReason: String(r.validationReason || ''),
        status: (r.status || 'active') as Contact['status'],
        ...(r.lastThreadId ? { lastThreadId: String(r.lastThreadId) } : {}),
        ...(r.lastMessageId ? { lastMessageId: String(r.lastMessageId) } : {}),
        ...(r.lastContactedAt ? { lastContactedAt: String(r.lastContactedAt) } : {}),
        createdAt: String(r.createdAtIso || new Date().toISOString()),
      };
    });

    const segments: LeadSegment[] = segmentsSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('segments', d.id, r, r.name);
      return {
        id: d.id,
        name: String(r.name || ''),
        ...(r.description ? { description: String(r.description) } : {}),
        filters: {
          ...(r.filterStatus ? { status: String(r.filterStatus) } : {}),
          ...(r.filterValidationStatus ? { validationStatus: String(r.filterValidationStatus) } : {}),
          ...(r.filterIndustry ? { industry: String(r.filterIndustry) } : {}),
          ...(r.filterLocation ? { location: String(r.filterLocation) } : {}),
          ...(r.filterLeadSource ? { leadSource: String(r.filterLeadSource) } : {}),
          ...(r.filterTag ? { tag: String(r.filterTag) } : {}),
          ...(r.filterSearch ? { search: String(r.filterSearch) } : {}),
        },
        createdAt: String(r.createdAtIso || new Date().toISOString()),
      };
    });

    const campaigns: Campaign[] = campaignsSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('campaigns', d.id, r, { name: r.name, status: r.status, sentCount: r.sentCount });
      return {
        id: d.id,
        name: String(r.name || ''),
        status: r.status || 'draft',
        ...(r.scheduledStartAt ? { scheduledStartAt: String(r.scheduledStartAt) } : {}),
        ...(r.segmentName ? { segmentName: String(r.segmentName) } : {}),
        senderAccountIds: Array.isArray(r.senderAccountIds) ? r.senderAccountIds.map(String) : [],
        contactIds: Array.isArray(r.contactIds) ? r.contactIds.map(String) : [],
        useAiVariation: typeof r.useAiVariation === 'boolean' ? r.useAiVariation : true,
        steps: Array.isArray(r.steps) ? r.steps : [],
        sentCount: Number(r.sentCount ?? 0),
        repliedCount: Number(r.repliedCount ?? 0),
        createdAt: String(r.createdAtIso || new Date().toISOString()),
      };
    });

    const inboxThreads: InboxThread[] = threadsSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('threads', d.id, r, { category: r.category, unread: r.unread, repliedBack: r.repliedBack });
      return {
        id: d.id,
        ...(r.gmailMessageId ? { gmailMessageId: String(r.gmailMessageId) } : {}),
        ...(r.gmailThreadId ? { gmailThreadId: String(r.gmailThreadId) } : {}),
        ...(r.inReplyToHeader ? { inReplyToHeader: String(r.inReplyToHeader) } : {}),
        contactId: String(r.contactId || ''),
        contactName: String(r.contactName || ''),
        contactEmail: String(r.contactEmail || ''),
        company: String(r.company || ''),
        senderAccountId: String(r.senderAccountId || ''),
        senderAccountEmail: String(r.senderAccountEmail || ''),
        ...(r.campaignId ? { campaignId: String(r.campaignId) } : {}),
        ...(r.campaignName ? { campaignName: String(r.campaignName) } : {}),
        subject: String(r.subject || ''),
        originalSentBody: String(r.originalSentBody || ''),
        replyBody: String(r.replyBody || ''),
        receivedAt: String(r.receivedAtIso || new Date().toISOString()),
        unread: Boolean(r.unread),
        category: (r.category || 'Question') as InboxThread['category'],
        confidence: Number(r.confidence ?? 80),
        classificationReason: String(r.classificationReason || ''),
        suggestedReply: String(r.suggestedReply || ''),
        repliedBack: Boolean(r.repliedBack),
        ...(r.repliedBackAtIso ? { repliedBackAt: String(r.repliedBackAtIso) } : {}),
        ...(r.repliedBackBody ? { repliedBackBody: String(r.repliedBackBody) } : {}),
        won: Boolean(r.won),
        ...(r.wonAtIso ? { wonAt: String(r.wonAtIso) } : {}),
        ...(r.snoozedUntilIso ? { snoozedUntil: String(r.snoozedUntilIso) } : {}),
      };
    });

    const dncList: DncEntry[] = dncSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('dnc', d.id, r, r.email);
      return {
        email: String(r.email || ''),
        reason: String(r.reason || ''),
        source: (r.source || 'manual') as DncEntry['source'],
        addedAt: String(r.addedAtIso || new Date().toISOString()),
      };
    });

    const chatSessions: AiChatSession[] = chatsSnap.docs
      .map((d) => {
        const r = d.data();
        cacheDocMeta('chats', d.id, r, { title: r.title, updatedAtIso: r.updatedAtIso });
        return {
          id: d.id,
          title: String(r.title || 'New chat'),
          messages: Array.isArray(r.messages) ? r.messages : [],
          createdAt: String(r.createdAtIso || new Date().toISOString()),
          updatedAt: String(r.updatedAtIso || new Date().toISOString()),
        };
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    const aiMemories: AiMemoryItem[] = memoriesSnap.docs.map((d) => {
      const r = d.data();
      cacheDocMeta('memories', d.id, r, { fact: r.fact, pinned: r.pinned });
      return {
        id: d.id,
        category: (r.category || 'learned_fact') as AiMemoryItem['category'],
        fact: String(r.fact || ''),
        source: (r.source || 'chat') as AiMemoryItem['source'],
        pinned: Boolean(r.pinned),
        createdAt: String(r.createdAtIso || new Date().toISOString()),
        updatedAt: String(r.updatedAtIso || new Date().toISOString()),
      };
    });

    const sentMessages: SentEmailRecord[] = sentLogsSnap.docs
      .map((d) => {
        const r = d.data();
        cacheDocMeta('sentLogs', d.id, r, r.sentAtIso);
        return {
          id: d.id,
          ...(r.gmailMessageId ? { gmailMessageId: String(r.gmailMessageId) } : {}),
          ...(r.gmailThreadId ? { gmailThreadId: String(r.gmailThreadId) } : {}),
          toName: String(r.toName || ''),
          toEmail: String(r.toEmail || ''),
          company: String(r.company || ''),
          senderAccountId: String(r.senderAccountId || ''),
          senderAccountEmail: String(r.senderAccountEmail || ''),
          ...(r.campaignId ? { campaignId: String(r.campaignId) } : {}),
          ...(r.campaignName ? { campaignName: String(r.campaignName) } : {}),
          subject: String(r.subject || ''),
          body: String(r.body || ''),
          sentAt: String(r.sentAtIso || new Date().toISOString()),
          source: (r.source || 'direct') as SentEmailRecord['source'],
        };
      })
      .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));

    const activeChat =
      chatSessions.find((c) => c.id === activeChatSessionId) || chatSessions[0];

    const loaded: Partial<WorkspaceStateData> = {
      accounts,
      contacts,
      segments,
      campaigns,
      inboxThreads,
      sentMessages,
      dncList,
      chatSessions,
      activeChatSessionId: activeChat?.id ?? activeChatSessionId,
      chatMessages: activeChat?.messages ?? [],
      aiMemories,
      ...(configSnap.exists() ? { settings } : {}),
    };

    const hasAnything =
      accounts.length > 0 ||
      contacts.length > 0 ||
      segments.length > 0 ||
      campaigns.length > 0 ||
      inboxThreads.length > 0 ||
      sentMessages.length > 0 ||
      dncList.length > 0 ||
      aiMemories.length > 0 ||
      chatSessions.some((c) => c.messages.length > 0);

    return hasAnything || configSnap.exists() ? loaded : null;
  } catch (err) {
    console.warn('Firestore load warning:', err instanceof Error ? err.message : err);
    return null;
  }
}

interface PendingOp {
  type: 'set' | 'delete';
  path: string;
  ref: ReturnType<typeof doc>;
  payload?: Record<string, unknown>;
}

async function commitBatchedOps(ops: PendingOp[]): Promise<void> {
  if (ops.length === 0) return;
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const slice = ops.slice(i, i + CHUNK_SIZE);
    const batch: WriteBatch = writeBatch(db);
    for (const op of slice) {
      if (op.type === 'delete') {
        batch.delete(op.ref);
      } else if (op.payload) {
        batch.set(op.ref, op.payload);
      }
    }
    await batch.commit();
  }
}

export async function syncWorkspaceToFirestore(
  fbUser: User,
  workspaceId: string,
  workspaceName: string,
  state: WorkspaceStateData,
): Promise<void> {
  if (!fbUser?.uid || !workspaceId) return;
  const uid = sanitizeFirestoreId(fbUser.uid, 'usr');
  const wsId = await ensureFirestoreWorkspaceBootstrap(fbUser, workspaceId, workspaceName);
  const hashMap = getDocHashMap(wsId);
  const ops: PendingOp[] = [];

  const queueDocSet = (col: string, rawId: string, fieldsWithoutTimestamps: Record<string, unknown>) => {
    const id = col === 'config' ? 'default' : sanitizeFirestoreId(rawId, col.slice(0, 3));
    const path = `workspaces/${wsId}/${col}/${id}`;
    const cleaned = stripUndefinedDeep(fieldsWithoutTimestamps);
    const serialized = JSON.stringify(cleaned);
    if (hashMap.get(path) === serialized) {
      return;
    }
    const existingCreatedAt = createdAtCache.get(path);
    const payload = existingCreatedAt
      ? { ...cleaned, createdAt: existingCreatedAt, updatedAt: serverTimestamp() }
      : { ...cleaned, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    ops.push({
      type: 'set',
      path,
      ref: doc(db, 'workspaces', wsId, col, id),
      payload,
    });
    // Record local optimistic hash & synthetic Timestamp sentinel so immediate edits reuse it cleanly
    hashMap.set(path, serialized);
  };

  // Ensure createdAtCache is populated for docs not yet loaded from Firestore
  // by skipping only if we know all current doc IDs. For safety on brand new docs, set createdAtCache
  // to Timestamp.now() ONLY if we know server won't reject create vs update:
  // Actually firestore.rules requires `incoming().createdAt == request.time` on CREATE and
  // `incoming().createdAt == existing().createdAt` on UPDATE!
  // Using `serverTimestamp()` works on CREATE, and using the fetched `Timestamp` works on UPDATE.
  // If a doc is synced a second time after creation in the same session, we fetch missing createdAt once if needed.

  // 1. Config
  const s = state.settings;
  const configPayload = {
    workspaceId: wsId,
    updatedByUid: uid,
    activeChatSessionId: clampStr(state.activeChatSessionId || '', 128),
    globalDailyCap: clampInt(s.globalDailyCap, 1, 100000, 600),
    globalBatchCap: clampInt(s.globalBatchCap, 1, 5000, 50),
    minDelaySec: clampInt(s.minDelaySec, 1, 3600, 30),
    maxDelaySec: clampInt(Math.max(s.minDelaySec || 30, s.maxDelaySec || 120), 1, 7200, 120),
    soundAlertsEnabled: Boolean(s.soundAlertsEnabled ?? true),
    autoHaltOnOptOut: Boolean(s.autoHaltOnOptOut ?? true),
    includeUnsubscribeLink: Boolean(s.deliverability?.includeUnsubscribeLink ?? true),
    unsubscribeLabel: clampStr(s.deliverability?.unsubscribeLabel ?? '', 200),
    autoWarmupEnabled: Boolean(s.deliverability?.autoWarmupEnabled ?? false),
    warmupDailyTargetPerAccount: clampInt(s.deliverability?.warmupDailyTargetPerAccount, 0, 200, 10),
    autoCloserEnabled: Boolean(s.autoCloser?.enabled ?? true),
    autoCloserMode: (s.autoCloser?.mode === 'auto_send_hot_buyers' ? 'auto_send_hot_buyers' : 'draft_only') as 'draft_only' | 'auto_send_hot_buyers',
    bookingUrl: clampStr(s.autoCloser?.bookingUrl ?? '', 500),
    minConfidence: clampInt(s.autoCloser?.minConfidence, 1, 100, 85),
    defaultClosingTechnique: clampStr(s.autoCloser?.defaultClosingTechnique ?? 'Assumptive Two-Slot', 120),
    autoFollowUpQuietDays: clampInt(s.autoCloser?.autoFollowUpQuietDays, 1, 60, 4),
    bouncesPerHourLimit: clampInt(s.rotationRules?.bouncesPerHourLimit, 1, 500, 3),
    rotationStrategy: (s.rotationRules?.rotationStrategy === 'lowest_daily_usage' ? 'lowest_daily_usage' : 'round_robin_health') as 'round_robin_health' | 'lowest_daily_usage',
    bypassHealthCheck: Boolean(s.rotationRules?.bypassHealthCheck ?? false),
    notifyOnNewReply: Boolean(s.notifications?.notifyOnNewReply ?? true),
    notifyOnHotBuyerOnly: Boolean(s.notifications?.notifyOnHotBuyerOnly ?? false),
    notifyOnCampaignComplete: Boolean(s.notifications?.notifyOnCampaignComplete ?? true),
    browserPushEnabled: Boolean(s.notifications?.browserPushEnabled ?? false),
    soundOnCampaignComplete: Boolean(s.notifications?.soundOnCampaignComplete ?? true),
    providerOrder: (Array.isArray(s.aiRouting?.providerOrder) ? s.aiRouting.providerOrder : ['gemini', 'groq', 'opencode', 'ollama', 'openrouter']).map(String).slice(0, 10),
    openRouterAutoSwitch: Boolean(s.aiRouting?.openRouterAutoSwitch ?? true),
    openRouterModels: (Array.isArray(s.aiRouting?.openRouterModels) ? s.aiRouting.openRouterModels : []).map(String).slice(0, 50),
    opencodeModel: clampStr(s.aiRouting?.opencodeModel ?? '', 160),
    ollamaBaseUrl: clampStr(s.aiRouting?.ollamaBaseUrl ?? '', 300),
    ollamaModel: clampStr(s.aiRouting?.ollamaModel ?? '', 160),
  };
  queueDocSet('config', 'default', configPayload);

  // 2. Accounts (non-secret metadata only — zero passwords/tokens)
  const syncCollection = <T>(
    col: string,
    items: T[],
    getId: (item: T) => string,
    toFields: (item: T, safeId: string) => Record<string, unknown>,
    maxItems = 1500,
    allowDelete = true,
  ) => {
    const activeIds = new Set<string>();
    for (const item of items.slice(0, maxItems)) {
      const safeId = sanitizeFirestoreId(getId(item), col.slice(0, 3));
      if (activeIds.has(safeId)) continue;
      activeIds.add(safeId);
      const fields = toFields(item, safeId);
      if (fields) queueDocSet(col, safeId, fields);
    }
    if (allowDelete) {
      const prevSet = getCollectionIdSet(wsId, col);
      for (const oldId of Array.from(prevSet)) {
        if (!activeIds.has(oldId)) {
          const path = `workspaces/${wsId}/${col}/${oldId}`;
          ops.push({
            type: 'delete',
            path,
            ref: doc(db, 'workspaces', wsId, col, oldId),
          });
          hashMap.delete(path);
          createdAtCache.delete(path);
          prevSet.delete(oldId);
        }
      }
      for (const id of activeIds) prevSet.add(id);
    }
  };

  syncCollection(
    'accounts',
    state.accounts || [],
    (a) => a.id,
    (a, id) => {
      const email = clampStr((a.email || '').trim().toLowerCase(), 254);
      if (email.length < 3) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        email,
        displayName: clampStr(a.displayName || email, 160),
        provider: (['gmail_oauth', 'gmail_app_password', 'custom_smtp'].includes(a.provider)
          ? a.provider
          : 'gmail_oauth') as SenderAccount['provider'],
        smtpHost: clampStr(a.smtpHost || '', 200),
        smtpPort: clampInt(a.smtpPort, 0, 65535, 0),
        imapHost: clampStr(a.imapHost || '', 200),
        imapPort: clampInt(a.imapPort, 0, 65535, 0),
        health: (['healthy', 'cooldown', 'rate_limited', 'paused', 'needs_reauth'].includes(a.health)
          ? a.health
          : 'healthy') as SenderAccount['health'],
        dailyLimit: clampInt(a.dailyLimit, 0, 10000, 50),
        batchCap: clampInt(a.batchCap, 0, 5000, 20),
        sentToday: clampInt(a.sentToday, 0, 10000, 0),
        batchSentCount: clampInt(a.batchSentCount, 0, 5000, 0),
        warmupStage: clampStr(a.warmupStage || 'Day 1-7 (Ramp)', 64),
        warmupScore: clampInt(a.warmupScore, 0, 100, 78),
        warmupEnabled: Boolean(a.warmupEnabled ?? true),
        warmupDailyTarget: clampInt(a.warmupDailyTarget, 0, 200, 10),
        warmupSentToday: clampInt(a.warmupSentToday, 0, 500, 0),
      };
    },
    100,
  );

  syncCollection(
    'contacts',
    state.contacts || [],
    (c) => c.id,
    (c, id) => {
      const email = clampStr((c.email || '').trim().toLowerCase(), 254);
      if (email.length < 3) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        email,
        first_name: clampStr(c.first_name || '', 120),
        last_name: clampStr(c.last_name || '', 120),
        role: clampStr(c.role || '', 160),
        company: clampStr(c.company || '', 200),
        website: clampStr(c.website || '', 400),
        custom_1: clampStr(c.custom_1 || '', 2000),
        why_fit: clampStr(c.why_fit || '', 1000),
        offer: clampStr(c.offer || '', 2000),
        offerSubject: clampStr(c.offerSubject || '', 300),
        segment: clampStr(c.segment || '', 160),
        tags: (Array.isArray(c.tags) ? c.tags : []).map((t) => clampStr(t, 60)).filter(Boolean).slice(0, 25),
        lead_source: clampStr(c.lead_source || '', 120),
        industry: clampStr(c.industry || '', 160),
        location: clampStr(c.location || '', 160),
        validationStatus: clampStr(c.validationStatus || 'unverified', 40),
        validationReason: clampStr(c.validationReason || '', 300),
        status: (['active', 'replied', 'bounced', 'unsubscribed', 'dnc', 'won'].includes(c.status)
          ? c.status
          : 'active') as Contact['status'],
        lastThreadId: clampStr(c.lastThreadId || '', 200),
        lastMessageId: clampStr(c.lastMessageId || '', 200),
        lastContactedAt: clampStr(c.lastContactedAt || '', 64),
        createdAtIso: clampStr(c.createdAt || new Date().toISOString(), 64),
      };
    },
    1500,
  );

  syncCollection(
    'segments',
    state.segments || [],
    (seg) => seg.id,
    (seg, id) => {
      const name = clampStr(seg.name || 'Segment', 160);
      if (!name) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        name,
        description: clampStr(seg.description || '', 400),
        filterStatus: clampStr(seg.filters?.status || '', 64),
        filterValidationStatus: clampStr(seg.filters?.validationStatus || '', 64),
        filterIndustry: clampStr(seg.filters?.industry || '', 160),
        filterLocation: clampStr(seg.filters?.location || '', 160),
        filterLeadSource: clampStr(seg.filters?.leadSource || '', 120),
        filterTag: clampStr(seg.filters?.tag || '', 120),
        filterSearch: clampStr(seg.filters?.search || '', 200),
        createdAtIso: clampStr(seg.createdAt || new Date().toISOString(), 64),
      };
    },
    200,
  );

  syncCollection(
    'campaigns',
    state.campaigns || [],
    (cmp) => cmp.id,
    (cmp, id) => {
      const name = clampStr(cmp.name || 'Campaign', 200);
      if (!name) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        name,
        status: (['draft', 'scheduled', 'running', 'paused', 'completed'].includes(cmp.status)
          ? cmp.status
          : 'draft') as Campaign['status'],
        scheduledStartAt: clampStr(cmp.scheduledStartAt || '', 64),
        segmentName: clampStr(cmp.segmentName || '', 160),
        senderAccountIds: (Array.isArray(cmp.senderAccountIds) ? cmp.senderAccountIds : []).map(String).slice(0, 100),
        contactIds: (Array.isArray(cmp.contactIds) ? cmp.contactIds : []).map(String).slice(0, 5000),
        useAiVariation: Boolean(cmp.useAiVariation ?? true),
        steps: (Array.isArray(cmp.steps) ? cmp.steps : []).slice(0, 10),
        sentCount: clampInt(cmp.sentCount, 0, 1000000, 0),
        repliedCount: clampInt(cmp.repliedCount, 0, 1000000, 0),
        createdAtIso: clampStr(cmp.createdAt || new Date().toISOString(), 64),
      };
    },
    200,
  );

  syncCollection(
    'threads',
    state.inboxThreads || [],
    (t) => t.id,
    (t, id) => {
      const contactEmail = clampStr((t.contactEmail || '').trim().toLowerCase(), 254);
      if (contactEmail.length < 3) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        gmailMessageId: clampStr(t.gmailMessageId || '', 250),
        gmailThreadId: clampStr(t.gmailThreadId || '', 250),
        inReplyToHeader: clampStr(t.inReplyToHeader || '', 250),
        contactId: clampStr(t.contactId || '', 160),
        contactName: clampStr(t.contactName || '', 160),
        contactEmail,
        company: clampStr(t.company || '', 200),
        senderAccountId: clampStr(t.senderAccountId || '', 128),
        senderAccountEmail: clampStr(t.senderAccountEmail || '', 254),
        campaignId: clampStr(t.campaignId || '', 128),
        campaignName: clampStr(t.campaignName || '', 200),
        subject: clampStr(t.subject || '', 400),
        originalSentBody: clampStr(t.originalSentBody || '', 20000),
        replyBody: clampStr(t.replyBody || '', 20000),
        receivedAtIso: clampStr(t.receivedAt || new Date().toISOString(), 64),
        unread: Boolean(t.unread),
        category: clampStr(t.category || 'Question', 64),
        confidence: clampInt(t.confidence, 0, 100, 80),
        classificationReason: clampStr(t.classificationReason || '', 500),
        suggestedReply: clampStr(t.suggestedReply || '', 10000),
        repliedBack: Boolean(t.repliedBack),
        repliedBackAtIso: clampStr(t.repliedBackAt || '', 64),
        repliedBackBody: clampStr(t.repliedBackBody || '', 10000),
        won: Boolean(t.won),
        wonAtIso: clampStr(t.wonAt || '', 64),
        snoozedUntilIso: clampStr(t.snoozedUntil || '', 64),
      };
    },
    300,
  );

  syncCollection(
    'dnc',
    state.dncList || [],
    (d) => dncDocId(d.email),
    (d, id) => {
      const email = clampStr((d.email || '').trim().toLowerCase(), 254);
      if (email.length < 3) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        email,
        reason: clampStr(d.reason || '', 300),
        source: (['auto_reply', 'manual', 'bounce', 'unsubscribe_link'].includes(d.source)
          ? d.source
          : 'manual') as DncEntry['source'],
        addedAtIso: clampStr(d.addedAt || new Date().toISOString(), 64),
      };
    },
    500,
  );

  syncCollection(
    'chats',
    state.chatSessions || [],
    (c) => c.id,
    (c, id) => ({
      id,
      workspaceId: wsId,
      title: clampStr(c.title || 'New chat', 120, 'New chat'),
      messages: (Array.isArray(c.messages) ? c.messages : []).slice(-100),
      createdAtIso: clampStr(c.createdAt || new Date().toISOString(), 64),
      updatedAtIso: clampStr(c.updatedAt || new Date().toISOString(), 64),
    }),
    40,
  );

  syncCollection(
    'memories',
    state.aiMemories || [],
    (m) => m.id,
    (m, id) => {
      const fact = clampStr(m.fact || '', 500);
      if (!fact) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        category: (['voice_tone', 'offer_icp', 'company_context', 'user_preference', 'learned_fact', 'rule'].includes(m.category)
          ? m.category
          : 'learned_fact') as AiMemoryItem['category'],
        fact,
        source: (['auto', 'manual', 'chat'].includes(m.source) ? m.source : 'chat') as AiMemoryItem['source'],
        pinned: Boolean(m.pinned),
        createdAtIso: clampStr(m.createdAt || new Date().toISOString(), 64),
        updatedAtIso: clampStr(m.updatedAt || new Date().toISOString(), 64),
      };
    },
    200,
  );

  syncCollection(
    'sentLogs',
    state.sentMessages || [],
    (m) => m.id,
    (m, id) => {
      const toEmail = clampStr((m.toEmail || '').trim().toLowerCase(), 254);
      if (toEmail.length < 3) return null as unknown as Record<string, unknown>;
      return {
        id,
        workspaceId: wsId,
        gmailMessageId: clampStr(m.gmailMessageId || '', 250),
        gmailThreadId: clampStr(m.gmailThreadId || '', 250),
        toName: clampStr(m.toName || '', 160),
        toEmail,
        company: clampStr(m.company || '', 200),
        senderAccountId: clampStr(m.senderAccountId || '', 128),
        senderAccountEmail: clampStr(m.senderAccountEmail || '', 254),
        campaignId: clampStr(m.campaignId || '', 128),
        campaignName: clampStr(m.campaignName || '', 200),
        subject: clampStr(m.subject || '', 400),
        body: clampStr(m.body || '', 20000),
        sentAtIso: clampStr(m.sentAt || new Date().toISOString(), 64),
        source: (['campaign', 'reply', 'direct', 'imap_sent', 'warmup', 'auto_closer', 'quiet_followup'].includes(m.source)
          ? m.source
          : 'direct') as SentEmailRecord['source'],
      };
    },
    500,
    false,
  );

  if (ops.length === 0) return;

  // For any 'set' op that does not yet have a cached createdAt Timestamp, check once via getDoc
  // so existing server docs keep their original createdAt (required by firestore.rules update rules),
  // while newly created docs use serverTimestamp().
  const missingMetaOps = ops.filter((op) => op.type === 'set' && !createdAtCache.has(op.path));
  if (missingMetaOps.length > 0) {
    for (let i = 0; i < missingMetaOps.length; i += 30) {
      const slice = missingMetaOps.slice(i, i + 30);
      await Promise.all(
        slice.map(async (op) => {
          try {
            const snap = await getDoc(op.ref);
            if (snap.exists() && snap.data()?.createdAt instanceof Timestamp) {
              const ts = snap.data()!.createdAt as Timestamp;
              createdAtCache.set(op.path, ts);
              if (op.payload) {
                op.payload.createdAt = ts;
              }
            }
          } catch {
            // ignore read check error; leave serverTimestamp()
          }
        }),
      );
    }
  }

  try {
    await commitBatchedOps(ops);
  } catch (err) {
    console.warn('Firestore sync warning:', err instanceof Error ? err.message : err);
  }
}

export interface FirestoreSealedVaultEnvelope {
  v: number;
  alg: string;
  iv: string;
  tag: string;
  data: string;
}

export async function loadWorkspaceSealedVaultFromFirestore(
  fbUser: User,
  workspaceId: string,
): Promise<FirestoreSealedVaultEnvelope | null> {
  if (!fbUser?.uid || !workspaceId) return null;
  const wsId = sanitizeFirestoreId(workspaceId, 'ws');
  const vaultRef = doc(db, 'workspaces', wsId, 'vault', 'default');
  try {
    const snap = await getDoc(vaultRef);
    if (!snap.exists()) return null;
    const d = snap.data();
    if (d?.createdAt instanceof Timestamp) {
      createdAtCache.set(`workspaces/${wsId}/vault/default`, d.createdAt);
    }
    if (
      d?.v === 1 &&
      d?.alg === 'aes-256-gcm' &&
      typeof d?.iv === 'string' &&
      typeof d?.tag === 'string' &&
      typeof d?.data === 'string' &&
      d.iv &&
      d.tag &&
      d.data
    ) {
      return {
        v: 1,
        alg: 'aes-256-gcm',
        iv: d.iv,
        tag: d.tag,
        data: d.data,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveWorkspaceSealedVaultToFirestore(
  fbUser: User,
  workspaceId: string,
  sealedVault: FirestoreSealedVaultEnvelope,
  accountCount: number,
): Promise<void> {
  if (!fbUser?.uid || !workspaceId || !sealedVault?.data) return;
  const uid = sanitizeFirestoreId(fbUser.uid, 'usr');
  const wsId = sanitizeFirestoreId(workspaceId, 'ws');
  const path = `workspaces/${wsId}/vault/default`;
  const vaultRef = doc(db, 'workspaces', wsId, 'vault', 'default');

  const coreFields = {
    workspaceId: wsId,
    updatedByUid: uid,
    v: 1,
    alg: 'aes-256-gcm',
    iv: clampStr(sealedVault.iv, 128),
    tag: clampStr(sealedVault.tag, 128),
    data: clampStr(sealedVault.data, 200000),
    accountCount: clampInt(accountCount, 0, 100, 1),
  };

  const hashMap = getDocHashMap(wsId);
  const serialized = JSON.stringify(coreFields);
  if (hashMap.get(path) === serialized) {
    return;
  }

  try {
    let existingCreatedAt = createdAtCache.get(path);
    if (!existingCreatedAt) {
      try {
        const snap = await getDoc(vaultRef);
        if (snap.exists() && snap.data()?.createdAt instanceof Timestamp) {
          existingCreatedAt = snap.data()!.createdAt as Timestamp;
          createdAtCache.set(path, existingCreatedAt);
        }
      } catch {
        // ignore read error; may not exist yet
      }
    }

    await setDoc(vaultRef, {
      ...coreFields,
      createdAt: existingCreatedAt ?? serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    hashMap.set(path, serialized);
  } catch (err) {
    console.warn('Firestore sealed vault sync warning:', err instanceof Error ? err.message : err);
  }
}
