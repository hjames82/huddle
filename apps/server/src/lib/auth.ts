import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { describeUserAgent, isReservedEmail, SIGN_IN_METHODS, type SessionMethod, type SignInMethod } from '@huddle/shared';
import { config } from '../config';
import { one, q, type Queryable } from '../db';
import { HttpError, unauthorized } from './errors';
import { emit } from '../realtime';
import { grantPlatformAdminsFromEnv } from './platform';
import { authenticateSignedFile } from './scale/signed';

/**
 * Sessions. A sign-in creates a row in `sessions`; the bearer token is a JWT that names the
 * session. Every HTTP request and socket connection checks the row is still live, so signing
 * out (or an admin revoking) takes effect immediately.
 */

export interface AuthContext {
  userId: string;
  /** null for in-process calls made on a user's behalf (slash commands, scheduled messages). */
  sessionId: string | null;
  method: SessionMethod;
  twoFactorEnabled: boolean;
  /** harden: when the session was created (per-workspace "signed out after" checks). */
  sessionCreatedAt?: string | null;
  /** apps: set for in-process calls made with an API token (bot or personal), see lib/apps/tokens.ts. */
  app?: AppActor | null;
  /** sso: the workspace whose identity provider created this session, and whether it vouches for MFA. */
  ssoWorkspaceId?: string | null;
  ssoMfa?: boolean;
}

/** sso: recorded on SSO sessions (see lib/sso). */
export interface SsoSessionInfo {
  workspaceId: string;
  mfa: boolean;
}

/** apps: who is calling through the public API. Bots only see channels they're members of. */
export interface AppActor {
  tokenId: string;
  appId: string | null;
  installationId: string | null;
  bot: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

/** Sessions unused for this long stop working. */
const IDLE_DAYS = 60;
/** last_used_at is written at most this often per session. */
const TOUCH_MS = 5 * 60 * 1000;

type Claims = { sub?: string; sid?: string; typ?: string; app?: AppActor };

function decode(token: string): Claims | null {
  try {
    return jwt.verify(token, config.jwtSecret) as Claims;
  } catch {
    return null;
  }
}

export function signSessionToken(userId: string, sessionId: string): string {
  return jwt.sign({ sub: userId, sid: sessionId, typ: 'session' }, config.jwtSecret, { expiresIn: '365d' });
}

/** Short-lived token for in-process API calls as a user (never leaves the server). */
export function signToken(userId: string, app?: AppActor | null): string {
  return jwt.sign({ sub: userId, typ: 'internal', ...(app ? { app } : {}) }, config.jwtSecret, { expiresIn: '5m' });
}

/** Short-lived "password was right, now enter your 2FA code" token. */
export function signPendingTwoFactor(userId: string, method: SignInMethod, sso?: SsoSessionInfo | null): string {
  return jwt.sign({ sub: userId, typ: '2fa', method, ...(sso ? { sso } : {}) }, config.jwtSecret, { expiresIn: '10m' });
}
export function verifyPendingTwoFactor(token: string): { userId: string; method: SignInMethod; sso: SsoSessionInfo | null } | null {
  const c = decode(token) as (Claims & { method?: SignInMethod; sso?: SsoSessionInfo }) | null;
  if (!c || c.typ !== '2fa' || !c.sub || !c.method || !SIGN_IN_METHODS.includes(c.method)) return null;
  return { userId: c.sub, method: c.method, sso: c.method === 'sso' && c.sso?.workspaceId ? c.sso : null };
}

/** Resolve a bearer token to a live session (or an internal call). */
export async function authenticateToken(token: string): Promise<AuthContext | null> {
  if (!token) return null;
  const c = decode(token);
  if (!c?.sub) return null;
  if (c.typ === 'internal') {
    const u = await one(`SELECT totp_enabled_at FROM users WHERE id=$1 AND disabled_at IS NULL`, [c.sub]).catch(() => null);
    if (!u) return null;
    return { userId: c.sub, sessionId: null, method: 'internal', twoFactorEnabled: !!u.totp_enabled_at, app: c.app ?? null };
  }
  if (c.typ !== 'session' || !c.sid) return null;
  const s = await one(
    `SELECT s.id, s.method, s.last_used_at, s.created_at, s.sso_workspace_id, s.sso_mfa, u.totp_enabled_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.last_used_at > now() - make_interval(days => $3)
       AND u.disabled_at IS NULL AND NOT u.is_bot`,
    [c.sid, c.sub, IDLE_DAYS],
  ).catch(() => null);
  if (!s) return null;
  if (Date.now() - new Date(s.last_used_at).getTime() > TOUCH_MS) {
    q(`UPDATE sessions SET last_used_at=now() WHERE id=$1`, [s.id]).catch(() => {});
  }
  return {
    userId: c.sub,
    sessionId: s.id,
    method: s.method,
    twoFactorEnabled: !!s.totp_enabled_at,
    sessionCreatedAt: s.created_at,
    ssoWorkspaceId: s.sso_workspace_id ?? null, // sso
    ssoMfa: !!s.sso_mfa,
  };
}

function tokenFrom(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  // scale: no ?token= fallback any more: file links use short-lived signed URLs (lib/scale/signed.ts),
  // so session tokens never end up in URLs, logs or Referer headers.
  const token = h?.startsWith('Bearer ') ? h.slice(7) : null;
  return token || null;
}

/** Install the session check for every request. Call before registering routes. */
export function installAuth(app: FastifyInstance) {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (req) => {
    const token = tokenFrom(req);
    req.auth = token ? await authenticateToken(token) : await authenticateSignedFile(req); // scale: ?fk= signed file URLs
  });
}

/** The signed-in user's id (Authorization header, or a signed file URL for file downloads). */
export function requireUser(req: FastifyRequest): string {
  if (!req.auth) throw unauthorized();
  return req.auth.userId;
}

/** Like requireUser, but only for a real device session (not internal calls). */
export function requireSession(req: FastifyRequest): AuthContext & { sessionId: string } {
  if (!req.auth?.sessionId) throw unauthorized();
  return req.auth as AuthContext & { sessionId: string };
}

export async function createSession(
  userId: string,
  method: SignInMethod,
  req: FastifyRequest,
  device?: string | null,
  db?: Queryable,
  sso?: SsoSessionInfo | null,
): Promise<string> {
  // platform: accounts listed in PLATFORM_ADMIN_EMAILS (with a confirmed email) become platform admins.
  await grantPlatformAdminsFromEnv(userId, db).catch((e) => console.error('platform admin bootstrap failed', e?.message ?? e));
  // harden: bot accounts never hold sessions.
  // Neither do accounts on the reserved domain (app bots, dataio's imported placeholders).
  const who = await one(`SELECT is_bot, email FROM users WHERE id=$1`, [userId], db);
  if (who?.is_bot || (who?.email && isReservedEmail(who.email))) throw new HttpError(403, 'cannot_sign_in', 'This account cannot sign in');
  const ua = String(req.headers['user-agent'] ?? '').slice(0, 400);
  const label = (device?.trim() || describeUserAgent(ua)).slice(0, 100);
  const row = await one(
    `INSERT INTO sessions (user_id, method, label, user_agent, ip, sso_workspace_id, sso_mfa) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [userId, method, label, ua, req.ip ?? '', method === 'sso' ? (sso?.workspaceId ?? null) : null, method === 'sso' && !!sso?.mfa],
    db,
  );
  return signSessionToken(userId, row.id);
}

export const sessionRoom = (id: string) => `session:${id}`;

/**
 * Revoke sessions and drop their live socket connections.
 * `only` revokes one session; `except` keeps one (e.g. the device that changed the password).
 */
export async function revokeSessions(userId: string, opts: { only?: string; except?: string | null } = {}, db?: Queryable) {
  const rows = await q<{ id: string }>(
    `UPDATE sessions SET revoked_at=now()
     WHERE user_id=$1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id=$2) AND ($3::uuid IS NULL OR id<>$3)
     RETURNING id`,
    [userId, opts.only ?? null, opts.except ?? null],
    db,
  );
  const io = emit();
  if (io) for (const r of rows) io.in(sessionRoom(r.id)).disconnectSockets(true);
  return rows.length;
}

export const hashPassword = (p: string) => bcrypt.hash(p, 10);
export const checkPassword = (p: string, h: string | null | undefined) => (h ? bcrypt.compare(p, h) : Promise.resolve(false));
