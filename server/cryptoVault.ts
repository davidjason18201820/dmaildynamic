import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface FirebaseConfigLite {
  projectId?: string;
}

function readFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as FirebaseConfigLite;
      if (parsed.projectId && !parsed.projectId.includes('remixed')) {
        return parsed.projectId.trim();
      }
    }
  } catch {
    // ignore
  }
  return '';
}

const FIREBASE_PROJECT_ID = readFirebaseProjectId();

const DATA_DIR = process.env.DMAIL_DATA_DIR?.trim()
  ? path.resolve(process.env.DMAIL_DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');

function loadOrCreateMasterKeySecret(): string {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const keyFile = path.resolve(DATA_DIR, '.vault-master.key');
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, 'utf-8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(48).toString('base64url');
    fs.writeFileSync(keyFile, generated, { encoding: 'utf-8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(48).toString('base64url');
  }
}

const PERSISTENT_MASTER_SECRET = loadOrCreateMasterKeySecret();

// Read encryption & session signing secrets from process.env with persistent on-disk master key fallback.
const RAW_ENCRYPTION_SECRET = process.env.DMAIL_ENCRYPTION_KEY?.trim() || '';
const MASTER_DERIVED_ENC_KEY: Buffer = crypto.scryptSync(
  PERSISTENT_MASTER_SECRET,
  'dmail-aes256gcm-vault-v1',
  32,
);
const ENCRYPTION_KEY: Buffer = RAW_ENCRYPTION_SECRET
  ? crypto.scryptSync(RAW_ENCRYPTION_SECRET, 'dmail-aes256gcm-vault-v1', 32)
  : MASTER_DERIVED_ENC_KEY;

const RAW_SESSION_SECRET =
  process.env.DMAIL_SESSION_SECRET?.trim() || process.env.SESSION_SECRET?.trim() || '';
const SESSION_SIGNING_KEY: Buffer = crypto.scryptSync(
  RAW_SESSION_SECRET || PERSISTENT_MASTER_SECRET,
  'dmail-session-hmac-v1',
  32,
);

export function hasStaticEnvEncryptionKey(): boolean {
  return Boolean(RAW_ENCRYPTION_SECRET);
}

export function isPersistentEncryptionConfigured(): boolean {
  return Boolean(RAW_ENCRYPTION_SECRET || PERSISTENT_MASTER_SECRET);
}

export function isPersistentSessionConfigured(): boolean {
  return Boolean(RAW_SESSION_SECRET || PERSISTENT_MASTER_SECRET);
}

export function getEncryptionKeyBuf(): Buffer {
  return ENCRYPTION_KEY;
}

export interface EncryptedEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

export function encryptVaultJson(value: unknown): EncryptedEnvelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    data: encrypted.toString('base64url'),
  };
}

function tryDecryptWithKey<T>(env: Partial<EncryptedEnvelope>, key: Buffer): T | null {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(env.iv!, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(env.tag!, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(env.data!, 'base64url')),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

export function decryptVaultJson<T>(envelope: unknown): T | null {
  if (!envelope || typeof envelope !== 'object') return null;
  const env = envelope as Partial<EncryptedEnvelope>;
  if (env.v !== 1 || env.alg !== 'aes-256-gcm' || !env.iv || !env.tag || !env.data) {
    return null;
  }
  const primary = tryDecryptWithKey<T>(env, ENCRYPTION_KEY);
  if (primary !== null) return primary;
  if (RAW_ENCRYPTION_SECRET) {
    return tryDecryptWithKey<T>(env, MASTER_DERIVED_ENC_KEY);
  }
  return null;
}

// Signed Bearer session tokens
export interface SignedSessionClaims {
  uid: string;
  email: string;
  iat: number;
  exp: number;
  jti: string;
}

const revokedTokenJtis = new Set<string>();
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function createSignedSessionToken(userId: string, email: string): string {
  const now = Date.now();
  const claims: SignedSessionClaims = {
    uid: userId,
    email: email.toLowerCase(),
    iat: now,
    exp: now + SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payload = Buffer.from(JSON.stringify(claims), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  return `dm_${payload}.${sig}`;
}

export function revokeSignedSessionToken(token: string): void {
  const verified = verifySignedSessionToken(token);
  if (verified?.jti) {
    revokedTokenJtis.add(verified.jti);
  }
}

export function verifySignedSessionToken(token: string): SignedSessionClaims | null {
  if (!token || !token.startsWith('dm_')) return null;
  const raw = token.slice(3);
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as SignedSessionClaims;
    if (!claims?.uid || !claims?.email || !claims?.exp || Date.now() > claims.exp) {
      return null;
    }
    if (claims.jti && revokedTokenJtis.has(claims.jti)) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

// HMAC-signed OAuth state (CSRF protection + purpose routing)
export function signOAuthStatePayload(payload: Record<string, unknown>): string {
  const data = Buffer.from(
    JSON.stringify({
      ...payload,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + 10 * 60 * 1000,
    }),
    'utf-8',
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyOAuthStatePayload<T extends Record<string, unknown>>(token: string): T | null {
  try {
    const [data, sig] = String(token || '').split('.');
    if (!data || !sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SIGNING_KEY)
      .update(data)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf-8')) as T & { exp?: number };
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// Short-lived single-use OAuth login exchange codes for popup postMessage handoff
const pendingOAuthExchangeCodes = new Map<
  string,
  { userId: string; email: string; activeWorkspaceId: string; expiresAt: number }
>();

export function createOAuthExchangeCode(params: {
  userId: string;
  email: string;
  activeWorkspaceId: string;
}): string {
  const now = Date.now();
  for (const [k, v] of pendingOAuthExchangeCodes.entries()) {
    if (v.expiresAt <= now) pendingOAuthExchangeCodes.delete(k);
  }
  const code = crypto.randomBytes(24).toString('base64url');
  pendingOAuthExchangeCodes.set(code, {
    ...params,
    expiresAt: now + 90 * 1000,
  });
  return code;
}

export function consumeOAuthExchangeCode(code: string): {
  userId: string;
  email: string;
  activeWorkspaceId: string;
} | null {
  const clean = String(code || '').trim();
  if (!clean) return null;
  const entry = pendingOAuthExchangeCodes.get(clean);
  if (!entry) return null;
  pendingOAuthExchangeCodes.delete(clean);
  if (Date.now() > entry.expiresAt) return null;
  return {
    userId: entry.userId,
    email: entry.email,
    activeWorkspaceId: entry.activeWorkspaceId,
  };
}

// Cryptographic Firebase ID token verification using Google public x509 certs (no IAM required)
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
  );
  if (!resp.ok) {
    throw new Error('Unable to fetch Firebase verification certificates.');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + Math.max(60, maxAgeSec) * 1000;
  return cachedCerts;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
  picture?: string;
  emailVerified: boolean;
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  if (!FIREBASE_PROJECT_ID) return null;
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) return null;
  if (!payload.iat || payload.iat > nowSec + 300) return null;
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) return null;
  if (!payload.email || payload.email_verified !== true) return null;

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(certPem, Buffer.from(sigB64, 'base64url'));
  if (!validSig) return null;

  const email = payload.email.trim().toLowerCase();
  return {
    uid: payload.sub,
    email,
    name: (payload.name || email.split('@')[0] || 'User').trim().slice(0, 80),
    picture: typeof payload.picture === 'string' ? payload.picture : undefined,
    emailVerified: true,
  };
}
