import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import bcrypt from 'bcryptjs';
import {
  canChangeRole,
  DEFAULT_WORKSPACE_SETTINGS,
  mergeSettings,
  normalizeOtpInput,
  PASSWORD_MIN_LENGTH,
  SECURITY_SETTING_KEYS,
  SIGN_IN_METHOD_LABELS,
  SUSPENDED_MESSAGE,
  workspaceAccessProblem,
  type AccountSecurity,
  type AuthProviders,
  type LoginResult,
  type SessionInfo,
  type SignInMethod,
  type WorkspaceSecurityOverview,
  type WorkspaceSettings,
} from '@huddle/shared';
import { config } from '../config';
import { one, q, tx } from '../db';
import {
  checkPassword,
  createSession,
  hashPassword,
  requireSession,
  requireUser,
  revokeSessions,
  signPendingTwoFactor,
  verifyPendingTwoFactor,
} from '../lib/auth';
import { badRequest, conflict, forbidden, HttpError, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { toUser } from '../lib/serialize';
import { requireAdmin, type Tenant } from '../lib/tenant';
import { audit } from '../lib/audit';
import { deliver } from '../lib/mailer';
import { emailChangedNotice, passwordChangedNotice, resetPasswordEmail } from '../lib/emails';
import { auditUser, sendVerification } from '../lib/security';
import { clear, hit, LIMITS } from '../lib/ratelimit';
import {
  newRecoveryCodes,
  newTotpSecret,
  openSecret,
  otpauthUrl,
  randomToken,
  sealSecret,
  sha256,
  verifyTotp,
} from '../lib/totp';
import { createHash } from 'node:crypto';
import { googleRuntime } from '../lib/runtimeConfig';
import { accountDisabled, assertCanRegister, grantPlatformAdminsFromEnv } from '../lib/platform';

const Email = z.string().trim().toLowerCase().email().max(200);
const NewPassword = z.string().min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`).max(200);
const Device = z.string().trim().max(100).optional();
const UUID = /^[0-9a-f-]{36}$/;

/** Used so a sign-in for an unknown email takes as long as one for a real account. */
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

/** Google sign-in client id/secret come from the runtime config (Platform console, else .env). */
export const googleConfigured = () => googleRuntime().configured;

/** Workspace settings fields owned by this feature (merged into the PATCH /w/:wid schema). */
export const authSettingsShape = {
  allowedSignInMethods: z.array(z.enum(['password', 'google'])).min(1, 'allow at least one sign-in method').max(2),
  require2fa: z.boolean(),
  requireVerifiedEmail: z.boolean(),
};

// ---------------------------------------------------------------- helpers

async function finishSignIn(req: FastifyRequest, user: any, method: SignInMethod, device?: string): Promise<LoginResult> {
  if (user.disabled_at) throw accountDisabled(); // platform
  if (user.totp_enabled_at) return { twoFactorRequired: true, pendingToken: signPendingTwoFactor(user.id, method) };
  const token = await createSession(user.id, method, req, device);
  return { token, user: toUser((await one(`SELECT * FROM users WHERE id=$1`, [user.id])) ?? user) };
}

/** A TOTP code (not reused) or an unused recovery code. Recovery codes are consumed. */
async function checkSecondFactor(userId: string, input: string): Promise<boolean> {
  const code = normalizeOtpInput(input);
  if (/^\d{6}$/.test(code)) {
    const u = await one(`SELECT totp_secret FROM users WHERE id=$1 AND totp_enabled_at IS NOT NULL`, [userId]);
    const secret = u?.totp_secret ? openSecret(u.totp_secret) : null;
    const step = secret ? verifyTotp(secret, code) : null;
    if (step === null) return false;
    // Atomically move the replay window forward; a code that was already used fails here.
    return !!(await one(`UPDATE users SET totp_last_step=$2 WHERE id=$1 AND totp_last_step < $2 RETURNING id`, [userId, step]));
  }
  if (!/^[a-z0-9]{10}$/.test(code)) return false;
  return !!(await one(
    `UPDATE recovery_codes SET used_at=now() WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL RETURNING 1`,
    [userId, sha256(code)],
  ));
}

async function storeRecoveryCodes(c: any, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await q(`DELETE FROM recovery_codes WHERE user_id=$1`, [userId], c);
  for (const code of codes) await q(`INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1,$2)`, [userId, sha256(code.replace('-', ''))], c);
  return codes;
}

async function loadUser(uid: string) {
  const u = await one(`SELECT * FROM users WHERE id=$1`, [uid]);
  if (!u) throw unauthorized();
  return u;
}

/** Password confirmation for sensitive changes (skipped for accounts that have no password, e.g. Google-only). */
async function confirmPassword(user: any, password: string | undefined) {
  if (!user.password_hash) return;
  hit(`confirm:${user.id}`, LIMITS.loginPerAccount);
  if (!password || !(await checkPassword(password, user.password_hash))) throw new HttpError(403, 'wrong_password', 'Your current password is wrong');
}

const toSession = (r: any, currentId: string | null): SessionInfo => ({
  id: r.id,
  label: r.label,
  method: r.method,
  ip: r.ip,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  current: r.id === currentId,
});

const b64url = (b: Buffer) => b.toString('base64url');

/** Claims from a Google ID token received directly from Google's token endpoint over TLS. */
interface GoogleClaims {
  sub: string;
  email: string;
  email_verified: boolean | string;
  name?: string;
  iss: string;
  aud: string;
  exp: number;
}

function decodeIdToken(idToken: string): GoogleClaims {
  const part = idToken.split('.')[1];
  if (!part) throw new Error('malformed id_token');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Find the person for a Google account: by Google id, else by (verified) email — linking the
 * accounts — else create a new account. When linking to an account whose email was never
 * confirmed, its password and sessions are dropped: whoever registered it can't be proven to
 * own the address, Google just proved the caller does.
 */
async function upsertGoogleUser(claims: GoogleClaims) {
  const email = claims.email.trim().toLowerCase();
  return tx(async (c) => {
    const bySub = await one(`SELECT * FROM users WHERE google_sub=$1`, [claims.sub], c);
    if (bySub) return bySub;
    const byEmail = await one(`SELECT * FROM users WHERE email=$1 FOR UPDATE`, [email], c);
    if (byEmail) {
      if (byEmail.is_bot) throw new Error('This account cannot sign in');
      if (!byEmail.email_verified_at) {
        await q(`UPDATE users SET password_hash=NULL WHERE id=$1`, [byEmail.id], c);
        await revokeSessions(byEmail.id, {}, c);
      }
      return one(
        `UPDATE users SET google_sub=$2, email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1 RETURNING *`,
        [byEmail.id, claims.sub],
        c,
      );
    }
    await assertCanRegister(email, null, c); // platform: open sign-up policy
    const name = (claims.name || email.split('@')[0]).slice(0, 80);
    return one(
      `INSERT INTO users (email, password_hash, display_name, google_sub, email_verified_at) VALUES ($1,NULL,$2,$3,now()) RETURNING *`,
      [email, name, claims.sub],
      c,
    );
  });
}

function withParams(url: string, params: Record<string, string | null | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  return `${url}${url.includes('?') ? '&' : '?'}${p}`;
}

// ---------------------------------------------------------------- account-level routes

/** Sign-in, sessions, password, email and 2FA. Not workspace-scoped. */
export async function authRoutes(app: FastifyInstance) {
  app.get('/auth/providers', async (): Promise<AuthProviders> => ({ password: true, google: googleConfigured() }));

  app.post('/auth/register', async (req) => {
    const b = parse(
      z.object({ email: Email, password: NewPassword, displayName: z.string().trim().min(1).max(80), device: Device, inviteToken: z.string().max(200).optional() }),
      req.body,
    );
    if (await one(`SELECT 1 FROM users WHERE email=$1`, [b.email])) throw conflict('An account with that email already exists');
    await assertCanRegister(b.email, b.inviteToken); // platform: open sign-up policy
    const row = await one(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING *`,
      [b.email, await hashPassword(b.password), b.displayName],
    );
    await sendVerification(row, row.email);
    return { token: await createSession(row.id, 'password', req, b.device), user: toUser(row) };
  });

  app.post('/auth/login', async (req) => {
    const b = parse(z.object({ email: Email, password: z.string().max(200), device: Device }), req.body);
    hit(`login:ip:${req.ip}`, LIMITS.loginPerIp);
    const key = `login:${req.ip}:${b.email}`;
    hit(key, LIMITS.loginPerAccount);
    const row = await one(`SELECT * FROM users WHERE email=$1 AND NOT is_bot`, [b.email]);
    const ok = await bcrypt.compare(b.password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !row.password_hash || !ok) throw unauthorized('Wrong email or password');
    clear(key);
    return finishSignIn(req, row, 'password', b.device);
  });

  /** Second step of sign-in when 2FA is on. */
  app.post('/auth/2fa/verify', async (req) => {
    const b = parse(z.object({ pendingToken: z.string().max(2000), code: z.string().max(40), device: Device }), req.body);
    const p = verifyPendingTwoFactor(b.pendingToken);
    if (!p) throw unauthorized('Your sign-in expired. Please start again.');
    hit(`2fa:${req.ip}:${p.userId}`, LIMITS.twoFactorPerAccount);
    if (!(await checkSecondFactor(p.userId, b.code))) throw new HttpError(401, 'invalid_code', 'That code didn’t work. Check your authenticator app and try again.');
    clear(`2fa:${req.ip}:${p.userId}`);
    const row = await loadUser(p.userId);
    if (row.disabled_at) throw accountDisabled(); // platform
    const token = await createSession(row.id, p.method, req, b.device);
    return { token, user: toUser(await loadUser(row.id)) };
  });

  /** Trade the one-time code from an OAuth redirect for a session (or a 2FA step). */
  app.post('/auth/exchange', async (req) => {
    const b = parse(z.object({ code: z.string().min(10).max(200), device: Device }), req.body);
    const lc = await one(
      `UPDATE login_codes SET used_at=now() WHERE code_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING user_id, method`,
      [sha256(b.code)],
    );
    if (!lc) throw unauthorized('This sign-in link has expired. Please try again.');
    return finishSignIn(req, await loadUser(lc.user_id), lc.method, b.device);
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.auth?.sessionId) await revokeSessions(req.auth.userId, { only: req.auth.sessionId });
    reply.code(204);
  });

  // ---- account status
  app.get('/auth/account', async (req): Promise<{ security: AccountSecurity }> => {
    const u = await loadUser(requireUser(req));
    const [pending, codes] = await Promise.all([
      one(
        `SELECT email FROM email_tokens WHERE user_id=$1 AND kind='verify_email' AND used_at IS NULL AND expires_at > now() AND email <> $2
         ORDER BY created_at DESC LIMIT 1`,
        [u.id, u.email],
      ),
      one(`SELECT count(*)::int AS n FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL`, [u.id]),
    ]);
    return {
      security: {
        email: u.email,
        emailVerified: !!u.email_verified_at,
        pendingEmail: pending?.email ?? null,
        hasPassword: !!u.password_hash,
        googleLinked: !!u.google_sub,
        twoFactorEnabled: !!u.totp_enabled_at,
        recoveryCodesLeft: u.totp_enabled_at ? codes.n : 0,
      },
    };
  });

  /** Whether the caller can use a workspace right now (sign-in method & 2FA policies). */
  app.get('/workspaces/:wid/access', async (req) => {
    const uid = requireUser(req);
    const { wid } = req.params as { wid: string };
    if (!UUID.test(wid)) throw notFound('Workspace not found');
    const w = await one(
      `SELECT w.settings, w.suspended_at FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE w.id=$1 AND wm.user_id=$2 AND wm.deactivated_at IS NULL`,
      [wid, uid],
    );
    if (!w) throw notFound('Workspace not found');
    if (w.suspended_at) return { problem: { code: 'workspace_suspended', message: SUSPENDED_MESSAGE } }; // platform
    return { problem: workspaceAccessProblem(mergeSettings(DEFAULT_WORKSPACE_SETTINGS, w.settings), req.auth!) };
  });

  // ---- sessions
  app.get('/auth/sessions', async (req) => {
    const s = requireSession(req);
    const rows = await q(
      `SELECT * FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND last_used_at > now() - interval '60 days' ORDER BY last_used_at DESC`,
      [s.userId],
    );
    return { sessions: rows.map((r) => toSession(r, s.sessionId)) };
  });

  app.delete('/auth/sessions/:id', async (req, reply) => {
    const s = requireSession(req);
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound('Session not found');
    if (!(await revokeSessions(s.userId, { only: id }))) throw notFound('Session not found');
    reply.code(204);
  });

  app.post('/auth/sessions/revoke-others', async (req) => {
    const s = requireSession(req);
    const revoked = await revokeSessions(s.userId, { except: s.sessionId });
    if (revoked) await auditUser(s.userId, 'security.sessions_revoked', { count: revoked });
    return { revoked };
  });

  // ---- password
  app.post('/auth/password', async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ currentPassword: z.string().max(200).optional(), newPassword: NewPassword }), req.body);
    const u = await loadUser(s.userId);
    await confirmPassword(u, b.currentPassword);
    await q(`UPDATE users SET password_hash=$2 WHERE id=$1`, [u.id, await hashPassword(b.newPassword)]);
    // Everyone else who might know the old password is signed out; this device stays signed in.
    await revokeSessions(u.id, { except: s.sessionId });
    await auditUser(u.id, u.password_hash ? 'security.password_changed' : 'security.password_set');
    deliver(passwordChangedNotice({ to: u.email, name: u.display_name }));
    return { ok: true };
  });

  /** Always answers the same way, whether or not the email has an account. */
  app.post('/auth/password/forgot', async (req) => {
    const b = parse(z.object({ email: Email }), req.body);
    hit(`reset:ip:${req.ip}`, LIMITS.resetPerIp);
    hit(`reset:${req.ip}:${b.email}`, LIMITS.resetPerAccount);
    const u = await one(`SELECT * FROM users WHERE email=$1 AND NOT is_bot`, [b.email]);
    if (u) {
      const token = randomToken();
      await tx(async (c) => {
        await q(`UPDATE email_tokens SET used_at=now() WHERE user_id=$1 AND kind='password_reset' AND used_at IS NULL`, [u.id], c);
        await q(
          `INSERT INTO email_tokens (user_id, kind, token_hash, email, expires_at) VALUES ($1,'password_reset',$2,$3, now() + interval '1 hour')`,
          [u.id, sha256(token), u.email],
          c,
        );
      });
      deliver(resetPasswordEmail({ to: u.email, name: u.display_name, url: `${config.appUrl}/reset-password?token=${token}` }));
    }
    return { ok: true };
  });

  app.post('/auth/password/reset', async (req) => {
    const b = parse(z.object({ token: z.string().min(10).max(200), password: NewPassword }), req.body);
    hit(`resetuse:ip:${req.ip}`, LIMITS.loginPerIp);
    const hash = await hashPassword(b.password);
    const uid = await tx(async (c) => {
      const t = await one(
        `UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND kind='password_reset' AND used_at IS NULL AND expires_at > now()
         RETURNING user_id, email`,
        [sha256(b.token)],
        c,
      );
      // The link only works for the address it was sent to.
      const u = t && (await one(`SELECT id FROM users WHERE id=$1 AND email=$2`, [t.user_id, t.email], c));
      if (!u) throw badRequest('This reset link is invalid or has expired. Ask for a new one.', 'invalid_token');
      await q(`UPDATE users SET password_hash=$2, email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1`, [u.id, hash], c);
      return u.id as string;
    });
    await revokeSessions(uid);
    await auditUser(uid, 'security.password_reset');
    return { ok: true };
  });

  // ---- email verification & change
  app.post('/auth/email/verify/send', async (req) => {
    const u = await loadUser(requireUser(req));
    hit(`verify:${u.id}`, LIMITS.emailPerAccount);
    if (!u.email_verified_at) await sendVerification(u, u.email);
    return { ok: true };
  });

  app.post('/auth/email/verify', async (req) => {
    const b = parse(z.object({ token: z.string().min(10).max(200) }), req.body);
    hit(`verifyuse:ip:${req.ip}`, LIMITS.loginPerIp);
    const r = await tx(async (c) => {
      const t = await one(
        `UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND kind='verify_email' AND used_at IS NULL AND expires_at > now()
         RETURNING user_id, email`,
        [sha256(b.token)],
        c,
      );
      if (!t) throw badRequest('This confirmation link is invalid or has expired. Ask for a new one.', 'invalid_token');
      const u = await one(`SELECT * FROM users WHERE id=$1 FOR UPDATE`, [t.user_id], c);
      if (!u) throw badRequest('This confirmation link is invalid or has expired.', 'invalid_token');
      if (u.email === t.email) {
        await q(`UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1`, [u.id], c);
        return { userId: u.id as string, email: u.email as string, changedFrom: null as null | { email: string; name: string } };
      }
      if (await one(`SELECT 1 FROM users WHERE email=$1`, [t.email], c)) throw conflict('An account with that email already exists');
      await q(`UPDATE users SET email=$2, email_verified_at=now() WHERE id=$1`, [u.id, t.email], c);
      // Any other pending links (older change requests) stop working.
      await q(`UPDATE email_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL`, [u.id], c);
      return { userId: u.id as string, email: t.email as string, changedFrom: { email: u.email as string, name: u.display_name as string } };
    });
    await grantPlatformAdminsFromEnv(r.userId).catch(() => {}); // platform: PLATFORM_ADMIN_EMAILS
    if (r.changedFrom) {
      deliver(emailChangedNotice({ to: r.changedFrom.email, name: r.changedFrom.name, newEmail: r.email }));
      await auditUser(r.userId, 'security.email_changed', { from: r.changedFrom.email, to: r.email });
    }
    return { ok: true, email: r.email };
  });

  app.post('/auth/email/change', async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ email: Email, password: z.string().max(200).optional() }), req.body);
    const u = await loadUser(s.userId);
    await confirmPassword(u, b.password);
    if (b.email === u.email) throw badRequest('That’s already your email address');
    hit(`verify:${u.id}`, LIMITS.emailPerAccount);
    if (await one(`SELECT 1 FROM users WHERE email=$1`, [b.email])) throw conflict('An account with that email already exists');
    await sendVerification(u, b.email, true);
    return { ok: true };
  });

  // ---- two-factor authentication
  app.post('/auth/2fa/setup', async (req) => {
    const s = requireSession(req);
    const u = await loadUser(s.userId);
    if (u.totp_enabled_at) throw badRequest('Two-factor authentication is already on');
    const secret = newTotpSecret();
    await q(`UPDATE users SET totp_pending_secret=$2 WHERE id=$1`, [u.id, sealSecret(secret)]);
    return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
  });

  app.post('/auth/2fa/enable', async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ code: z.string().max(20) }), req.body);
    hit(`2fa:${req.ip}:${s.userId}`, LIMITS.twoFactorPerAccount);
    const u = await loadUser(s.userId);
    if (u.totp_enabled_at) throw badRequest('Two-factor authentication is already on');
    const secret = u.totp_pending_secret ? openSecret(u.totp_pending_secret) : null;
    if (!secret) throw badRequest('Start two-factor setup again', 'setup_expired');
    const step = verifyTotp(secret, normalizeOtpInput(b.code));
    if (step === null) throw badRequest('That code didn’t match. Check the time on your phone and try the newest code.', 'invalid_code');
    const recoveryCodes = await tx(async (c) => {
      await q(
        `UPDATE users SET totp_secret=totp_pending_secret, totp_pending_secret=NULL, totp_enabled_at=now(), totp_last_step=$2 WHERE id=$1`,
        [u.id, step],
        c,
      );
      return storeRecoveryCodes(c, u.id);
    });
    clear(`2fa:${req.ip}:${s.userId}`);
    await auditUser(u.id, 'security.2fa_enabled');
    return { recoveryCodes };
  });

  app.post('/auth/2fa/disable', async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ password: z.string().max(200).optional(), code: z.string().max(40) }), req.body);
    hit(`2fa:${req.ip}:${s.userId}`, LIMITS.twoFactorPerAccount);
    const u = await loadUser(s.userId);
    if (!u.totp_enabled_at) throw badRequest('Two-factor authentication is already off');
    await confirmPassword(u, b.password);
    if (!(await checkSecondFactor(u.id, b.code))) throw new HttpError(403, 'invalid_code', 'That code didn’t work');
    await tx(async (c) => {
      await q(`UPDATE users SET totp_secret=NULL, totp_pending_secret=NULL, totp_enabled_at=NULL WHERE id=$1`, [u.id], c);
      await q(`DELETE FROM recovery_codes WHERE user_id=$1`, [u.id], c);
    });
    await auditUser(u.id, 'security.2fa_disabled');
    return { ok: true };
  });

  app.post('/auth/2fa/recovery-codes', async (req) => {
    const s = requireSession(req);
    const b = parse(z.object({ code: z.string().max(40) }), req.body);
    hit(`2fa:${req.ip}:${s.userId}`, LIMITS.twoFactorPerAccount);
    const u = await loadUser(s.userId);
    if (!u.totp_enabled_at) throw badRequest('Turn on two-factor authentication first');
    if (!(await checkSecondFactor(u.id, b.code))) throw new HttpError(403, 'invalid_code', 'That code didn’t work');
    const recoveryCodes = await tx((c) => storeRecoveryCodes(c, u.id));
    await auditUser(u.id, 'security.recovery_codes_regenerated');
    return { recoveryCodes };
  });

  // ---- Google sign-in (OAuth 2.0 authorization code + PKCE)
  app.get('/auth/google/start', async (req, reply) => {
    if (!googleConfigured()) throw notFound('Google sign-in is not set up on this server');
    const qy = parse(
      z.object({ platform: z.enum(['web', 'mobile']).default('web'), next: z.string().max(500).optional(), redirect: z.string().max(500).optional() }),
      req.query,
    );
    let redirect = `${config.appUrl}/auth/google`;
    if (qy.platform === 'mobile') {
      redirect = qy.redirect || 'huddle://auth';
      if (!config.mobileRedirects.some((p) => redirect.startsWith(p))) throw badRequest('That app redirect is not allowed');
    }
    // Only same-site paths: never bounce people to another host after signing in.
    const next = qy.next && qy.next.startsWith('/') && !qy.next.startsWith('//') && !qy.next.includes('\\') ? qy.next : null;
    const state = randomToken();
    const verifier = randomToken(48);
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    await q(`DELETE FROM oauth_states WHERE expires_at < now()`);
    await q(
      `INSERT INTO oauth_states (state_hash, provider, code_verifier, platform, redirect, next, expires_at)
       VALUES ($1,'google',$2,$3,$4,$5, now() + interval '10 minutes')`,
      [sha256(state), verifier, qy.platform, redirect, next],
    );
    const g = googleRuntime();
    const url = withParams(g.authUrl, {
      client_id: g.clientId.value,
      redirect_uri: `${config.apiPublicUrl}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return reply.redirect(url);
  });

  app.get('/auth/google/callback', async (req, reply: FastifyReply) => {
    const qy = req.query as Record<string, string | undefined>;
    const st = qy.state
      ? await one(`DELETE FROM oauth_states WHERE state_hash=$1 AND expires_at > now() RETURNING *`, [sha256(String(qy.state))])
      : null;
    if (!st) return reply.redirect(withParams(`${config.appUrl}/signin`, { error: 'Google sign-in expired. Please try again.' }));
    const back = (params: Record<string, string | null>) => reply.redirect(withParams(st.redirect, { ...params, next: st.next }));
    if (qy.error || !qy.code) return back({ error: qy.error === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google sign-in failed. Please try again.' });
    const g = googleRuntime();
    try {
      const res = await fetch(g.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          code: String(qy.code),
          client_id: g.clientId.value,
          client_secret: g.clientSecret.value,
          redirect_uri: `${config.apiPublicUrl}/api/auth/google/callback`,
          grant_type: 'authorization_code',
          code_verifier: st.code_verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.id_token !== 'string') throw new Error(`token endpoint ${res.status}`);
      // The ID token came straight from Google over TLS, so its claims can be trusted without
      // checking the signature (OpenID Connect Core §3.1.3.7); we still check who it's for.
      const claims = decodeIdToken(data.id_token);
      if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) throw new Error('bad issuer');
      if (claims.aud !== g.clientId.value) throw new Error('bad audience');
      if (!claims.exp || claims.exp * 1000 < Date.now()) throw new Error('expired');
      if (!claims.sub || !claims.email) throw new Error('missing claims');
      if (claims.email_verified !== true && claims.email_verified !== 'true')
        return back({ error: 'Your Google account’s email address isn’t verified.' });
      const user = await upsertGoogleUser(claims);
      if (user.disabled_at) throw accountDisabled(); // platform
      const code = randomToken();
      await q(`INSERT INTO login_codes (code_hash, user_id, method, expires_at) VALUES ($1,$2,'google', now() + interval '2 minutes')`, [
        sha256(code),
        user.id,
      ]);
      return back({ code });
    } catch (e: any) {
      req.log?.warn?.({ err: e?.message }, 'google sign-in failed');
      if (e instanceof HttpError && (e.code === 'signup_closed' || e.code === 'account_disabled')) return back({ error: e.message });
      return back({ error: e?.message === 'This account cannot sign in' ? e.message : 'Google sign-in failed. Please try again.' });
    }
  });
}

// ---------------------------------------------------------------- workspace-scoped routes (/api/w/:wid)

export async function authTenantRoutes(app: FastifyInstance) {
  /** Admin: how many people have 2FA / a confirmed email. */
  app.get('/security', async (req): Promise<{ overview: WorkspaceSecurityOverview }> => {
    const t = req.tenant;
    requireAdmin(t);
    const rows = await q(
      `SELECT u.id, u.totp_enabled_at IS NOT NULL AS tfa, u.email_verified_at IS NOT NULL AS verified
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id=$1 AND wm.deactivated_at IS NULL AND NOT u.is_bot`,
      [t.workspace.id],
    );
    return {
      overview: {
        members: rows.length,
        twoFactorEnabled: rows.filter((r) => r.tfa).length,
        emailVerified: rows.filter((r) => r.verified).length,
        withoutTwoFactor: rows.filter((r) => !r.tfa).map((r) => r.id),
      },
    };
  });

  /** Admin: sign someone out on every device (e.g. a lost laptop). */
  app.post('/members/:uid/sessions/revoke', async (req) => {
    const t = req.tenant;
    requireAdmin(t);
    const { uid } = req.params as { uid: string };
    if (!UUID.test(uid)) throw notFound('Member not found');
    if (uid === t.userId) throw badRequest('Use “Your sessions” to sign out your own devices');
    const target = await one(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [t.workspace.id, uid]);
    if (!target) throw notFound('Member not found');
    if (!canChangeRole(t.role, target.role)) throw forbidden();
    const revoked = await revokeSessions(uid);
    await audit(t.workspace.id, t.userId, 'member.sessions_revoked', { type: 'user', id: uid }, { count: revoked });
    return { revoked };
  });
}

// ---------------------------------------------------------------- policy changes (used by PATCH /w/:wid)

/** Refuse security policy changes that would lock the admin making them out, or can't work. */
export function checkSecurityPolicyChange(req: FastifyRequest, patch: Partial<WorkspaceSettings> | undefined) {
  if (!patch || !req.auth) return;
  const methods = patch.allowedSignInMethods;
  if (methods) {
    if (methods.includes('google') && methods.length === 1 && !googleConfigured())
      throw badRequest('Google sign-in isn’t set up on this server yet, so it can’t be the only sign-in method');
    if (req.auth.method !== 'internal' && !methods.includes(req.auth.method))
      throw badRequest(`You signed in with ${SIGN_IN_METHOD_LABELS[req.auth.method]}. Keep it allowed, or you’d lock yourself out.`);
  }
  if (patch.require2fa && !req.auth.twoFactorEnabled) throw badRequest('Turn on two-factor authentication for your own account first');
}

/** Separate audit entry for security policy changes, so they stand out in the log. */
export async function auditSecurityPolicy(t: Tenant, before: WorkspaceSettings, after: WorkspaceSettings) {
  const changed = SECURITY_SETTING_KEYS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (!changed.length) return;
  await audit(t.workspace.id, t.userId, 'security.policy_changed', { type: 'workspace', id: t.workspace.id }, {
    settings: Object.fromEntries(changed.map((k) => [k, after[k]])),
  });
}
