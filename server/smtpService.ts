import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { decryptVaultJson, encryptVaultJson, type EncryptedEnvelope } from './cryptoVault.ts';
import {
  buildRfc2822MimeMessage,
  fetchGmailInboxAndSentOverHttps,
  GoogleHttpError,
  refreshGoogleAccessToken,
  sendGmailMessageOverHttps,
} from './googleOAuthService.ts';
import { getWorkspaceSmtpVaultPath, isValidSafeId } from './teamWorkspaceService.ts';

export type SmtpProviderType = 'gmail_oauth' | 'gmail_app_password' | 'custom_smtp';

export interface SmtpAccountSecret {
  accountId: string;
  workspaceId: string;
  email: string;
  displayName: string;
  provider: SmtpProviderType;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  username?: string;
  password?: string;
  oauthAccessToken?: string;
  oauthRefreshToken?: string;
  oauthExpiresAt?: string;
  oauthScope?: string;
  connectedAt: string;
}

export interface SmtpFetchedMessage {
  id: string;
  threadId: string;
  folder?: 'inbox' | 'sent';
  fromName: string;
  fromEmail: string;
  toName?: string;
  toEmail?: string;
  subject: string;
  date: string;
  messageIdHeader: string;
  snippet: string;
  body: string;
  unread: boolean;
}

export class SmtpServiceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Per-workspace in-memory cache backed by AES-256-GCM encrypted vault files on disk.
const workspaceSmtpCache = new Map<string, Map<string, SmtpAccountSecret>>();

const ALLOWED_SMTP_PORTS = new Set([465, 587, 2525]);
const ALLOWED_IMAP_PORTS = new Set([993, 143]);

function loadWorkspaceSmtpMap(workspaceId: string): Map<string, SmtpAccountSecret> {
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    return new Map();
  }
  const existing = workspaceSmtpCache.get(workspaceId);
  if (existing) return existing;

  const map = new Map<string, SmtpAccountSecret>();
  try {
    const vaultPath = getWorkspaceSmtpVaultPath(workspaceId);
    if (fs.existsSync(vaultPath)) {
      const raw = JSON.parse(fs.readFileSync(vaultPath, 'utf-8'));
      const decrypted = decryptVaultJson<Record<string, SmtpAccountSecret>>(raw);
      if (decrypted && typeof decrypted === 'object') {
        for (const [accId, secret] of Object.entries(decrypted)) {
          const hasCreds =
            secret?.provider === 'gmail_oauth'
              ? Boolean(secret.oauthRefreshToken || secret.oauthAccessToken)
              : Boolean(secret?.password);
          if (secret && secret.accountId && secret.email && hasCreds) {
            map.set(accId, { ...secret, workspaceId });
          }
        }
      }
    }
  } catch {
    // ignore corrupt/key-rotated vault gracefully
  }
  workspaceSmtpCache.set(workspaceId, map);
  return map;
}

function persistWorkspaceSmtpMap(workspaceId: string, map: Map<string, SmtpAccountSecret>): void {
  if (!workspaceId || !isValidSafeId(workspaceId)) return;
  const obj: Record<string, SmtpAccountSecret> = {};
  for (const [accId, secret] of map.entries()) {
    obj[accId] = secret;
  }
  const vaultPath = getWorkspaceSmtpVaultPath(workspaceId);
  const tmp = `${vaultPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(encryptVaultJson(obj), null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, vaultPath);
}

function isPrivateOrBlockedIp(ip: string): boolean {
  let target = ip.trim().toLowerCase();
  if (target.startsWith('::ffff:')) {
    target = target.slice(7);
  }

  if (net.isIPv4(target)) {
    const parts = target.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(target)) {
    if (target === '::' || target === '::1') return true;
    if (target.startsWith('fe80:') || target.startsWith('fc') || target.startsWith('fd')) return true;
    return false;
  }

  return true;
}

export async function validatePublicMailHost(rawHost: string, label: string): Promise<string> {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!host || host.length > 253) {
    throw new SmtpServiceError(`${label} hostname is required.`, 400);
  }
  if (net.isIP(host) !== 0) {
    throw new SmtpServiceError(`${label} must be a public domain name (raw IP addresses are not allowed).`, 400);
  }
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    !host.includes('.')
  ) {
    throw new SmtpServiceError(`${label} must be a valid public mail server domain.`, 400);
  }
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    throw new SmtpServiceError(`Invalid ${label} hostname format.`, 400);
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new SmtpServiceError(`Could not resolve DNS for ${label} host "${host}".`, 400);
  }

  if (!addresses || addresses.length === 0) {
    throw new SmtpServiceError(`No DNS records found for ${label} host "${host}".`, 400);
  }

  for (const addr of addresses) {
    if (isPrivateOrBlockedIp(addr.address)) {
      throw new SmtpServiceError(`${label} resolves to a blocked private or local network address.`, 400);
    }
  }

  return host;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function getActiveSmtpAccountIds(workspaceId: string): string[] {
  const map = loadWorkspaceSmtpMap(workspaceId);
  return Array.from(map.keys());
}

export function getActiveSmtpAccountEmails(workspaceId: string): string[] {
  const map = loadWorkspaceSmtpMap(workspaceId);
  return Array.from(map.values()).map((s) => s.email.toLowerCase());
}

export function hasSmtpCredentials(
  workspaceId: string,
  accountId: string,
  email?: string,
): boolean {
  const map = loadWorkspaceSmtpMap(workspaceId);
  if (map.has(accountId)) return true;
  if (email?.trim()) {
    const lower = email.trim().toLowerCase();
    return Array.from(map.values()).some((s) => s.email.toLowerCase() === lower);
  }
  return false;
}

export function deleteSmtpCredentials(workspaceId: string, accountId: string): boolean {
  const map = loadWorkspaceSmtpMap(workspaceId);
  const deleted = map.delete(accountId);
  if (deleted) {
    persistWorkspaceSmtpMap(workspaceId, map);
  }
  return deleted;
}

interface SealedWorkspaceVaultPayload {
  v: 1;
  workspaceId: string;
  exportedAt: string;
  accounts: SmtpAccountSecret[];
}

export function exportWorkspaceSmtpVault(workspaceId: string): {
  sealedVault: EncryptedEnvelope | null;
  count: number;
} {
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    throw new SmtpServiceError('Invalid workspace identifier.', 400);
  }
  const map = loadWorkspaceSmtpMap(workspaceId);
  if (map.size === 0) {
    return { sealedVault: null, count: 0 };
  }
  const payload: SealedWorkspaceVaultPayload = {
    v: 1,
    workspaceId,
    exportedAt: new Date().toISOString(),
    accounts: Array.from(map.values()),
  };
  return {
    sealedVault: encryptVaultJson(payload),
    count: map.size,
  };
}

export function restoreWorkspaceSmtpVault(
  workspaceId: string,
  sealedVault: unknown,
): {
  restoredCount: number;
  emails: string[];
} {
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    throw new SmtpServiceError('Invalid workspace identifier.', 400);
  }
  const decrypted = decryptVaultJson<SealedWorkspaceVaultPayload>(sealedVault);
  if (!decrypted) {
    throw new SmtpServiceError(
      'Sealed mailbox vault could not be decrypted. Set matching DMAIL_ENCRYPTION_KEY in Environment Secrets.',
      400,
    );
  }
  if (
    decrypted.v !== 1 ||
    decrypted.workspaceId !== workspaceId ||
    !Array.isArray(decrypted.accounts)
  ) {
    throw new SmtpServiceError('Sealed mailbox vault workspace verification failed.', 403);
  }

  const map = loadWorkspaceSmtpMap(workspaceId);
  let restoredCount = 0;
  const emails: string[] = [];

  for (const item of decrypted.accounts.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const accId = typeof item.accountId === 'string' ? item.accountId.trim() : '';
    const email = typeof item.email === 'string' ? item.email.trim().toLowerCase() : '';
    if (!accId || !email) continue;

    const provider = item.provider;
    const hasValidCreds =
      provider === 'gmail_oauth'
        ? Boolean(item.oauthRefreshToken || item.oauthAccessToken)
        : (provider === 'gmail_app_password' || provider === 'custom_smtp') && Boolean(item.password);
    if (!hasValidCreds) continue;

    const existing = map.get(accId);
    const alreadyHasCreds =
      existing &&
      (existing.provider === 'gmail_oauth'
        ? Boolean(existing.oauthRefreshToken)
        : Boolean(existing.password));
    if (alreadyHasCreds) {
      emails.push(existing.email);
      continue;
    }

    map.set(accId, {
      ...item,
      accountId: accId,
      workspaceId,
      email,
    });
    restoredCount++;
    emails.push(email);
  }

  if (restoredCount > 0) {
    persistWorkspaceSmtpMap(workspaceId, map);
  }

  return { restoredCount, emails };
}

const inFlightTokenRefreshes = new Map<string, Promise<string>>();

export function saveGmailOAuthAccount(params: {
  workspaceId: string;
  accountId?: string;
  email: string;
  displayName?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
  scope?: string;
}): {
  accountId: string;
  email: string;
  displayName: string;
  provider: 'gmail_oauth';
} {
  if (!params.workspaceId || !isValidSafeId(params.workspaceId)) {
    throw new SmtpServiceError('Workspace context is required.', 401);
  }
  const email = String(params.email || '').trim().toLowerCase();
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new SmtpServiceError('Google account did not return a valid Gmail address.', 400);
  }
  if (!params.accessToken) {
    throw new SmtpServiceError('Missing Google OAuth access token.', 400);
  }

  const map = loadWorkspaceSmtpMap(params.workspaceId);
  const existingByEmail = Array.from(map.values()).find(
    (item) => item.email.toLowerCase() === email,
  );
  const accountId =
    params.accountId?.trim() ||
    existingByEmail?.accountId ||
    `gmail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const existingRecord = map.get(accountId) ?? existingByEmail;
  const displayName =
    String(params.displayName || '').trim() ||
    existingRecord?.displayName ||
    email.split('@')[0] ||
    'Sender';

  const refreshToken = params.refreshToken?.trim() || existingRecord?.oauthRefreshToken;

  map.set(accountId, {
    accountId,
    workspaceId: params.workspaceId,
    email,
    displayName,
    provider: 'gmail_oauth',
    oauthAccessToken: params.accessToken,
    ...(refreshToken ? { oauthRefreshToken: refreshToken } : {}),
    oauthExpiresAt: params.expiresAt,
    oauthScope: params.scope || existingRecord?.oauthScope || '',
    connectedAt: new Date().toISOString(),
  });
  persistWorkspaceSmtpMap(params.workspaceId, map);

  return {
    accountId,
    email,
    displayName,
    provider: 'gmail_oauth',
  };
}

export async function getValidGmailOAuthAccessToken(
  workspaceId: string,
  accountId: string,
  forceRefresh = false,
): Promise<string> {
  const map = loadWorkspaceSmtpMap(workspaceId);
  const secret = map.get(accountId);
  if (!secret || secret.provider !== 'gmail_oauth') {
    throw new SmtpServiceError('Gmail OAuth credentials not found for this sender.', 401);
  }

  const expiresAtMs = secret.oauthExpiresAt ? Date.parse(secret.oauthExpiresAt) : 0;
  if (
    !forceRefresh &&
    secret.oauthAccessToken &&
    Number.isFinite(expiresAtMs) &&
    expiresAtMs - Date.now() > 120_000
  ) {
    return secret.oauthAccessToken;
  }

  if (!secret.oauthRefreshToken) {
    if (!forceRefresh && secret.oauthAccessToken) {
      return secret.oauthAccessToken;
    }
    throw new SmtpServiceError(
      'Gmail OAuth refresh token is missing or expired. Reconnect this mailbox via Google OAuth.',
      401,
    );
  }

  const inflightKey = `${workspaceId}:${accountId}`;
  const existingRefresh = inFlightTokenRefreshes.get(inflightKey);
  if (existingRefresh) {
    return existingRefresh;
  }

  const refreshTask = (async () => {
    try {
      const refreshed = await refreshGoogleAccessToken(secret.oauthRefreshToken!);
      const latestMap = loadWorkspaceSmtpMap(workspaceId);
      const current = latestMap.get(accountId);
      if (current) {
        latestMap.set(accountId, {
          ...current,
          oauthAccessToken: refreshed.accessToken,
          oauthExpiresAt: refreshed.expiresAt,
          ...(refreshed.refreshToken ? { oauthRefreshToken: refreshed.refreshToken } : {}),
          ...(refreshed.scope ? { oauthScope: refreshed.scope } : {}),
        });
        persistWorkspaceSmtpMap(workspaceId, latestMap);
      }
      return refreshed.accessToken;
    } catch (err: unknown) {
      if (err instanceof GoogleHttpError && err.status === 401) {
        throw new SmtpServiceError(err.message, 401);
      }
      throw new SmtpServiceError(
        err instanceof Error ? err.message : 'Unable to refresh Gmail OAuth access token.',
        502,
      );
    } finally {
      inFlightTokenRefreshes.delete(inflightKey);
    }
  })();

  inFlightTokenRefreshes.set(inflightKey, refreshTask);
  return refreshTask;
}

export async function verifyAndSaveSmtpAccount(params: {
  workspaceId: string;
  accountId?: string;
  email: string;
  displayName?: string;
  password: string;
  provider?: SmtpProviderType;
  smtpHost?: string;
  smtpPort?: number;
  imapHost?: string;
  imapPort?: number;
}): Promise<{
  accountId: string;
  email: string;
  displayName: string;
  provider: SmtpProviderType;
  smtpHost: string;
  smtpPort: number;
  imapHost?: string;
  imapPort?: number;
  imapVerified: boolean;
}> {
  if (!params.workspaceId || !isValidSafeId(params.workspaceId)) {
    throw new SmtpServiceError('Workspace context is required.', 401);
  }

  const email = String(params.email || '').trim().toLowerCase();
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new SmtpServiceError('Enter a valid sender email address.', 400);
  }

  const rawPassword = String(params.password || '');
  if (!rawPassword.trim()) {
    throw new SmtpServiceError('App Password or SMTP password is required.', 400);
  }

  const rawSmtpHost = String(params.smtpHost || 'smtp.gmail.com').trim().toLowerCase();
  const smtpHost = await validatePublicMailHost(rawSmtpHost, 'SMTP');
  const smtpPort = Number(params.smtpPort) || 465;
  if (!ALLOWED_SMTP_PORTS.has(smtpPort)) {
    throw new SmtpServiceError('SMTP port must be 465, 587, or 2525.', 400);
  }

  const provider: SmtpProviderType =
    params.provider ?? (smtpHost === 'smtp.gmail.com' ? 'gmail_app_password' : 'custom_smtp');

  const normalizedPassword =
    provider === 'gmail_app_password' || smtpHost === 'smtp.gmail.com'
      ? rawPassword.replace(/\s+/g, '')
      : rawPassword;

  let imapHost: string | undefined;
  let imapPort: number | undefined;
  if (params.imapHost && String(params.imapHost).trim()) {
    imapHost = await validatePublicMailHost(String(params.imapHost), 'IMAP');
    imapPort = Number(params.imapPort) || 993;
    if (!ALLOWED_IMAP_PORTS.has(imapPort)) {
      throw new SmtpServiceError('IMAP port must be 993 or 143.', 400);
    }
  } else if (smtpHost === 'smtp.gmail.com') {
    imapHost = await validatePublicMailHost('imap.gmail.com', 'IMAP');
    imapPort = 993;
  }

  const smtpSecure = smtpPort === 465;
  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    auth: {
      user: email,
      pass: normalizedPassword,
    },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 15000,
  });

  try {
    await transporter.verify();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'SMTP verification failed.';
    if (/invalid login|auth|535|credentials|username and password/i.test(msg)) {
      throw new SmtpServiceError(
        smtpHost === 'smtp.gmail.com'
          ? 'Gmail rejected the login. Make sure 2-Step Verification is enabled and use a 16-character Google App Password (not your regular Gmail password).'
          : `SMTP authentication failed: ${msg}`,
        401,
      );
    }
    if (/etimedout|econnrefused|greeting never received|socket|timeout|enetunreach/i.test(msg)) {
      throw new SmtpServiceError(
        `SMTP connection timed out (${smtpHost}:${smtpPort}). Outbound SMTP ports are often blocked on Render free tier—use "Gmail OAuth (HTTPS)" instead.`,
        400,
      );
    }
    throw new SmtpServiceError(`SMTP connection error: ${msg}`, 400);
  }

  let imapVerified = false;
  if (imapHost && imapPort) {
    const client = new ImapFlow({
      host: imapHost,
      port: imapPort,
      secure: imapPort === 993,
      auth: {
        user: email,
        pass: normalizedPassword,
      },
      logger: false,
    });
    try {
      await client.connect();
      imapVerified = true;
      await client.logout();
    } catch (err: unknown) {
      try {
        client.close();
      } catch {
        // ignore
      }
      const msg = err instanceof Error ? err.message : 'IMAP verification failed.';
      throw new SmtpServiceError(
        `SMTP verified, but IMAP inbox sync login failed (${imapHost}:${imapPort}): ${msg}. Ensure IMAP is enabled or clear IMAP host to connect send-only.`,
        401,
      );
    }
  }

  const accountId =
    params.accountId?.trim() ||
    `smtp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const displayName = String(params.displayName || '').trim() || email.split('@')[0] || 'Sender';

  const map = loadWorkspaceSmtpMap(params.workspaceId);
  map.set(accountId, {
    accountId,
    workspaceId: params.workspaceId,
    email,
    displayName,
    provider,
    smtpHost,
    smtpPort,
    smtpSecure,
    imapHost,
    imapPort,
    imapSecure: imapPort === 993,
    username: email,
    password: normalizedPassword,
    connectedAt: new Date().toISOString(),
  });
  persistWorkspaceSmtpMap(params.workspaceId, map);

  return {
    accountId,
    email,
    displayName,
    provider,
    smtpHost,
    smtpPort,
    imapHost,
    imapPort,
    imapVerified,
  };
}

export async function sendViaSmtpAccount(params: {
  workspaceId: string;
  accountId: string;
  senderEmail?: string;
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  listUnsubscribeUrl?: string;
}): Promise<{ id: string; threadId: string }> {
  const map = loadWorkspaceSmtpMap(params.workspaceId);
  let secret = map.get(params.accountId);
  if (!secret && params.senderEmail) {
    const emailLower = params.senderEmail.trim().toLowerCase();
    secret = Array.from(map.values()).find((s) => s.email.toLowerCase() === emailLower);
  }
  if (!secret) {
    const allSecrets = Array.from(map.values());
    if (allSecrets.length > 0) {
      secret = allSecrets.find((s) => s.provider === 'gmail_oauth') ?? allSecrets[0];
    }
  }
  if (!secret) {
    throw new SmtpServiceError(
      'Sender mailbox authorization not found on this server. Reconnect your mailbox in Senders.',
      401,
    );
  }

  const safeTo = sanitizeHeaderValue(params.to);
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(safeTo)) {
    throw new SmtpServiceError('Invalid recipient email address.', 400);
  }

  const safeSubject = sanitizeHeaderValue(params.subject);
  const safeFromName = sanitizeHeaderValue(secret.displayName);
  const safeReplyTo = params.inReplyTo ? sanitizeHeaderValue(params.inReplyTo) : undefined;
  const rawUnsub = params.listUnsubscribeUrl ? sanitizeHeaderValue(params.listUnsubscribeUrl).trim() : '';
  const isMailtoUnsub = /^mailto:[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\?[^\s<>]+)?$/i.test(rawUnsub);
  const isHttpUnsub = /^https?:\/\/[^\s<>]+$/i.test(rawUnsub);
  const safeUnsubUrl = isMailtoUnsub || isHttpUnsub ? rawUnsub : undefined;
  const formattedFrom = safeFromName
    ? `"${safeFromName.replace(/"/g, '')}" <${secret.email}>`
    : secret.email;

  if (secret.provider === 'gmail_oauth') {
    const rawMime = await buildRfc2822MimeMessage({
      from: formattedFrom,
      to: safeTo,
      subject: safeSubject,
      text: String(params.body),
      inReplyTo: safeReplyTo,
      references: safeReplyTo,
      listUnsubscribeUrl: safeUnsubUrl,
      isHttpUnsub,
    });

    const resolvedAccountId = secret.accountId;
    const attemptSend = async (forceRefresh: boolean) => {
      const accessToken = await getValidGmailOAuthAccessToken(
        params.workspaceId,
        resolvedAccountId,
        forceRefresh,
      );
      return sendGmailMessageOverHttps({
        accessToken,
        rawMime,
        threadId: params.threadId,
      });
    };

    try {
      return await attemptSend(false);
    } catch (err: unknown) {
      if (err instanceof GoogleHttpError && err.status === 401) {
        try {
          return await attemptSend(true);
        } catch (retryErr: unknown) {
          const msg =
            retryErr instanceof Error
              ? retryErr.message
              : 'Gmail OAuth authorization expired. Reconnect this mailbox in Senders.';
          throw new SmtpServiceError(
            msg,
            retryErr instanceof SmtpServiceError || retryErr instanceof GoogleHttpError
              ? retryErr.status
              : 401,
          );
        }
      }
      if (err instanceof SmtpServiceError) throw err;
      if (err instanceof GoogleHttpError) {
        throw new SmtpServiceError(err.message, err.status);
      }
      throw new SmtpServiceError(
        err instanceof Error ? err.message : 'Gmail API HTTPS delivery failed.',
        502,
      );
    }
  }

  if (!secret.smtpHost || !secret.username || !secret.password) {
    throw new SmtpServiceError(
      'SMTP credentials missing or incomplete. Reconnect this sender.',
      401,
    );
  }

  const transporter = nodemailer.createTransport({
    host: secret.smtpHost,
    port: secret.smtpPort || 465,
    secure: secret.smtpSecure ?? (secret.smtpPort || 465) === 465,
    auth: {
      user: secret.username,
      pass: secret.password,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  try {
    const info = await transporter.sendMail({
      from: formattedFrom,
      to: safeTo,
      subject: safeSubject,
      text: String(params.body),
      ...(safeUnsubUrl
        ? {
            headers: {
              'List-Unsubscribe': `<${safeUnsubUrl}>`,
              ...(isHttpUnsub ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}),
            },
          }
        : {}),
      ...(safeReplyTo
        ? {
            inReplyTo: safeReplyTo,
            references: safeReplyTo,
          }
        : {}),
    });

    const msgId = String(info.messageId || `smtp_${Date.now()}`);
    return {
      id: msgId,
      threadId: params.threadId || msgId,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'SMTP delivery failed.';
    if (/auth|535|credentials|invalid login/i.test(msg)) {
      throw new SmtpServiceError(`SMTP authentication failed: ${msg}`, 401);
    }
    if (/etimedout|econnrefused|greeting never received|enetunreach/i.test(msg)) {
      throw new SmtpServiceError(
        `SMTP connection timed out (${secret.smtpHost}:${secret.smtpPort || 465}). Outbound SMTP ports may be blocked—connect via Gmail OAuth (HTTPS) instead.`,
        502,
      );
    }
    throw new SmtpServiceError(msg, 502);
  }
}

export async function fetchInboxMessagesViaImap(
  workspaceId: string,
  accountId: string,
  maxResults = 15,
  senderEmailHint?: string,
): Promise<SmtpFetchedMessage[]> {
  const map = loadWorkspaceSmtpMap(workspaceId);
  let secret = map.get(accountId);
  if (!secret && senderEmailHint) {
    const lower = senderEmailHint.trim().toLowerCase();
    secret = Array.from(map.values()).find((s) => s.email.toLowerCase() === lower);
  }
  if (!secret) {
    throw new SmtpServiceError(
      'Sender credentials missing. Reconnect this mailbox in Senders.',
      401,
    );
  }

  const resolvedAccountId = secret.accountId;
  if (secret.provider === 'gmail_oauth') {
    const attemptFetch = async (forceRefresh: boolean) => {
      const accessToken = await getValidGmailOAuthAccessToken(
        workspaceId,
        resolvedAccountId,
        forceRefresh,
      );
      return fetchGmailInboxAndSentOverHttps({
        accessToken,
        accountId: resolvedAccountId,
        accountEmail: secret.email,
        displayName: secret.displayName,
        maxResults,
      });
    };

    try {
      return await attemptFetch(false);
    } catch (err: unknown) {
      if (err instanceof GoogleHttpError && err.status === 401) {
        try {
          return await attemptFetch(true);
        } catch (retryErr: unknown) {
          throw new SmtpServiceError(
            retryErr instanceof Error ? retryErr.message : 'Gmail OAuth sync unauthorized.',
            retryErr instanceof SmtpServiceError || retryErr instanceof GoogleHttpError
              ? retryErr.status
              : 401,
          );
        }
      }
      if (err instanceof SmtpServiceError) throw err;
      if (err instanceof GoogleHttpError) {
        throw new SmtpServiceError(err.message, err.status);
      }
      throw new SmtpServiceError(
        err instanceof Error ? err.message : 'Gmail API HTTPS sync failed.',
        502,
      );
    }
  }

  if (!secret.imapHost || !secret.imapPort || !secret.username || !secret.password) {
    return [];
  }

  const client = new ImapFlow({
    host: secret.imapHost,
    port: secret.imapPort,
    secure: secret.imapSecure ?? secret.imapPort === 993,
    auth: {
      user: secret.username,
      pass: secret.password,
    },
    logger: false,
  });

  const inboxMessages: SmtpFetchedMessage[] = [];
  const sentMessages: SmtpFetchedMessage[] = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const total = client.mailbox && typeof client.mailbox === 'object' ? client.mailbox.exists || 0 : 0;
      if (total > 0) {
        const startSeq = Math.max(1, total - Math.min(25, Math.max(1, maxResults)) + 1);
        const range = `${startSeq}:${total}`;

        for await (const msg of client.fetch(range, {
          uid: true,
          flags: true,
          envelope: true,
          source: true,
          internalDate: true,
        })) {
          try {
            const parsed = msg.source ? await simpleParser(msg.source) : null;
            const fromObj = parsed?.from?.value?.[0] ?? msg.envelope?.from?.[0];
            const fromEmail = String(fromObj?.address || '').trim().toLowerCase();
            if (!fromEmail || fromEmail === secret.email.toLowerCase()) {
              continue;
            }

            const rawSubject = String(parsed?.subject || msg.envelope?.subject || '(No Subject)').trim();
            if (rawSubject.includes('[DMail-Warmup]')) {
              continue;
            }
            const fromName = String(fromObj?.name || fromEmail.split('@')[0] || 'Prospect').trim();
            const subject = rawSubject;
            const textBody =
              String(parsed?.text || '').trim() ||
              (typeof parsed?.html === 'string'
                ? parsed.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                : '');
            const messageIdHeader = String(parsed?.messageId || msg.envelope?.messageId || '');
            const inReplyTo = parsed?.inReplyTo ? String(parsed.inReplyTo) : '';
            const refs = Array.isArray(parsed?.references)
              ? parsed.references[0]
              : typeof parsed?.references === 'string'
                ? parsed.references.split(/\s+/)[0]
                : '';
            const threadId = String(refs || inReplyTo || messageIdHeader || `imap_${msg.uid}`);
            const unread = !(msg.flags && msg.flags.has('\\Seen'));
            const dateIso = parsed?.date
              ? parsed.date.toISOString()
              : msg.internalDate
                ? new Date(msg.internalDate).toISOString()
                : new Date().toISOString();

            inboxMessages.push({
              id: `imap_${accountId}_${msg.uid}`,
              threadId,
              folder: 'inbox',
              fromName,
              fromEmail,
              subject,
              date: dateIso,
              messageIdHeader,
              snippet: textBody.slice(0, 160),
              body: textBody || subject,
              unread,
            });
          } catch {
            // Skip malformed single MIME message
          }
        }
      }
    } finally {
      lock.release();
    }

    try {
      const boxes = await client.list();
      const sentBox =
        boxes.find((b) => b.specialUse === '\\Sent') ??
        boxes.find((b) => /^(sent|sent items|sent messages|\[gmail\]\/sent mail)$/i.test(b.path || b.name || ''));

      if (sentBox?.path) {
        const sentLock = await client.getMailboxLock(sentBox.path);
        try {
          const totalSent = client.mailbox && typeof client.mailbox === 'object' ? client.mailbox.exists || 0 : 0;
          if (totalSent > 0) {
            const startSeq = Math.max(1, totalSent - Math.min(25, Math.max(1, maxResults)) + 1);
            const range = `${startSeq}:${totalSent}`;

            for await (const msg of client.fetch(range, {
              uid: true,
              envelope: true,
              source: true,
              internalDate: true,
            })) {
              try {
                const parsed = msg.source ? await simpleParser(msg.source) : null;
                const toVal = parsed?.to;
                const toFirst = Array.isArray(toVal) ? toVal[0]?.value?.[0] : toVal?.value?.[0];
                const toObj = toFirst ?? msg.envelope?.to?.[0];
                const toEmail = String(toObj?.address || '').trim().toLowerCase();
                if (!toEmail) continue;

                const toName = String(toObj?.name || toEmail.split('@')[0] || 'Recipient').trim();
                const subject = String(parsed?.subject || msg.envelope?.subject || '(No Subject)').trim();
                const textBody =
                  String(parsed?.text || '').trim() ||
                  (typeof parsed?.html === 'string'
                    ? parsed.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                    : '');
                const messageIdHeader = String(parsed?.messageId || msg.envelope?.messageId || '');
                const inReplyTo = parsed?.inReplyTo ? String(parsed.inReplyTo) : '';
                const refs = Array.isArray(parsed?.references)
                  ? parsed.references[0]
                  : typeof parsed?.references === 'string'
                    ? parsed.references.split(/\s+/)[0]
                    : '';
                const threadId = String(refs || inReplyTo || messageIdHeader || `imap_sent_${msg.uid}`);
                const dateIso = parsed?.date
                  ? parsed.date.toISOString()
                  : msg.internalDate
                    ? new Date(msg.internalDate).toISOString()
                    : new Date().toISOString();

                sentMessages.push({
                  id: `imap_sent_${accountId}_${msg.uid}`,
                  threadId,
                  folder: 'sent',
                  fromName: secret.displayName,
                  fromEmail: secret.email,
                  toName,
                  toEmail,
                  subject,
                  date: dateIso,
                  messageIdHeader,
                  snippet: textBody.slice(0, 160),
                  body: textBody || subject,
                  unread: false,
                });
              } catch {
                // Skip malformed sent message
              }
            }
          }
        } finally {
          sentLock.release();
        }
      }
    } catch {
      // Sent folder unavailable
    }

    await client.logout();
  } catch (err: unknown) {
    try {
      client.close();
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : 'IMAP sync failed.';
    if (/auth|credentials|535|authenticationfailed/i.test(msg)) {
      throw new SmtpServiceError(`IMAP authentication failed: ${msg}`, 401);
    }
    throw new SmtpServiceError(msg, 502);
  }

  return [
    ...inboxMessages.reverse().slice(0, maxResults),
    ...sentMessages.reverse().slice(0, maxResults),
  ];
}
