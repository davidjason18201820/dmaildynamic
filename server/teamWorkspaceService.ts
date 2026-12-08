import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createSignedSessionToken,
  decryptVaultJson,
  encryptVaultJson,
  getEncryptionKeyBuf,
  revokeSignedSessionToken,
  verifyFirebaseIdToken,
  verifySignedSessionToken,
} from './cryptoVault.ts';

export type PersonalKeyMode =
  | 'personal_with_server_fallback'
  | 'personal_only'
  | 'server_only';

export type PersonalKeyProvider =
  | 'gemini'
  | 'groq'
  | 'opencode'
  | 'ollama'
  | 'openrouter';

export type WorkspaceRole = 'owner' | 'admin' | 'member';

export interface StoredUserRecord {
  id: string;
  email: string;
  name: string;
  photoUrl?: string;
  passwordHash?: string;
  salt?: string;
  authProvider: 'password' | 'google';
  googleSub?: string;
  firebaseUid?: string;
  activeWorkspaceId?: string;
  createdAt: string;
}

export interface PublicUserProfile {
  id: string;
  email: string;
  name: string;
  photoUrl?: string;
  authProvider: 'password' | 'google';
  googleSub?: string;
  firebaseUid?: string;
  activeWorkspaceId?: string;
  createdAt: string;
}

export interface WorkspaceMemberRecord {
  userId: string;
  email: string;
  name: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceInviteRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  email: string;
  role: 'admin' | 'member';
  invitedByUserId: string;
  invitedByEmail: string;
  status: 'pending' | 'accepted' | 'revoked';
  createdAt: string;
}

export interface TeamWorkspaceRecord {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
  members: WorkspaceMemberRecord[];
  invites: WorkspaceInviteRecord[];
}

export interface StoredPersonalApiKeys {
  keyMode: PersonalKeyMode;
  geminiApiKey?: string;
  groqApiKey?: string;
  opencodeApiKey?: string;
  ollamaApiKey?: string;
  ollamaBaseUrl?: string;
  openrouterApiKey?: string;
  updatedAt?: string;
}

const DATA_DIR = process.env.DMAIL_DATA_DIR?.trim()
  ? path.resolve(process.env.DMAIL_DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
const VAULTS_DIR = path.resolve(DATA_DIR, 'vaults');
const WORKSPACES_DIR = path.resolve(DATA_DIR, 'workspaces');
const USERS_INDEX_FILE = path.resolve(DATA_DIR, 'users.json');
const TEAMS_INDEX_FILE = path.resolve(DATA_DIR, 'teams.json');
const LEGACY_WORKSPACE_FILE = path.resolve(DATA_DIR, 'workspace.json');

const UNSUBSCRIBE_SECRET = (() => {
  const explicit = process.env.DMAIL_UNSUBSCRIBE_SECRET?.trim();
  if (explicit) return explicit;
  const fallbackMaterial =
    process.env.DMAIL_SESSION_SECRET?.trim() || process.env.DMAIL_ENCRYPTION_KEY?.trim();
  if (fallbackMaterial) {
    return crypto
      .scryptSync(fallbackMaterial, 'dmail-unsubscribe-salt-v1', 32)
      .toString('hex');
  }
  return crypto
    .createHmac('sha256', getEncryptionKeyBuf())
    .update('dmail-unsubscribe-salt-v1')
    .digest('hex');
})();

function ensureDirs(): void {
  for (const dir of [DATA_DIR, VAULTS_DIR, WORKSPACES_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function isValidSafeId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function safeResolveInDir(baseDir: string, filename: string): string {
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  return resolved;
}

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  ensureDirs();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode });
  fs.renameSync(tmp, filePath);
}

function readUsersList(): StoredUserRecord[] {
  ensureDirs();
  if (!fs.existsSync(USERS_INDEX_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(USERS_INDEX_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeUsersList(users: StoredUserRecord[]): void {
  atomicWriteJson(USERS_INDEX_FILE, users);
}

function readTeamsList(): TeamWorkspaceRecord[] {
  ensureDirs();
  if (!fs.existsSync(TEAMS_INDEX_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(TEAMS_INDEX_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeTeamsList(teams: TeamWorkspaceRecord[]): void {
  atomicWriteJson(TEAMS_INDEX_FILE, teams);
}

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

function toPublicUser(u: StoredUserRecord): PublicUserProfile {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    ...(u.photoUrl ? { photoUrl: u.photoUrl } : {}),
    authProvider: u.authProvider || 'password',
    ...(u.googleSub ? { googleSub: u.googleSub } : {}),
    firebaseUid: u.firebaseUid,
    activeWorkspaceId: u.activeWorkspaceId,
    createdAt: u.createdAt,
  };
}

function ensureDefaultPersonalWorkspace(
  user: StoredUserRecord,
  cloneLegacyIfFirstWorkspace = false,
): TeamWorkspaceRecord {
  const teams = readTeamsList();
  const memberWorkspaces = teams.filter((t) =>
    t.members.some((m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase()),
  );
  if (memberWorkspaces.length > 0) {
    // Sync userId if invited previously by email
    let dirty = false;
    for (const ws of memberWorkspaces) {
      for (const m of ws.members) {
        if (m.email.toLowerCase() === user.email.toLowerCase() && m.userId !== user.id) {
          m.userId = user.id;
          dirty = true;
        }
      }
    }
    if (dirty) writeTeamsList(teams);
    return memberWorkspaces.find((w) => w.id === user.activeWorkspaceId) ?? memberWorkspaces[0];
  }

  const deterministicFbWsId = user.firebaseUid
    ? `ws_${user.firebaseUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`
    : '';
  const wsId =
    deterministicFbWsId && !teams.some((t) => t.id === deterministicFbWsId)
      ? deterministicFbWsId
      : `ws_${crypto.randomBytes(6).toString('hex')}`;
  const wsName = `${user.name.split(' ')[0] || 'My'}'s Workspace`;
  const created: TeamWorkspaceRecord = {
    id: wsId,
    name: wsName,
    ownerId: user.id,
    createdAt: new Date().toISOString(),
    members: [
      {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: 'owner',
        joinedAt: new Date().toISOString(),
      },
    ],
    invites: [],
  };
  teams.push(created);
  writeTeamsList(teams);

  // Update user's activeWorkspaceId
  const users = readUsersList();
  const idx = users.findIndex((item) => item.id === user.id);
  if (idx >= 0) {
    users[idx].activeWorkspaceId = wsId;
    writeUsersList(users);
  }

  if (cloneLegacyIfFirstWorkspace && teams.length === 1 && fs.existsSync(LEGACY_WORKSPACE_FILE)) {
    try {
      const targetWs = getWorkspaceFilePath(wsId);
      if (!fs.existsSync(targetWs)) {
        fs.copyFileSync(LEGACY_WORKSPACE_FILE, targetWs);
      }
    } catch {
      // ignore non-fatal legacy migration error
    }
  }

  return created;
}

export function registerUser(params: {
  email: string;
  password: string;
  name?: string;
}): { user: PublicUserProfile; token: string; activeWorkspaceId: string } {
  const email = String(params.email || '').trim().toLowerCase();
  const password = String(params.password || '');
  const name = String(params.name || '').trim() || email.split('@')[0] || 'User';

  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new Error('Enter a valid email address.');
  }
  if (password.length < 6 || password.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }

  const users = readUsersList();
  if (users.some((u) => u.email.toLowerCase() === email)) {
    throw new Error('An account with this email already exists. Sign in instead.');
  }

  const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(password, salt);
  const record: StoredUserRecord = {
    id: userId,
    email,
    name: name.slice(0, 80),
    passwordHash,
    salt,
    authProvider: 'password',
    createdAt: new Date().toISOString(),
  };

  users.push(record);
  writeUsersList(users);

  const ws = ensureDefaultPersonalWorkspace(record, true);
  record.activeWorkspaceId = ws.id;
  const token = createSignedSessionToken(record.id, record.email);
  return {
    user: toPublicUser(record),
    token,
    activeWorkspaceId: ws.id,
  };
}

export function loginUser(params: {
  email: string;
  password: string;
}): { user: PublicUserProfile; token: string; activeWorkspaceId: string } {
  const email = String(params.email || '').trim().toLowerCase();
  const password = String(params.password || '');
  if (!email || !password) {
    throw new Error('Email and password are required.');
  }

  const users = readUsersList();
  const found = users.find((u) => u.email.toLowerCase() === email);
  if (!found || !found.passwordHash || !found.salt) {
    throw new Error('Invalid email or password.');
  }

  const expectedBuf = Buffer.from(found.passwordHash, 'hex');
  const actualBuf = Buffer.from(hashPassword(password, found.salt), 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error('Invalid email or password.');
  }

  const ws = ensureDefaultPersonalWorkspace(found, false);
  const token = createSignedSessionToken(found.id, found.email);
  return {
    user: { ...toPublicUser(found), activeWorkspaceId: found.activeWorkspaceId || ws.id },
    token,
    activeWorkspaceId: found.activeWorkspaceId || ws.id,
  };
}

export function revokeSessionToken(token: string): void {
  revokeSignedSessionToken(token);
}

export function upsertGoogleOAuthUser(profile: {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}): { user: PublicUserProfile; token: string; activeWorkspaceId: string } {
  const email = String(profile.email || '').trim().toLowerCase();
  const sub = String(profile.sub || '').trim();
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new Error('Google account did not provide a valid email address.');
  }

  const users = readUsersList();
  let found = users.find(
    (u) => (sub && u.googleSub === sub) || u.email.toLowerCase() === email,
  );
  const displayName =
    String(profile.name || '').trim().slice(0, 80) || email.split('@')[0] || 'User';

  if (!found) {
    const safeSub = sub.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    found = {
      id: safeSub ? `usr_g_${safeSub}` : `usr_${crypto.randomBytes(8).toString('hex')}`,
      email,
      name: displayName,
      ...(profile.picture ? { photoUrl: profile.picture } : {}),
      authProvider: 'google',
      ...(sub ? { googleSub: sub } : {}),
      createdAt: new Date().toISOString(),
    };
    users.push(found);
    writeUsersList(users);
  } else {
    let dirty = false;
    if (sub && found.googleSub !== sub) {
      found.googleSub = sub;
      dirty = true;
    }
    if (found.authProvider !== 'google' && !found.passwordHash) {
      found.authProvider = 'google';
      dirty = true;
    }
    if (profile.picture && found.photoUrl !== profile.picture) {
      found.photoUrl = profile.picture;
      dirty = true;
    }
    if (!found.name && displayName) {
      found.name = displayName;
      dirty = true;
    }
    if (dirty) writeUsersList(users);
  }

  // Strictly create or resolve a personal workspace scoped to this signed-in user
  const ws = ensureDefaultPersonalWorkspace(found, false);
  const activeWorkspaceId = found.activeWorkspaceId || ws.id;
  const token = createSignedSessionToken(found.id, found.email);

  return {
    user: { ...toPublicUser(found), activeWorkspaceId },
    token,
    activeWorkspaceId,
  };
}

export function issueSessionForExchange(params: {
  userId: string;
  activeWorkspaceId?: string;
}): { user: PublicUserProfile; token: string; activeWorkspaceId: string } {
  const users = readUsersList();
  const found = users.find((u) => u.id === params.userId);
  if (!found) {
    throw new Error('User account not found.');
  }
  const ws = ensureDefaultPersonalWorkspace(found, false);
  const activeWorkspaceId = params.activeWorkspaceId || found.activeWorkspaceId || ws.id;
  const token = createSignedSessionToken(found.id, found.email);
  return {
    user: { ...toPublicUser(found), activeWorkspaceId },
    token,
    activeWorkspaceId,
  };
}

function upsertVerifiedFirebaseUser(fbUser: {
  uid: string;
  email: string;
  name: string;
  picture?: string;
}): { user: PublicUserProfile; activeWorkspaceId: string } {
  const users = readUsersList();
  let found = users.find(
    (u) => u.firebaseUid === fbUser.uid || u.email.toLowerCase() === fbUser.email,
  );
  if (!found) {
    found = {
      id: `usr_${fbUser.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`,
      email: fbUser.email,
      name: fbUser.name,
      ...(fbUser.picture ? { photoUrl: fbUser.picture } : {}),
      authProvider: 'google',
      firebaseUid: fbUser.uid,
      createdAt: new Date().toISOString(),
    };
    users.push(found);
    writeUsersList(users);
  } else {
    let dirtyUser = false;
    if (!found.firebaseUid) {
      found.firebaseUid = fbUser.uid;
      found.authProvider = 'google';
      dirtyUser = true;
    }
    if (fbUser.picture && found.photoUrl !== fbUser.picture) {
      found.photoUrl = fbUser.picture;
      dirtyUser = true;
    }
    if (!found.name && fbUser.name) {
      found.name = fbUser.name;
      dirtyUser = true;
    }
    if (dirtyUser) writeUsersList(users);
  }

  const ws = ensureDefaultPersonalWorkspace(found, true);
  const activeWorkspaceId = found.activeWorkspaceId || ws.id;
  return {
    user: { ...toPublicUser(found), activeWorkspaceId },
    activeWorkspaceId,
  };
}

export async function authenticateWithFirebaseToken(idToken: string): Promise<{
  user: PublicUserProfile;
  token: string;
  activeWorkspaceId: string;
}> {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) {
    throw new Error('Firebase ID token is required.');
  }
  const fbUser = await verifyFirebaseIdToken(cleanToken);
  if (!fbUser) {
    throw new Error('Firebase ID token is invalid or expired.');
  }
  const { user, activeWorkspaceId } = upsertVerifiedFirebaseUser(fbUser);
  const token = createSignedSessionToken(user.id, user.email);
  return { user, token, activeWorkspaceId };
}

export function getDefaultGuestUser(): { user: PublicUserProfile; token: string; activeWorkspaceId: string } {
  const users = readUsersList();
  let found = users.find((u) => u.email.toLowerCase() === 'alex@company.com');
  if (!found) {
    const userId = `usr_default`;
    const record: StoredUserRecord = {
      id: userId,
      email: 'alex@company.com',
      name: 'Alex Rivera',
      authProvider: 'password',
      createdAt: new Date().toISOString(),
    };
    users.push(record);
    writeUsersList(users);
    const ws = ensureDefaultPersonalWorkspace(record, true);
    record.activeWorkspaceId = ws.id;
    found = record;
  }
  const ws = ensureDefaultPersonalWorkspace(found, true);
  found.activeWorkspaceId = found.activeWorkspaceId || ws.id;
  const token = createSignedSessionToken(found.id, found.email);
  return {
    user: toPublicUser(found),
    token,
    activeWorkspaceId: found.activeWorkspaceId || ws.id,
  };
}

export async function resolveRequestUser(authHeader?: string): Promise<PublicUserProfile | null> {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;

  // 1. Check signed server session token (dm_...)
  if (token.startsWith('dm_')) {
    const claims = verifySignedSessionToken(token);
    if (!claims) return null;
    const users = readUsersList();
    const found = users.find((u) => u.id === claims.uid);
    if (!found) return null;
    const ws = ensureDefaultPersonalWorkspace(found, false);
    return { ...toPublicUser(found), activeWorkspaceId: found.activeWorkspaceId || ws.id };
  }

  // 2. Verify Firebase ID Token cryptographically via Google public x509 certs
  const fbUser = await verifyFirebaseIdToken(token);
  if (!fbUser) return null;

  return upsertVerifiedFirebaseUser(fbUser).user;
}

export function listAllWorkspaces(): TeamWorkspaceRecord[] {
  return readTeamsList();
}

export function listUserWorkspaces(user: PublicUserProfile): TeamWorkspaceRecord[] {
  const teams = readTeamsList();
  return teams.filter((t) =>
    t.members.some(
      (m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase(),
    ),
  );
}

export function listPendingInvitesForUser(email: string): WorkspaceInviteRecord[] {
  const lower = email.trim().toLowerCase();
  const teams = readTeamsList();
  const out: WorkspaceInviteRecord[] = [];
  for (const t of teams) {
    for (const inv of t.invites) {
      if (inv.status === 'pending' && inv.email.toLowerCase() === lower) {
        out.push(inv);
      }
    }
  }
  return out;
}

export function resolveAuthorizedWorkspace(
  user: PublicUserProfile,
  requestedWorkspaceId?: string | null,
): { workspace: TeamWorkspaceRecord; role: WorkspaceRole } {
  const teams = readTeamsList();
  const targetId =
    requestedWorkspaceId && isValidSafeId(requestedWorkspaceId)
      ? requestedWorkspaceId
      : user.activeWorkspaceId;

  if (targetId) {
    const found = teams.find((t) => t.id === targetId);
    if (found) {
      const member = found.members.find(
        (m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase(),
      );
      if (!member) {
        throw new Error('You do not have access to this workspace.');
      }
      return { workspace: found, role: member.role };
    }
  }

  const userWorkspaces = listUserWorkspaces(user);
  if (userWorkspaces.length === 0) {
    const users = readUsersList();
    const stored = users.find((u) => u.id === user.id);
    if (!stored) throw new Error('User record not found.');
    const created = ensureDefaultPersonalWorkspace(stored, false);
    return { workspace: created, role: 'owner' };
  }
  const first = userWorkspaces[0];
  const member = first.members.find(
    (m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase(),
  )!;
  return { workspace: first, role: member.role };
}

export function createTeamWorkspace(user: PublicUserProfile, name: string): TeamWorkspaceRecord {
  const cleanName = String(name || '').trim().slice(0, 80);
  if (!cleanName) throw new Error('Workspace name is required.');
  const teams = readTeamsList();
  const wsId = `ws_${crypto.randomBytes(6).toString('hex')}`;
  const created: TeamWorkspaceRecord = {
    id: wsId,
    name: cleanName,
    ownerId: user.id,
    createdAt: new Date().toISOString(),
    members: [
      {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: 'owner',
        joinedAt: new Date().toISOString(),
      },
    ],
    invites: [],
  };
  teams.push(created);
  writeTeamsList(teams);
  setActiveWorkspaceForUser(user.id, wsId);
  return created;
}

export function restoreTeamWorkspaceRecord(
  user: PublicUserProfile,
  params: { workspaceId: string; name?: string },
): TeamWorkspaceRecord {
  const wsId = String(params.workspaceId || '').trim();
  if (!isValidSafeId(wsId)) {
    throw new Error('Invalid workspace id for restore.');
  }
  const cleanName =
    String(params.name || '').trim().slice(0, 80) ||
    `${user.name.split(' ')[0] || 'My'}'s Workspace`;

  const teams = readTeamsList();
  const existing = teams.find((t) => t.id === wsId);
  if (existing) {
    const isMember = existing.members.some(
      (m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase(),
    );
    if (!isMember) {
      throw new Error('You do not have access to restore this workspace.');
    }
    if (cleanName && existing.name !== cleanName && existing.ownerId === user.id) {
      existing.name = cleanName;
      writeTeamsList(teams);
    }
    return existing;
  }

  const restored: TeamWorkspaceRecord = {
    id: wsId,
    name: cleanName,
    ownerId: user.id,
    createdAt: new Date().toISOString(),
    members: [
      {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: 'owner',
        joinedAt: new Date().toISOString(),
      },
    ],
    invites: [],
  };
  teams.push(restored);
  writeTeamsList(teams);
  return restored;
}

export function setActiveWorkspaceForUser(userId: string, workspaceId: string): void {
  if (!isValidSafeId(workspaceId)) throw new Error('Invalid workspace id.');
  const users = readUsersList();
  const idx = users.findIndex((u) => u.id === userId);
  if (idx >= 0) {
    users[idx].activeWorkspaceId = workspaceId;
    writeUsersList(users);
  }
}

export function inviteTeamMember(
  actor: PublicUserProfile,
  workspaceId: string,
  inviteeEmail: string,
  role: 'admin' | 'member',
): WorkspaceInviteRecord {
  const email = String(inviteeEmail || '').trim().toLowerCase();
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new Error('Enter a valid teammate email address.');
  }
  const teams = readTeamsList();
  const ws = teams.find((t) => t.id === workspaceId);
  if (!ws) throw new Error('Workspace not found.');

  const actorMember = ws.members.find((m) => m.userId === actor.id);
  if (!actorMember || (actorMember.role !== 'owner' && actorMember.role !== 'admin')) {
    throw new Error('Only workspace owners or admins can invite teammates.');
  }
  if (ws.members.some((m) => m.email.toLowerCase() === email)) {
    throw new Error('This teammate is already a member of the workspace.');
  }
  const existingPending = ws.invites.find(
    (inv) => inv.email.toLowerCase() === email && inv.status === 'pending',
  );
  if (existingPending) {
    return existingPending;
  }

  const invite: WorkspaceInviteRecord = {
    id: `inv_${crypto.randomBytes(6).toString('hex')}`,
    workspaceId: ws.id,
    workspaceName: ws.name,
    email,
    role: role === 'admin' ? 'admin' : 'member',
    invitedByUserId: actor.id,
    invitedByEmail: actor.email,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  ws.invites.unshift(invite);
  writeTeamsList(teams);
  return invite;
}

export function acceptTeamInvite(
  user: PublicUserProfile,
  inviteId: string,
): TeamWorkspaceRecord {
  const teams = readTeamsList();
  for (const ws of teams) {
    const invite = ws.invites.find((i) => i.id === inviteId);
    if (!invite) continue;
    if (invite.status !== 'pending') {
      throw new Error('This invitation is no longer pending.');
    }
    if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
      throw new Error('This invitation belongs to a different email address.');
    }
    invite.status = 'accepted';
    if (!ws.members.some((m) => m.userId === user.id || m.email.toLowerCase() === user.email.toLowerCase())) {
      ws.members.push({
        userId: user.id,
        email: user.email,
        name: user.name,
        role: invite.role,
        joinedAt: new Date().toISOString(),
      });
    }
    writeTeamsList(teams);
    setActiveWorkspaceForUser(user.id, ws.id);
    return ws;
  }
  throw new Error('Invitation not found.');
}

export function revokeTeamInvite(
  actor: PublicUserProfile,
  workspaceId: string,
  inviteId: string,
): TeamWorkspaceRecord {
  const teams = readTeamsList();
  const ws = teams.find((t) => t.id === workspaceId);
  if (!ws) throw new Error('Workspace not found.');
  const actorMember = ws.members.find((m) => m.userId === actor.id);
  if (!actorMember || (actorMember.role !== 'owner' && actorMember.role !== 'admin')) {
    throw new Error('Only owners or admins can revoke invites.');
  }
  const invite = ws.invites.find((i) => i.id === inviteId);
  if (!invite) throw new Error('Invite not found.');
  invite.status = 'revoked';
  writeTeamsList(teams);
  return ws;
}

export function removeTeamMember(
  actor: PublicUserProfile,
  workspaceId: string,
  targetUserId: string,
): TeamWorkspaceRecord {
  const teams = readTeamsList();
  const ws = teams.find((t) => t.id === workspaceId);
  if (!ws) throw new Error('Workspace not found.');
  const actorMember = ws.members.find((m) => m.userId === actor.id);
  if (!actorMember) throw new Error('Access denied.');
  const target = ws.members.find((m) => m.userId === targetUserId);
  if (!target) throw new Error('Member not found.');
  if (target.role === 'owner') {
    throw new Error('Workspace owner cannot be removed.');
  }
  if (actor.id !== targetUserId && actorMember.role !== 'owner' && actorMember.role !== 'admin') {
    throw new Error('Only owners or admins can remove teammates.');
  }
  ws.members = ws.members.filter((m) => m.userId !== targetUserId);
  writeTeamsList(teams);
  return ws;
}

export function getWorkspaceFilePath(workspaceId: string): string {
  ensureDirs();
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    throw new Error('Invalid workspace identifier.');
  }
  return safeResolveInDir(WORKSPACES_DIR, `${workspaceId}.json`);
}

function getWorkspaceKeysVaultPath(workspaceId: string): string {
  ensureDirs();
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    throw new Error('Invalid workspace identifier.');
  }
  return safeResolveInDir(VAULTS_DIR, `${workspaceId}.keys.enc`);
}

export function getWorkspaceSmtpVaultPath(workspaceId: string): string {
  ensureDirs();
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    throw new Error('Invalid workspace identifier.');
  }
  return safeResolveInDir(VAULTS_DIR, `${workspaceId}.smtp.enc`);
}

export function loadWorkspaceApiKeys(workspaceId: string): StoredPersonalApiKeys {
  if (!workspaceId || !isValidSafeId(workspaceId)) {
    return { keyMode: 'personal_with_server_fallback' };
  }
  const filePath = getWorkspaceKeysVaultPath(workspaceId);
  if (!fs.existsSync(filePath)) {
    return { keyMode: 'personal_with_server_fallback' };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const decrypted = decryptVaultJson<Partial<StoredPersonalApiKeys>>(raw);
    if (!decrypted) {
      return { keyMode: 'personal_with_server_fallback' };
    }
    const validMode: PersonalKeyMode =
      decrypted.keyMode === 'personal_only' ||
      decrypted.keyMode === 'server_only' ||
      decrypted.keyMode === 'personal_with_server_fallback'
        ? decrypted.keyMode
        : 'personal_with_server_fallback';
    return {
      keyMode: validMode,
      geminiApiKey: typeof decrypted.geminiApiKey === 'string' ? decrypted.geminiApiKey : undefined,
      groqApiKey: typeof decrypted.groqApiKey === 'string' ? decrypted.groqApiKey : undefined,
      opencodeApiKey: typeof decrypted.opencodeApiKey === 'string' ? decrypted.opencodeApiKey : undefined,
      ollamaApiKey: typeof decrypted.ollamaApiKey === 'string' ? decrypted.ollamaApiKey : undefined,
      ollamaBaseUrl: typeof decrypted.ollamaBaseUrl === 'string' ? decrypted.ollamaBaseUrl : undefined,
      openrouterApiKey: typeof decrypted.openrouterApiKey === 'string' ? decrypted.openrouterApiKey : undefined,
      updatedAt: typeof decrypted.updatedAt === 'string' ? decrypted.updatedAt : undefined,
    };
  } catch {
    return { keyMode: 'personal_with_server_fallback' };
  }
}

export function saveWorkspaceApiKeys(
  workspaceId: string,
  updates: {
    keyMode?: PersonalKeyMode;
    geminiApiKey?: string | null;
    groqApiKey?: string | null;
    opencodeApiKey?: string | null;
    ollamaApiKey?: string | null;
    ollamaBaseUrl?: string | null;
    openrouterApiKey?: string | null;
  },
): StoredPersonalApiKeys {
  const current = loadWorkspaceApiKeys(workspaceId);
  const applyField = (existing: string | undefined, next: string | null | undefined): string | undefined => {
    if (next === undefined) return existing;
    if (next === null) return undefined;
    const trimmed = String(next).trim();
    return trimmed ? trimmed.slice(0, 300) : undefined;
  };

  const next: StoredPersonalApiKeys = {
    keyMode:
      updates.keyMode === 'personal_only' ||
      updates.keyMode === 'server_only' ||
      updates.keyMode === 'personal_with_server_fallback'
        ? updates.keyMode
        : current.keyMode,
    geminiApiKey: applyField(current.geminiApiKey, updates.geminiApiKey),
    groqApiKey: applyField(current.groqApiKey, updates.groqApiKey),
    opencodeApiKey: applyField(current.opencodeApiKey, updates.opencodeApiKey),
    ollamaApiKey: applyField(current.ollamaApiKey, updates.ollamaApiKey),
    ollamaBaseUrl: applyField(current.ollamaBaseUrl, updates.ollamaBaseUrl),
    openrouterApiKey: applyField(current.openrouterApiKey, updates.openrouterApiKey),
    updatedAt: new Date().toISOString(),
  };

  const filePath = getWorkspaceKeysVaultPath(workspaceId);
  atomicWriteJson(filePath, encryptVaultJson(next), 0o600);
  return next;
}

function maskKey(val?: string): string | undefined {
  if (!val || !val.trim()) return undefined;
  const trimmed = val.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function getMaskedWorkspaceKeysStatus(workspaceId: string) {
  const stored = loadWorkspaceApiKeys(workspaceId);
  return {
    userId: workspaceId,
    keyMode: stored.keyMode,
    ollamaBaseUrl: stored.ollamaBaseUrl || '',
    providers: {
      gemini: { configured: Boolean(stored.geminiApiKey), masked: maskKey(stored.geminiApiKey) },
      groq: { configured: Boolean(stored.groqApiKey), masked: maskKey(stored.groqApiKey) },
      opencode: { configured: Boolean(stored.opencodeApiKey), masked: maskKey(stored.opencodeApiKey) },
      ollama: {
        configured: Boolean(stored.ollamaApiKey || stored.ollamaBaseUrl),
        masked: maskKey(stored.ollamaApiKey),
      },
      openrouter: { configured: Boolean(stored.openrouterApiKey), masked: maskKey(stored.openrouterApiKey) },
    },
  };
}

export function createUnsubscribeToken(email: string, workspaceId: string): string {
  const payloadObj = {
    e: email.trim().toLowerCase(),
    w: workspaceId,
    t: Date.now(),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', UNSUBSCRIBE_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyUnsubscribeToken(token: string): { email: string; workspaceId: string } | null {
  try {
    const [payloadB64, sig] = String(token || '').split('.');
    if (!payloadB64 || !sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', UNSUBSCRIBE_SECRET)
      .update(payloadB64)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as {
      e?: string;
      w?: string;
    };
    const email = String(parsed?.e || '').trim().toLowerCase();
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) return null;
    const workspaceId = parsed?.w && isValidSafeId(parsed.w) ? parsed.w : '';
    if (!workspaceId) return null;
    return { email, workspaceId };
  } catch {
    return null;
  }
}

export function applyUnsubscribeToWorkspaceFile(workspaceId: string, email: string): boolean {
  if (!isValidSafeId(workspaceId)) return false;
  const wsPath = getWorkspaceFilePath(workspaceId);
  if (!fs.existsSync(wsPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(wsPath, 'utf-8')) as Record<string, unknown>;
    const normalizedEmail = email.trim().toLowerCase();

    const dncList = Array.isArray(raw.dncList) ? (raw.dncList as Array<{ email?: string }>) : [];
    if (!dncList.some((d) => String(d.email || '').toLowerCase() === normalizedEmail)) {
      dncList.unshift({
        email: normalizedEmail,
        reason: 'Clicked one-click unsubscribe link',
        addedAt: new Date().toISOString(),
        source: 'unsubscribe_link',
      } as { email: string; reason: string; addedAt: string; source: string });
    }

    const contacts = Array.isArray(raw.contacts) ? (raw.contacts as Array<{ email?: string; status?: string }>) : [];
    const updatedContacts = contacts.map((c) =>
      String(c.email || '').toLowerCase() === normalizedEmail
        ? { ...c, status: 'unsubscribed' }
        : c,
    );

    const queueJobs = Array.isArray(raw.queueJobs)
      ? (raw.queueJobs as Array<{ contactEmail?: string; status?: string; error?: string }>)
      : [];
    const updatedJobs = queueJobs.map((j) =>
      String(j.contactEmail || '').toLowerCase() === normalizedEmail && j.status === 'queued'
        ? { ...j, status: 'halted', error: 'Recipient unsubscribed via link' }
        : j,
    );

    const activityFeed = Array.isArray(raw.activityFeed) ? (raw.activityFeed as unknown[]) : [];
    activityFeed.unshift({
      id: `act_unsub_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'dnc',
      title: 'One-Click Unsubscribe',
      detail: `${normalizedEmail} clicked unsubscribe; added to DNC and halted follow-ups.`,
      contactEmail: normalizedEmail,
    });

    raw.dncList = dncList;
    raw.contacts = updatedContacts;
    raw.queueJobs = updatedJobs;
    raw.activityFeed = activityFeed.slice(0, 100);
    raw.updatedAt = new Date().toISOString();

    atomicWriteJson(wsPath, raw, 0o600);
    return true;
  } catch {
    return false;
  }
}
