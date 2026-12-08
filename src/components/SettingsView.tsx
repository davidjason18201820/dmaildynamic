import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  BookOpen,
  Bot,
  Check,
  Download,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { connectGoogleSheetsAccessToken } from '../firebase';
import { useOutreach } from '../context/OutreachContext';
import { discoverProviderModelsApi, pushCrmWebhookApi } from '../services/aiService';
import {
  getSavedSpreadsheetId,
  restoreWorkspaceFromGoogleSheet,
  syncWorkspaceToGoogleSheet,
} from '../services/googleSheetsService';
import { AiProviderId, PersonalKeyMode } from '../types/outreach';
import { PWAInstallButton } from './PWAControls';

const PROVIDER_LABELS: Record<AiProviderId, { name: string; hint: string; apiKeyUrl: string }> = {
  gemini: {
    name: 'Google Gemini',
    hint: 'Primary reasoning, classification & search grounding',
    apiKeyUrl: 'https://aistudio.google.com/api-keys',
  },
  groq: {
    name: 'Groq',
    hint: 'Fast Llama 3.3 / Qwen with live TPM headers',
    apiKeyUrl: 'https://console.groq.com/keys',
  },
  opencode: {
    name: 'OpenCode',
    hint: 'Coding & structured outreach drafting',
    apiKeyUrl: 'https://opencode.ai/console/account',
  },
  ollama: {
    name: 'Ollama',
    hint: 'Remote/public Ollama cloud or tunnel endpoint',
    apiKeyUrl: 'https://ollama.com/dashboard/setup?use=api',
  },
  openrouter: {
    name: 'OpenRouter',
    hint: 'Free-model discovery & automatic failover',
    apiKeyUrl: 'https://openrouter.ai/workspaces/default/keys',
  },
};

export const SettingsView: React.FC = () => {
  const {
    currentUser,
    workspaces,
    activeWorkspace,
    pendingInvites,
    aiHealth,
    tokenLimits,
    personalKeysStatus,
    salesPlaybook,
    researchingSales,
    settings,
    savePersonalKeys,
    updateSettings,
    researchAndTrainSales,
    toggleSalesTechnique,
    deleteSalesTechnique,
    createWorkspace,
    switchWorkspace,
    inviteTeammate,
    acceptInvite,
    revokeInvite,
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
    restoreWorkspaceBackup,
    removeMember,
    logoutAccount,
    pushToast,
    refreshAiHealth,
    refreshTokenLimits,
  } = useOutreach();

  const [syncingSheet, setSyncingSheet] = useState(false);
  const [restoringSheet, setRestoringSheet] = useState(false);
  const [sheetConfirmAction, setSheetConfirmAction] = useState<'sync' | 'restore' | null>(null);
  const savedSheetId = getSavedSpreadsheetId(currentUser?.email, activeWorkspace?.id);
  const [sheetUrl, setSheetUrl] = useState<string | null>(
    savedSheetId ? `https://docs.google.com/spreadsheets/d/${savedSheetId}/edit` : null,
  );

  useEffect(() => {
    const id = getSavedSpreadsheetId(currentUser?.email, activeWorkspace?.id);
    setSheetUrl(id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : null);
  }, [currentUser?.email, activeWorkspace?.id]);

  const executeSyncToGoogleSheets = async () => {
    setSheetConfirmAction(null);
    setSyncingSheet(true);
    try {
      const accessToken = await connectGoogleSheetsAccessToken();
      const res = await syncWorkspaceToGoogleSheet({
        accessToken,
        userEmail: currentUser?.email || 'user@dmail.local',
        workspaceId: activeWorkspace?.id || 'ws_default',
        workspaceName: activeWorkspace?.name || 'Workspace',
        state: {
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
        },
      });
      setSheetUrl(res.spreadsheetUrl);
      pushToast({
        tone: 'success',
        title: res.updatedExisting ? 'Google Sheet Database Updated' : 'Google Sheet Database Created',
        message: `Synced ${res.syncedRows} records across Contacts, Campaigns, Senders, and Settings.`,
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Google Sheets Sync Failed',
        message: err instanceof Error ? err.message : 'Unable to sync to Google Sheets.',
      });
    } finally {
      setSyncingSheet(false);
    }
  };

  const executeRestoreFromGoogleSheets = async () => {
    setSheetConfirmAction(null);
    setRestoringSheet(true);
    try {
      const accessToken = await connectGoogleSheetsAccessToken();
      const res = await restoreWorkspaceFromGoogleSheet({
        accessToken,
        userEmail: currentUser?.email || 'user@dmail.local',
        workspaceId: activeWorkspace?.id || 'ws_default',
        workspaceName: activeWorkspace?.name || 'Workspace',
      });
      await restoreWorkspaceBackup(res.state);
      setSheetUrl(res.spreadsheetUrl);
      pushToast({
        tone: 'success',
        title: 'Database Restored from Google Sheet',
        message: `Loaded ${res.restoredCounts.contacts} contacts, ${res.restoredCounts.campaigns} campaigns, and ${res.restoredCounts.accounts} senders.`,
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Google Sheets Restore Failed',
        message: err instanceof Error ? err.message : 'Unable to restore from Google Sheets.',
      });
    } finally {
      setRestoringSheet(false);
    }
  };

  // API Keys draft inputs
  const [keyMode, setKeyMode] = useState<PersonalKeyMode>(
    personalKeysStatus?.keyMode ?? 'personal_with_server_fallback',
  );
  const [geminiKey, setGeminiKey] = useState('');
  const [groqKey, setGroqKey] = useState('');
  const [opencodeKey, setOpencodeKey] = useState('');
  const [ollamaKey, setOllamaKey] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState(
    personalKeysStatus?.ollamaBaseUrl || settings.aiRouting.ollamaBaseUrl || '',
  );
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [savingKeys, setSavingKeys] = useState(false);
  const [discoveringModels, setDiscoveringModels] = useState(false);

  // Auto-Closer & Notifications draft state
  const [bookingUrl, setBookingUrl] = useState(settings.autoCloser?.bookingUrl || '');
  const [autoCloseEnabled, setAutoCloseEnabled] = useState(settings.autoCloser?.enabled ?? true);
  const [autoCloseMode, setAutoCloseMode] = useState<'draft_only' | 'auto_send_hot_buyers'>(
    settings.autoCloser?.mode ?? 'draft_only',
  );
  const [minConfidence, setMinConfidence] = useState(settings.autoCloser?.minConfidence ?? 85);
  const [quietDays, setQuietDays] = useState(String(settings.autoCloser?.autoFollowUpQuietDays ?? 4));
  const [closingTech, setClosingTech] = useState(
    settings.autoCloser?.defaultClosingTechnique || 'Assumptive Two-Slot',
  );

  // Sales trainer state
  const [researchTopic, setResearchTopic] = useState('');

  // Sending caps & webhooks/alerts
  const [globalDailyCap, setGlobalDailyCap] = useState(String(settings.globalDailyCap));
  const [includeUnsub, setIncludeUnsub] = useState(settings.deliverability?.includeUnsubscribeLink ?? true);
  const [unsubLabel, setUnsubLabel] = useState(
    settings.deliverability?.unsubscribeLabel || "Reply stop anytime if you'd rather not hear from me.",
  );
  const [phoneNumber, setPhoneNumber] = useState(settings.notifications?.phoneNumber || '');
  const [smsWebhookUrl, setSmsWebhookUrl] = useState(settings.notifications?.smsWebhookUrl || '');
  const [webhookEnabled, setWebhookEnabled] = useState(settings.webhooks?.enabled ?? false);
  const [webhookUrl, setWebhookUrl] = useState(settings.webhooks?.url || '');
  const [testingWebhook, setTestingWebhook] = useState(false);

  // Team workspace forms
  const [newWsName, setNewWsName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const [teamBusy, setTeamBusy] = useState(false);

  useEffect(() => {
    if (personalKeysStatus) {
      setKeyMode(personalKeysStatus.keyMode);
      if (personalKeysStatus.ollamaBaseUrl) setOllamaUrl(personalKeysStatus.ollamaBaseUrl);
    }
  }, [personalKeysStatus]);

  useEffect(() => {
    setBookingUrl(settings.autoCloser?.bookingUrl || '');
    setAutoCloseEnabled(settings.autoCloser?.enabled ?? true);
    setAutoCloseMode(settings.autoCloser?.mode ?? 'draft_only');
    setMinConfidence(settings.autoCloser?.minConfidence ?? 85);
    setQuietDays(String(settings.autoCloser?.autoFollowUpQuietDays ?? 4));
    setClosingTech(settings.autoCloser?.defaultClosingTechnique || 'Assumptive Two-Slot');
    setGlobalDailyCap(String(settings.globalDailyCap));
    setIncludeUnsub(settings.deliverability?.includeUnsubscribeLink ?? true);
    setUnsubLabel(
      settings.deliverability?.unsubscribeLabel || "Reply stop anytime if you'd rather not hear from me.",
    );
    setPhoneNumber(settings.notifications?.phoneNumber || '');
    setSmsWebhookUrl(settings.notifications?.smsWebhookUrl || '');
    setWebhookEnabled(settings.webhooks?.enabled ?? false);
    setWebhookUrl(settings.webhooks?.url || '');
  }, [settings]);

  const moveProvider = (index: number, delta: -1 | 1) => {
    const order = [...settings.aiRouting.providerOrder];
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    updateSettings({ aiRouting: { ...settings.aiRouting, providerOrder: order } });
  };

  const handleSaveKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingKeys(true);
    try {
      await savePersonalKeys({
        keyMode,
        ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
        ...(groqKey.trim() ? { groqApiKey: groqKey.trim() } : {}),
        ...(opencodeKey.trim() ? { opencodeApiKey: opencodeKey.trim() } : {}),
        ...(ollamaKey.trim() ? { ollamaApiKey: ollamaKey.trim() } : {}),
        ollamaBaseUrl: ollamaUrl.trim() || null,
        ...(openrouterKey.trim() ? { openrouterApiKey: openrouterKey.trim() } : {}),
      });
      setGeminiKey('');
      setGroqKey('');
      setOpencodeKey('');
      setOllamaKey('');
      setOpenrouterKey('');
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Unable to save keys',
        message: err instanceof Error ? err.message : 'Vault write failed.',
      });
    } finally {
      setSavingKeys(false);
    }
  };

  const handleClearProviderKey = async (provider: AiProviderId) => {
    const payload: Record<string, null> = {};
    if (provider === 'gemini') payload.geminiApiKey = null;
    if (provider === 'groq') payload.groqApiKey = null;
    if (provider === 'opencode') payload.opencodeApiKey = null;
    if (provider === 'ollama') payload.ollamaApiKey = null;
    if (provider === 'openrouter') payload.openrouterApiKey = null;
    try {
      await savePersonalKeys(payload);
      pushToast({ tone: 'info', title: 'Workspace key removed', message: `Cleared saved ${provider} key.` });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Unable to remove key',
        message: err instanceof Error ? err.message : 'Vault update failed.',
      });
    }
  };

  const handleDiscoverModels = async () => {
    setDiscoveringModels(true);
    try {
      await discoverProviderModelsApi(ollamaUrl.trim() || undefined);
      await refreshAiHealth(true);
      await refreshTokenLimits();
      pushToast({ tone: 'success', title: 'Models refreshed', message: 'Live provider endpoints inspected.' });
    } catch (err: unknown) {
      pushToast({
        tone: 'warning',
        title: 'Discovery warning',
        message: err instanceof Error ? err.message : 'Could not inspect all provider endpoints.',
      });
    } finally {
      setDiscoveringModels(false);
    }
  };

  const handleSaveAutoCloser = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings({
      autoCloser: {
        enabled: autoCloseEnabled,
        mode: autoCloseMode,
        bookingUrl: bookingUrl.trim(),
        minConfidence: Math.min(99, Math.max(50, minConfidence)),
        defaultClosingTechnique: closingTech,
        autoFollowUpQuietDays: Math.max(1, Math.min(30, Number(quietDays) || 4)),
      },
    });
    pushToast({ tone: 'success', title: 'Auto-closer updated', message: 'Server engine rules synchronized.' });
  };

  const handleSaveCapsAndAlerts = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings({
      globalDailyCap: Math.max(10, Number(globalDailyCap) || 600),
      deliverability: {
        autoWarmupEnabled: settings.deliverability?.autoWarmupEnabled ?? false,
        warmupDailyTargetPerAccount: settings.deliverability?.warmupDailyTargetPerAccount ?? 10,
        includeUnsubscribeLink: includeUnsub,
        unsubscribeLabel: unsubLabel.trim() || "Reply stop anytime if you'd rather not hear from me.",
      },
      notifications: {
        notifyOnNewReply: settings.notifications?.notifyOnNewReply ?? true,
        notifyOnHotBuyerOnly: settings.notifications?.notifyOnHotBuyerOnly ?? false,
        notifyOnCampaignComplete: settings.notifications?.notifyOnCampaignComplete ?? true,
        browserPushEnabled: settings.notifications?.browserPushEnabled ?? false,
        soundOnCampaignComplete: settings.notifications?.soundOnCampaignComplete ?? true,
        phoneNumber: phoneNumber.trim() || undefined,
        smsWebhookUrl: smsWebhookUrl.trim() || undefined,
      },
      webhooks: {
        enabled: webhookEnabled,
        url: webhookUrl.trim(),
        pushHotBuyers: settings.webhooks?.pushHotBuyers ?? true,
        pushAllReplies: settings.webhooks?.pushAllReplies ?? false,
      },
    });
    pushToast({ tone: 'success', title: 'Sending & alert rules saved', message: 'Preferences persisted.' });
  };

  const handleEnableBrowserPush = async () => {
    if (typeof Notification === 'undefined') {
      pushToast({ tone: 'warning', title: 'Not supported', message: 'Browser notifications are unavailable here.' });
      return;
    }
    const perm = await Notification.requestPermission();
    updateSettings({
      notifications: {
        ...(settings.notifications ?? {
          notifyOnNewReply: true,
          notifyOnHotBuyerOnly: false,
          notifyOnCampaignComplete: true,
          browserPushEnabled: false,
          soundOnCampaignComplete: true,
        }),
        browserPushEnabled: perm === 'granted',
      },
    });
    pushToast({
      tone: perm === 'granted' ? 'success' : 'warning',
      title: perm === 'granted' ? 'Push alerts enabled' : 'Permission blocked',
      message: perm === 'granted' ? 'Desktop reply alerts active.' : 'Allow notifications in browser settings.',
    });
  };

  const handleTestWebhook = async () => {
    if (!webhookUrl.trim()) return;
    setTestingWebhook(true);
    try {
      const res = await pushCrmWebhookApi({
        url: webhookUrl.trim(),
        event: 'dmail.test',
        payload: { workspace: activeWorkspace?.name, sentAt: new Date().toISOString() },
      });
      pushToast({
        tone: res.ok ? 'success' : 'warning',
        title: `Webhook HTTP ${res.status}`,
        message: res.responseSnippet || (res.ok ? 'Delivered.' : 'Endpoint returned non-2xx.'),
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Webhook test failed',
        message: err instanceof Error ? err.message : 'Unable to reach URL.',
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleTrainSales = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await researchAndTrainSales(researchTopic.trim() || undefined);
      setResearchTopic('');
      pushToast({
        tone: 'success',
        title: 'Sales playbook updated',
        message: `Added ${res.addedCount}, refined ${res.updatedCount} frameworks.`,
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Training failed',
        message: err instanceof Error ? err.message : 'AI provider unavailable.',
      });
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    setTeamBusy(true);
    try {
      await createWorkspace(newWsName.trim());
      setNewWsName('');
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Workspace error',
        message: err instanceof Error ? err.message : 'Could not create workspace.',
      });
    } finally {
      setTeamBusy(false);
    }
  };

  const handleInviteTeammate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setTeamBusy(true);
    try {
      await inviteTeammate(inviteEmail.trim(), inviteRole);
      setInviteEmail('');
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Invite failed',
        message: err instanceof Error ? err.message : 'Unable to invite teammate.',
      });
    } finally {
      setTeamBusy(false);
    }
  };

  return (
    <div className="space-y-6 max-w-[1120px]">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[24px] sm:text-[28px] leading-tight font-semibold tracking-[-0.025em] text-[#e8e9eb] text-balance">
            Workspace settings
          </h1>
          <p className="mt-1 text-[13px] text-[#8a8f98]">
            Configure AI failover keys, autonomous closing rules, sales frameworks, team access, and alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <PWAInstallButton variant="panel" />
          <button
            type="button"
            onClick={() => void logoutAccount()}
            className="h-9 sm:h-8 px-3 rounded-md bg-[#17191d] border border-[#23262b] text-xs font-medium text-[#8a8f98] hover:text-[#e8e9eb] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </div>

      {aiHealth && (!aiHealth.encryptionConfigured || aiHealth.persistentEnvEncryption === false) && (
        <div className="rounded-[10px] bg-[#17191d] border border-[#f2b33d]/40 px-4 py-3 flex items-start gap-3 text-xs">
          <ShieldAlert className="w-4 h-4 text-[#f2b33d] shrink-0 mt-0.5" />
          <div className="space-y-0.5 min-w-0">
            <p className="font-medium text-[#e8e9eb]">Set a permanent encryption key for cloud restarts</p>
            <p className="text-[#8a8f98]">
              Set <span className="mono text-[#e8e9eb]">DMAIL_ENCRYPTION_KEY</span> (32+ chars) in your host Environment Secrets (such as Render) so Gmail OAuth and SMTP sender backups unlock automatically across container wipes and redeploys.
            </p>
          </div>
        </div>
      )}

      {/* 1. AI Providers & Failover Keys */}
      <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden">
        <header className="px-4 sm:px-5 py-3.5 border-b border-[#23262b] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <KeyRound className="w-4 h-4 text-[#c6f432] shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">AI models &amp; failover</h2>
              <p className="text-[11px] text-[#8a8f98]">
                Failover order across Gemini, Groq, OpenCode, Ollama, and OpenRouter. Keys are encrypted per workspace.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleDiscoverModels()}
            disabled={discoveringModels}
            className="h-8 sm:h-7 px-2.5 rounded-md bg-[#17191d] border border-[#23262b] text-[11px] text-[#e8e9eb] hover:border-[#2c2f35] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${discoveringModels ? 'animate-spin' : ''}`} />
            {discoveringModels ? 'Probing endpoints…' : 'Probe live models'}
          </button>
        </header>

        <form onSubmit={(e) => void handleSaveKeys(e)} className="p-4 sm:p-5 space-y-5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-[#8a8f98] mb-1">API key resolution mode</label>
              <select
                value={keyMode}
                onChange={(e) => setKeyMode(e.target.value as PersonalKeyMode)}
                className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
              >
                <option value="personal_with_server_fallback">Workspace keys with server fallback</option>
                <option value="personal_only">Workspace keys only (strict BYOK)</option>
                <option value="server_only">Server environment keys only</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[#8a8f98] mb-1">Primary Gemini model</label>
              <select
                value={settings.aiRouting.geminiModel || 'gemini-4-hydrogen'}
                onChange={(e) => {
                  const nextModel = e.target.value;
                  const currentDepth = settings.aiRouting.geminiThinkingLevel || 'HIGH';
                  updateSettings({
                    aiRouting: {
                      ...settings.aiRouting,
                      geminiModel: nextModel,
                      geminiThinkingLevel:
                        nextModel === 'gemini-3.1-flash-lite' && currentDepth === 'XHIGH'
                          ? 'HIGH'
                          : currentDepth,
                    },
                  });
                }}
                className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono text-[11px]"
              >
                <option value="gemini-4-hydrogen">gemini-4-hydrogen (Recommended · Reasoning)</option>
                <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (Fast &amp; light)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[#8a8f98] mb-1">Agent reasoning depth</label>
              <select
                value={settings.aiRouting.geminiThinkingLevel || 'HIGH'}
                onChange={(e) =>
                  updateSettings({
                    aiRouting: {
                      ...settings.aiRouting,
                      geminiThinkingLevel: e.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH',
                    },
                  })
                }
                className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
              >
                <option value="HIGH">HIGH — Fewer mistakes (Recommended)</option>
                {(settings.aiRouting.geminiModel || 'gemini-4-hydrogen') === 'gemini-4-hydrogen' && (
                  <option value="XHIGH">XHIGH — Maximum reasoning depth</option>
                )}
                <option value="MEDIUM">MEDIUM — Balanced</option>
                <option value="LOW">LOW — Fastest</option>
              </select>
            </div>
          </div>

          <div className="divide-y divide-[#23262b] rounded-lg border border-[#23262b] bg-[#0b0c0e] overflow-hidden">
            {settings.aiRouting.providerOrder.map((pid, idx) => {
              const info = PROVIDER_LABELS[pid];
              const stat = tokenLimits.find((t) => t.provider === pid);
              const savedMeta = personalKeysStatus?.providers?.[pid];

              const valMap: Record<AiProviderId, string> = {
                gemini: geminiKey,
                groq: groqKey,
                opencode: opencodeKey,
                ollama: ollamaKey,
                openrouter: openrouterKey,
              };
              const setValMap: Record<AiProviderId, (v: string) => void> = {
                gemini: setGeminiKey,
                groq: setGroqKey,
                opencode: setOpencodeKey,
                ollama: setOllamaKey,
                openrouter: setOpenrouterKey,
              };

              const providerChoices: string[] =
                pid === 'groq'
                  ? aiHealth?.recommendedModels?.groq ?? [
                      'openai/gpt-oss-120b',
                      'llama-3.3-70b-versatile',
                      'qwen/qwen3-32b',
                      'llama-3.1-8b-instant',
                    ]
                  : pid === 'opencode'
                    ? aiHealth?.liveOpenCodeModels?.length
                      ? aiHealth.liveOpenCodeModels
                      : aiHealth?.recommendedModels?.opencode ?? [
                          'deepseek-v4.1-flash-free',
                          'mimo-v2.6-flash-free',
                          'big-pickle',
                        ]
                    : pid === 'ollama'
                      ? aiHealth?.liveOllamaModels?.length
                        ? aiHealth.liveOllamaModels
                        : aiHealth?.recommendedModels?.ollama ?? [
                            'gpt-oss:120b',
                            'deepseek-v4.1-flash',
                            'gemma4:31b',
                            'qwen3.5',
                            'nemotron-3-super',
                            'gpt-oss:20b',
                          ]
                      : pid === 'openrouter'
                        ? aiHealth?.liveOpenRouterModels?.length
                          ? aiHealth.liveOpenRouterModels
                          : aiHealth?.recommendedModels?.openrouter ?? [
                              'openrouter/free',
                              'meta-llama/llama-3.3-70b-instruct:free',
                              'deepseek/deepseek-r1:free',
                              'qwen/qwen-2.5-72b-instruct:free',
                            ]
                        : [];

              const selectedModelValue =
                pid === 'groq'
                  ? settings.aiRouting.groqModel || 'openai/gpt-oss-120b'
                  : pid === 'opencode'
                    ? settings.aiRouting.opencodeModel || ''
                    : pid === 'ollama'
                      ? settings.aiRouting.ollamaModel || ''
                      : pid === 'openrouter'
                        ? settings.aiRouting.openRouterModels?.[0] || 'openrouter/free'
                        : '';

              return (
                <div key={pid} className="p-3.5 flex flex-col lg:flex-row lg:items-center gap-3">
                  <div className="flex items-center gap-2.5 lg:w-[220px] shrink-0 min-w-0">
                    <div className="flex flex-col gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveProvider(idx, -1)}
                        disabled={idx === 0}
                        className="text-[#5b6068] hover:text-[#e8e9eb] disabled:opacity-25 p-0.5"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveProvider(idx, 1)}
                        disabled={idx === settings.aiRouting.providerOrder.length - 1}
                        className="text-[#5b6068] hover:text-[#e8e9eb] disabled:opacity-25 p-0.5"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="mono text-[10px] text-[#5b6068]">#{idx + 1}</span>
                        <span className="font-medium text-[#e8e9eb]">{info.name}</span>
                        {stat?.configured && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[#c6f432]" title="Configured" />
                        )}
                      </div>
                      <p className="text-[11px] text-[#5b6068]">{info.hint}</p>
                      <a
                        href={info.apiKeyUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-[#c6f432] hover:underline mt-0.5"
                      >
                        Get API key
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
                    <input
                      type="password"
                      value={valMap[pid]}
                      onChange={(e) => setValMap[pid](e.target.value)}
                      placeholder={
                        savedMeta?.configured
                          ? `Encrypted (${savedMeta.masked || 'saved'}) — enter new key to replace`
                          : `Enter ${info.name} API key`
                      }
                      className="w-full sm:flex-1 sm:min-w-[160px] min-w-0 h-9 sm:h-8 px-2.5 rounded-md bg-[#121316] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068] mono text-[11px] focus:outline-none focus:border-[#c6f432]/60"
                    />

                    {pid !== 'gemini' && (
                      <select
                        value={selectedModelValue}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (pid === 'groq') {
                            updateSettings({ aiRouting: { ...settings.aiRouting, groqModel: next } });
                          } else if (pid === 'opencode') {
                            updateSettings({ aiRouting: { ...settings.aiRouting, opencodeModel: next } });
                          } else if (pid === 'ollama') {
                            updateSettings({ aiRouting: { ...settings.aiRouting, ollamaModel: next } });
                          } else if (pid === 'openrouter') {
                            const rest = (settings.aiRouting.openRouterModels || []).filter((m) => m !== next);
                            updateSettings({
                              aiRouting: {
                                ...settings.aiRouting,
                                openRouterModels: next ? [next, ...rest] : rest,
                              },
                            });
                          }
                        }}
                        className="w-full sm:w-48 min-w-0 h-9 sm:h-8 px-2 rounded-md bg-[#121316] border border-[#23262b] text-[#e8e9eb] mono text-[11px]"
                        title={`Preferred ${info.name} model`}
                      >
                        {(pid === 'opencode' || pid === 'ollama') && (
                          <option value="">Auto failover chain</option>
                        )}
                        {selectedModelValue && !providerChoices.includes(selectedModelValue) && (
                          <option value={selectedModelValue}>{selectedModelValue}</option>
                        )}
                        {providerChoices.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    )}

                    {pid === 'ollama' && (
                      <input
                        type="text"
                        value={ollamaUrl}
                        onChange={(e) => setOllamaUrl(e.target.value)}
                        placeholder="https://ollama.com/v1"
                        title="Cloud runtime requires a publicly reachable Ollama URL (localhost is unreachable from cloud)"
                        className="w-full sm:w-44 min-w-0 h-9 sm:h-8 px-2.5 rounded-md bg-[#121316] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068] mono text-[11px]"
                      />
                    )}
                    {savedMeta?.configured && (
                      <button
                        type="button"
                        onClick={() => void handleClearProviderKey(pid)}
                        className="h-9 sm:h-8 px-2.5 rounded border border-[#23262b] text-[#8a8f98] hover:text-[#f16b6b] whitespace-nowrap self-end sm:self-auto"
                        title="Remove saved workspace key"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="lg:w-36 lg:text-right flex lg:block items-center justify-between gap-2 mono text-[11px] text-[#8a8f98] shrink-0">
                    <span>{stat?.totalTokens ? `${stat.totalTokens.toLocaleString()} tok` : stat?.configured ? 'Ready' : 'No key'}</span>
                    {stat?.rateLimits?.remainingRequests !== undefined && (
                      <div className="text-[10px] text-[#5b6068]">
                        {stat.rateLimits.remainingRequests} req left
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] text-[#5b6068]">
              Tip: Paste comma-separated keys in any field to auto-rotate extra keys if one hits a limit. Localhost Ollama requires a public URL or tunnel.
            </span>
            <button
              type="submit"
              disabled={savingKeys}
              className="h-8 px-4 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold hover:brightness-105 disabled:opacity-50"
            >
              {savingKeys ? 'Encrypting…' : 'Save encrypted keys'}
            </button>
          </div>
        </form>
      </section>

      {/* 2. Autonomous Closer & Sales Playbook */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden min-w-0">
          <header className="px-4 sm:px-5 py-3.5 border-b border-[#23262b] flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#c6f432] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">Auto-closer &amp; silence follow-ups</h2>
              <p className="text-[11px] text-[#8a8f98]">Runs 24/7 on the backend when buyers reply cleanly.</p>
            </div>
          </header>
          <form onSubmit={handleSaveAutoCloser} className="p-4 sm:p-5 space-y-3.5 text-xs">
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-[#e8e9eb]">Enable 24/7 AI reply triage &amp; auto-closer</span>
              <input
                type="checkbox"
                checked={autoCloseEnabled}
                onChange={(e) => setAutoCloseEnabled(e.target.checked)}
                className="accent-[#c6f432] shrink-0"
              />
            </label>

            <div>
              <label className="block text-[#8a8f98] mb-1">Execution mode</label>
              <select
                value={autoCloseMode}
                onChange={(e) => setAutoCloseMode(e.target.value as 'draft_only' | 'auto_send_hot_buyers')}
                className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
              >
                <option value="draft_only">Draft only (queue replies for my review)</option>
                <option value="auto_send_hot_buyers">Auto-send high-confidence hot buyers (tagged Replied by Dmail)</option>
              </select>
            </div>

            <div>
              <div className="flex justify-between text-[#8a8f98] mb-1">
                <span>Confidence threshold</span>
                <span className="mono text-[#c6f432]">{minConfidence}%+</span>
              </div>
              <input
                type="range"
                min={50}
                max={99}
                value={minConfidence}
                onChange={(e) => setMinConfidence(Number(e.target.value))}
                className="w-full accent-[#c6f432]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[#8a8f98] mb-1">Booking / Cal link</label>
                <input
                  type="url"
                  value={bookingUrl}
                  onChange={(e) => setBookingUrl(e.target.value)}
                  placeholder="https://cal.com/alex/15min"
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                />
              </div>
              <div>
                <label className="block text-[#8a8f98] mb-1">Silent follow-up after (days)</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={quietDays}
                  onChange={(e) => setQuietDays(e.target.value)}
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[#8a8f98] mb-1">Preferred closing technique</label>
              <input
                type="text"
                value={closingTech}
                onChange={(e) => setClosingTech(e.target.value)}
                className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                className="h-9 sm:h-8 px-4 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold whitespace-nowrap"
              >
                Save auto-closer
              </button>
            </div>
          </form>
        </section>

        {/* Sales Playbook Trainer */}
        <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden flex flex-col min-w-0">
          <header className="px-4 sm:px-5 py-3.5 border-b border-[#23262b] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <BookOpen className="w-4 h-4 text-[#c6f432] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[#e8e9eb]">Sales playbook trainer</h2>
                <p className="text-[11px] text-[#8a8f98]">Frameworks injected into Draft by Dmail &amp; Auto-Closer.</p>
              </div>
            </div>
            <span className="mono text-[11px] text-[#5b6068] whitespace-nowrap shrink-0">{salesPlaybook.filter((t) => t.enabled).length} active</span>
          </header>

          <form onSubmit={(e) => void handleTrainSales(e)} className="p-4 border-b border-[#23262b] flex flex-col sm:flex-row gap-2 text-xs">
            <input
              type="text"
              value={researchTopic}
              onChange={(e) => setResearchTopic(e.target.value)}
              placeholder="Train topic (e.g. CFO budget objection handling)"
              className="w-full sm:w-auto sm:flex-1 min-w-0 shrink-0 h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068]"
            />
            <button
              type="submit"
              disabled={researchingSales}
              className="h-9 sm:h-8 px-3 rounded-md bg-[#17191d] border border-[#2c2f35] text-[#e8e9eb] hover:border-[#c6f432] inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#c6f432]" />
              {researchingSales ? 'Training…' : 'Research & train'}
            </button>
          </form>

          <div className="divide-y divide-[#23262b] max-h-72 overflow-y-auto scroll-dark">
            {salesPlaybook.map((tech) => (
              <div key={tech.id} className="px-4 py-3 flex items-start justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#e8e9eb]">{tech.name}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#17191d] border border-[#23262b] text-[#8a8f98]">
                      {tech.category}
                    </span>
                  </div>
                  <p className="text-[#8a8f98] leading-relaxed line-clamp-2">{tech.summary}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="checkbox"
                    checked={tech.enabled}
                    onChange={(e) => void toggleSalesTechnique(tech.id, e.target.checked)}
                    className="accent-[#c6f432]"
                  />
                  {tech.origin === 'researched' && (
                    <button
                      type="button"
                      onClick={() => void deleteSalesTechnique(tech.id)}
                      className="text-[#5b6068] hover:text-[#f16b6b]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* 3. Team & Workspaces + Alerts / Webhooks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden min-w-0">
          <header className="px-4 sm:px-5 py-3.5 border-b border-[#23262b] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Users className="w-4 h-4 text-[#c6f432] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[#e8e9eb]">Team &amp; workspaces</h2>
                <p className="text-[11px] text-[#8a8f98] truncate">
                  Signed in as <span className="mono text-[#e8e9eb]">{currentUser?.email}</span>
                </p>
              </div>
            </div>
          </header>

          <div className="p-4 sm:p-5 space-y-4 text-xs">
            {pendingInvites.length > 0 && (
              <div className="rounded-lg bg-[#c6f432]/10 border border-[#c6f432]/30 p-3 space-y-2">
                <p className="font-medium text-[#c6f432]">Pending workspace invitations</p>
                {pendingInvites.map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[#e8e9eb] min-w-0 truncate">
                      {inv.workspaceName} ({inv.role})
                    </span>
                    <button
                      type="button"
                      onClick={() => void acceptInvite(inv.id)}
                      className="h-7 px-2.5 rounded bg-[#c6f432] text-[#0b0c0e] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Check className="w-3 h-3" /> Accept
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <select
                value={activeWorkspace?.id || ''}
                onChange={(e) => void switchWorkspace(e.target.value)}
                className="w-full sm:w-auto sm:flex-1 min-w-0 shrink-0 h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.role})
                  </option>
                ))}
              </select>

              <form onSubmit={(e) => void handleCreateWorkspace(e)} className="flex gap-1.5">
                <input
                  type="text"
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  placeholder="New team workspace"
                  className="flex-1 sm:w-40 min-w-0 h-9 sm:h-8 px-2.5 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068]"
                />
                <button
                  type="submit"
                  disabled={teamBusy || !newWsName.trim()}
                  className="h-9 sm:h-8 px-2.5 rounded-md bg-[#17191d] border border-[#23262b] text-[#e8e9eb] inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" /> Create
                </button>
              </form>
            </div>

            {activeWorkspace && (
              <div className="space-y-3">
                <div className="divide-y divide-[#23262b] rounded-lg border border-[#23262b] bg-[#0b0c0e]">
                  {activeWorkspace.members.map((m) => (
                    <div key={m.userId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[#e8e9eb] font-medium">{m.name}</span>{' '}
                        <span className="mono text-[11px] text-[#5b6068] break-all">{m.email}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#17191d] border border-[#23262b] text-[#8a8f98]">
                          {m.role}
                        </span>
                        {m.userId !== activeWorkspace.ownerId &&
                          (activeWorkspace.role === 'owner' || activeWorkspace.role === 'admin') && (
                            <button
                              type="button"
                              onClick={() => void removeMember(m.userId)}
                              className="text-[#5b6068] hover:text-[#f16b6b]"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                      </div>
                    </div>
                  ))}
                  {activeWorkspace.invites
                    .filter((i) => i.status === 'pending')
                    .map((inv) => (
                      <div key={inv.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[#8a8f98]">
                        <span className="mono text-[11px] break-all">Invited: {inv.email} ({inv.role})</span>
                        <button
                          type="button"
                          onClick={() => void revokeInvite(inv.id)}
                          className="text-[11px] text-[#f2b33d] hover:underline shrink-0"
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                </div>

                {(activeWorkspace.role === 'owner' || activeWorkspace.role === 'admin') && (
                  <form onSubmit={(e) => void handleInviteTeammate(e)} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="teammate@company.com"
                      className="w-full sm:w-auto sm:flex-1 min-w-0 shrink-0 h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068]"
                    />
                    <div className="flex gap-2">
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member')}
                        className="flex-1 sm:flex-initial h-9 sm:h-8 px-2.5 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                      >
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                      </select>
                      <button
                        type="submit"
                        disabled={teamBusy || !inviteEmail.trim()}
                        className="h-9 sm:h-8 px-3 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-40"
                      >
                        <UserPlus className="w-3.5 h-3.5" /> Invite
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Google Sheets Database Backup & Sync */}
            <div className="mt-5 pt-4 border-t border-[#23262b] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#c6f432]" />
                  <span className="font-medium text-[#e8e9eb]">Google Sheets Secure Database</span>
                </div>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#c6f432]/15 text-[#c6f432] font-mono">
                  Laptop Cache + Sheets DB
                </span>
              </div>
              <p className="text-[11px] text-[#8a8f98] leading-relaxed">
                All contacts, campaigns, senders, and settings are cached automatically in your browser and can be synced or restored anytime from your private Google Sheet database.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSheetConfirmAction('sync')}
                  disabled={syncingSheet || restoringSheet}
                  className="h-8 px-3 rounded-md bg-[#17191d] hover:bg-[#1e2126] border border-[#2c2f35] text-[#e8e9eb] font-medium inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {syncingSheet ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#c6f432]" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 text-[#c6f432]" />
                  )}
                  <span>{syncingSheet ? 'Syncing to Sheet…' : 'Sync to Google Sheet'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSheetConfirmAction('restore')}
                  disabled={syncingSheet || restoringSheet}
                  className="h-8 px-3 rounded-md bg-[#0b0c0e] hover:bg-[#17191d] border border-[#23262b] text-[#e8e9eb] font-medium inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {restoringSheet ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#c6f432]" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-[#8a8f98]" />
                  )}
                  <span>{restoringSheet ? 'Restoring…' : 'Restore from Sheet'}</span>
                </button>
                {sheetUrl && (
                  <a
                    href={sheetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-[#c6f432] underline underline-offset-4 truncate max-w-[180px]"
                  >
                    Open Sheet Database
                  </a>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Alerts, Caps, Phone/SMS & Webhooks */}
        <section className="rounded-[10px] bg-[#121316] border border-[#23262b] hl overflow-hidden min-w-0">
          <header className="px-4 sm:px-5 py-3.5 border-b border-[#23262b] flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#c6f432] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#e8e9eb]">Caps, push &amp; webhook alerts</h2>
              <p className="text-[11px] text-[#8a8f98]">Compliance footer, phone/SMS notifications, and CRM pushes.</p>
            </div>
          </header>

          <form onSubmit={handleSaveCapsAndAlerts} className="p-4 sm:p-5 space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[#8a8f98] mb-1">Workspace daily cap</label>
                <input
                  type="number"
                  min={10}
                  value={globalDailyCap}
                  onChange={(e) => setGlobalDailyCap(e.target.value)}
                  className="w-full h-9 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void handleEnableBrowserPush()}
                  className="w-full h-9 px-3 rounded-md bg-[#17191d] border border-[#23262b] text-[#e8e9eb] hover:border-[#2c2f35] whitespace-nowrap"
                >
                  {settings.notifications?.browserPushEnabled ? 'Desktop push active' : 'Enable desktop push'}
                </button>
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-[#e8e9eb]">Gmail List-Unsubscribe header + plain-text opt-out</span>
              <input
                type="checkbox"
                checked={includeUnsub}
                onChange={(e) => setIncludeUnsub(e.target.checked)}
                className="accent-[#c6f432] shrink-0"
              />
            </label>
            {includeUnsub && (
              <div className="space-y-1">
                <input
                  type="text"
                  value={unsubLabel}
                  onChange={(e) => setUnsubLabel(e.target.value)}
                  placeholder="Reply stop anytime if you'd rather not hear from me."
                  className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                />
                <p className="text-[11px] text-[#8a8f98]">
                  Sends a <span className="mono text-[#e8e9eb]">mailto:</span> header for Gmail&apos;s native Unsubscribe button with zero URLs in the body.
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[#8a8f98] mb-1">Alert phone (SMS webhook)</label>
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+1 415 555 0199"
                  className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] mono"
                />
              </div>
              <div>
                <label className="block text-[#8a8f98] mb-1">SMS bridge webhook URL</label>
                <input
                  type="url"
                  value={smsWebhookUrl}
                  onChange={(e) => setSmsWebhookUrl(e.target.value)}
                  placeholder="https://hooks.example.com/sms"
                  className="w-full h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb]"
                />
              </div>
            </div>

            <div className="pt-1 space-y-2">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-[#e8e9eb] inline-flex items-center gap-1.5">
                  <Webhook className="w-3.5 h-3.5 text-[#8a8f98] shrink-0" />
                  Push hot buyers to CRM webhook
                </span>
                <input
                  type="checkbox"
                  checked={webhookEnabled}
                  onChange={(e) => setWebhookEnabled(e.target.checked)}
                  className="accent-[#c6f432] shrink-0"
                />
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://crm.company.com/webhooks/dmail"
                  className="w-full sm:w-auto sm:flex-1 min-w-0 shrink-0 h-9 sm:h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#e8e9eb] placeholder-[#5b6068]"
                />
                <button
                  type="button"
                  disabled={!webhookUrl.trim() || testingWebhook}
                  onClick={() => void handleTestWebhook()}
                  className="h-9 sm:h-8 px-3 rounded-md bg-[#17191d] border border-[#23262b] text-[#e8e9eb] whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  {testingWebhook ? 'Testing…' : 'Test'}
                </button>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                className="h-9 sm:h-8 px-4 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold whitespace-nowrap"
              >
                Save alert rules
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Explicit Confirmation Modal for Google Sheets Database Mutations */}
      {sheetConfirmAction && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl bg-[#121316] border border-[#23262b] hl p-5 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-[#c6f432] shrink-0" />
                <h3 className="text-sm font-semibold text-[#e8e9eb]">
                  {sheetConfirmAction === 'sync'
                    ? 'Update Google Sheet Database?'
                    : 'Restore Workspace from Google Sheet?'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSheetConfirmAction(null)}
                className="p-1 text-[#5b6068] hover:text-[#e8e9eb]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {sheetConfirmAction === 'sync' ? (
              <p className="text-[#8a8f98] leading-relaxed">
                This will update your{' '}
                <span className="text-[#e8e9eb] font-medium">
                  &ldquo;Dmail Database - {activeWorkspace?.name || 'Workspace'}&rdquo;
                </span>{' '}
                Google Sheet with{' '}
                <span className="mono text-[#e8e9eb]">{contacts.length}</span> contacts,{' '}
                <span className="mono text-[#e8e9eb]">{campaigns.length}</span> campaigns, and{' '}
                <span className="mono text-[#e8e9eb]">{accounts.length}</span> senders, overwriting the existing rows in those tabs.
              </p>
            ) : (
              <p className="text-[#8a8f98] leading-relaxed">
                This will read all contacts, campaigns, senders, DNC entries, and settings from your{' '}
                <span className="text-[#e8e9eb] font-medium">
                  &ldquo;Dmail Database - {activeWorkspace?.name || 'Workspace'}&rdquo;
                </span>{' '}
                Google Sheet and restore them into this workspace.
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSheetConfirmAction(null)}
                className="h-8 px-3 rounded-md bg-[#0b0c0e] border border-[#23262b] text-[#8a8f98] hover:text-[#e8e9eb]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  void (sheetConfirmAction === 'sync'
                    ? executeSyncToGoogleSheets()
                    : executeRestoreFromGoogleSheets())
                }
                className="h-8 px-3.5 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold"
              >
                {sheetConfirmAction === 'sync' ? 'Confirm & Sync Sheet' : 'Confirm & Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
