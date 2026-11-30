import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { FILE_SIG_PARAM, INLINE_MIME, fileSigPath, type FileKey } from '@huddle/shared';
import { config } from '../../config';
import { one } from '../../db';
import type { AuthContext } from '../auth';
import { notFound } from '../errors';
import { presignedDownloadsOn, storage } from '../storage';
import { StorageNotFoundError } from './drivers';

/**
 * scale: signed file URLs (see packages/shared/src/scale.ts for the format).
 *
 * A device gets a file key from GET /api/files/key (bearer token). The key is
 * HMAC(server secret, "hfk1|user|session|expiry"), so the server never stores it. A request
 * with ?fk= on one of the file routes below is authenticated as that user's session — after the
 * same session checks a bearer token gets (revoked, idle, disabled) — and then runs the route's
 * normal permission checks. Anything else (other paths, other methods, a bad or expired
 * signature) is simply unauthenticated.
 */
export const FILE_KEY_TTL_S = 10 * 60;
/** A signature is never accepted further out than this (a key minted with a longer TTL elsewhere). */
const MAX_AHEAD_S = 15 * 60;

/** Routes that may be opened with a signed URL (GET/HEAD only). */
export const SIGNED_FILE_ROUTES: RegExp[] = [
  /^\/api\/w\/[0-9a-f-]{36}\/files\/[0-9a-f-]{36}$/,
  /^\/api\/w\/[0-9a-f-]{36}\/custom-emoji\/[0-9a-f-]{36}\/image$/,
  /^\/api\/avatars\/[0-9a-f-]{36}$/,
  /^\/api\/w\/[0-9a-f-]{36}\/profiles\/[0-9a-f-]{36}\/banner$/,
  /^\/api\/w\/[0-9a-f-]{36}\/canvases\/[0-9a-f-]{36}\/(files\/[0-9a-f-]{36}|markdown)$/,
  /^\/api\/w\/[0-9a-f-]{36}\/lists\/[0-9a-f-]{36}\/csv$/,
  /^\/api\/w\/[0-9a-f-]{36}\/channels\/[0-9a-f-]{36}\/export\.csv$/,
];

const secret = () => `huddle-file-urls:${config.jwtSecret}`;

function keyHex(userId: string, sessionId: string, exp: number) {
  return createHmac('sha256', secret()).update(`hfk1|${userId}|${sessionId}|${exp}`).digest('hex');
}

export function fileKeyFor(userId: string, sessionId: string, now = Date.now(), ttl = FILE_KEY_TTL_S): FileKey {
  const exp = Math.floor(now / 1000) + ttl;
  return { userId, sessionId, expiresAt: exp, key: keyHex(userId, sessionId, exp), ttl };
}

/** Server-side signing (tests, emails); clients use signFileUrl from @huddle/shared. */
export function signPath(userId: string, sessionId: string, path: string, now = Date.now(), ttl = FILE_KEY_TTL_S) {
  const k = fileKeyFor(userId, sessionId, now, ttl);
  const sig = createHmac('sha256', k.key).update(fileSigPath(path)).digest('base64url').slice(0, 22);
  return `${userId}.${sessionId}.${k.expiresAt}.${sig}`;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** scale: authenticated by a signed file URL (not a bearer token). */
    signedFile?: boolean;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Check ?fk= and return the session it stands for (or null). */
export async function authenticateSignedFile(req: FastifyRequest, now = Date.now()): Promise<AuthContext | null> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const raw = (req.query as Record<string, unknown> | undefined)?.[FILE_SIG_PARAM];
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const path = fileSigPath(req.url);
  if (!SIGNED_FILE_ROUTES.some((r) => r.test(path))) return null;
  const [uid, sid, expS, sig] = raw.split('.');
  if (!uid || !sid || !expS || !sig || !UUID.test(uid) || !UUID.test(sid) || !/^\d{1,12}$/.test(expS)) return null;
  const exp = Number(expS);
  const nowS = Math.floor(now / 1000);
  if (exp < nowS || exp > nowS + MAX_AHEAD_S) return null;
  const want = createHmac('sha256', keyHex(uid, sid, exp)).update(path).digest('base64url').slice(0, 22);
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  // The same liveness checks as a bearer token (lib/auth.ts authenticateToken).
  const s = await one(
    `SELECT s.id, s.method, s.created_at, s.sso_workspace_id, s.sso_mfa, u.totp_enabled_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.last_used_at > now() - interval '60 days'
       AND u.disabled_at IS NULL AND NOT u.is_bot`,
    [sid, uid],
  ).catch(() => null);
  if (!s) return null;
  req.signedFile = true;
  return {
    userId: uid,
    sessionId: s.id,
    method: s.method,
    twoFactorEnabled: !!s.totp_enabled_at,
    sessionCreatedAt: s.created_at,
    ssoWorkspaceId: s.sso_workspace_id ?? null,
    ssoMfa: !!s.sso_mfa,
  };
}

/**
 * Send stored bytes with the usual safe headers. Browsers that came with a signed URL may be
 * redirected to a short-lived presigned bucket URL when that's turned on (Integrations → File
 * storage); API and app callers (bearer tokens) always get the bytes from us.
 */
export async function sendStored(
  req: FastifyRequest,
  reply: FastifyReply,
  f: { key: string; mime: string; filename: string; inline?: boolean; cache?: string; csp?: string },
) {
  const inline = f.inline ?? INLINE_MIME.test(f.mime);
  const disposition = `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(f.filename)}"`;
  if (req.signedFile && presignedDownloadsOn()) {
    const url = await storage.presign(f.key, { expiresIn: 300, contentType: f.mime, disposition }).catch(() => null);
    if (url) return reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer').redirect(url, 302);
  }
  let body;
  try {
    body = await storage.open(f.key);
  } catch (e) {
    if (e instanceof StorageNotFoundError) throw notFound('File not found');
    throw e;
  }
  return reply
    .header('Content-Type', f.mime)
    .header('Content-Disposition', disposition)
    .header('Cache-Control', f.cache ?? 'private, max-age=3600')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', f.csp ?? "default-src 'none'; img-src 'self'; media-src 'self'")
    .send(body);
}
