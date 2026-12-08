import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

const gravatarHashCache = new Map<string, string>();

async function getSha256Hex(value: string): Promise<string> {
  const clean = value.trim().toLowerCase();
  if (!clean) return '';
  const cached = gravatarHashCache.get(clean);
  if (cached) return cached;
  if (typeof window === 'undefined' || !window.crypto?.subtle) return '';
  const buf = new TextEncoder().encode(clean);
  const digest = await window.crypto.subtle.digest('SHA-256', buf);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  gravatarHashCache.set(clean, hex);
  return hex;
}

export function resolveSenderAvatarUrl(
  email: string | undefined,
  accounts: Array<{ email: string; displayName?: string; avatarUrl?: string }>,
  currentUser?: { email?: string; name?: string; photoUrl?: string } | null,
): string | undefined {
  const lower = (email || '').trim().toLowerCase();
  if (!lower) return undefined;
  const matched = accounts.find((a) => a.email.toLowerCase() === lower);
  if (matched?.avatarUrl?.trim()) return matched.avatarUrl.trim();
  if (currentUser?.photoUrl?.trim()) {
    if (currentUser.email?.toLowerCase() === lower) {
      return currentUser.photoUrl.trim();
    }
    if (
      matched?.displayName &&
      currentUser.name &&
      matched.displayName.trim().toLowerCase() === currentUser.name.trim().toLowerCase()
    ) {
      return currentUser.photoUrl.trim();
    }
  }
  return undefined;
}

export function getCompanyDomain(website?: string, email?: string): string {
  const raw = (website || '').trim().replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase();
  if (raw && raw.includes('.')) return raw.replace(/^www\./, '');
  const fromEmail = (email || '').split('@')[1]?.toLowerCase() || '';
  return fromEmail;
}

export function getCompanyInitials(company?: string, email?: string): string {
  const clean = (company || '').replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
  if (clean) {
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0][0]}${words[1][0]}`.toUpperCase();
    }
    return words[0].slice(0, 2).toUpperCase();
  }
  const domain = (email || '').split('@')[1] || 'DM';
  return domain.slice(0, 2).toUpperCase();
}

export function getContactInitials(name?: string, email?: string): string {
  const clean = (name || '').trim();
  if (clean) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (email || 'U').slice(0, 2).toUpperCase();
}

const TILE_PALETTE = [
  { bg: 'bg-[#1a1f16]', border: 'border-[#c6f432]/25', text: 'text-[#c6f432]' },
  { bg: 'bg-[#171d26]', border: 'border-sky-400/25', text: 'text-sky-300' },
  { bg: 'bg-[#211b15]', border: 'border-[#f2b33d]/25', text: 'text-[#f2b33d]' },
  { bg: 'bg-[#1c1824]', border: 'border-violet-400/25', text: 'text-violet-300' },
  { bg: 'bg-[#162020]', border: 'border-teal-400/25', text: 'text-teal-300' },
];

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function CompanyLogoTile({
  company,
  website,
  email,
  size = 'md',
}: {
  company?: string;
  website?: string;
  email?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const domain = getCompanyDomain(website, email);
  const displayKey = domain || company || 'dmail';
  const initials = getCompanyInitials(company, email);
  const tone = TILE_PALETTE[hashString(displayKey) % TILE_PALETTE.length];
  const dims =
    size === 'sm'
      ? 'w-6 h-6 text-[10px] rounded-md'
      : size === 'lg'
        ? 'w-9 h-9 text-xs rounded-lg'
        : 'w-7 h-7 text-[11px] rounded-md';

  const canTryFavicon = Boolean(domain && domain.includes('.') && !FREE_EMAIL_DOMAINS.has(domain));
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [domain]);

  if (canTryFavicon && !logoFailed) {
    return (
      <span
        className={`${dims} bg-[#17191d] border border-[#2c2f35] inline-flex items-center justify-center shrink-0 overflow-hidden p-1 select-none`}
        title={domain}
      >
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`}
          alt={company || domain}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setLogoFailed(true)}
          className="w-full h-full object-contain rounded-[2px]"
        />
      </span>
    );
  }

  return (
    <span
      className={`${dims} ${tone.bg} border ${tone.border} ${tone.text} font-mono font-semibold inline-flex items-center justify-center shrink-0 select-none tracking-tight`}
      title={displayKey}
    >
      {initials}
    </span>
  );
}

export function ContactAvatar({
  name,
  email,
  avatarUrl,
  size = 'md',
}: {
  name?: string;
  email?: string;
  avatarUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const initials = getContactInitials(name, email);
  const dims =
    size === 'xs'
      ? 'w-5 h-5 text-[9px]'
      : size === 'sm'
        ? 'w-6 h-6 text-[10px]'
        : size === 'lg'
          ? 'w-9 h-9 text-xs'
          : 'w-8 h-8 text-xs';

  const [gravatarUrl, setGravatarUrl] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    let cancelled = false;
    if (avatarUrl?.trim()) {
      setGravatarUrl(null);
      return;
    }
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setGravatarUrl(null);
      return;
    }
    void getSha256Hex(cleanEmail).then((hash) => {
      if (!cancelled && hash) {
        setGravatarUrl(`https://www.gravatar.com/avatar/${hash}?s=96&d=404`);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [avatarUrl, email]);

  const resolvedSrc = !imgFailed ? (avatarUrl?.trim() || gravatarUrl) : null;
  const tone = TILE_PALETTE[hashString(email || name || 'dmail') % TILE_PALETTE.length];

  if (resolvedSrc) {
    return (
      <span
        className={`${dims} rounded-full bg-[#1d2026] border border-[#2c2f35] inline-flex items-center justify-center shrink-0 overflow-hidden select-none`}
        title={name || email}
      >
        <img
          src={resolvedSrc}
          alt={name || email || 'Avatar'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      </span>
    );
  }

  return (
    <span
      className={`${dims} rounded-full ${tone.bg} border ${tone.border} ${tone.text} font-semibold inline-flex items-center justify-center shrink-0 select-none`}
      title={name || email}
    >
      {initials}
    </span>
  );
}

export function HealthBars({
  score,
  bars = 10,
  warn = false,
}: {
  score: number;
  bars?: number;
  warn?: boolean;
}) {
  const filled = Math.round((Math.min(100, Math.max(0, score)) / 100) * bars);
  const fillClass = warn ? 'bg-[#f2b33d]' : 'bg-[#c6f432]';
  return (
    <span className="inline-flex items-center gap-[2px]" title={`${Math.round(score)}%`}>
      {Array.from({ length: bars }).map((_, idx) => (
        <span
          key={idx}
          className={`w-[3px] h-[11px] rounded-[1px] ${
            idx < filled ? fillClass : 'bg-[#252830]'
          }`}
        />
      ))}
    </span>
  );
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (Number.isNaN(diffSec)) return '';
  if (diffSec < 45) return 'Just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    let readable = error.message || 'An unexpected console error occurred.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string; path?: string };
      if (parsed?.error) {
        readable = `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
      }
    } catch {
      // Plain error string
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Dmail ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0b0c0e] text-[#e8e9eb] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl bg-[#121316] border border-[#23262b] p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-[#f2b33d]">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-base font-semibold tracking-tight">Console encountered an error</h2>
            </div>
            <p className="text-xs text-[#8a8f98] leading-relaxed break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#c6f432] text-[#0b0c0e] text-xs font-semibold hover:brightness-105"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reload console view
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
