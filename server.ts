import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { Type } from '@google/genai';
import {
  parseAiJson,
  getModelStatuses,
  getProviderTokenStatuses,
  normalizeOllamaBaseUrl,
  refreshLiveOllamaModels,
  refreshLiveOpenCodeModels,
  refreshLiveOpenRouterModels,
  refreshOpenRouterKeyLimits,
  runWithAiFailover,
  runWithPersonalKeys,
} from './server/aiRouter.ts';
import {
  cancelLeadDiscoveryJob,
  discoverFreeLeads,
  enrichLeadWebsites,
  generateOffersForLeads,
  getLeadDiscoveryJobSnapshot,
  startLeadDiscoveryJob,
  validateEmailReal,
} from './server/leadTools.ts';
import {
  deleteSmtpCredentials,
  exportWorkspaceSmtpVault,
  fetchInboxMessagesViaImap,
  getActiveSmtpAccountEmails,
  getActiveSmtpAccountIds,
  restoreWorkspaceSmtpVault,
  saveGmailOAuthAccount,
  sendViaSmtpAccount,
  SmtpServiceError,
  verifyAndSaveSmtpAccount,
} from './server/smtpService.ts';
import {
  deleteSalesTechnique,
  getActivePlaybookPromptContext,
  getSalesPlaybook,
  researchAndTrainSalesTechniques,
  toggleSalesTechnique,
} from './server/salesTrainer.ts';
import {
  acceptTeamInvite,
  applyUnsubscribeToWorkspaceFile,
  authenticateWithFirebaseToken,
  createTeamWorkspace,
  getMaskedWorkspaceKeysStatus,
  inviteTeamMember,
  issueSessionForExchange,
  listAllWorkspaces,
  listPendingInvitesForUser,
  listUserWorkspaces,
  loadWorkspaceApiKeys,
  loginUser,
  type PublicUserProfile,
  registerUser,
  removeTeamMember,
  resolveAuthorizedWorkspace,
  resolveRequestUser,
  restoreTeamWorkspaceRecord,
  revokeSessionToken,
  revokeTeamInvite,
  saveWorkspaceApiKeys,
  setActiveWorkspaceForUser,
  type TeamWorkspaceRecord,
  upsertGoogleOAuthUser,
  verifyUnsubscribeToken,
  type WorkspaceRole,
} from './server/teamWorkspaceService.ts';
import {
  addOrUpdateWorkspaceMemoryServer,
  applyAgentMemoryUpdatesServer,
  clearCompletedQueueServer,
  clearWorkspaceMemoriesServer,
  createWorkspaceChatSessionServer,
  deleteWorkspaceChatSessionServer,
  deleteWorkspaceMemoryServer,
  followUpQuietLeadsServer,
  getWorkspaceMemoryPrompt,
  getWorkspaceState,
  isAutomatedPlatformEmail,
  launchCampaignServer,
  pauseCampaignServer,
  queueCustomEmailsServer,
  refreshWorkspaceAccountsAfterVaultRestoreServer,
  renameWorkspaceChatSessionServer,
  restoreWorkspaceStateFromBackup,
  resumeCampaignServer,
  retryCampaignFailedJobsServer,
  runAutoCloserServer,
  selectWorkspaceChatSessionServer,
  sendDirectFollowUpServer,
  sendInboxReplyServer,
  startAutonomousOutreachEngine,
  subscribeWorkspaceSse,
  syncWorkspaceInboxServer,
  togglePinWorkspaceMemoryServer,
  toggleQueueServer,
  updateThreadActionServer,
  updateWorkspaceState,
  upsertGmailOAuthSenderAccountServer,
} from './server/engine/outreachEngine.ts';
import {
  AGENT_HUMAN_PERSONA,
  HUMAN_WRITING_CONSTITUTION,
  polishHumanEmailCopy,
  type AgentMemoryUpdateInput,
} from './server/humanVoiceEngine.ts';
import {
  checkDomainDeliverability,
  pushCrmWebhook,
  runWarmupExchangeCycle,
} from './server/deliverabilityService.ts';
import {
  consumeOAuthExchangeCode,
  createOAuthExchangeCode,
  hasStaticEnvEncryptionKey,
  isPersistentEncryptionConfigured,
  isPersistentSessionConfigured,
  signOAuthStatePayload,
  verifyOAuthStatePayload,
} from './server/cryptoVault.ts';
import {
  buildGmailSenderAuthUrl,
  buildGoogleLoginAuthUrl,
  exchangeGoogleCodeForTokens,
  fetchGoogleUserInfo,
  GoogleHttpError,
  isGoogleOAuthConfigured,
  resolveGoogleRedirectUri,
} from './server/googleOAuthService.ts';

interface AuthedRequest extends Request {
  dmailUser?: PublicUserProfile | null;
  dmailWorkspace?: TeamWorkspaceRecord | null;
  dmailRole?: WorkspaceRole | null;
}

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

const ALLOWED_CORS_ORIGINS = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter((o) => Boolean(o) && o !== '*');

function isAllowedCorsOrigin(origin: string, req: Request): boolean {
  const cleanOrigin = origin.replace(/\/+$/, '');
  if (ALLOWED_CORS_ORIGINS.length > 0 && ALLOWED_CORS_ORIGINS.includes(cleanOrigin)) {
    return true;
  }
  try {
    const parsed = new URL(cleanOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const reqHost = (req.header('x-forwarded-host') || req.get('host') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (reqHost && parsed.host.toLowerCase() === reqHost) return true;
    const configuredApp = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '')
      .trim()
      .replace(/\/+$/, '');
    if (configuredApp && cleanOrigin.toLowerCase() === configuredApp.toLowerCase()) return true;
    const h = parsed.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '[::1]' ||
      h.endsWith('.ai.studio') ||
      h.endsWith('.run.app') ||
      h.endsWith('.usercontent.goog') ||
      h.endsWith('.aistudio.google.com')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const origin = req.header('origin');
  const originAllowed = Boolean(origin && isAllowedCorsOrigin(origin, req));
  if (origin && originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin.replace(/\/+$/, ''));
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Workspace-Id');
  }
  if (req.method === 'OPTIONS') {
    res.status(origin && !originAllowed ? 403 : 204).end();
    return;
  }
  const isStateChanging = req.method !== 'GET' && req.method !== 'HEAD';
  const hasBearerAuth = Boolean(req.header('authorization')?.startsWith('Bearer '));
  if (isStateChanging && origin && !hasBearerAuth && !originAllowed) {
    res.status(403).json({ error: 'Cross-origin request blocked by CSRF policy.' });
    return;
  }
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false }));

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeReplyCategory(raw: unknown): string {
  const s = String(raw || '').toLowerCase();
  if (s.includes('bounce') || s.includes('auto-reply') || s.includes('out of office') || s.includes('automated')) {
    return 'Bounce/Auto-Reply';
  }
  if (s.includes('meeting') || s.includes('book') || s.includes('schedule') || s.includes('calendar')) {
    return 'Meeting';
  }
  if (s.includes('hot') || s.includes('interested')) {
    if (s.includes('not interested') || s.includes('unsubscribe')) return 'Not now';
    return 'Interested';
  }
  if (s.includes('question') || s.includes('needs info') || s.includes('info') || s.includes('clarif')) {
    return 'Question';
  }
  if (s.includes('not now') || s.includes('not interested') || s.includes('decline')) {
    return 'Not now';
  }
  return 'Question';
}
function toWorkspaceSummary(ws: TeamWorkspaceRecord, role: WorkspaceRole) {
  return {
    id: ws.id,
    name: ws.name,
    ownerId: ws.ownerId,
    createdAt: ws.createdAt,
    role,
    members: ws.members,
    invites: ws.invites,
  };
}

function readSessionCookie(req: Request): string | null {
  const cookieHeader = req.header('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === 'dmail_session') {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim()) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.header('x-forwarded-proto');
  return typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https';
}

function setSessionCookie(res: Response, req: Request, token: string): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    `dmail_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=2592000',
    secure ? 'SameSite=None' : 'SameSite=Lax',
    ...(secure ? ['Secure', 'Partitioned'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(res: Response, req: Request): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    'dmail_session=',
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    secure ? 'SameSite=None' : 'SameSite=Lax',
    ...(secure ? ['Secure', 'Partitioned'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

// Resolve authenticated user (session token from Bearer header or HttpOnly cookie) & workspace context
app.use('/api', (req: AuthedRequest, res: Response, next: NextFunction) => {
  void (async () => {
    try {
      const authHeader =
        req.header('authorization') ||
        (() => {
          const cookieToken = readSessionCookie(req);
          return cookieToken ? `Bearer ${cookieToken}` : undefined;
        })();
      const user = await resolveRequestUser(authHeader);
      req.dmailUser = user;

      // Allowlisted unauthenticated endpoints
      const publicPaths = [
        '/auth/register',
        '/auth/login',
        '/auth/firebase',
        '/auth/logout',
        '/auth/me',
        '/auth/google/status',
        '/auth/google/url',
        '/auth/google/exchange',
        '/auth/callback/google',
        '/auth/callback/google/',
        '/unsubscribe',
        '/health',
      ];
      if (publicPaths.includes(req.path)) {
        if (user) {
          try {
            const requestedWs =
              req.header('x-workspace-id') ||
              (typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined);
            const authWs = resolveAuthorizedWorkspace(user, requestedWs);
            req.dmailWorkspace = authWs.workspace;
            req.dmailRole = authWs.role;
            const keys = loadWorkspaceApiKeys(authWs.workspace.id);
            runWithPersonalKeys(keys, () => next());
            return;
          } catch {
            // Fall through cleanly for /auth/me or /health
          }
        }
        next();
        return;
      }

      if (!user) {
        res.status(401).json({ error: 'Authentication required. Sign in to continue.' });
        return;
      }

      const requestedWs =
        req.header('x-workspace-id') ||
        (typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined);

      let authWs: { workspace: TeamWorkspaceRecord; role: WorkspaceRole };
      try {
        authWs = resolveAuthorizedWorkspace(user, requestedWs);
      } catch (err: unknown) {
        res.status(403).json({
          error: err instanceof Error ? err.message : 'Workspace access denied.',
        });
        return;
      }

      req.dmailWorkspace = authWs.workspace;
      req.dmailRole = authWs.role;
      const keys = loadWorkspaceApiKeys(authWs.workspace.id);
      runWithPersonalKeys(keys, () => next());
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Auth middleware error.' });
    }
  })();
});

// Authentication & Team Workspace Endpoints
app.post('/api/auth/register', (req: AuthedRequest, res: Response) => {
  try {
    const { email, password, name } = req.body ?? {};
    const result = registerUser({
      email: String(email ?? ''),
      password: String(password ?? ''),
      name: typeof name === 'string' ? name : undefined,
    });
    setSessionCookie(res, req, result.token);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
  }
});

app.post('/api/auth/login', (req: AuthedRequest, res: Response) => {
  try {
    const { email, password } = req.body ?? {};
    const result = loginUser({
      email: String(email ?? ''),
      password: String(password ?? ''),
    });
    setSessionCookie(res, req, result.token);
    res.json(result);
  } catch (err: unknown) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Sign in failed.' });
  }
});

app.post('/api/auth/firebase', async (req: AuthedRequest, res: Response) => {
  try {
    const bearerMatch = (req.header('authorization') || '').match(/^Bearer\s+(.+)$/i);
    const idToken =
      typeof req.body?.idToken === 'string' && req.body.idToken.trim()
        ? req.body.idToken.trim()
        : bearerMatch?.[1]?.trim() || '';
    const result = await authenticateWithFirebaseToken(idToken);
    setSessionCookie(res, req, result.token);
    res.json(result);
  } catch (err: unknown) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Firebase authentication failed.' });
  }
});

app.post('/api/auth/logout', (req: AuthedRequest, res: Response) => {
  const match = (req.header('authorization') || '').match(/^Bearer\s+(.+)$/i);
  const cookieToken = readSessionCookie(req);
  const token = (match && match[1]) || cookieToken;
  if (token && token.startsWith('dm_')) {
    revokeSessionToken(token);
  }
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req: AuthedRequest, res: Response) => {
  if (!req.dmailUser) {
    res.json({ user: null, workspaces: [], pendingInvites: [], activeWorkspaceId: null });
    return;
  }
  const user = req.dmailUser;
  const rawList = listUserWorkspaces(user);
  const workspaces = rawList.map((ws) => {
    const m = ws.members.find(
      (item) => item.userId === user.id || item.email.toLowerCase() === user.email.toLowerCase(),
    );
    return toWorkspaceSummary(ws, m?.role ?? 'member');
  });
  res.json({
    user,
    activeWorkspaceId: req.dmailWorkspace?.id ?? user.activeWorkspaceId ?? workspaces[0]?.id ?? null,
    workspaces,
    pendingInvites: listPendingInvitesForUser(user.email),
  });
});

function sanitizeReturnOrigin(rawOrigin: unknown, req: Request): string {
  const candidate = typeof rawOrigin === 'string' ? rawOrigin.trim().replace(/\/+$/, '') : '';
  if (candidate && isAllowedCorsOrigin(candidate, req)) {
    return candidate;
  }
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host = (req.header('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

function renderOAuthCallbackPage(params: {
  title: string;
  heading: string;
  detail: string;
  isError?: boolean;
  postMessagePayload?: Record<string, unknown>;
  targetOrigin?: string;
  fallbackRedirectPath: string;
}): string {
  const safePayload = params.postMessagePayload ? JSON.stringify(params.postMessagePayload) : 'null';
  const safeTargetOrigin = JSON.stringify(params.targetOrigin || '*');
  const safeRedirect = JSON.stringify(params.fallbackRedirectPath);
  const accent = params.isError ? '#f16b6b' : '#c6f432';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(params.title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0c0e;color:#e8e9eb;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px}
    .card{max-width:420px;width:100%;background:#121316;border:1px solid #23262b;border-radius:12px;padding:24px;box-sizing:border-box}
    .dot{display:inline-block;width:8px;height:8px;border-radius:999px;background:${accent};margin-right:8px}
    h1{font-size:17px;margin:0 0 8px;display:flex;align-items:center}
    p{font-size:13px;line-height:1.5;color:#8a8f98;margin:0 0 18px}
    a{display:inline-block;padding:9px 14px;border-radius:8px;background:#c6f432;color:#0b0c0e;font-size:12px;font-weight:600;text-decoration:none}
  </style>
</head>
<body>
  <div class="card">
    <h1><span class="dot"></span>${escapeHtml(params.heading)}</h1>
    <p>${escapeHtml(params.detail)}</p>
    <a href="${escapeHtml(params.fallbackRedirectPath)}">Return to Dmail</a>
  </div>
  <script>
    (function () {
      var payload = ${safePayload};
      var targetOrigin = ${safeTargetOrigin};
      var redirectPath = ${safeRedirect};
      var hasOpener = false;
      try {
        hasOpener = Boolean(window.opener && !window.opener.closed);
      } catch (e) {
        hasOpener = false;
      }
      if (hasOpener && payload) {
        try {
          window.opener.postMessage(payload, targetOrigin);
        } catch (e) {
          try { window.opener.postMessage(payload, '*'); } catch (_) {}
        }
        setTimeout(function () { window.close(); }, 250);
      } else {
        setTimeout(function () { window.location.replace(redirectPath); }, 350);
      }
    })();
  </script>
</body>
</html>`;
}

// Google OAuth Status & Sign-In Routes
app.get('/api/auth/google/status', (_req: AuthedRequest, res: Response) => {
  res.json({
    configured: isGoogleOAuthConfigured(),
  });
});

app.get('/api/auth/google/url', (req: AuthedRequest, res: Response) => {
  if (!isGoogleOAuthConfigured()) {
    res.status(503).json({
      error: 'Google OAuth is not configured on the server (missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET).',
    });
    return;
  }
  try {
    const returnOrigin = sanitizeReturnOrigin(req.query.origin, req);
    const redirectUri = resolveGoogleRedirectUri(req, returnOrigin);
    const state = signOAuthStatePayload({
      purpose: 'login',
      returnOrigin,
      redirectUri,
    });
    const url = buildGoogleLoginAuthUrl({
      redirectUri,
      state,
    });
    res.json({ url });
  } catch (err: unknown) {
    res.status(err instanceof GoogleHttpError ? err.status : 500).json({
      error: err instanceof Error ? err.message : 'Unable to initialize Google sign-in URL.',
    });
  }
});

app.post('/api/auth/google/exchange', (req: AuthedRequest, res: Response) => {
  try {
    const code = String(req.body?.code ?? '').trim();
    const entry = consumeOAuthExchangeCode(code);
    if (!entry) {
      res.status(400).json({ error: 'Google sign-in code is invalid or expired. Please try again.' });
      return;
    }
    const session = issueSessionForExchange({
      userId: entry.userId,
      activeWorkspaceId: entry.activeWorkspaceId,
    });
    setSessionCookie(res, req, session.token);
    res.json(session);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to complete Google sign-in.',
    });
  }
});

// Authenticated Gmail Sender OAuth URL (HTTPS Gmail API)
app.get('/api/oauth/gmail/url', (req: AuthedRequest, res: Response) => {
  try {
    const returnOrigin = sanitizeReturnOrigin(req.query.origin, req);
    const displayName =
      typeof req.query.displayName === 'string' ? req.query.displayName.trim().slice(0, 80) : '';
    const rawAvatar =
      typeof req.query.avatarUrl === 'string' ? req.query.avatarUrl.trim().slice(0, 400) : '';
    const avatarUrl = /^https?:\/\/[^\s]+$/i.test(rawAvatar) ? rawAvatar : '';
    const dailyLimitRaw = Number(req.query.dailyLimit);
    const dailyLimit = Number.isFinite(dailyLimitRaw)
      ? Math.max(10, Math.min(250, Math.round(dailyLimitRaw)))
      : 50;

    if (!isGoogleOAuthConfigured()) {
      res.status(503).json({
        error:
          'Gmail OAuth is not configured on the server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Secrets, or connect with Gmail App Password / Custom SMTP below.',
      });
      return;
    }

    const redirectUri = resolveGoogleRedirectUri(req, returnOrigin);
    const state = signOAuthStatePayload({
      purpose: 'connect_gmail',
      userId: req.dmailUser!.id,
      workspaceId: req.dmailWorkspace!.id,
      displayName,
      avatarUrl,
      dailyLimit,
      returnOrigin,
      redirectUri,
    });

    const url = buildGmailSenderAuthUrl({
      redirectUri,
      state,
      loginHint: typeof req.query.loginHint === 'string' ? req.query.loginHint.trim().slice(0, 140) : undefined,
    });
    res.json({ url });
  } catch (err: unknown) {
    res.status(err instanceof GoogleHttpError ? err.status : 500).json({
      error: err instanceof Error ? err.message : 'Unable to initialize Gmail OAuth URL.',
    });
  }
});

interface OAuthStatePayload extends Record<string, unknown> {
  purpose?: 'login' | 'connect_gmail';
  userId?: string;
  workspaceId?: string;
  displayName?: string;
  avatarUrl?: string;
  dailyLimit?: number;
  returnOrigin?: string;
  redirectUri?: string;
}

// Unified Google OAuth Callback (/api/auth/callback/google)
app.get(['/api/auth/callback/google', '/api/auth/callback/google/'], async (req: AuthedRequest, res: Response) => {
  const rawState = typeof req.query.state === 'string' ? req.query.state : '';
  const state = rawState ? verifyOAuthStatePayload<OAuthStatePayload>(rawState) : null;
  const targetOrigin = state?.returnOrigin || sanitizeReturnOrigin(undefined, req);
  const oauthError = typeof req.query.error === 'string' ? req.query.error.trim() : '';

  if (oauthError) {
    const desc =
      typeof req.query.error_description === 'string' && req.query.error_description.trim()
        ? req.query.error_description.trim()
        : `Google authorization returned: ${oauthError}`;
    const isConnect = state?.purpose === 'connect_gmail';
    const redirectPath = isConnect
      ? `/?nav=senders&oauth_error=${encodeURIComponent(desc)}`
      : `/?oauth_error=${encodeURIComponent(desc)}`;
    res.status(400).type('html').send(
      renderOAuthCallbackPage({
        title: 'Google Authorization Cancelled',
        heading: 'Authorization not completed',
        detail: desc,
        isError: true,
        postMessagePayload: {
          type: isConnect ? 'DMAIL_GMAIL_OAUTH_ERROR' : 'DMAIL_GOOGLE_OAUTH_ERROR',
          error: desc,
        },
        targetOrigin,
        fallbackRedirectPath: redirectPath,
      }),
    );
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  if (!code || !state || (state.purpose !== 'login' && state.purpose !== 'connect_gmail')) {
    const errMsg = 'Invalid or expired OAuth state. Please start the Google sign-in flow again.';
    res.status(400).type('html').send(
      renderOAuthCallbackPage({
        title: 'Invalid OAuth State',
        heading: 'Session check failed',
        detail: errMsg,
        isError: true,
        postMessagePayload: {
          type: 'DMAIL_GOOGLE_OAUTH_ERROR',
          error: errMsg,
        },
        targetOrigin,
        fallbackRedirectPath: `/?oauth_error=${encodeURIComponent(errMsg)}`,
      }),
    );
    return;
  }

  try {
    const tokens = await exchangeGoogleCodeForTokens({
      code,
      redirectUri: state.redirectUri || resolveGoogleRedirectUri(req, targetOrigin),
    });
    const profile = await fetchGoogleUserInfo(tokens.accessToken);

    if (state.purpose === 'login') {
      const session = upsertGoogleOAuthUser({
        sub: profile.sub,
        email: profile.email,
        name: profile.name,
        picture: profile.picture,
      });
      setSessionCookie(res, req, session.token);
      const exchangeCode = createOAuthExchangeCode({
        userId: session.user.id,
        email: session.user.email,
        activeWorkspaceId: session.activeWorkspaceId,
      });

      res.status(200).type('html').send(
        renderOAuthCallbackPage({
          title: 'Signed in to Dmail',
          heading: `Signed in as ${profile.email}`,
          detail: 'You can close this window or wait to be redirected back to your console.',
          postMessagePayload: {
            type: 'DMAIL_GOOGLE_LOGIN',
            code: exchangeCode,
          },
          targetOrigin,
          fallbackRedirectPath: '/?google_login=1',
        }),
      );
      return;
    }

    // state.purpose === 'connect_gmail'
    const workspaceId = typeof state.workspaceId === 'string' ? state.workspaceId : '';
    const userId = typeof state.userId === 'string' ? state.userId : '';
    const targetWs = listAllWorkspaces().find((w) => w.id === workspaceId);
    const isMember = targetWs?.members.some((m) => m.userId === userId);
    if (!workspaceId || !userId || !isMember) {
      throw new Error('Workspace authorization mismatch for Gmail connection.');
    }

    const saved = saveGmailOAuthAccount({
      workspaceId,
      email: profile.email,
      displayName: state.displayName || profile.name,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      scope: tokens.scope,
    });

    upsertGmailOAuthSenderAccountServer(workspaceId, {
      accountId: saved.accountId,
      email: saved.email,
      displayName: saved.displayName,
      avatarUrl: state.avatarUrl || profile.picture,
      dailyLimit: state.dailyLimit,
    });

    res.status(200).type('html').send(
      renderOAuthCallbackPage({
        title: 'Gmail Connected',
        heading: `Connected ${saved.email}`,
        detail: 'Gmail OAuth (HTTPS) tokens encrypted in the server vault. Returning to Senders…',
        postMessagePayload: {
          type: 'DMAIL_GMAIL_CONNECTED',
          accountId: saved.accountId,
          email: saved.email,
          displayName: saved.displayName,
        },
        targetOrigin,
        fallbackRedirectPath: `/?nav=senders&gmail_connected=${encodeURIComponent(saved.email)}`,
      }),
    );
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : 'Google OAuth callback failed.';
    const isConnect = state.purpose === 'connect_gmail';
    const redirectPath = isConnect
      ? `/?nav=senders&oauth_error=${encodeURIComponent(errMsg)}`
      : `/?oauth_error=${encodeURIComponent(errMsg)}`;
    res.status(400).type('html').send(
      renderOAuthCallbackPage({
        title: 'Google Connection Failed',
        heading: 'Could not complete Google connection',
        detail: errMsg,
        isError: true,
        postMessagePayload: {
          type: isConnect ? 'DMAIL_GMAIL_OAUTH_ERROR' : 'DMAIL_GOOGLE_OAUTH_ERROR',
          error: errMsg,
        },
        targetOrigin,
        fallbackRedirectPath: redirectPath,
      }),
    );
  }
});

app.get('/api/workspaces', (req: AuthedRequest, res: Response) => {
  const user = req.dmailUser!;
  const rawList = listUserWorkspaces(user);
  const workspaces = rawList.map((ws) => {
    const m = ws.members.find(
      (item) => item.userId === user.id || item.email.toLowerCase() === user.email.toLowerCase(),
    );
    return toWorkspaceSummary(ws, m?.role ?? 'member');
  });
  res.json({
    activeWorkspaceId: req.dmailWorkspace?.id ?? user.activeWorkspaceId,
    workspaces,
    pendingInvites: listPendingInvitesForUser(user.email),
  });
});

app.post('/api/workspaces', (req: AuthedRequest, res: Response) => {
  try {
    const created = createTeamWorkspace(req.dmailUser!, String(req.body?.name ?? ''));
    res.json({ workspace: toWorkspaceSummary(created, 'owner') });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create workspace.' });
  }
});

app.post('/api/workspaces/:id/select', (req: AuthedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const { workspace, role } = resolveAuthorizedWorkspace(req.dmailUser!, id);
    if (workspace.id !== id) {
      res.status(403).json({ error: 'Workspace not found or access denied.' });
      return;
    }
    setActiveWorkspaceForUser(req.dmailUser!.id, workspace.id);
    res.json({ workspace: toWorkspaceSummary(workspace, role) });
  } catch (err: unknown) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'Cannot select workspace.' });
  }
});

app.post('/api/workspaces/restore', (req: AuthedRequest, res: Response) => {
  try {
    const body = req.body ?? {};
    const workspaceId = String(body.workspaceId || '').trim();
    const name = typeof body.name === 'string' ? body.name : undefined;
    const setActive = Boolean(body.setActive);
    const stateBackup =
      body.state && typeof body.state === 'object' ? (body.state as Record<string, unknown>) : {};

    const ws = restoreTeamWorkspaceRecord(req.dmailUser!, { workspaceId, name });
    const member = ws.members.find(
      (m) => m.userId === req.dmailUser!.id || m.email.toLowerCase() === req.dmailUser!.email.toLowerCase(),
    );
    const { restored, state } = restoreWorkspaceStateFromBackup(ws.id, stateBackup);
    if (setActive) {
      setActiveWorkspaceForUser(req.dmailUser!.id, ws.id);
    }
    res.json({
      ok: true,
      restored,
      workspace: toWorkspaceSummary(ws, member?.role ?? 'owner'),
      state,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to restore workspace.';
    const status = /access|another/i.test(msg) ? 403 : 400;
    res.status(status).json({ error: msg });
  }
});

app.post('/api/workspaces/:id/invite', (req: AuthedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const invite = inviteTeamMember(
      req.dmailUser!,
      id,
      String(req.body?.email ?? ''),
      req.body?.role === 'admin' ? 'admin' : 'member',
    );
    res.json({ invite });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to invite teammate.' });
  }
});

app.post('/api/workspaces/invites/:inviteId/accept', (req: AuthedRequest, res: Response) => {
  try {
    const inviteId = String(req.params.inviteId || '').trim();
    const ws = acceptTeamInvite(req.dmailUser!, inviteId);
    const member = ws.members.find((m) => m.userId === req.dmailUser!.id);
    res.json({ workspace: toWorkspaceSummary(ws, member?.role ?? 'member') });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to accept invitation.' });
  }
});

app.post('/api/workspaces/:id/invites/:inviteId/revoke', (req: AuthedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const inviteId = String(req.params.inviteId || '').trim();
    const ws = revokeTeamInvite(req.dmailUser!, id, inviteId);
    res.json({ ok: true, workspace: toWorkspaceSummary(ws, req.dmailRole ?? 'owner') });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to revoke invite.' });
  }
});

app.delete('/api/workspaces/:id/members/:userId', (req: AuthedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const targetUserId = String(req.params.userId || '').trim();
    const ws = removeTeamMember(req.dmailUser!, id, targetUserId);
    res.json({ ok: true, workspace: toWorkspaceSummary(ws, req.dmailRole ?? 'owner') });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove member.' });
  }
});

// Encrypted Workspace AI Keys Management (AES-256-GCM at rest)
app.get('/api/user/keys', (req: AuthedRequest, res: Response) => {
  res.json(getMaskedWorkspaceKeysStatus(req.dmailWorkspace!.id));
});

app.put('/api/user/keys', async (req: AuthedRequest, res: Response) => {
  if (req.dmailRole !== 'owner' && req.dmailRole !== 'admin') {
    res.status(403).json({ error: 'Only workspace owners or admins can update API keys.' });
    return;
  }
  try {
    const wsId = req.dmailWorkspace!.id;
    const body = req.body ?? {};
    if (typeof body.ollamaBaseUrl === 'string' && body.ollamaBaseUrl.trim()) {
      normalizeOllamaBaseUrl(body.ollamaBaseUrl.trim());
    }
    saveWorkspaceApiKeys(wsId, {
      keyMode: body.keyMode,
      geminiApiKey: body.geminiApiKey,
      groqApiKey: body.groqApiKey,
      opencodeApiKey: body.opencodeApiKey,
      ollamaApiKey: body.ollamaApiKey,
      ollamaBaseUrl: body.ollamaBaseUrl,
      openrouterApiKey: body.openrouterApiKey,
    });

    const updatedKeys = loadWorkspaceApiKeys(wsId);
    const routing = getWorkspaceState(wsId).settings.aiRouting;
    const status = await runWithPersonalKeys(updatedKeys, async () => {
      await refreshOpenRouterKeyLimits(true);
      return getModelStatuses(routing);
    });

    res.json({
      keys: getMaskedWorkspaceKeysStatus(wsId),
      health: status,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save API keys.' });
  }
});

app.get('/api/health', async (req: AuthedRequest, res: Response) => {
  const encryptionConfigured = isPersistentEncryptionConfigured();
  const persistentEnvEncryption = hasStaticEnvEncryptionKey();
  const googleOAuthConfigured = isGoogleOAuthConfigured();
  const sessionSecretConfigured = isPersistentSessionConfigured();
  if (!req.dmailUser || !req.dmailWorkspace) {
    res.json({
      ok: true,
      smtpReady: true,
      encryptionConfigured,
      persistentEnvEncryption,
      googleOAuthConfigured,
      sessionSecretConfigured,
      authenticated: false,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const force = req.query.refresh === '1';
  const routing = getWorkspaceState(req.dmailWorkspace.id).settings.aiRouting;
  const currentStatuses = getModelStatuses(routing);
  await Promise.all([
    force || currentStatuses.liveOpenRouterModels.length === 0
      ? refreshLiveOpenRouterModels(force)
      : Promise.resolve(),
    force || currentStatuses.liveOpenCodeModels.length === 0
      ? refreshLiveOpenCodeModels(force)
      : Promise.resolve(),
    force || currentStatuses.liveOllamaModels.length === 0
      ? refreshLiveOllamaModels(force, routing?.ollamaBaseUrl)
      : Promise.resolve(),
    refreshOpenRouterKeyLimits(force),
  ]);
  const statuses = getModelStatuses(routing);
  res.json({
    ok: true,
    ...statuses,
    smtpReady: true,
    encryptionConfigured,
    persistentEnvEncryption,
    googleOAuthConfigured,
    sessionSecretConfigured,
    authenticated: true,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ai/limits', async (req: AuthedRequest, res: Response) => {
  const routing = getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
  await refreshOpenRouterKeyLimits(true);
  const statuses = getModelStatuses(routing);
  res.json({
    providers: getProviderTokenStatuses(routing),
    activeCooldowns: statuses.activeCooldowns,
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/ai/discover-models', async (req: AuthedRequest, res: Response) => {
  try {
    const rawOllamaUrl = typeof req.body?.ollamaBaseUrl === 'string' ? req.body.ollamaBaseUrl : undefined;
    const resolvedOllamaBaseUrl = normalizeOllamaBaseUrl(rawOllamaUrl);
    const [liveOpenCodeModels, liveOllamaModels] = await Promise.all([
      refreshLiveOpenCodeModels(true),
      refreshLiveOllamaModels(true, resolvedOllamaBaseUrl),
    ]);
    res.json({
      ok: true,
      ollamaBaseUrl: resolvedOllamaBaseUrl,
      liveOpenCodeModels,
      liveOllamaModels,
    });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to discover provider models.',
    });
  }
});

// Sales & Closing Playbook Training Routes
app.get('/api/ai/sales-training', (_req: AuthedRequest, res: Response) => {
  res.json({ techniques: getSalesPlaybook() });
});

app.post('/api/ai/sales-training/research', async (req: AuthedRequest, res: Response) => {
  try {
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.slice(0, 400) : '';
    const routing = req.body?.routing ?? getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
    const result = await researchAndTrainSalesTechniques({ topic, routing });
    res.json(result);
  } catch (err: unknown) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Failed to research sales & closing techniques.',
    });
  }
});

app.patch('/api/ai/sales-training/:id', (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id || '').trim();
  const enabled = Boolean(req.body?.enabled);
  if (!id) {
    res.status(400).json({ error: 'Technique id is required.' });
    return;
  }
  const techniques = toggleSalesTechnique(id, enabled);
  res.json({ techniques });
});

app.delete('/api/ai/sales-training/:id', (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id || '').trim();
  if (!id) {
    res.status(400).json({ error: 'Technique id is required.' });
    return;
  }
  const techniques = deleteSalesTechnique(id);
  res.json({ techniques });
});

// Workspace AI Long-Term Memory Routes
app.get('/api/ai/memories', (req: AuthedRequest, res: Response) => {
  const state = getWorkspaceState(req.dmailWorkspace!.id);
  res.json({ memories: state.aiMemories ?? [] });
});

app.post('/api/ai/memories', (req: AuthedRequest, res: Response) => {
  try {
    const fact = String(req.body?.fact ?? '').trim();
    if (!fact) {
      res.status(400).json({ error: 'Memory fact is required.' });
      return;
    }
    const memories = addOrUpdateWorkspaceMemoryServer(req.dmailWorkspace!.id, {
      category: typeof req.body?.category === 'string' ? req.body.category : 'learned_fact',
      fact,
      pinned: Boolean(req.body?.pinned),
      source: 'manual',
    });
    res.json({ ok: true, memories });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save memory.' });
  }
});

app.patch('/api/ai/memories/:id', (req: AuthedRequest, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Memory id is required.' });
      return;
    }
    if (typeof req.body?.fact === 'string' && req.body.fact.trim()) {
      const memories = addOrUpdateWorkspaceMemoryServer(req.dmailWorkspace!.id, {
        id,
        category: typeof req.body?.category === 'string' ? req.body.category : undefined,
        fact: req.body.fact.trim(),
        pinned: typeof req.body?.pinned === 'boolean' ? req.body.pinned : undefined,
        source: 'manual',
      });
      res.json({ ok: true, memories });
      return;
    }
    const memories = togglePinWorkspaceMemoryServer(req.dmailWorkspace!.id, id);
    res.json({ ok: true, memories });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update memory.' });
  }
});

app.delete('/api/ai/memories/:id', (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id || '').trim();
  const memories = deleteWorkspaceMemoryServer(req.dmailWorkspace!.id, id);
  res.json({ ok: true, memories });
});

app.delete('/api/ai/memories', (req: AuthedRequest, res: Response) => {
  const memories = clearWorkspaceMemoriesServer(req.dmailWorkspace!.id);
  res.json({ ok: true, memories });
});

// Workspace AI Multi-Session Chat History Routes
app.get('/api/ai/chats', (req: AuthedRequest, res: Response) => {
  const state = getWorkspaceState(req.dmailWorkspace!.id);
  res.json({
    sessions: state.chatSessions ?? [],
    activeChatSessionId: state.activeChatSessionId ?? null,
  });
});

app.post('/api/ai/chats', (req: AuthedRequest, res: Response) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const { session, state } = createWorkspaceChatSessionServer(req.dmailWorkspace!.id, title);
    res.json({ ok: true, session, data: state });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create chat session.' });
  }
});

app.post('/api/ai/chats/:id/select', (req: AuthedRequest, res: Response) => {
  try {
    const state = selectWorkspaceChatSessionServer(req.dmailWorkspace!.id, String(req.params.id || ''));
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Chat session not found.' });
  }
});

app.patch('/api/ai/chats/:id', (req: AuthedRequest, res: Response) => {
  try {
    const title = String(req.body?.title ?? '').trim();
    const state = renameWorkspaceChatSessionServer(req.dmailWorkspace!.id, String(req.params.id || ''), title);
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to rename chat session.' });
  }
});

app.delete('/api/ai/chats/:id', (req: AuthedRequest, res: Response) => {
  const state = deleteWorkspaceChatSessionServer(req.dmailWorkspace!.id, String(req.params.id || ''));
  res.json({ ok: true, data: state });
});

// Workspace State & 24/7 Engine Stream Routes
app.get('/api/workspace', (req: AuthedRequest, res: Response) => {
  try {
    const state = getWorkspaceState(req.dmailWorkspace!.id);
    res.json({ exists: true, workspaceId: req.dmailWorkspace!.id, data: state });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workspace.' });
  }
});

app.put('/api/workspace', (req: AuthedRequest, res: Response) => {
  try {
    const updated = updateWorkspaceState(req.dmailWorkspace!.id, req.body ?? {});
    res.json({ ok: true, data: updated });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to persist workspace.' });
  }
});

app.get('/api/workspace/vault-backup', (req: AuthedRequest, res: Response) => {
  if (req.dmailRole !== 'owner' && req.dmailRole !== 'admin') {
    res.status(403).json({ error: 'Only workspace owners or admins can back up the sealed sender vault.' });
    return;
  }
  try {
    const exported = exportWorkspaceSmtpVault(req.dmailWorkspace!.id);
    res.json({
      ok: true,
      sealedVault: exported.sealedVault,
      count: exported.count,
      persistentEnvEncryption: hasStaticEnvEncryptionKey(),
    });
  } catch (err: unknown) {
    res.status(err instanceof SmtpServiceError ? err.status : 500).json({
      error: err instanceof Error ? err.message : 'Failed to export sealed sender vault.',
    });
  }
});

app.post('/api/workspace/vault-restore', (req: AuthedRequest, res: Response) => {
  if (req.dmailRole !== 'owner' && req.dmailRole !== 'admin') {
    res.status(403).json({ error: 'Only workspace owners or admins can restore the sealed sender vault.' });
    return;
  }
  try {
    const sealedVault = req.body?.sealedVault;
    if (!sealedVault || typeof sealedVault !== 'object') {
      res.status(400).json({ error: 'Valid sealedVault envelope is required.' });
      return;
    }
    const result = restoreWorkspaceSmtpVault(req.dmailWorkspace!.id, sealedVault);
    const data = refreshWorkspaceAccountsAfterVaultRestoreServer(req.dmailWorkspace!.id);
    res.json({
      ok: true,
      restoredCount: result.restoredCount,
      emails: result.emails,
      data,
    });
  } catch (err: unknown) {
    res.status(err instanceof SmtpServiceError ? err.status : 400).json({
      error: err instanceof Error ? err.message : 'Failed to restore sealed sender vault.',
    });
  }
});

app.get('/api/workspace/stream', (req: AuthedRequest, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const unsubscribe = subscribeWorkspaceSse(req.dmailWorkspace!.id, res);
  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      // ignore closed socket
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// 24/7 Engine Execution Routes
app.post('/api/campaigns/:id/launch', (req: AuthedRequest, res: Response) => {
  try {
    const state = launchCampaignServer(
      req.dmailWorkspace!.id,
      String(req.params.id || ''),
      typeof req.body?.scheduledStartAt === 'string' ? req.body.scheduledStartAt : undefined,
    );
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to launch campaign.' });
  }
});

app.post('/api/campaigns/:id/pause', (req: AuthedRequest, res: Response) => {
  const state = pauseCampaignServer(req.dmailWorkspace!.id, String(req.params.id || ''));
  res.json({ ok: true, data: state });
});

app.post('/api/campaigns/:id/resume', (req: AuthedRequest, res: Response) => {
  const state = resumeCampaignServer(req.dmailWorkspace!.id, String(req.params.id || ''));
  res.json({ ok: true, data: state });
});

app.post('/api/campaigns/:id/retry-failed', (req: AuthedRequest, res: Response) => {
  const state = retryCampaignFailedJobsServer(req.dmailWorkspace!.id, String(req.params.id || ''));
  res.json({ ok: true, data: state });
});

app.post('/api/queue/toggle', (req: AuthedRequest, res: Response) => {
  const state = toggleQueueServer(req.dmailWorkspace!.id);
  res.json({ ok: true, data: state });
});

app.post('/api/queue/clear', (req: AuthedRequest, res: Response) => {
  const state = clearCompletedQueueServer(req.dmailWorkspace!.id);
  res.json({ ok: true, data: state });
});

app.post('/api/queue/custom', (req: AuthedRequest, res: Response) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'items array is required.' });
      return;
    }
    const result = queueCustomEmailsServer(req.dmailWorkspace!.id, {
      items,
      campaignName: typeof req.body?.campaignName === 'string' ? req.body.campaignName : undefined,
      senderAccountIds: Array.isArray(req.body?.senderAccountIds) ? req.body.senderAccountIds : undefined,
      scheduleAt: typeof req.body?.scheduleAt === 'string' ? req.body.scheduleAt : undefined,
      launchImmediately: req.body?.launchImmediately !== false,
    });
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to queue emails.' });
  }
});

app.post('/api/inbox/sync', async (req: AuthedRequest, res: Response) => {
  try {
    const result = await syncWorkspaceInboxServer(req.dmailWorkspace!.id);
    const state = getWorkspaceState(req.dmailWorkspace!.id);
    res.json({ ok: true, ...result, data: state });
  } catch (err: unknown) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Inbox sync failed.' });
  }
});

app.post('/api/inbox/:threadId/reply', async (req: AuthedRequest, res: Response) => {
  try {
    const body = String(req.body?.body ?? '').trim();
    if (!body) {
      res.status(400).json({ error: 'Reply body is required.' });
      return;
    }
    const state = await sendInboxReplyServer(req.dmailWorkspace!.id, String(req.params.threadId || ''), body);
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(err instanceof SmtpServiceError ? err.status : 400).json({
      error: err instanceof Error ? err.message : 'Failed to send reply.',
    });
  }
});

app.post('/api/inbox/direct-followup', async (req: AuthedRequest, res: Response) => {
  try {
    const { senderAccountId, toEmail, toName, company, subject, body, threadId } = req.body ?? {};
    if (!senderAccountId || !toEmail || !subject || !body) {
      res.status(400).json({ error: 'senderAccountId, toEmail, subject, and body are required.' });
      return;
    }
    const state = await sendDirectFollowUpServer(req.dmailWorkspace!.id, {
      senderAccountId: String(senderAccountId),
      toEmail: String(toEmail),
      toName: String(toName || toEmail),
      company: typeof company === 'string' ? company : '',
      subject: String(subject),
      body: String(body),
      threadId: typeof threadId === 'string' ? threadId : undefined,
    });
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(err instanceof SmtpServiceError ? err.status : 400).json({
      error: err instanceof Error ? err.message : 'Failed to send follow-up.',
    });
  }
});

app.post('/api/inbox/:threadId/action', (req: AuthedRequest, res: Response) => {
  try {
    const state = updateThreadActionServer(req.dmailWorkspace!.id, String(req.params.threadId || ''), req.body);
    res.json({ ok: true, data: state });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update thread.' });
  }
});

app.post('/api/auto-closer/run', async (req: AuthedRequest, res: Response) => {
  try {
    const sentCount = await runAutoCloserServer(req.dmailWorkspace!.id);
    res.json({ ok: true, sentCount, data: getWorkspaceState(req.dmailWorkspace!.id) });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Auto-closer run failed.' });
  }
});

app.post('/api/auto-closer/quiet-followups', async (req: AuthedRequest, res: Response) => {
  try {
    const days = req.body?.daysThreshold ? Number(req.body.daysThreshold) : undefined;
    const sentCount = await followUpQuietLeadsServer(req.dmailWorkspace!.id, days);
    res.json({ ok: true, sentCount, data: getWorkspaceState(req.dmailWorkspace!.id) });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Quiet follow-up sweep failed.' });
  }
});

// AI Endpoints (with multi-provider failover)
app.post('/api/ai/variation', async (req: AuthedRequest, res: Response) => {
  try {
    const { subject, body, contact, variationIndex, routing } = req.body ?? {};
    if (typeof subject !== 'string' || typeof body !== 'string' || !subject.trim() || !body.trim()) {
      res.status(400).json({ error: 'Subject and body strings are required.' });
      return;
    }

    const safeContact = {
      first_name: String(contact?.first_name ?? 'there').slice(0, 80),
      company: String(contact?.company ?? 'your team').slice(0, 120),
      website: String(contact?.website ?? '').slice(0, 160),
      custom_1: String(contact?.custom_1 ?? '').slice(0, 200),
    };

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const wsRouting = wsState.settings.aiRouting;
    const senderName = wsState.accounts[0]?.displayName || '';
    const memoryContext = getWorkspaceMemoryPrompt(req.dmailWorkspace!.id);
    const playbookContext = getActivePlaybookPromptContext('Cold Outreach');
    const result = await runWithAiFailover({
      systemInstruction: [
        'Rewrite this cold outreach email so it reads like a sharp, real human sending a one-to-one note—natural contractions, varied sentence cadence, fresh phrasing—while keeping 100% of the core offer, facts, links, and call-to-action intact. Replace any remaining {first_name}, {company}, {website}, {custom_1} placeholders cleanly when present. Return JSON with keys: subject, body, changesSummary.',
        HUMAN_WRITING_CONSTITUTION,
        memoryContext,
        playbookContext,
      ]
        .filter(Boolean)
        .join('\n\n'),
      prompt: [
        `Generate a natural, human variation (#${Number(variationIndex) || 1}) of this cold outreach email for:`,
        senderName ? `Sender Name: ${senderName}` : '',
        `Recipient first name: ${safeContact.first_name}`,
        `Company: ${safeContact.company}`,
        safeContact.website ? `Website: ${safeContact.website}` : '',
        safeContact.custom_1 ? `Context note: ${safeContact.custom_1}` : '',
        '',
        `Original Subject: ${subject.slice(0, 300)}`,
        `Original Body:\n${body.slice(0, 4000)}`,
      ]
        .filter(Boolean)
        .join('\n'),
      expectJson: true,
      routing: routing ?? wsRouting,
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          subject: { type: Type.STRING },
          body: { type: Type.STRING },
          changesSummary: { type: Type.STRING },
        },
        required: ['subject', 'body', 'changesSummary'],
      },
    });

    const parsed = parseAiJson(result.text);
    res.json({
      subject: String(parsed?.subject || subject).trim(),
      body: polishHumanEmailCopy(String(parsed?.body || body).trim(), senderName),
      changesSummary: String(parsed?.changesSummary || 'Refreshed phrasing and opening cadence.'),
      _meta: {
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        failoverCount: result.failoverAttempts.length,
      },
    });
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Failed to generate email variation.' });
  }
});

app.post('/api/ai/analyze-spam', async (req: AuthedRequest, res: Response) => {
  try {
    const { subject, body, routing } = req.body ?? {};
    if (typeof subject !== 'string' || typeof body !== 'string' || !subject.trim() || !body.trim()) {
      res.status(400).json({ error: 'Subject and body strings are required.' });
      return;
    }

    const wsRouting = getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
    const result = await runWithAiFailover({
      systemInstruction:
        'You are an email deliverability auditor. Score the draft 1-100 (100 = cleanest inbox placement). Return JSON with keys: score (integer), riskLevel ("Low Risk" | "Moderate Risk" | "High Risk"), spamTriggers (string[]), recommendations (string[]), subjectAlternatives (string[] of 3 options preserving template variables).',
      prompt: `Analyze this cold outreach email draft:\n\nSubject: ${subject.slice(0, 300)}\n\nBody:\n${body.slice(0, 4000)}`,
      expectJson: true,
      routing: routing ?? wsRouting,
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          score: { type: Type.INTEGER },
          riskLevel: { type: Type.STRING },
          spamTriggers: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          subjectAlternatives: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['score', 'riskLevel', 'spamTriggers', 'recommendations', 'subjectAlternatives'],
      },
    });

    const parsed = parseAiJson(result.text);
    const score = Math.min(100, Math.max(1, Math.round(Number(parsed?.score) || 75)));
    const riskLevel =
      typeof parsed?.riskLevel === 'string' && parsed.riskLevel.trim()
        ? parsed.riskLevel.trim()
        : score >= 80
          ? 'Low Risk'
          : score >= 55
            ? 'Moderate Risk'
            : 'High Risk';
    res.json({
      score,
      riskLevel,
      spamTriggers: Array.isArray(parsed?.spamTriggers) ? parsed.spamTriggers.map(String) : [],
      recommendations: Array.isArray(parsed?.recommendations) ? parsed.recommendations.map(String) : [],
      subjectAlternatives: Array.isArray(parsed?.subjectAlternatives)
        ? parsed.subjectAlternatives.map(String).slice(0, 3)
        : [],
      _meta: {
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
      },
    });
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Failed to analyze draft.' });
  }
});

app.post('/api/ai/classify-reply', async (req: AuthedRequest, res: Response) => {
  try {
    const { fromName, fromEmail, company, originalSubject, replyText, routing } = req.body ?? {};
    if (typeof replyText !== 'string' || !replyText.trim()) {
      res.status(400).json({ error: 'replyText is required.' });
      return;
    }

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const fromEmailLower = String(fromEmail ?? '').trim().toLowerCase();
    const hasMatchedSent = wsState.sentMessages.some(
      (s) => s.toEmail.toLowerCase() === fromEmailLower,
    );
    const isKnownContact = wsState.contacts.some(
      (c) => c.email.toLowerCase() === fromEmailLower,
    );

    if (
      isAutomatedPlatformEmail({
        fromEmail: fromEmailLower,
        fromName: typeof fromName === 'string' ? fromName : undefined,
        subject: typeof originalSubject === 'string' ? originalSubject : '',
        body: replyText,
        hasMatchedSent,
        isKnownContact,
      })
    ) {
      res.json({
        category: 'Bounce/Auto-Reply',
        confidence: 96,
        reason: 'Automated platform alert, newsletter, or receipt requiring no sales reply.',
        isUnsubscribeOrOptOut: false,
        suggestedReply: '',
      });
      return;
    }

    const wsRouting = wsState.settings.aiRouting;
    const senderName = wsState.accounts[0]?.displayName || '';
    const memoryContext = getWorkspaceMemoryPrompt(req.dmailWorkspace!.id);
    const playbookContext = getActivePlaybookPromptContext();
    const result = await runWithAiFailover({
      systemInstruction: [
        `You are a senior B2B sales intelligence agent. Classify the incoming email strictly into one of these 5 categories:
1. "Interested": Real human buyer expresses curiosity, asks for pricing/rates/quotes, says "yes", "tell me more", "send info", "keen", "let's talk", or shows positive buying intent.
2. "Meeting": Real human agrees to a call or demo, proposes or asks for dates/times (e.g. "Tuesday at 2pm", "send a calendar invite", "when are you free"), or asks for a booking link.
3. "Question": Real human asks a specific product, service, pricing, technical, or scope question before deciding.
4. "Not now": Real human declines, bad timing, already using a competitor, no budget, asks not to be contacted right now, or requests unsubscription / removal.
5. "Bounce/Auto-Reply": Out of office, delivery error, automated platform alert, SaaS notification, billing receipt, verification code, or newsletter.

Analyze the full text carefully. Return JSON with keys: category, confidence (integer 1-100), reason (1 sentence), isUnsubscribeOrOptOut (boolean), suggestedReply (string).`,
        HUMAN_WRITING_CONSTITUTION,
        memoryContext,
        playbookContext,
      ]
        .filter(Boolean)
        .join('\n\n'),
      prompt: [
        senderName ? `Sender Identity: ${senderName}` : '',
        `Prospect: ${String(fromName ?? 'Prospect').slice(0, 100)} <${String(fromEmail ?? '').slice(0, 140)}>`,
        company ? `Company: ${String(company).slice(0, 120)}` : '',
        originalSubject ? `Original Subject: ${String(originalSubject).slice(0, 240)}` : '',
        `Incoming Reply:\n${replyText.slice(0, 4000)}`,
      ]
        .filter(Boolean)
        .join('\n'),
      expectJson: true,
      routing: routing ?? wsRouting,
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          confidence: { type: Type.INTEGER },
          reason: { type: Type.STRING },
          isUnsubscribeOrOptOut: { type: Type.BOOLEAN },
          suggestedReply: { type: Type.STRING },
        },
        required: ['category', 'confidence', 'reason', 'isUnsubscribeOrOptOut', 'suggestedReply'],
      },
    });

    const parsed = parseAiJson(result.text);
    const rawCat = String(parsed?.category || '');
    const combinedText = `${originalSubject || ''} ${replyText}`.toLowerCase();

    let category = normalizeReplyCategory(rawCat);
    if (category !== 'Bounce/Auto-Reply') {
      if (/\b(out of office|auto-reply|automatic reply|on vacation)\b/.test(combinedText)) {
        category = 'Bounce/Auto-Reply';
      } else if (/\b(unsubscribe|stop|remove me|opt out|not interested|decline|bad timing|no budget)\b/.test(combinedText)) {
        category = 'Not now';
      } else if (/\b(calendar|book|tuesday|wednesday|thursday|monday|friday|slot|meet|call at|time to chat|schedule)\b/.test(combinedText)) {
        category = 'Meeting';
      } else if (/\b(pricing|cost|rates|quote|interested|tell me more|send info|let's talk|keen)\b/.test(combinedText)) {
        category = 'Interested';
      }
    }

    res.json({
      category,
      confidence: Math.min(100, Math.max(1, Math.round(Number(parsed?.confidence) || 85))),
      reason: String(parsed?.reason || 'AI classified reply intent from message content.'),
      isUnsubscribeOrOptOut: Boolean(parsed?.isUnsubscribeOrOptOut) || category === 'Not now',
      suggestedReply:
        category === 'Bounce/Auto-Reply'
          ? ''
          : polishHumanEmailCopy(String(parsed?.suggestedReply || ''), senderName),
    });
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Failed to classify reply.' });
  }
});

app.post('/api/ai/draft-reply', async (req: AuthedRequest, res: Response) => {
  try {
    const {
      fromName,
      company,
      replyText,
      category,
      toneInstruction,
      currentDraft,
      originalSentBody,
      closingTechnique,
      routing,
    } = req.body ?? {};
    if (typeof replyText !== 'string' || !replyText.trim()) {
      res.status(400).json({ error: 'replyText is required.' });
      return;
    }

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const wsRouting = wsState.settings.aiRouting;
    const senderName = wsState.accounts[0]?.displayName || '';
    const memoryContext = getWorkspaceMemoryPrompt(req.dmailWorkspace!.id);
    const playbookContext = getActivePlaybookPromptContext(
      typeof closingTechnique === 'string' ? closingTechnique : undefined,
    );
    const tacticDirective =
      typeof closingTechnique === 'string' && closingTechnique.trim() && closingTechnique !== 'auto'
        ? `Primary closing / reply technique to apply: ${closingTechnique.trim()}.`
        : 'Select the strongest matching closing or objection-handling technique from your trained playbook.';
    const explicitUserGuidance =
      typeof toneInstruction === 'string' ? toneInstruction.trim().slice(0, 1200) : '';

    const result = await runWithAiFailover({
      systemInstruction: [
        explicitUserGuidance
          ? `Write a direct, warm, genuinely human B2B email reply. CRITICAL PRIORITY: Follow the user's exact reply instructions word-for-word in intent—include every specific price, offer, link, time slot, fact, or constraint they instructed without omitting or contradicting it. ${tacticDirective}`
          : `Write a direct, warm, genuinely human B2B email reply under 80 words. ${tacticDirective} Sound like a real person replying from their own inbox—natural contractions, no robotic transitions, clear on next steps.`,
        HUMAN_WRITING_CONSTITUTION,
        memoryContext,
        playbookContext,
        'Return ONLY the final email body text ready to send (no commentary, no quotes, no markdown fences).',
      ]
        .filter(Boolean)
        .join('\n\n'),
      prompt: [
        explicitUserGuidance ? `USER INSTRUCTIONS (MUST FOLLOW EXACTLY): ${explicitUserGuidance}` : '',
        senderName ? `Sender Identity: ${senderName}` : '',
        `Prospect: ${String(fromName ?? 'Prospect').slice(0, 100)} (${String(company ?? '').slice(0, 120)})`,
        `Classification: ${String(category ?? 'Question').slice(0, 60)}`,
        typeof originalSentBody === 'string' && originalSentBody.trim()
          ? `Original Outbound Email:\n${originalSentBody.slice(0, 1000)}`
          : '',
        `Prospect's Incoming Reply:\n${replyText.slice(0, 3000)}`,
        typeof currentDraft === 'string' && currentDraft.trim()
          ? `Current Draft In Composer:\n${currentDraft.slice(0, 1500)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      expectJson: false,
      routing: routing ?? wsRouting,
    });

    res.json({
      draft: polishHumanEmailCopy(result.text, senderName),
      providerUsed: result.providerUsed,
      modelUsed: result.modelUsed,
    });
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Failed to draft reply.' });
  }
});

app.post('/api/ai/generate-offers', async (req: AuthedRequest, res: Response) => {
  try {
    const { leads, offerContext, routing } = req.body ?? {};
    if (!Array.isArray(leads) || leads.length === 0) {
      res.status(400).json({ error: 'leads array is required.' });
      return;
    }
    if (typeof offerContext !== 'string' || !offerContext.trim()) {
      res.status(400).json({ error: 'offerContext describing your product or service pitch is required.' });
      return;
    }

    const wsRouting = getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
    const memoryContext = getWorkspaceMemoryPrompt(req.dmailWorkspace!.id);
    const result = await generateOffersForLeads({
      leads,
      offerContext: offerContext.trim(),
      memoryContext,
      routing: routing ?? wsRouting,
    });
    res.json(result);
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'Failed to generate offers.' });
  }
});

const ALLOWED_AGENT_ACTION_TYPES = new Set([
  'research_sales_techniques',
  'toggle_sales_technique',
  'queue_custom_emails',
  'generate_leads',
  'generate_offers',
  'segment_leads',
  'create_segment',
  'delete_segment',
  'add_contacts',
  'delete_contacts',
  'validate_contacts',
  'create_campaign',
  'update_campaign',
  'launch_campaign',
  'delete_campaign',
  'pause_campaign',
  'resume_campaign',
  'enrich_leads',
  'reply_inbox_thread',
  'triage_inbox_thread',
  'send_direct_followup',
  'run_auto_closer',
  'followup_quiet_leads',
  'pause_queue',
  'resume_queue',
  'retry_failed_jobs',
  'clear_completed_queue',
  'sync_inbox',
  'add_dnc',
  'remove_dnc',
  'check_domain_dns',
  'run_warmup_cycle',
  'manage_sender',
  'navigate_view',
  'update_settings',
]);

interface RawAgentAction {
  type?: unknown;
  params?: unknown;
}

function userExplicitlyRequestedMultipleCampaigns(message: string): boolean {
  const lower = message.toLowerCase();
  return /\b(multiple|two|three|four|five|2|3|4|5|several|separate|each segment|different)\s+campaigns?\b/.test(
    lower,
  );
}

function sanitizeAgentActions(
  rawActions: unknown,
  userMessage: string,
  hasVerifiedBatch = false,
): Array<{ type: string; params: Record<string, unknown> }> {
  if (!Array.isArray(rawActions)) return [];
  const allowMultiCampaign = userExplicitlyRequestedMultipleCampaigns(userMessage);
  const out: Array<{ type: string; params: Record<string, unknown> }> = [];
  const seenCampaignNames = new Set<string>();
  let hasCampaignCreate = false;
  let hasBatchQueue = false;
  const rawHasBatchAction = rawActions.some(
    (a) => a && typeof a === 'object' && (a as RawAgentAction).type === 'queue_custom_emails',
  );

  for (const item of rawActions) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as RawAgentAction;
    const type = typeof raw.type === 'string' ? raw.type.trim() : '';
    if (!type || !ALLOWED_AGENT_ACTION_TYPES.has(type)) continue;
    const params =
      raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)
        ? { ...(raw.params as Record<string, unknown>) }
        : {};

    if (type === 'create_campaign') {
      if (hasVerifiedBatch && rawHasBatchAction && !allowMultiCampaign) {
        continue;
      }
      const normalizedName = String(params.name || 'New Campaign').trim().toLowerCase();
      if (!allowMultiCampaign && (hasCampaignCreate || hasBatchQueue)) {
        continue;
      }
      if (seenCampaignNames.has(normalizedName)) {
        continue;
      }
      seenCampaignNames.add(normalizedName);
      hasCampaignCreate = true;
      out.push({ type, params });
      continue;
    }

    if (type === 'queue_custom_emails') {
      if (!allowMultiCampaign && (hasCampaignCreate || hasBatchQueue)) {
        continue;
      }
      const items = Array.isArray(params.items) ? params.items : [];
      if (items.length === 0) continue;
      hasBatchQueue = true;
      out.push({ type, params });
      continue;
    }

    out.push({ type, params });
  }

  return out;
}

interface ParsedBatchItemInput {
  email?: unknown;
  first_name?: unknown;
  company?: unknown;
  subject?: unknown;
  body?: unknown;
}

function normalizeParsedBatchItems(raw: unknown): Array<{
  email: string;
  first_name?: string;
  company?: string;
  subject: string;
  body: string;
}> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ email: string; first_name?: string; company?: string; subject: string; body: string }> = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as ParsedBatchItemInput;
    const email = String(obj.email || '').trim().toLowerCase();
    const subject = String(obj.subject || '').trim();
    const body = String(obj.body || '').trim();
    if (!email || !email.includes('@') || !body) continue;
    out.push({
      email,
      ...(typeof obj.first_name === 'string' && obj.first_name.trim()
        ? { first_name: obj.first_name.trim() }
        : {}),
      ...(typeof obj.company === 'string' && obj.company.trim()
        ? { company: obj.company.trim() }
        : {}),
      subject: subject || 'Quick note',
      body,
    });
  }
  return out.slice(0, 500);
}

app.post('/api/ai/agent', async (req: AuthedRequest, res: Response) => {
  try {
    const { message, history, workspaceSummary, routing, attachmentsMeta, parsedBatchItems } = req.body ?? {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    const verifiedBatchItems = normalizeParsedBatchItems(parsedBatchItems);
    const historyTurns = Array.isArray(history)
      ? history
          .slice(-20)
          .filter((h: { role?: string; content?: string }) => typeof h?.content === 'string' && h.content.trim().length > 0)
          .map((h: { role?: string; content?: string }) => ({
            role: (h.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: String(h.content).slice(0, 1800),
          }))
      : [];

    const wsId = req.dmailWorkspace!.id;
    const wsState = getWorkspaceState(wsId);
    const wsRouting = wsState.settings.aiRouting;
    const effectiveRouting = routing ?? wsRouting;
    const memoryContext = getWorkspaceMemoryPrompt(wsId);
    const playbookContext = getActivePlaybookPromptContext();

    const batchContextBlock =
      verifiedBatchItems.length > 0
        ? [
            `Structured Personalized Recipient Batch Attached/Parsed (${verifiedBatchItems.length} recipients total):`,
            ...verifiedBatchItems.slice(0, 25).map(
              (it, idx) =>
                `${idx + 1}. ${it.email} | Name: ${it.first_name || '—'} | Company: ${it.company || '—'} | Subject: ${it.subject} | Body preview: ${it.body.slice(0, 180).replace(/\s+/g, ' ')}`,
            ),
            verifiedBatchItems.length > 25
              ? `...and ${verifiedBatchItems.length - 25} more recipients already parsed cleanly on the server.`
              : '',
            'IMPORTANT: If the user asks to send, queue, schedule, or draft these personalized messages, emit a single "queue_custom_emails" action. You only need to include the first few items or an empty array—the server will automatically preserve all parsed recipients verbatim without truncating or rewriting anyone’s message.',
          ]
            .filter(Boolean)
            .join('\n')
        : '';

    const attachmentsBlock =
      Array.isArray(attachmentsMeta) && attachmentsMeta.length > 0
        ? `Attached Files: ${attachmentsMeta
            .map((a: { name?: string; kind?: string; itemsCount?: number }) =>
              `${String(a?.name || 'file')} (${String(a?.kind || 'document')}${a?.itemsCount ? `, ${a.itemsCount} rows` : ''})`,
            )
            .join(', ')}`
        : '';

    const result = await runWithAiFailover({
      systemInstruction: [
        AGENT_HUMAN_PERSONA,
        HUMAN_WRITING_CONSTITUTION,
        memoryContext || 'Long-Term Workspace Memory: (none saved yet — capture useful facts/preferences/offers whenever the user shares them).',
        playbookContext,
        `Available action types and exact params:
1. "research_sales_techniques": { "topic": string }
2. "toggle_sales_technique": { "techniqueId"?: string, "techniqueName"?: string, "enabled": boolean }
3. "queue_custom_emails": { "campaignName"?: string, "scheduleAt"?: string, "launchImmediately"?: boolean, "items": Array<{ "email": string, "first_name"?: string, "company"?: string, "subject": string, "body": string }> }
4. "generate_leads": { "query": string, "industry": string, "location": string, "limit": number (1-1500), "source": "auto" | "overpass_bulk" | "nominatim_osm" | "github_orgs", "generateOffers"?: boolean, "offerContext"?: string }
5. "generate_offers": { "offerContext": string, "segmentName"?: string, "industry"?: string, "location"?: string, "emails"?: string[], "onlyMissing"?: boolean, "limit"?: number }
6. "segment_leads": { "segmentName": string, "tag"?: string, "emails"?: string[], "criteria"?: { "industry"?: string, "location"?: string, "validationStatus"?: string, "status"?: string, "leadSource"?: string, "search"?: string } }
7. "create_segment": { "name": string, "emails"?: string[], "filters"?: { "industry"?: string, "location"?: string, "validationStatus"?: string, "status"?: string, "leadSource"?: string, "search"?: string, "tag"?: string } }
8. "delete_segment": { "segmentId"?: string, "segmentName"?: string }
9. "add_contacts": { "contacts": Array<{ "email": string, "first_name"?: string, "last_name"?: string, "company"?: string, "role"?: string, "website"?: string, "industry"?: string, "location"?: string, "segment"?: string, "custom_1"?: string }> }
10. "delete_contacts": { "emails"?: string[], "segmentName"?: string, "company"?: string }
11. "validate_contacts": { "onlyUnvalidated": boolean }
12. "create_campaign": { "name": string, "segmentName"?: string, "subject1": string, "body1": string, "subject2"?: string, "body2"?: string, "delayDays2"?: number, "subject3"?: string, "body3"?: string, "delayDays3"?: number, "minDelaySec"?: number, "maxDelaySec"?: number, "sendingWindow"?: { "enabled"?: boolean, "startHour"?: number, "endHour"?: number, "weekdaysOnly"?: boolean, "timezoneOffsetMinutes"?: number, "timezoneLabel"?: string }, "useAiVariation": boolean, "launchImmediately": boolean, "scheduledStartAt"?: string }
13. "update_campaign": { "campaignId"?: string, "campaignName"?: string, "name"?: string, "segmentName"?: string, "subject1"?: string, "body1"?: string, "subject2"?: string, "body2"?: string, "delayDays2"?: number, "subject3"?: string, "body3"?: string, "delayDays3"?: number, "minDelaySec"?: number, "maxDelaySec"?: number, "sendingWindow"?: { "enabled"?: boolean, "startHour"?: number, "endHour"?: number, "weekdaysOnly"?: boolean, "timezoneOffsetMinutes"?: number, "timezoneLabel"?: string }, "useAiVariation"?: boolean }
14. "launch_campaign": { "campaignId"?: string, "campaignName"?: string, "scheduledStartAt"?: string }
15. "delete_campaign": { "campaignId"?: string, "campaignName"?: string }
16. "pause_campaign": { "campaignId"?: string, "campaignName"?: string }
17. "resume_campaign": { "campaignId"?: string, "campaignName"?: string }
18. "enrich_leads": { "segmentName"?: string, "limit"?: number }
19. "reply_inbox_thread": { "threadId"?: string, "contactEmail"?: string, "body": string }
20. "triage_inbox_thread": { "threadId"?: string, "contactEmail"?: string, "action": "won" | "snooze" | "dnc" | "category", "hours"?: number, "category"?: "Interested" | "Meeting" | "Question" | "Not now" | "Bounce/Auto-Reply", "reason"?: string }
21. "send_direct_followup": { "toEmail": string, "toName"?: string, "company"?: string, "subject": string, "body": string, "senderEmail"?: string }
22. "run_auto_closer": {}
23. "followup_quiet_leads": { "daysThreshold"?: number }
24. "pause_queue": {}
25. "resume_queue": {}
26. "retry_failed_jobs": { "campaignId"?: string, "campaignName"?: string }
27. "clear_completed_queue": {}
28. "sync_inbox": {}
29. "add_dnc": { "email": string, "reason": string }
30. "remove_dnc": { "email": string }
31. "check_domain_dns": { "domainOrEmail": string }
32. "run_warmup_cycle": { "accountEmail"?: string }
33. "manage_sender": { "accountEmail"?: string, "accountId"?: string, "action": "pause" | "resume" | "reset_health" }
34. "navigate_view": { "view": "today" | "inbox" | "campaigns" | "audience" | "senders" | "settings" }
35. "update_settings": { "globalDailyCap"?: number, "globalBatchCap"?: number, "minDelaySec"?: number, "maxDelaySec"?: number, "bypassHealthCheck"?: boolean }

Strict Action & Reliability Rules (MUST FOLLOW):
- ONE CAMPAIGN PER REQUEST: Never emit more than one "create_campaign" action unless the user explicitly asks for multiple separate campaigns. Never emit both "create_campaign" and "queue_custom_emails" for the same request.
- CHECK EXISTING CAMPAIGNS FIRST: Look at Live Workspace Context.campaigns before creating anything. If the user asks to edit, rewrite, adjust delay window, schedule, or launch a campaign that already exists, use "update_campaign" or "launch_campaign" instead of calling "create_campaign" again.
- PRESERVE PERSONALIZED MESSAGES VERBATIM: When the user pastes or uploads individual custom messages per recipient (or provides a structured batch), ALWAYS use "queue_custom_emails" (NOT "create_campaign") and keep each person's exact subject and body without merging everyone into one generic template.
- RESPECT CURRENT STATE & PREREQUISITES: Check Live Workspace Context (accountsCount, healthySendersCount, sendEligibleSendersCount, bypassHealthCheck, contactsCount, activeContactsCount, segments, campaigns). Never claim an email was sent or a campaign is live if accountsCount === 0, sendEligibleSendersCount === 0 (or healthySendersCount === 0 when bypassHealthCheck is false), or activeContactsCount === 0—be upfront about what's missing and draft instead (set "launchImmediately": false) if senders or contacts aren't ready.
- CONVERSATION & QUESTIONS: If the user is only asking a question, brainstorming copy, or giving feedback without asking you to modify the workspace, return "actions": [] and answer cleanly.
- LAUNCH CONFIRMATION: Only set "launchImmediately": true (or emit "launch_campaign") when the user actually asked to start/launch/send now. Otherwise create a draft ("launchImmediately": false) so nothing sends accidentally.

Memory & Conversation Output Rules:
- Whenever the user states a durable preference, voice/sign-off rule, target ICP, product offer, booking link, company fact, or explicit "remember X" / "forget X", include an entry in "memoryUpdates":
  [{ "op": "add" | "update" | "remove", "id"?: string (required when updating/removing by existing memory id), "category": "voice_tone" | "offer_icp" | "company_context" | "user_preference" | "rule" | "learned_fact", "fact": string, "pinned"?: boolean }].
- Do NOT save temporary one-off commands ("pause the queue") as memories—only durable knowledge that helps future sessions.
- If this looks like the start of a fresh topic or 1st turn in a chat, you may also include a concise 2–5 word "suggestedTitle" for the chat thread.

Output strictly JSON:
{
  "reply": string (plain, natural, human teammate voice—use contractions, no robotic phrasing, never claim an action happened unless it is in "actions"),
  "actions": Array<{ "type": string, "params": object }>,
  "memoryUpdates"?: Array<{ "op"?: "add" | "update" | "remove", "id"?: string, "category": string, "fact": string, "pinned"?: boolean }>,
  "suggestedTitle"?: string
}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      messages: historyTurns,
      prompt: [
        `Live Workspace Context:\n${JSON.stringify(workspaceSummary ?? {}, null, 2)}`,
        attachmentsBlock,
        batchContextBlock,
        `Current User Message:\n${message.slice(0, 48000)}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      thinkingLevel: effectiveRouting?.geminiThinkingLevel || 'HIGH',
      expectJson: true,
      routing: effectiveRouting,
    });

    const parsed = parseAiJson<{
      reply?: string;
      actions?: unknown[];
      memoryUpdates?: AgentMemoryUpdateInput[];
      suggestedTitle?: string;
    }>(result.text);

    const hydratedRawActions = Array.isArray(parsed.actions)
      ? parsed.actions.map((act) => {
          if (
            verifiedBatchItems.length > 0 &&
            act &&
            typeof act === 'object' &&
            (act as RawAgentAction).type === 'queue_custom_emails'
          ) {
            const rawParams =
              (act as RawAgentAction).params &&
              typeof (act as RawAgentAction).params === 'object' &&
              !Array.isArray((act as RawAgentAction).params)
                ? { ...((act as RawAgentAction).params as Record<string, unknown>) }
                : {};
            const aiItems = Array.isArray(rawParams.items) ? rawParams.items : [];
            if (aiItems.length < verifiedBatchItems.length) {
              rawParams.items = verifiedBatchItems;
            }
            return { type: 'queue_custom_emails', params: rawParams };
          }
          return act;
        })
      : [];

    const sanitizedActions = sanitizeAgentActions(hydratedRawActions, message, verifiedBatchItems.length > 0);
    const memUpdates = Array.isArray(parsed.memoryUpdates) ? parsed.memoryUpdates : [];
    const memOutcome =
      memUpdates.length > 0
        ? applyAgentMemoryUpdatesServer(wsId, memUpdates, 'chat')
        : { aiMemories: wsState.aiMemories ?? [], savedItems: [], removedIds: [] };

    res.json({
      reply:
        typeof parsed.reply === 'string' && parsed.reply.trim()
          ? parsed.reply.trim()
          : sanitizedActions.length > 0
            ? 'Got it — running that for you now.'
            : 'Done.',
      actions: sanitizedActions,
      memoriesSaved: memOutcome.savedItems,
      aiMemories: memOutcome.aiMemories,
      suggestedTitle:
        typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim()
          ? parsed.suggestedTitle.trim().slice(0, 60)
          : undefined,
      providerUsed: result.providerUsed,
      modelUsed: result.modelUsed,
      tokensUsed: result.tokensUsed,
      failoverAttempts: result.failoverAttempts,
    });
  } catch (err: unknown) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'AI command failed.' });
  }
});

// Free Real Lead Discovery API
app.post('/api/leads/discover', async (req: AuthedRequest, res: Response) => {
  try {
    const { query, industry, location, limit, source, routing } = req.body ?? {};
    if (!query && !industry && !location) {
      res.status(400).json({ error: 'Provide a search query, industry, or location.' });
      return;
    }

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const excludeEmails = [
      ...(wsState.contacts || []).map((c) => c.email),
      ...(wsState.dncList || []).map((d) => d.email),
    ];
    const result = await discoverFreeLeads({
      query: String(query ?? '').slice(0, 120),
      industry: String(industry ?? '').slice(0, 80),
      location: String(location ?? '').slice(0, 80),
      limit: Number(limit) || 10,
      source: source || 'auto',
      excludeEmails,
      routing: routing ?? wsState.settings.aiRouting,
    });

    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Lead discovery failed.' });
  }
});

app.post('/api/leads/jobs', (req: AuthedRequest, res: Response) => {
  try {
    const { query, industry, location, limit, source, generateOffers, offerContext, routing } = req.body ?? {};
    if (!query && !industry && !location) {
      res.status(400).json({ error: 'Provide a search query, industry, or location.' });
      return;
    }

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const excludeEmails = [
      ...(wsState.contacts || []).map((c) => c.email),
      ...(wsState.dncList || []).map((d) => d.email),
    ];
    const job = startLeadDiscoveryJob({
      query: String(query ?? '').slice(0, 120),
      industry: String(industry ?? '').slice(0, 80),
      location: String(location ?? '').slice(0, 80),
      limit: Math.min(2000, Math.max(1, Number(limit) || 500)),
      source: source || 'auto',
      excludeEmails,
      generateOffers: Boolean(generateOffers),
      offerContext: typeof offerContext === 'string' ? offerContext.slice(0, 1200) : undefined,
      routing: routing ?? wsState.settings.aiRouting,
    });

    res.json({
      id: job.id,
      status: job.status,
      targetLimit: job.targetLimit,
      startedAt: job.startedAt,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start lead discovery job.' });
  }
});

app.get('/api/leads/jobs/:jobId', (req: AuthedRequest, res: Response) => {
  const jobId = String(req.params.jobId || '').trim();
  const since = Number(req.query.since) || 0;
  const snapshot = getLeadDiscoveryJobSnapshot(jobId, since);
  if (!snapshot) {
    res.status(404).json({ error: 'Lead discovery job not found.' });
    return;
  }
  res.json(snapshot);
});

app.delete('/api/leads/jobs/:jobId', (req: AuthedRequest, res: Response) => {
  const jobId = String(req.params.jobId || '').trim();
  const ok = cancelLeadDiscoveryJob(jobId);
  res.json({ ok });
});

app.post('/api/leads/validate-email', async (req: AuthedRequest, res: Response) => {
  try {
    const { email } = req.body ?? {};
    if (typeof email !== 'string' || !email.trim()) {
      res.status(400).json({ error: 'email string is required.' });
      return;
    }
    const validation = await validateEmailReal(email);
    res.json(validation);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Email validation failed.' });
  }
});

app.post('/api/leads/validate-batch', async (req: AuthedRequest, res: Response) => {
  try {
    const { emails } = req.body ?? {};
    if (!Array.isArray(emails) || emails.length === 0) {
      res.status(400).json({ error: 'emails array is required.' });
      return;
    }
    const bounded = emails.slice(0, 50).map((e) => String(e));
    const results = await Promise.all(bounded.map((e) => validateEmailReal(e)));
    res.json({ results });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Batch validation failed.' });
  }
});

app.post('/api/leads/enrich', async (req: AuthedRequest, res: Response) => {
  try {
    const { leads, routing } = req.body ?? {};
    if (!Array.isArray(leads) || leads.length === 0) {
      res.status(400).json({ error: 'leads array is required.' });
      return;
    }
    const wsRouting = getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
    const memoryContext = getWorkspaceMemoryPrompt(req.dmailWorkspace!.id);
    const result = await enrichLeadWebsites({
      leads,
      memoryContext,
      routing: routing ?? wsRouting,
    });
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Lead enrichment failed.' });
  }
});

// Workspace-Scoped SMTP / IMAP Endpoints (Encrypted with AES-256-GCM)
app.get('/api/smtp/status', (req: AuthedRequest, res: Response) => {
  res.json({
    activeAccountIds: getActiveSmtpAccountIds(req.dmailWorkspace!.id),
    activeEmails: getActiveSmtpAccountEmails(req.dmailWorkspace!.id),
  });
});

app.post('/api/smtp/connect', async (req: AuthedRequest, res: Response) => {
  try {
    const {
      accountId,
      email,
      displayName,
      password,
      provider,
      smtpHost,
      smtpPort,
      imapHost,
      imapPort,
    } = req.body ?? {};

    const connected = await verifyAndSaveSmtpAccount({
      workspaceId: req.dmailWorkspace!.id,
      accountId: typeof accountId === 'string' ? accountId : undefined,
      email: String(email ?? ''),
      displayName: typeof displayName === 'string' ? displayName : undefined,
      password: String(password ?? ''),
      provider: provider === 'custom_smtp' ? 'custom_smtp' : provider === 'gmail_app_password' ? 'gmail_app_password' : undefined,
      smtpHost: typeof smtpHost === 'string' ? smtpHost : undefined,
      smtpPort: smtpPort !== undefined ? Number(smtpPort) : undefined,
      imapHost: typeof imapHost === 'string' ? imapHost : undefined,
      imapPort: imapPort !== undefined ? Number(imapPort) : undefined,
    });

    res.json({ ok: true, ...connected });
  } catch (err: unknown) {
    if (err instanceof SmtpServiceError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to connect SMTP account.' });
  }
});

app.delete('/api/smtp/credentials/:accountId', (req: AuthedRequest, res: Response) => {
  const accountId = String(req.params.accountId || '').trim();
  if (accountId) {
    deleteSmtpCredentials(req.dmailWorkspace!.id, accountId);
  }
  res.json({ ok: true });
});

app.post('/api/smtp/send', async (req: AuthedRequest, res: Response) => {
  try {
    const { accountId, to, subject, body, threadId, inReplyTo, includeUnsubscribe, unsubscribeLabel } =
      req.body ?? {};
    if (!accountId || !to || !subject || !body) {
      res.status(400).json({ error: 'accountId, to, subject, and body are required.' });
      return;
    }

    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const senderAcc = wsState.accounts.find((a) => a.id === String(accountId));
    let finalBody = String(body);
    let listUnsubscribeUrl: string | undefined;
    if (includeUnsubscribe) {
      if (senderAcc?.email) {
        listUnsubscribeUrl = `mailto:${senderAcc.email}?subject=Unsubscribe`;
      }
      const rawLabel = typeof unsubscribeLabel === 'string' ? unsubscribeLabel.trim().slice(0, 140) : '';
      const label =
        !rawLabel || rawLabel === "If you'd prefer not to hear from me again, opt out here"
          ? "Reply stop anytime if you'd rather not hear from me."
          : rawLabel;
      finalBody = `${finalBody.trimEnd()}\n\n---\n${label}`;
    }

    const result = await sendViaSmtpAccount({
      workspaceId: req.dmailWorkspace!.id,
      accountId: String(accountId),
      senderEmail: senderAcc?.email,
      to: String(to),
      subject: String(subject),
      body: finalBody,
      threadId: typeof threadId === 'string' ? threadId : undefined,
      inReplyTo: typeof inReplyTo === 'string' ? inReplyTo : undefined,
      listUnsubscribeUrl,
    });
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof SmtpServiceError) {
      res.status(err.status).json({ error: err.message, code: err.status });
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : 'SMTP send failed.' });
  }
});

app.get('/api/smtp/messages', async (req: AuthedRequest, res: Response) => {
  try {
    const accountId = String(req.query.accountId || '').trim();
    if (!accountId) {
      res.status(400).json({ error: 'accountId is required.' });
      return;
    }
    const maxResults = Math.min(25, Math.max(1, Number(req.query.maxResults) || 15));
    const wsState = getWorkspaceState(req.dmailWorkspace!.id);
    const senderAcc = wsState.accounts.find((a) => a.id === accountId);
    const messages = await fetchInboxMessagesViaImap(
      req.dmailWorkspace!.id,
      accountId,
      maxResults,
      senderAcc?.email,
    );
    res.json({ messages });
  } catch (err: unknown) {
    if (err instanceof SmtpServiceError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : 'IMAP sync failed.' });
  }
});

// Deliverability Shield, Warmup & Webhooks
app.post('/api/deliverability/check', async (req: AuthedRequest, res: Response) => {
  try {
    const { domain, selectors } = req.body ?? {};
    const extraSelectors = Array.isArray(selectors) ? selectors.map(String) : [];
    const report = await checkDomainDeliverability(String(domain ?? ''), extraSelectors);
    res.json(report);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'DNS deliverability check failed.' });
  }
});

app.post('/api/warmup/run', async (req: AuthedRequest, res: Response) => {
  try {
    const { accounts, routing } = req.body ?? {};
    if (!Array.isArray(accounts)) {
      res.status(400).json({ error: 'accounts array is required.' });
      return;
    }
    const wsRouting = getWorkspaceState(req.dmailWorkspace!.id).settings.aiRouting;
    const result = await runWarmupExchangeCycle({
      workspaceId: req.dmailWorkspace!.id,
      accounts,
      routing: routing ?? wsRouting,
    });
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Warmup cycle failed.' });
  }
});

app.post('/api/webhooks/push', async (req: AuthedRequest, res: Response) => {
  try {
    const { url, event, payload } = req.body ?? {};
    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'Webhook URL is required.' });
      return;
    }
    const result = await pushCrmWebhook(
      url,
      String(event || 'dmail.event').slice(0, 80),
      typeof payload === 'object' && payload ? (payload as Record<string, unknown>) : {},
    );
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook push failed.' });
  }
});

// Public One-Click Unsubscribe Endpoint (HMAC token bound to workspaceId + email)
app.get('/api/unsubscribe', (req: Request, res: Response) => {
  const token = String(req.query.token || '');
  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    res
      .status(400)
      .type('html')
      .send(
        '<!doctype html><html><body style="font-family:sans-serif;padding:40px;background:#0b0c0e;color:#e8e9eb"><h2>Invalid or expired unsubscribe link</h2><p>Please reply STOP to be removed manually.</p></body></html>',
      );
    return;
  }
  applyUnsubscribeToWorkspaceFile(verified.workspaceId, verified.email);
  res
    .status(200)
    .type('html')
    .send(
      `<!doctype html><html><body style="font-family:sans-serif;padding:40px;max-width:520px;margin:0 auto;background:#0b0c0e;color:#e8e9eb"><h2>You are unsubscribed</h2><p><strong>${escapeHtml(verified.email)}</strong> has been permanently added to Do Not Contact and all future follow-ups have been halted.</p></body></html>`,
    );
});

app.post('/api/unsubscribe', (req: Request, res: Response) => {
  const token = String(req.query.token || req.body?.token || '');
  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    res.status(400).json({ error: 'Invalid unsubscribe token.' });
    return;
  }
  applyUnsubscribeToWorkspaceFile(verified.workspaceId, verified.email);
  res.json({ ok: true, email: verified.email });
});

async function startServer() {
  startAutonomousOutreachEngine();

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
  }
  sheetsMap.delete(id);
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const parsed = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (parsed.search ? '&' + parsed.search.slice(1) : '') + (parsed.hash || '');
}
export class ErrorOverlay {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'API route not found' });
          return;
        }
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dmail console server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
