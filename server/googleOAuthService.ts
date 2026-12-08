import type { Request } from 'express';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { SmtpFetchedMessage } from './smtpService.ts';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export const GOOGLE_LOGIN_SCOPES = ['openid', 'email', 'profile'];
export const GMAIL_SENDER_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
];

export class GoogleHttpError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getGoogleClientId(): string {
  return process.env.GOOGLE_CLIENT_ID?.trim() || '';
}

export function getGoogleClientSecret(): string {
  return process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(getGoogleClientId() && getGoogleClientSecret());
}

export function resolveGoogleRedirectUri(req: Request, preferredOrigin?: string): string {
  const configured = process.env.GOOGLE_REDIRECT_URI?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (preferredOrigin && /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(preferredOrigin.trim())) {
    return `${preferredOrigin.trim().replace(/\/+$/, '')}/api/auth/callback/google`;
  }
  const protoHeader = req.header('x-forwarded-proto');
  const proto = protoHeader
    ? protoHeader.split(',')[0].trim()
    : req.protocol || 'http';
  const hostHeader = req.header('x-forwarded-host') || req.get('host');
  if (hostHeader) {
    const host = hostHeader.split(',')[0].trim();
    return `${proto}://${host}/api/auth/callback/google`;
  }
  const appUrl = process.env.APP_URL?.trim() || process.env.RENDER_EXTERNAL_URL?.trim();
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    return `${appUrl.replace(/\/+$/, '')}/api/auth/callback/google`;
  }
  return `${proto}://localhost:3000/api/auth/callback/google`;
}

export function buildGoogleLoginAuthUrl(params: {
  redirectUri: string;
  state: string;
  loginHint?: string;
}): string {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new GoogleHttpError('GOOGLE_CLIENT_ID is not configured on the server.', 500);
  }
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_LOGIN_SCOPES.join(' '));
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', params.state);
  if (params.loginHint) {
    url.searchParams.set('login_hint', params.loginHint);
  }
  return url.toString();
}

export function buildGmailSenderAuthUrl(params: {
  redirectUri: string;
  state: string;
  loginHint?: string;
}): string {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new GoogleHttpError('GOOGLE_CLIENT_ID is not configured on the server.', 500);
  }
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_SENDER_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('state', params.state);
  if (params.loginHint) {
    url.searchParams.set('login_hint', params.loginHint);
  }
  return url.toString();
}

export interface GoogleTokenExchangeResult {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
  scope: string;
  tokenType: string;
}

export async function exchangeGoogleCodeForTokens(params: {
  code: string;
  redirectUri: string;
}): Promise<GoogleTokenExchangeResult> {
  const clientId = getGoogleClientId();
  const clientSecret = getGoogleClientSecret();
  if (!clientId || !clientSecret) {
    throw new GoogleHttpError(
      'Google OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) are not configured on the server.',
      500,
    );
  }

  const body = new URLSearchParams({
    code: params.code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
  });

  const resp = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
  };

  if (!resp.ok || !data.access_token) {
    const errMsg =
      data.error_description || data.error || `Google token exchange failed (HTTP ${resp.status}).`;
    throw new GoogleHttpError(errMsg, resp.status >= 400 ? resp.status : 400, data.error);
  }

  const expiresInSec = Math.max(60, Number(data.expires_in) || 3599);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + expiresInSec * 1000).toISOString(),
    scope: data.scope || '',
    tokenType: data.token_type || 'Bearer',
  };
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
  scope?: string;
}> {
  const clientId = getGoogleClientId();
  const clientSecret = getGoogleClientSecret();
  if (!clientId || !clientSecret) {
    throw new GoogleHttpError(
      'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET must be configured to refresh Gmail OAuth tokens.',
      500,
    );
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const resp = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!resp.ok || !data.access_token) {
    const code = data.error || '';
    const desc =
      data.error_description ||
      data.error ||
      `Google refresh token request failed (HTTP ${resp.status}).`;
    const isRevoked = code === 'invalid_grant' || resp.status === 400 || resp.status === 401;
    throw new GoogleHttpError(
      isRevoked
        ? `Gmail OAuth access expired or was revoked (${desc}). Reconnect this mailbox in Senders.`
        : desc,
      isRevoked ? 401 : 502,
      code,
    );
  }

  const expiresInSec = Math.max(60, Number(data.expires_in) || 3599);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + expiresInSec * 1000).toISOString(),
    scope: data.scope,
  };
}

export interface GoogleUserProfileInfo {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture?: string;
}

export async function fetchGoogleUserInfo(accessToken: string): Promise<GoogleUserProfileInfo> {
  const resp = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(12000),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
    error?: { message?: string } | string;
  };
  if (!resp.ok || !data.email) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : data.error?.message || `Failed to load Google profile (HTTP ${resp.status}).`;
    throw new GoogleHttpError(msg, resp.status === 401 ? 401 : 502);
  }

  const email = data.email.trim().toLowerCase();
  if (data.email_verified === false) {
    throw new GoogleHttpError('Your Google account email must be verified before signing in.', 403);
  }

  return {
    sub: String(data.sub || ''),
    email,
    emailVerified: true,
    name: String(data.name || email.split('@')[0] || 'User').trim(),
    picture: typeof data.picture === 'string' ? data.picture : undefined,
  };
}

export async function buildRfc2822MimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  listUnsubscribeUrl?: string;
  isHttpUnsub?: boolean;
}): Promise<Buffer> {
  const headers: Record<string, string> = {};
  if (params.listUnsubscribeUrl) {
    headers['List-Unsubscribe'] = `<${params.listUnsubscribeUrl}>`;
    if (params.isHttpUnsub) {
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }
  }

  const composer = new MailComposer({
    from: params.from,
    to: params.to,
    subject: params.subject,
    text: params.text,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(params.inReplyTo
      ? {
          inReplyTo: params.inReplyTo,
          references: params.references || params.inReplyTo,
        }
      : {}),
  });

  return new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((err, message) => {
      if (err || !message) {
        reject(err || new Error('Failed to compile MIME message.'));
      } else {
        resolve(message);
      }
    });
  });
}

export async function sendGmailMessageOverHttps(params: {
  accessToken: string;
  rawMime: Buffer;
  threadId?: string;
}): Promise<{ id: string; threadId: string }> {
  const payload: { raw: string; threadId?: string } = {
    raw: params.rawMime.toString('base64url'),
  };
  if (params.threadId && /^[0-9a-f]{8,32}$/i.test(params.threadId.trim())) {
    payload.threadId = params.threadId.trim();
  }

  const resp = await fetch(`${GMAIL_API_BASE}/messages/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    id?: string;
    threadId?: string;
    error?: { code?: number; message?: string; status?: string };
  };

  if (!resp.ok || !data.id) {
    const msg = data.error?.message || `Gmail API send failed (HTTP ${resp.status}).`;
    const status = resp.status === 401 || resp.status === 403 ? resp.status : 502;
    throw new GoogleHttpError(msg, status, data.error?.status);
  }

  return {
    id: data.id,
    threadId: data.threadId || params.threadId || data.id,
  };
}

interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string; size?: number };
  headers?: Array<{ name?: string; value?: string }>;
  parts?: GmailMessagePart[];
}

interface GmailMessageResource {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

function decodeBase64UrlText(encoded?: string): string {
  if (!encoded) return '';
  try {
    return Buffer.from(encoded, 'base64url').toString('utf-8');
  } catch {
    return '';
  }
}

function extractBodyFromPayload(part?: GmailMessagePart): { text: string; html: string } {
  if (!part) return { text: '', html: '' };
  let text = '';
  let html = '';

  const mime = (part.mimeType || '').toLowerCase();
  if (mime === 'text/plain' && part.body?.data) {
    text = decodeBase64UrlText(part.body.data);
  } else if (mime === 'text/html' && part.body?.data) {
    html = decodeBase64UrlText(part.body.data);
  } else if (part.body?.data && !part.parts?.length) {
    text = decodeBase64UrlText(part.body.data);
  }

  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const sub = extractBodyFromPayload(child);
      if (!text && sub.text) text = sub.text;
      if (!html && sub.html) html = sub.html;
    }
  }
  return { text, html };
}

function getHeaderValue(headers: Array<{ name?: string; value?: string }> | undefined, target: string): string {
  if (!headers) return '';
  const lower = target.toLowerCase();
  return headers.find((h) => (h.name || '').toLowerCase() === lower)?.value || '';
}

function parseEmailAddressHeader(raw: string): { name: string; email: string } {
  const clean = String(raw || '').trim();
  const angleMatch = clean.match(/^(?:"?([^"<]*)"?\s*)?<([^<>@\s]+@[^<>@\s]+)>/);
  if (angleMatch) {
    const email = angleMatch[2].trim().toLowerCase();
    const name = (angleMatch[1] || '').trim().replace(/^"|"$/g, '') || email.split('@')[0] || 'Contact';
    return { name, email };
  }
  const bareMatch = clean.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (bareMatch) {
    const email = bareMatch[0].toLowerCase();
    return { name: email.split('@')[0] || 'Contact', email };
  }
  return { name: '', email: '' };
}

async function fetchGmailMessagesByLabel(params: {
  accessToken: string;
  labelId: 'INBOX' | 'SENT';
  maxResults: number;
}): Promise<GmailMessageResource[]> {
  const listUrl = new URL(`${GMAIL_API_BASE}/messages`);
  listUrl.searchParams.set('labelIds', params.labelId);
  listUrl.searchParams.set('maxResults', String(Math.min(25, Math.max(1, params.maxResults))));
  listUrl.searchParams.set('q', '-subject:"[DMail-Warmup]"');

  const listResp = await fetch(listUrl.toString(), {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(15000),
  });

  const listData = (await listResp.json().catch(() => ({}))) as {
    messages?: Array<{ id: string }>;
    error?: { message?: string; status?: string };
  };

  if (!listResp.ok) {
    const msg = listData.error?.message || `Gmail API list failed (HTTP ${listResp.status}).`;
    throw new GoogleHttpError(msg, listResp.status === 401 || listResp.status === 403 ? listResp.status : 502);
  }

  const refs = Array.isArray(listData.messages) ? listData.messages.slice(0, params.maxResults) : [];
  if (refs.length === 0) return [];

  const results: GmailMessageResource[] = [];
  const batchSize = 5;
  for (let i = 0; i < refs.length; i += batchSize) {
    const chunk = refs.slice(i, i + batchSize);
    const fetched = await Promise.all(
      chunk.map(async (ref) => {
        const msgUrl = `${GMAIL_API_BASE}/messages/${encodeURIComponent(ref.id)}?format=full`;
        const resp = await fetch(msgUrl, {
          headers: { Authorization: `Bearer ${params.accessToken}` },
          signal: AbortSignal.timeout(15000),
        });
        if (!resp.ok) {
          if (resp.status === 401 || resp.status === 403) {
            const errJson = (await resp.json().catch(() => ({}))) as {
              error?: { message?: string };
            };
            throw new GoogleHttpError(
              errJson.error?.message || `Gmail API auth error (${resp.status}).`,
              resp.status,
            );
          }
          return null;
        }
        return (await resp.json().catch(() => null)) as GmailMessageResource | null;
      }),
    );
    for (const item of fetched) {
      if (item && item.id) results.push(item);
    }
  }
  return results;
}

export async function fetchGmailInboxAndSentOverHttps(params: {
  accessToken: string;
  accountId: string;
  accountEmail: string;
  displayName: string;
  maxResults?: number;
}): Promise<SmtpFetchedMessage[]> {
  const maxResults = Math.min(25, Math.max(1, params.maxResults ?? 15));
  const [rawInbox, rawSent] = await Promise.all([
    fetchGmailMessagesByLabel({
      accessToken: params.accessToken,
      labelId: 'INBOX',
      maxResults,
    }),
    fetchGmailMessagesByLabel({
      accessToken: params.accessToken,
      labelId: 'SENT',
      maxResults,
    }).catch(() => [] as GmailMessageResource[]),
  ]);

  const selfLower = params.accountEmail.toLowerCase();
  const out: SmtpFetchedMessage[] = [];

  for (const msg of rawInbox) {
    const headers = msg.payload?.headers;
    const fromParsed = parseEmailAddressHeader(getHeaderValue(headers, 'From'));
    if (!fromParsed.email || fromParsed.email === selfLower) continue;

    const subject = getHeaderValue(headers, 'Subject').trim() || '(No Subject)';
    if (subject.includes('[DMail-Warmup]')) continue;

    const { text, html } = extractBodyFromPayload(msg.payload);
    const body =
      text.trim() ||
      (html ? html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '') ||
      String(msg.snippet || subject);
    const messageIdHeader = getHeaderValue(headers, 'Message-ID') || msg.id;
    const dateHeader = getHeaderValue(headers, 'Date');
    const parsedTime = dateHeader ? Date.parse(dateHeader) : NaN;
    const dateIso = Number.isFinite(parsedTime)
      ? new Date(parsedTime).toISOString()
      : msg.internalDate
        ? new Date(Number(msg.internalDate)).toISOString()
        : new Date().toISOString();

    out.push({
      id: `gmail_${params.accountId}_${msg.id}`,
      threadId: msg.threadId || messageIdHeader,
      folder: 'inbox',
      fromName: fromParsed.name,
      fromEmail: fromParsed.email,
      subject,
      date: dateIso,
      messageIdHeader,
      snippet: String(msg.snippet || body).slice(0, 160),
      body,
      unread: Array.isArray(msg.labelIds) ? msg.labelIds.includes('UNREAD') : true,
    });
  }

  for (const msg of rawSent) {
    const headers = msg.payload?.headers;
    const toParsed = parseEmailAddressHeader(getHeaderValue(headers, 'To'));
    if (!toParsed.email) continue;

    const subject = getHeaderValue(headers, 'Subject').trim() || '(No Subject)';
    if (subject.includes('[DMail-Warmup]')) continue;

    const { text, html } = extractBodyFromPayload(msg.payload);
    const body =
      text.trim() ||
      (html ? html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '') ||
      String(msg.snippet || subject);
    const messageIdHeader = getHeaderValue(headers, 'Message-ID') || msg.id;
    const dateHeader = getHeaderValue(headers, 'Date');
    const parsedTime = dateHeader ? Date.parse(dateHeader) : NaN;
    const dateIso = Number.isFinite(parsedTime)
      ? new Date(parsedTime).toISOString()
      : msg.internalDate
        ? new Date(Number(msg.internalDate)).toISOString()
        : new Date().toISOString();

    out.push({
      id: `gmail_sent_${params.accountId}_${msg.id}`,
      threadId: msg.threadId || messageIdHeader,
      folder: 'sent',
      fromName: params.displayName,
      fromEmail: params.accountEmail,
      toName: toParsed.name,
      toEmail: toParsed.email,
      subject,
      date: dateIso,
      messageIdHeader,
      snippet: String(msg.snippet || body).slice(0, 160),
      body,
      unread: false,
    });
  }

  return out;
}
