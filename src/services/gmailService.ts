// Universal Email Transport (Gmail OAuth HTTPS + App Password / Custom SMTP + IMAP) adapter.
// Credentials and OAuth tokens are encrypted at rest on the server via AES-256-GCM.
import { authFetch } from './sessionAuth';

export type ActiveSenderProvider = 'gmail_oauth' | 'gmail_app_password' | 'custom_smtp';

const activeSmtpAccounts = new Map<string, ActiveSenderProvider>();

export function markSmtpAccountActive(
  accountId: string,
  provider: ActiveSenderProvider = 'gmail_app_password',
): void {
  activeSmtpAccounts.set(accountId, provider);
}

export function hasAccountAccessToken(accountId: string): boolean {
  return activeSmtpAccounts.has(accountId);
}

export function clearAccountAccessToken(accountId: string): void {
  const hadSmtp = activeSmtpAccounts.delete(accountId);
  if (hadSmtp || accountId.startsWith('smtp_') || accountId.startsWith('gmail_') || accountId.startsWith('acc_')) {
    void authFetch(`/api/smtp/credentials/${encodeURIComponent(accountId)}`, { method: 'DELETE' }).catch(() => {});
  }
}

export async function syncSmtpStatusFromServer(
  accounts: Array<{ id: string; provider: string }>,
): Promise<void> {
  try {
    const res = await authFetch('/api/smtp/status');
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    const activeIds = new Set<string>(Array.isArray(data?.activeAccountIds) ? data.activeAccountIds : []);
    for (const acc of accounts) {
      if (
        acc.provider === 'gmail_oauth' ||
        acc.provider === 'gmail_app_password' ||
        acc.provider === 'custom_smtp'
      ) {
        if (activeIds.has(acc.id)) {
          activeSmtpAccounts.set(acc.id, acc.provider);
        } else {
          activeSmtpAccounts.delete(acc.id);
        }
      } else {
        activeSmtpAccounts.delete(acc.id);
      }
    }
  } catch {
    // ignore transient sync error
  }
}

export async function getGmailOAuthUrlApi(params?: {
  displayName?: string;
  avatarUrl?: string;
  dailyLimit?: number;
  loginHint?: string;
}): Promise<string> {
  const qs = new URLSearchParams();
  qs.set('origin', window.location.origin);
  if (params?.displayName?.trim()) qs.set('displayName', params.displayName.trim());
  if (params?.avatarUrl?.trim()) qs.set('avatarUrl', params.avatarUrl.trim());
  if (params?.dailyLimit) qs.set('dailyLimit', String(params.dailyLimit));
  if (params?.loginHint?.trim()) qs.set('loginHint', params.loginHint.trim());

  const res = await authFetch(`/api/oauth/gmail/url?${qs.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new GmailApiError(
      data?.error || `Failed to start Gmail OAuth (${res.status}).`,
      res.status,
    );
  }
  const url = String(data.url);
  if (url.includes('gmail_connected=')) {
    window.location.assign(url);
    return url;
  }
  return url;
}

export async function connectSmtpAccountApi(params: {
  accountId?: string;
  email: string;
  displayName?: string;
  password: string;
  provider?: 'gmail_app_password' | 'custom_smtp';
  smtpHost?: string;
  smtpPort?: number;
  imapHost?: string;
  imapPort?: number;
}): Promise<{
  accountId: string;
  email: string;
  displayName: string;
  provider: 'gmail_app_password' | 'custom_smtp';
  smtpHost: string;
  smtpPort: number;
  imapHost?: string;
  imapPort?: number;
  imapVerified: boolean;
}> {
  const res = await authFetch('/api/smtp/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new GmailApiError(data?.error || `Failed to verify SMTP/IMAP credentials (${res.status}).`, res.status);
  }
  markSmtpAccountActive(data.accountId, data.provider);
  return data;
}

export class GmailApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
