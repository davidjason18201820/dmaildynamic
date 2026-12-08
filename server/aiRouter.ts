import { AsyncLocalStorage } from 'node:async_hooks';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import net from 'node:net';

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

export interface PersonalApiKeysContext {
  keyMode?: PersonalKeyMode;
  geminiApiKey?: string;
  groqApiKey?: string;
  opencodeApiKey?: string;
  ollamaApiKey?: string;
  ollamaBaseUrl?: string;
  openrouterApiKey?: string;
}

const personalKeysStorage = new AsyncLocalStorage<PersonalApiKeysContext>();

export function runWithPersonalKeys<T>(keys: PersonalApiKeysContext | undefined, fn: () => T): T {
  return personalKeysStorage.run(keys ?? {}, fn);
}

export interface AiRoutingConfig {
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

export const GEMINI_STANDARD_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
];

export const OPENROUTER_EMERGENCY_FALLBACK = [
  'openrouter/free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'qwen/qwen-2.5-72b-instruct:free',
  'deepseek/deepseek-r1:free',
  'google/gemma-3-27b-it:free',
];

export const GROQ_FREE_MODELS = [
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
];

export const OPENCODE_FALLBACK_MODELS = [
  'deepseek-v4.1-flash-free',
  'mimo-v2.6-flash-free',
  'big-pickle',
];

export const OLLAMA_CLOUD_FALLBACK_MODELS = [
  'gpt-oss:120b',
  'deepseek-v4.1-flash',
  'gemma4:31b',
  'qwen3.5',
  'nemotron-3-super',
  'gpt-oss:20b',
];

export const DEFAULT_AI_ROUTING: AiRoutingConfig = {
  providerOrder: ['gemini', 'groq', 'opencode', 'ollama', 'openrouter'],
  geminiModel: 'gemini-4-hydrogen',
  geminiThinkingLevel: 'HIGH',
  groqModel: 'openai/gpt-oss-120b',
  openRouterAutoSwitch: true,
  openRouterModels: OPENROUTER_EMERGENCY_FALLBACK,
  opencodeModel: '',
  ollamaBaseUrl: '',
  ollamaModel: '',
};

type CooldownKind = 'auth' | 'model_not_found' | 'quota' | 'rate' | 'transient';

interface CooldownEntry {
  until: number;
  reason: string;
  kind: CooldownKind;
}

const modelCooldowns = new Map<string, CooldownEntry>();
const COOLDOWN_DURATIONS_MS: Record<CooldownKind, number> = {
  auth: 5 * 60 * 1000,
  model_not_found: 10 * 60 * 1000,
  quota: 2 * 60 * 1000,
  rate: 25 * 1000,
  transient: 10 * 1000,
};

interface InternalProviderStats {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  requestsCount: number;
  lastModelUsed?: string;
  lastUsedAt?: string;
  rateLimits?: ProviderRateLimits;
}

const providerUsageStats: Record<AiProviderId, InternalProviderStats> = {
  gemini: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    requestsCount: 0,
    rateLimits: {
      limitRequests: 1500,
      windowLabel: 'Free tier RPM / RPD',
      note: 'Live token usage tracked per session; check aistudio.google.com for account quota.',
    },
  },
  groq: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    requestsCount: 0,
    rateLimits: {
      windowLabel: 'Tokens/min & Requests/day (headers)',
      note: 'Exact TPM/RPD remaining limits update live on every Groq API call.',
    },
  },
  opencode: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    requestsCount: 0,
    rateLimits: {
      windowLabel: 'OpenCode Console / Zen API',
      note: 'Tracks live token usage & any x-ratelimit headers from opencode.ai.',
    },
  },
  ollama: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    requestsCount: 0,
    rateLimits: {
      windowLabel: 'Ollama Cloud / Local Endpoint',
      note: 'Supports Ollama Cloud (OLLAMA_API_KEY) or a custom/local Ollama base URL.',
    },
  },
  openrouter: {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    requestsCount: 0,
    rateLimits: {
      windowLabel: 'Live OpenRouter Key Quota',
    },
  },
};

function recordProviderUsage(
  provider: AiProviderId,
  model: string,
  usage?: { prompt?: number; completion?: number; total?: number },
  rateLimits?: ProviderRateLimits,
) {
  const s = providerUsageStats[provider];
  const prompt = Math.max(0, Number(usage?.prompt) || 0);
  const completion = Math.max(0, Number(usage?.completion) || 0);
  const total = Math.max(0, Number(usage?.total) || prompt + completion);
  s.promptTokens += prompt;
  s.completionTokens += completion;
  s.totalTokens += total;
  s.requestsCount += 1;
  s.lastModelUsed = model;
  s.lastUsedAt = new Date().toISOString();
  if (rateLimits && Object.keys(rateLimits).length > 0) {
    s.rateLimits = { ...(s.rateLimits ?? {}), ...rateLimits };
  }
}

function parseHeaderNumber(val: string | null): number | undefined {
  if (!val) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function extractRateLimitHeaders(headers: Headers): ProviderRateLimits {
  const limitTokens =
    parseHeaderNumber(headers.get('x-ratelimit-limit-tokens')) ??
    parseHeaderNumber(headers.get('x-ratelimit-limit-tokens-minute'));
  const remainingTokens =
    parseHeaderNumber(headers.get('x-ratelimit-remaining-tokens')) ??
    parseHeaderNumber(headers.get('x-ratelimit-remaining-tokens-minute'));
  const resetTokens =
    headers.get('x-ratelimit-reset-tokens') ??
    headers.get('x-ratelimit-reset-tokens-minute') ??
    undefined;

  const limitRequests =
    parseHeaderNumber(headers.get('x-ratelimit-limit-requests')) ??
    parseHeaderNumber(headers.get('x-ratelimit-limit-requests-day'));
  const remainingRequests =
    parseHeaderNumber(headers.get('x-ratelimit-remaining-requests')) ??
    parseHeaderNumber(headers.get('x-ratelimit-remaining-requests-day'));
  const resetRequests =
    headers.get('x-ratelimit-reset-requests') ??
    headers.get('x-ratelimit-reset-requests-day') ??
    undefined;

  const out: ProviderRateLimits = {};
  if (limitTokens !== undefined) out.limitTokens = limitTokens;
  if (remainingTokens !== undefined) out.remainingTokens = remainingTokens;
  if (resetTokens) out.resetTokens = resetTokens;
  if (limitRequests !== undefined) out.limitRequests = limitRequests;
  if (remainingRequests !== undefined) out.remainingRequests = remainingRequests;
  if (resetRequests) out.resetRequests = resetRequests;
  return out;
}

const CATALOG_TTL_MS = 10 * 60 * 1000;
let cachedLiveOpenRouterModels: string[] = [];
let cachedOpenRouterFetchedAt = 0;
let cachedOpenRouterKeyFetchAt = 0;

let cachedLiveOpenCodeModels: string[] = [];
let cachedOpenCodeFetchedAt = 0;

let cachedLiveOllamaModels: string[] = [];
let cachedOllamaFetchedAt = 0;
let cachedOllamaEndpointUsed = '';

interface OpenRouterModelRecord {
  id?: string;
  context_length?: number;
  pricing?: { prompt?: string | number; completion?: string | number };
  architecture?: { modality?: string; output_modalities?: string[] };
}

function scoreOpenRouterModel(model: OpenRouterModelRecord): number {
  const id = (model.id || '').toLowerCase();
  let score = 0;
  if (id.includes('llama-3.3-70b') || id.includes('llama-4')) score += 50;
  if (id.includes('qwen') && (id.includes('72b') || id.includes('32b') || id.includes('coder') || id.includes('2.5'))) score += 45;
  if (id.includes('deepseek')) score += 42;
  if (id.includes('gemma-4') || id.includes('gemma-3-27b') || id.includes('gemini')) score += 40;
  if (id.includes('nemotron') && (id.includes('ultra') || id.includes('super') || id.includes('30b'))) score += 38;
  if (id.includes('mistral')) score += 35;
  if (id.includes('gpt-oss')) score += 32;
  if (id.includes('instruct') || id.includes('chat') || id.endsWith(':free')) score += 10;
  const ctx = Number(model.context_length || 0);
  if (ctx >= 64000) score += 15;
  else if (ctx >= 32000) score += 10;
  else if (ctx >= 16000) score += 5;
  return score;
}

export async function refreshLiveOpenRouterModels(force = false): Promise<string[]> {
  const now = Date.now();
  if (
    !force &&
    cachedLiveOpenRouterModels.length > 0 &&
    now - cachedOpenRouterFetchedAt < CATALOG_TTL_MS
  ) {
    return cachedLiveOpenRouterModels;
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const { key: orKey } = resolveEffectiveKey('openrouter');
    if (orKey) {
      headers.Authorization = `Bearer ${orKey}`;
    }

    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers,
      signal: AbortSignal.timeout(8000),
    });

    if (res.ok) {
      const json = (await res.json()) as { data?: OpenRouterModelRecord[] };
      const rows = Array.isArray(json?.data) ? json.data : [];

      const freeTextModels = rows
        .filter((m) => {
          const id = (m.id || '').toLowerCase();
          if (!id || id.startsWith('~')) return false;
          const isFreePrice =
            id.endsWith(':free') ||
            (m.pricing !== undefined &&
              Number(m.pricing.prompt) === 0 &&
              Number(m.pricing.completion) === 0);
          if (!isFreePrice) return false;

          if (
            id.includes('guard') ||
            id.includes('safeguard') ||
            id.includes('embed') ||
            id.includes('whisper') ||
            id.includes('tts') ||
            id.includes('lyria') ||
            id.includes('image') ||
            id.includes('flux') ||
            id.includes('sdxl') ||
            id.includes('veo') ||
            id.includes('sora')
          ) {
            return false;
          }
          const outputs = m.architecture?.output_modalities;
          if (Array.isArray(outputs) && outputs.length > 0 && !outputs.includes('text')) {
            return false;
          }
          return true;
        })
        .sort((a, b) => scoreOpenRouterModel(b) - scoreOpenRouterModel(a))
        .map((m) => m.id!)
        .slice(0, 20);

      if (freeTextModels.length > 0) {
        const combined = Array.from(new Set(['openrouter/free', ...freeTextModels]));
        cachedLiveOpenRouterModels = combined;
        cachedOpenRouterFetchedAt = now;
        return combined;
      }
    }
  } catch {
    // Keep previous cache or fall back gracefully
  }

  if (cachedLiveOpenRouterModels.length > 0) {
    return cachedLiveOpenRouterModels;
  }
  return OPENROUTER_EMERGENCY_FALLBACK;
}

export async function refreshLiveOpenCodeModels(force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && cachedLiveOpenCodeModels.length > 0 && now - cachedOpenCodeFetchedAt < CATALOG_TTL_MS) {
    return cachedLiveOpenCodeModels;
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const { key: ocKey } = resolveEffectiveKey('opencode');
    if (ocKey) {
      headers.Authorization = `Bearer ${ocKey}`;
    }
    const res = await fetch('https://opencode.ai/zen/v1/models', {
      headers,
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          type?: string;
          cost?: { text?: { input?: { price?: number }; output?: { price?: number } } };
          modalities?: { output?: string[] };
          api?: { 'chat-completions'?: { base_url?: string } };
        }>;
      };
      const rows = Array.isArray(json?.data) ? json.data : [];
      const textModels = rows
        .filter((m) => {
          if (!m.id) return false;
          if (m.type && m.type !== 'chat') return false;
          const out = m.modalities?.output;
          if (Array.isArray(out) && out.length > 0 && !out.includes('text')) return false;
          return true;
        })
        .sort((a, b) => {
          const aFree = Number(a.cost?.text?.input?.price ?? 99) === 0 ? 1 : 0;
          const bFree = Number(b.cost?.text?.input?.price ?? 99) === 0 ? 1 : 0;
          if (aFree !== bFree) return bFree - aFree;
          const aOpenAi = a.api?.['chat-completions']?.base_url ? 1 : 0;
          const bOpenAi = b.api?.['chat-completions']?.base_url ? 1 : 0;
          return bOpenAi - aOpenAi;
        })
        .map((m) => m.id!)
        .slice(0, 20);

      if (textModels.length > 0) {
        cachedLiveOpenCodeModels = textModels;
        cachedOpenCodeFetchedAt = now;
        return textModels;
      }
    }
  } catch {
    // Keep cache or fallback
  }

  return cachedLiveOpenCodeModels.length > 0 ? cachedLiveOpenCodeModels : OPENCODE_FALLBACK_MODELS;
}

export function normalizeOllamaBaseUrl(raw?: string): string {
  const candidate = (raw || process.env.OLLAMA_BASE_URL || '').trim();
  if (!candidate) return 'https://ollama.com/v1';

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Invalid Ollama Base URL format. Example: https://ollama.com/v1 or http://localhost:11434/v1');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Ollama Base URL must use https:// or http://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Ollama Base URL cannot include embedded credentials');
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!isLocalHost && net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw new Error('Ollama Base URL cannot point to reserved or private metadata IP addresses');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const withV1 = cleanPath.endsWith('/v1')
    ? cleanPath
    : cleanPath === '' || cleanPath === '/'
      ? '/v1'
      : cleanPath;
  return `${parsed.origin}${withV1}`;
}

export async function refreshLiveOllamaModels(force = false, customBaseUrl?: string): Promise<string[]> {
  let baseUrl = 'https://ollama.com/v1';
  try {
    baseUrl = normalizeOllamaBaseUrl(customBaseUrl);
  } catch {
    return OLLAMA_CLOUD_FALLBACK_MODELS;
  }

  const now = Date.now();
  if (
    !force &&
    cachedLiveOllamaModels.length > 0 &&
    cachedOllamaEndpointUsed === baseUrl &&
    now - cachedOllamaFetchedAt < CATALOG_TTL_MS
  ) {
    return cachedLiveOllamaModels;
  }

  const origin = new URL(baseUrl).origin;
  const headers: Record<string, string> = { Accept: 'application/json' };
  const { key: ollamaKey } = resolveEffectiveKey('ollama');
  if (ollamaKey) {
    headers.Authorization = `Bearer ${ollamaKey}`;
  }

  // Try /api/tags first (standard Ollama endpoint), then /v1/models
  try {
    const res = await fetch(`${origin}/api/tags`, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      const names = (Array.isArray(json?.models) ? json.models : [])
        .map((m) => (m.name || m.model || '').trim())
        .filter(Boolean)
        .slice(0, 30);
      if (names.length > 0) {
        cachedLiveOllamaModels = names;
        cachedOllamaFetchedAt = now;
        cachedOllamaEndpointUsed = baseUrl;
        return names;
      }
    }
  } catch {
    // Fall through to OpenAI-compatible /v1/models
  }

  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const names = (Array.isArray(json?.data) ? json.data : [])
        .map((m) => (m.id || '').trim())
        .filter(Boolean)
        .slice(0, 30);
      if (names.length > 0) {
        cachedLiveOllamaModels = names;
        cachedOllamaFetchedAt = now;
        cachedOllamaEndpointUsed = baseUrl;
        return names;
      }
    }
  } catch {
    // Ignore transient failure
  }

  return cachedLiveOllamaModels.length > 0 && cachedOllamaEndpointUsed === baseUrl
    ? cachedLiveOllamaModels
    : OLLAMA_CLOUD_FALLBACK_MODELS;
}

export async function refreshOpenRouterKeyLimits(force = false): Promise<void> {
  const { key: orKey } = resolveEffectiveKey('openrouter');
  if (!orKey) return;
  const now = Date.now();
  if (!force && now - cachedOpenRouterKeyFetchAt < 30_000) return;
  cachedOpenRouterKeyFetchAt = now;

  try {
    const res = await fetch('https://openrouter.ai/api/v1/key', {
      headers: { Authorization: `Bearer ${orKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return;
    const json = (await res.json().catch(() => null)) as {
      data?: {
        limit?: number | null;
        limit_remaining?: number | null;
        usage_daily?: number;
        is_free_tier?: boolean;
        rate_limit?: { requests?: number; interval?: string };
      };
    } | null;
    const d = json?.data;
    if (!d) return;
    providerUsageStats.openrouter.rateLimits = {
      ...(providerUsageStats.openrouter.rateLimits ?? {}),
      creditsLimit: d.limit !== null && d.limit !== undefined ? Number(d.limit) : undefined,
      creditsRemaining:
        d.limit_remaining !== null && d.limit_remaining !== undefined
          ? Number(d.limit_remaining)
          : undefined,
      dailyUsageUsd: typeof d.usage_daily === 'number' ? d.usage_daily : undefined,
      isFreeTier: Boolean(d.is_free_tier),
      limitRequests: d.rate_limit?.requests,
      windowLabel: d.rate_limit?.interval
        ? `${d.rate_limit.requests ?? '?'} req / ${d.rate_limit.interval}`
        : 'Live OpenRouter Key Quota',
    };
  } catch {
    // Ignore transient fetch failure
  }
}

function splitKeyList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\n,]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

function resolveEffectiveKeys(provider: AiProviderId): Array<{
  key: string;
  source: 'personal' | 'server';
}> {
  const ctx = personalKeysStorage.getStore();
  const mode: PersonalKeyMode = ctx?.keyMode ?? 'personal_with_server_fallback';

  const personalMap: Record<AiProviderId, string | undefined> = {
    gemini: ctx?.geminiApiKey,
    groq: ctx?.groqApiKey,
    opencode: ctx?.opencodeApiKey,
    ollama: ctx?.ollamaApiKey,
    openrouter: ctx?.openrouterApiKey,
  };
  const serverMap: Record<AiProviderId, { val: string | undefined; placeholder: string }> = {
    gemini: { val: process.env.GEMINI_API_KEY, placeholder: 'MY_GEMINI_API_KEY' },
    groq: { val: process.env.GROQ_API_KEY, placeholder: 'MY_GROQ_API_KEY' },
    opencode: { val: process.env.OPENCODE_API_KEY, placeholder: 'MY_OPENCODE_API_KEY' },
    ollama: { val: process.env.OLLAMA_API_KEY, placeholder: 'MY_OLLAMA_API_KEY' },
    openrouter: { val: process.env.OPENROUTER_API_KEY, placeholder: 'MY_OPENROUTER_API_KEY' },
  };

  const personalKeys = splitKeyList(personalMap[provider]);
  const serverDef = serverMap[provider];
  const serverKeys = isKeyPresent(serverDef.val, serverDef.placeholder)
    ? splitKeyList(serverDef.val)
    : [];

  const out: Array<{ key: string; source: 'personal' | 'server' }> = [];
  const seen = new Set<string>();
  const pushUnique = (list: string[], source: 'personal' | 'server') => {
    for (const k of list) {
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ key: k, source });
      }
    }
  };

  if (mode === 'personal_only') {
    pushUnique(personalKeys, 'personal');
    return out;
  }
  if (mode === 'server_only') {
    pushUnique(serverKeys, 'server');
    return out;
  }
  pushUnique(personalKeys, 'personal');
  pushUnique(serverKeys, 'server');
  return out;
}

function resolveEffectiveKey(provider: AiProviderId): {
  key?: string;
  source: 'personal' | 'server' | 'none';
} {
  const list = resolveEffectiveKeys(provider);
  if (list.length > 0) {
    return { key: list[0].key, source: list[0].source };
  }
  return { source: 'none' };
}

function resolveEffectiveOllamaUrl(routing?: Partial<AiRoutingConfig>): string | undefined {
  const ctx = personalKeysStorage.getStore();
  const mode: PersonalKeyMode = ctx?.keyMode ?? 'personal_with_server_fallback';
  if (routing?.ollamaBaseUrl?.trim()) return routing.ollamaBaseUrl.trim();
  if (mode !== 'server_only' && ctx?.ollamaBaseUrl?.trim()) return ctx.ollamaBaseUrl.trim();
  if (mode !== 'personal_only' && process.env.OLLAMA_BASE_URL?.trim()) return process.env.OLLAMA_BASE_URL.trim();
  return undefined;
}

function isOllamaConfigured(routing?: Partial<AiRoutingConfig>): {
  configured: boolean;
  source: 'personal' | 'server' | 'none';
} {
  const { key, source } = resolveEffectiveKey('ollama');
  if (key) return { configured: true, source };
  const ctx = personalKeysStorage.getStore();
  const mode: PersonalKeyMode = ctx?.keyMode ?? 'personal_with_server_fallback';
  if (mode !== 'server_only' && (Boolean(ctx?.ollamaBaseUrl?.trim()) || Boolean(routing?.ollamaBaseUrl?.trim()))) {
    return { configured: true, source: 'personal' };
  }
  if (mode !== 'personal_only' && Boolean(process.env.OLLAMA_BASE_URL?.trim())) {
    return { configured: true, source: 'server' };
  }
  return { configured: false, source: 'none' };
}

export function getProviderTokenStatuses(routing?: Partial<AiRoutingConfig>): ProviderTokenStatus[] {
  const geminiRes = resolveEffectiveKey('gemini');
  const groqRes = resolveEffectiveKey('groq');
  const opencodeRes = resolveEffectiveKey('opencode');
  const ollamaRes = isOllamaConfigured(routing);
  const openrouterRes = resolveEffectiveKey('openrouter');

  const defs: Array<{
    provider: AiProviderId;
    label: string;
    secretVar: string;
    configured: boolean;
    keySource: 'personal' | 'server' | 'none';
  }> = [
    {
      provider: 'gemini',
      label: 'Google Gemini',
      secretVar: 'GEMINI_API_KEY',
      configured: Boolean(geminiRes.key),
      keySource: geminiRes.source,
    },
    {
      provider: 'groq',
      label: 'Groq Free LPU',
      secretVar: 'GROQ_API_KEY',
      configured: Boolean(groqRes.key),
      keySource: groqRes.source,
    },
    {
      provider: 'opencode',
      label: 'OpenCode Zen',
      secretVar: 'OPENCODE_API_KEY',
      configured: Boolean(opencodeRes.key),
      keySource: opencodeRes.source,
    },
    {
      provider: 'ollama',
      label: 'Ollama API',
      secretVar: 'OLLAMA_API_KEY / Endpoint',
      configured: ollamaRes.configured,
      keySource: ollamaRes.source,
    },
    {
      provider: 'openrouter',
      label: 'OpenRouter Free Pool',
      secretVar: 'OPENROUTER_API_KEY',
      configured: Boolean(openrouterRes.key),
      keySource: openrouterRes.source,
    },
  ];

  return defs.map((def) => ({
    ...def,
    ...providerUsageStats[def.provider],
  }));
}

export function getModelStatuses(routing?: Partial<AiRoutingConfig>) {
  const now = Date.now();
  const activeCooldowns: Array<{ key: string; remainingSec: number; reason: string }> = [];
  for (const [key, entry] of modelCooldowns.entries()) {
    if (entry.until > now) {
      activeCooldowns.push({
        key,
        remainingSec: Math.ceil((entry.until - now) / 1000),
        reason: entry.reason,
      });
    } else {
      modelCooldowns.delete(key);
    }
  }
  let resolvedOllamaBaseUrl = 'https://ollama.com/v1';
  try {
    resolvedOllamaBaseUrl = normalizeOllamaBaseUrl(resolveEffectiveOllamaUrl(routing));
  } catch {
    resolvedOllamaBaseUrl = 'https://ollama.com/v1';
  }

  return {
    geminiConfigured: Boolean(resolveEffectiveKey('gemini').key),
    groqConfigured: Boolean(resolveEffectiveKey('groq').key),
    opencodeConfigured: Boolean(resolveEffectiveKey('opencode').key),
    ollamaConfigured: isOllamaConfigured(routing).configured,
    ollamaBaseUrl: resolvedOllamaBaseUrl,
    openRouterConfigured: Boolean(resolveEffectiveKey('openrouter').key),
    liveOpenRouterModels: cachedLiveOpenRouterModels,
    liveOpenCodeModels: cachedLiveOpenCodeModels,
    liveOllamaModels: cachedLiveOllamaModels,
    recommendedModels: {
      gemini: GEMINI_STANDARD_MODELS,
      groq: GROQ_FREE_MODELS,
      opencode: cachedLiveOpenCodeModels.length > 0 ? cachedLiveOpenCodeModels : OPENCODE_FALLBACK_MODELS,
      ollama: cachedLiveOllamaModels.length > 0 ? cachedLiveOllamaModels : OLLAMA_CLOUD_FALLBACK_MODELS,
      openrouter: cachedLiveOpenRouterModels.length > 0 ? cachedLiveOpenRouterModels : OPENROUTER_EMERGENCY_FALLBACK,
    },
    openRouterLastSyncAt: cachedOpenRouterFetchedAt ? new Date(cachedOpenRouterFetchedAt).toISOString() : null,
    activeCooldowns,
    providerTokenStatuses: getProviderTokenStatuses(routing),
  };
}

export function hasEffectiveGeminiKey(): boolean {
  return Boolean(resolveEffectiveKey('gemini').key);
}

export function hasAnyConfiguredAiKey(routing?: Partial<AiRoutingConfig>): boolean {
  return Boolean(
    resolveEffectiveKey('gemini').key ||
      resolveEffectiveKey('groq').key ||
      resolveEffectiveKey('opencode').key ||
      isOllamaConfigured(routing).configured ||
      resolveEffectiveKey('openrouter').key,
  );
}

function isKeyPresent(val: string | undefined, placeholder: string): boolean {
  return Boolean(val && val.trim() && val !== placeholder);
}

function classifyProviderError(msg: string): CooldownKind {
  if (/API_KEY_INVALID|PERMISSION_DENIED|\b401\b|\b403\b|invalid[_\s-]?api[_\s-]?key|unauthorized|no auth credentials|authentication failed/i.test(msg)) {
    return 'auth';
  }
  if (
    /\b404\b|model[_\s-]?not[_\s-]?found|does not exist|decommissioned|deprecated|not supported for generateContent|unknown model/i.test(
      msg,
    )
  ) {
    return 'model_not_found';
  }
  if (
    /\b402\b|insufficient_quota|exceeded your current quota|billing|credits?\s*(exhausted|depleted|insufficient|required)|limit:\s*0|daily limit|tokens per day|\btpd\b|requests per day|\brpd\b/i.test(
      msg,
    )
  ) {
    return 'quota';
  }
  if (
    /\b429\b|resource_exhausted|rate[_\s-]?limit|too many requests|tokens per minute|\btpm\b|\brpm\b|quota/i.test(
      msg,
    )
  ) {
    return 'rate';
  }
  return 'transient';
}

function isOnCooldown(key: string): boolean {
  const entry = modelCooldowns.get(key);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    modelCooldowns.delete(key);
    return false;
  }
  return true;
}

function markCooldown(key: string, reason: string, kindOverride?: CooldownKind): CooldownKind {
  const kind = kindOverride ?? classifyProviderError(reason);
  const ttl = COOLDOWN_DURATIONS_MS[kind];
  modelCooldowns.set(key, { until: Date.now() + ttl, reason, kind });
  return kind;
}

function clearRetryableCooldowns(): void {
  for (const [k, entry] of modelCooldowns.entries()) {
    if (entry.kind !== 'auth') {
      modelCooldowns.delete(k);
    }
  }
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    const lower = normalized.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }
  return true;
}

export interface AiChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiCompletionRequest {
  systemInstruction: string;
  prompt: string;
  messages?: AiChatTurn[];
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';
  expectJson?: boolean;
  geminiSchema?: unknown;
  useSearchGrounding?: boolean;
  routing?: Partial<AiRoutingConfig>;
}

export interface AiCompletionResult {
  text: string;
  providerUsed: AiProviderId;
  modelUsed: string;
  tokensUsed?: number;
  failoverAttempts: Array<{ model: string; error: string }>;
  groundingUrls?: Array<{ title: string; uri: string }>;
}

function mapGeminiThinkingLevel(
  model: string,
  requested?: 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH',
): ThinkingLevel {
  const level = requested ?? 'MEDIUM';
  if (level === 'XHIGH') {
    return model === 'gemini-4-hydrogen' ? ThinkingLevel.XHIGH : ThinkingLevel.HIGH;
  }
  if (level === 'HIGH') return ThinkingLevel.HIGH;
  if (level === 'LOW') return ThinkingLevel.LOW;
  return ThinkingLevel.MEDIUM;
}

async function callGemini(
  model: string,
  req: AiCompletionRequest,
  timeoutOverrideMs?: number,
  apiKeyOverride?: string,
): Promise<{
  text: string;
  tokensUsed?: number;
  groundingUrls?: Array<{ title: string; uri: string }>;
}> {
  const apiKey = apiKeyOverride || resolveEffectiveKey('gemini').key;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY not configured');
  }
  const effectiveThinking = req.thinkingLevel ?? req.routing?.geminiThinkingLevel ?? 'MEDIUM';
  const defaultTimeoutMs =
    effectiveThinking === 'XHIGH' || effectiveThinking === 'HIGH'
      ? 20000
      : req.useSearchGrounding || effectiveThinking === 'MEDIUM'
        ? 16000
        : 13000;
  const geminiTimeoutMs = timeoutOverrideMs
    ? Math.max(4000, Math.min(defaultTimeoutMs, timeoutOverrideMs))
    : defaultTimeoutMs;
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: geminiTimeoutMs,
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  const config: Record<string, unknown> = {
    systemInstruction: req.systemInstruction,
    abortSignal: AbortSignal.timeout(geminiTimeoutMs),
  };
  if (model.startsWith('gemini-4')) {
    config.thinkingConfig = {
      thinkingLevel: mapGeminiThinkingLevel(model, effectiveThinking),
    };
  }

  if (req.useSearchGrounding) {
    config.tools = [{ googleSearch: {} }];
  } else if (req.expectJson) {
    config.responseMimeType = 'application/json';
    if (req.geminiSchema) {
      config.responseSchema = req.geminiSchema;
    }
  }

  const contents =
    Array.isArray(req.messages) && req.messages.length > 0
      ? [
          ...req.messages
            .filter((m) => typeof m.content === 'string' && m.content.trim().length > 0)
            .map((m) => ({
              role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
              parts: [{ text: m.content }],
            })),
          ...(req.prompt.trim()
            ? [{ role: 'user' as const, parts: [{ text: req.prompt }] }]
            : []),
        ]
      : req.prompt;

  const response = await ai.models.generateContent({
    model,
    contents,
    config,
  });

  const um = response.usageMetadata;
  const promptTok = Number(um?.promptTokenCount) || 0;
  const compTok = Number(um?.candidatesTokenCount) || 0;
  const totalTok = Number(um?.totalTokenCount) || promptTok + compTok;
  recordProviderUsage('gemini', model, { prompt: promptTok, completion: compTok, total: totalTok });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
  const groundingUrls = Array.isArray(chunks)
    ? chunks
        .map((c: { web?: { title?: string; uri?: string } }) =>
          c.web?.uri ? { title: c.web.title || c.web.uri, uri: c.web.uri } : null,
        )
        .filter((x): x is { title: string; uri: string } => Boolean(x))
    : undefined;

  const responseText = (response.text ?? '').trim();
  if (!responseText) {
    throw new Error(`Empty response from Gemini model ${model}`);
  }
  if (req.expectJson) {
    try {
      const parsed = parseAiJson(responseText);
      return {
        text: JSON.stringify(parsed),
        tokensUsed: totalTok || undefined,
        groundingUrls,
      };
    } catch (parseErr) {
      if (req.useSearchGrounding && (groundingUrls?.length || responseText.length > 0)) {
        return {
          text: responseText,
          tokensUsed: totalTok || undefined,
          groundingUrls,
        };
      }
      throw parseErr;
    }
  }

  return {
    text: responseText,
    tokensUsed: totalTok || undefined,
    groundingUrls,
  };
}

function extractOpenAiMessageText(data: unknown): string {
  const root = data as {
    choices?: Array<{
      text?: unknown;
      message?: {
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
      };
    }>;
  } | null;
  const choice = root?.choices?.[0];
  const msg = choice?.message;
  if (typeof msg?.content === 'string' && msg.content.trim()) {
    return msg.content;
  }
  if (Array.isArray(msg?.content)) {
    const joined = msg.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text || '');
        }
        return '';
      })
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()) {
    return msg.reasoning_content;
  }
  if (typeof msg?.reasoning === 'string' && msg.reasoning.trim()) {
    return msg.reasoning;
  }
  if (typeof choice?.text === 'string' && choice.text.trim()) {
    return choice.text;
  }
  return '';
}

async function callOpenAiCompatible(params: {
  provider: AiProviderId;
  endpointUrl: string;
  apiKey?: string;
  model: string;
  systemInstruction: string;
  prompt: string;
  messages?: AiChatTurn[];
  expectJson?: boolean;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{ text: string; tokensUsed?: number }> {
  const historyMessages = Array.isArray(params.messages)
    ? params.messages
        .filter((m) => typeof m.content === 'string' && m.content.trim().length > 0)
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        }))
    : [];

  const body: Record<string, unknown> = {
    model: params.model,
    temperature: params.expectJson ? 0.3 : 0.75,
    messages: [
      {
        role: 'system',
        content: params.expectJson
          ? `${params.systemInstruction}\n\nIMPORTANT: Return ONLY valid JSON with no markdown fences or commentary.`
          : params.systemInstruction,
      },
      ...historyMessages,
      ...(params.prompt.trim() ? [{ role: 'user', content: params.prompt }] : []),
    ],
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(params.extraHeaders ?? {}),
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const res = await fetch(params.endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(params.timeoutMs ?? 15000),
  });

  const headerLimits = extractRateLimitHeaders(res.headers);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    if (Object.keys(headerLimits).length > 0) {
      providerUsageStats[params.provider].rateLimits = {
        ...(providerUsageStats[params.provider].rateLimits ?? {}),
        ...headerLimits,
      };
    }
    const rawErr =
      data?.error?.message ||
      (typeof data?.error === 'string' ? data.error : undefined) ||
      data?.message ||
      `HTTP ${res.status}`;
    const errStatus = data?.error?.code || res.status;
    throw new Error(String(rawErr).includes(String(errStatus)) ? String(rawErr) : `HTTP ${errStatus}: ${rawErr}`);
  }

  const usage = data?.usage ?? {};
  const promptTok = Number(usage.prompt_tokens) || 0;
  const compTok = Number(usage.completion_tokens) || 0;
  const totalTok = Number(usage.total_tokens) || promptTok + compTok;
  recordProviderUsage(
    params.provider,
    params.model,
    { prompt: promptTok, completion: compTok, total: totalTok },
    headerLimits,
  );

  const rawContent = extractOpenAiMessageText(data);
  if (!rawContent.trim()) {
    throw new Error(`Empty response from model ${params.model}`);
  }
  const trimmed = rawContent.trim();
  if (params.expectJson) {
    const parsed = parseAiJson(trimmed);
    return { text: JSON.stringify(parsed), tokensUsed: totalTok || undefined };
  }
  return { text: trimmed, tokensUsed: totalTok || undefined };
}

export function extractJsonString(raw: string): string {
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');
  const start =
    firstBrace === -1
      ? firstBracket
      : firstBracket === -1
        ? firstBrace
        : Math.min(firstBrace, firstBracket);
  if (start === -1) return cleaned;

  const openChar = cleaned[start];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }
  return cleaned.slice(start).trim();
}

function escapeControlCharsInsideStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function parseAiJson<T = any>(raw: string): T {
  const candidate = extractJsonString(raw);
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const repaired = escapeControlCharsInsideStrings(candidate)
      .replace(/,\s*([}\]])/g, '$1')
      .trim();
    return JSON.parse(repaired) as T;
  }
}

export async function runWithAiFailover(req: AiCompletionRequest): Promise<AiCompletionResult> {
  const validProviders: AiProviderId[] = [
    'gemini',
    'groq',
    'opencode',
    'ollama',
    'openrouter',
  ];
  const requestedOrder = (req.routing?.providerOrder ?? []).filter((p): p is AiProviderId =>
    validProviders.includes(p),
  );
  // Ensure any newly supported providers not yet in saved user order still participate as fallback
  const mergedOrder = Array.from(
    new Set([
      ...(requestedOrder.length ? requestedOrder : DEFAULT_AI_ROUTING.providerOrder),
      ...DEFAULT_AI_ROUTING.providerOrder,
    ]),
  );

  const routing: AiRoutingConfig = {
    providerOrder: mergedOrder,
    geminiModel: req.routing?.geminiModel?.trim() || DEFAULT_AI_ROUTING.geminiModel,
    geminiThinkingLevel: req.routing?.geminiThinkingLevel || DEFAULT_AI_ROUTING.geminiThinkingLevel,
    groqModel: req.routing?.groqModel?.trim() || DEFAULT_AI_ROUTING.groqModel,
    openRouterAutoSwitch: req.routing?.openRouterAutoSwitch ?? true,
    openRouterModels: req.routing?.openRouterModels?.length
      ? req.routing.openRouterModels
      : OPENROUTER_EMERGENCY_FALLBACK,
    opencodeModel: req.routing?.opencodeModel,
    ollamaBaseUrl: req.routing?.ollamaBaseUrl,
    ollamaModel: req.routing?.ollamaModel,
  };

  const failoverAttempts: Array<{ model: string; error: string }> = [];
  const deadlineMs = Date.now() + 110_000;
  const remainingTimeout = (capMs: number) => Math.max(4000, Math.min(capMs, deadlineMs - Date.now()));
  const hasTimeLeft = () => Date.now() < deadlineMs - 2000;
  const cooldownKeyFor = (provider: AiProviderId, model: string, keyIdx: number) =>
    keyIdx === 0 ? `${provider}:${model}` : `${provider}:k${keyIdx + 1}:${model}`;

  const executeFailoverPass = async (ignoreRetryableCooldowns: boolean): Promise<AiCompletionResult | null> => {
    for (const provider of routing.providerOrder) {
      if (!hasTimeLeft()) break;

      if (provider === 'gemini') {
        const geminiKeys = resolveEffectiveKeys('gemini');
        if (geminiKeys.length === 0) {
          failoverAttempts.push({ model: 'gemini', error: 'Gemini API key not configured' });
          continue;
        }
        const allowedGeminiSet = new Set(GEMINI_STANDARD_MODELS);
        const preferredGemini =
          routing.geminiModel && allowedGeminiSet.has(routing.geminiModel)
            ? routing.geminiModel
            : 'gemini-4-hydrogen';
        const geminiModels = Array.from(new Set([preferredGemini, ...GEMINI_STANDARD_MODELS]));

        for (let kIdx = 0; kIdx < geminiKeys.length; kIdx++) {
          if (!hasTimeLeft()) break;
          const activeKey = geminiKeys[kIdx].key;
          for (const model of geminiModels) {
            if (!hasTimeLeft()) break;
            const key = cooldownKeyFor('gemini', model, kIdx);
            if (!ignoreRetryableCooldowns && isOnCooldown(key)) {
              failoverAttempts.push({ model: key, error: 'cooldown active after quota/error' });
              continue;
            }
            try {
              const out = await callGemini(model, { ...req, routing }, remainingTimeout(20000), activeKey);
              return {
                text: out.text,
                providerUsed: 'gemini',
                modelUsed: model,
                tokensUsed: out.tokensUsed,
                failoverAttempts,
                groundingUrls: out.groundingUrls,
              };
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'Gemini call failed';
              failoverAttempts.push({ model: key, error: msg });
              const kind = markCooldown(key, msg);
              if (kind === 'auth') {
                break; // Try next Gemini key (if any) or next provider
              }
            }
          }
        }
      }

      if (provider === 'groq') {
        const groqKeys = resolveEffectiveKeys('groq');
        if (groqKeys.length === 0) {
          failoverAttempts.push({ model: 'groq', error: 'Groq API key not configured' });
          continue;
        }
        const preferredGroq = routing.groqModel?.trim();
        const groqModels = Array.from(
          new Set([...(preferredGroq ? [preferredGroq] : []), ...GROQ_FREE_MODELS]),
        );
        for (let kIdx = 0; kIdx < groqKeys.length; kIdx++) {
          if (!hasTimeLeft()) break;
          const activeKey = groqKeys[kIdx].key;
          for (const model of groqModels) {
            if (!hasTimeLeft()) break;
            const key = cooldownKeyFor('groq', model, kIdx);
            if (!ignoreRetryableCooldowns && isOnCooldown(key)) {
              failoverAttempts.push({ model: key, error: 'cooldown active after quota/error' });
              continue;
            }
            try {
              const out = await callOpenAiCompatible({
                provider: 'groq',
                endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
                apiKey: activeKey,
                model,
                systemInstruction: req.systemInstruction,
                prompt: req.prompt,
                messages: req.messages,
                expectJson: req.expectJson,
                timeoutMs: remainingTimeout(14000),
              });
              return {
                text: out.text,
                providerUsed: 'groq',
                modelUsed: model,
                tokensUsed: out.tokensUsed,
                failoverAttempts,
              };
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'Groq error';
              failoverAttempts.push({ model: key, error: msg });
              const kind = markCooldown(key, msg);
              if (kind === 'auth') break;
            }
          }
        }
      }

      if (provider === 'opencode') {
        const opencodeKeys = resolveEffectiveKeys('opencode');
        if (opencodeKeys.length === 0) {
          failoverAttempts.push({ model: 'opencode', error: 'OpenCode API key not configured' });
          continue;
        }
        const liveModels = await refreshLiveOpenCodeModels(false);
        const preferred = routing.opencodeModel?.trim();
        const candidateModels = Array.from(
          new Set([...(preferred ? [preferred] : []), ...liveModels, ...OPENCODE_FALLBACK_MODELS]),
        ).slice(0, 5);

        for (let kIdx = 0; kIdx < opencodeKeys.length; kIdx++) {
          if (!hasTimeLeft()) break;
          const activeKey = opencodeKeys[kIdx].key;
          for (const model of candidateModels) {
            if (!hasTimeLeft()) break;
            const key = cooldownKeyFor('opencode', model, kIdx);
            if (!ignoreRetryableCooldowns && isOnCooldown(key)) {
              failoverAttempts.push({ model: key, error: 'cooldown active after quota/error' });
              continue;
            }
            try {
              let out: { text: string; tokensUsed?: number };
              try {
                out = await callOpenAiCompatible({
                  provider: 'opencode',
                  endpointUrl: 'https://opencode.ai/zen/v1/chat/completions',
                  apiKey: activeKey,
                  model,
                  systemInstruction: req.systemInstruction,
                  prompt: req.prompt,
                  messages: req.messages,
                  expectJson: req.expectJson,
                  timeoutMs: remainingTimeout(14000),
                });
              } catch (zenErr: unknown) {
                const zenMsg = zenErr instanceof Error ? zenErr.message : '';
                if (/404|not found/i.test(zenMsg) && hasTimeLeft()) {
                  out = await callOpenAiCompatible({
                    provider: 'opencode',
                    endpointUrl: 'https://opencode.ai/inference/openai/v1/chat/completions',
                    apiKey: activeKey,
                    model,
                    systemInstruction: req.systemInstruction,
                    prompt: req.prompt,
                    messages: req.messages,
                    expectJson: req.expectJson,
                    timeoutMs: remainingTimeout(12000),
                  });
                } else {
                  throw zenErr;
                }
              }
              return {
                text: out.text,
                providerUsed: 'opencode',
                modelUsed: model,
                tokensUsed: out.tokensUsed,
                failoverAttempts,
              };
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'OpenCode error';
              failoverAttempts.push({ model: key, error: msg });
              const kind = markCooldown(key, msg);
              if (kind === 'auth') break;
            }
          }
        }
      }

      if (provider === 'ollama') {
        const ollamaStatus = isOllamaConfigured(routing);
        if (!ollamaStatus.configured) {
          failoverAttempts.push({
            model: 'ollama',
            error: 'Ollama API key or Base URL not configured',
          });
          continue;
        }

        let ollamaBaseUrl = 'https://ollama.com/v1';
        try {
          ollamaBaseUrl = normalizeOllamaBaseUrl(resolveEffectiveOllamaUrl(routing));
        } catch (err: unknown) {
          failoverAttempts.push({
            model: 'ollama',
            error: err instanceof Error ? err.message : 'Invalid Ollama Base URL',
          });
          continue;
        }

        const ollamaKeys = resolveEffectiveKeys('ollama');
        const keyList = ollamaKeys.length > 0 ? ollamaKeys.map((k) => k.key) : ['ollama'];
        const liveModels = await refreshLiveOllamaModels(false, ollamaBaseUrl);
        const preferred = routing.ollamaModel?.trim();
        const candidateModels = Array.from(
          new Set([...(preferred ? [preferred] : []), ...liveModels, ...OLLAMA_CLOUD_FALLBACK_MODELS]),
        ).slice(0, 5);

        for (let kIdx = 0; kIdx < keyList.length; kIdx++) {
          if (!hasTimeLeft()) break;
          const activeKey = keyList[kIdx];
          for (const model of candidateModels) {
            if (!hasTimeLeft()) break;
            const key = cooldownKeyFor('ollama', model, kIdx);
            if (!ignoreRetryableCooldowns && isOnCooldown(key)) {
              failoverAttempts.push({ model: key, error: 'cooldown active after quota/error' });
              continue;
            }
            try {
              const out = await callOpenAiCompatible({
                provider: 'ollama',
                endpointUrl: `${ollamaBaseUrl}/chat/completions`,
                apiKey: activeKey,
                model,
                systemInstruction: req.systemInstruction,
                prompt: req.prompt,
                messages: req.messages,
                expectJson: req.expectJson,
                timeoutMs: remainingTimeout(15000),
              });
              return {
                text: out.text,
                providerUsed: 'ollama',
                modelUsed: model,
                tokensUsed: out.tokensUsed,
                failoverAttempts,
              };
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : 'Ollama error';
              failoverAttempts.push({ model: key, error: msg });
              const kind = markCooldown(key, msg);
              if (kind === 'auth') break;
            }
          }
        }
      }

      if (provider === 'openrouter') {
        const orKeys = resolveEffectiveKeys('openrouter');
        if (orKeys.length === 0) {
          failoverAttempts.push({
            model: 'openrouter',
            error: 'OpenRouter API key not configured',
          });
          continue;
        }

        const discoveredOr = routing.openRouterAutoSwitch
          ? await refreshLiveOpenRouterModels(false)
          : routing.openRouterModels;
        const customPinned = routing.openRouterModels.filter(
          (m) => m && m !== 'openrouter/free' && !OPENROUTER_EMERGENCY_FALLBACK.includes(m),
        );
        const initialModels = Array.from(new Set([...customPinned, ...discoveredOr]));

        for (let kIdx = 0; kIdx < orKeys.length; kIdx++) {
          if (!hasTimeLeft()) break;
          const activeKey = orKeys[kIdx].key;
          let candidateModels = initialModels;
          let triedWithFreshCatalog = false;
          let attemptsThisKey = 0;
          const MAX_OPENROUTER_ATTEMPTS = 6;

          for (let attemptPass = 0; attemptPass < 2 && attemptsThisKey < MAX_OPENROUTER_ATTEMPTS; attemptPass++) {
            if (!hasTimeLeft()) break;
            let stopKey = false;
            for (const model of candidateModels) {
              if (attemptsThisKey >= MAX_OPENROUTER_ATTEMPTS || !hasTimeLeft()) break;
              const key = cooldownKeyFor('openrouter', model, kIdx);
              if (!ignoreRetryableCooldowns && isOnCooldown(key)) {
                failoverAttempts.push({ model: key, error: 'cooldown active after quota/error' });
                continue;
              }
              attemptsThisKey++;
              try {
                const out = await callOpenAiCompatible({
                  provider: 'openrouter',
                  endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
                  apiKey: activeKey,
                  model,
                  systemInstruction: req.systemInstruction,
                  prompt: req.prompt,
                  messages: req.messages,
                  expectJson: req.expectJson,
                  timeoutMs: remainingTimeout(15000),
                  extraHeaders: {
                    'HTTP-Referer': process.env.APP_URL || 'https://dmail.local',
                    'X-Title': 'DMail Outreach',
                  },
                });
                return {
                  text: out.text,
                  providerUsed: 'openrouter',
                  modelUsed: model,
                  tokensUsed: out.tokensUsed,
                  failoverAttempts,
                };
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : 'OpenRouter error';
                failoverAttempts.push({ model: key, error: msg });
                const kind = markCooldown(key, msg);
                if (kind === 'auth') {
                  stopKey = true;
                  break;
                }
              }
            }

            if (stopKey) break;

            if (routing.openRouterAutoSwitch && !triedWithFreshCatalog && attemptsThisKey < MAX_OPENROUTER_ATTEMPTS) {
              triedWithFreshCatalog = true;
              const refreshed = await refreshLiveOpenRouterModels(true);
              const unseen = refreshed.filter((m) => !candidateModels.includes(m));
              if (unseen.length > 0) {
                candidateModels = unseen;
                continue;
              }
            }
            break;
          }
        }
      }
    }
    return null;
  };

  const firstPass = await executeFailoverPass(false);
  if (firstPass) return firstPass;

  // If models were skipped solely due to recent cooldowns and time remains, wait briefly, clear retryable cooldowns, and retry once
  const skippedDueToCooldown = failoverAttempts.some((a) => a.error.includes('cooldown active'));
  if (skippedDueToCooldown && hasTimeLeft()) {
    await new Promise((r) => setTimeout(r, 600));
    clearRetryableCooldowns();
    const recoveryPass = await executeFailoverPass(true);
    if (recoveryPass) return recoveryPass;
  }

  const summary = failoverAttempts.map((f) => `${f.model}: ${f.error}`).join(' | ');
  throw new Error(`All configured AI models unavailable or exhausted (${summary})`);
}
