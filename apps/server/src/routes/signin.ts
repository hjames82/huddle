import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isReservedEmail, SIGNUPS_CLOSED_CODE } from '@huddle/shared';
import { clearAccount, guardAccount } from '../lib/harden';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import {
  appEmailSignInUrl,
  EMAIL_SIGNIN_CODE_LENGTH,
  EMAIL_SIGNIN_MAX_ATTEMPTS,
  EMAIL_SIGNIN_TTL_MINUTES,
  normalizeEmailCode,
  remainingSignInWays,
  type AccountSecurity,
  type LinkableProvider,
  type LoginResult,
} from '@huddle/shared';
import { config } from '../config';
import { one, q, tx } from '../db';
import { requireSession, revokeSessions } from '../lib/auth';
import { badRequest, HttpError, notFound, unauthorized } from '../lib/errors';
import { parse, z } from '../lib/validate';
import { deliver } from '../lib/mailer';
import { emailSignInEmail, emailSignInNoAccountEmail } from '../lib/emails/signin';
import { hit, type Limit } from '../lib/ratelimit';
import { randomToken, sha256 } from '../lib/totp';
import { appleRuntime, signInMethodEnabled } from '../lib/runtimeConfig';
import { accountDisabled, assertCanRegister } from '../lib/platform';
import { auditUser } from '../lib/security';
import { assertMethodEnabled, linkExternalIdentity, PROVIDER_LABEL, upsertExternalUser, type ExternalIdentity } from '../lib/signin';
import { AppleTokenError, appleDisplayName, exchangeAppleCode, truthy, verifyAppleIdToken, type AppleClaims } from '../lib/apple';
import {
  accountSecurity,
  confirmPassword,
  finishSignIn,
  googleAuthorizeUrl,
  googleConfigured,
  loadUser,
  OAuthStartQuery,
  oauthReturn,
  withParams,
} from './auth';

/**
 * signin routes (not workspace-scoped):
 *  - Sign in with Apple: web authorization-code flow (form_post callback) and native iOS
 *    identity tokens (server-issued single-use nonce);
 *  - passwordless email sign-in: a one-time link and a 6-digit code in one email;
 *  - linking/unlinking Google and Apple on the signed-in account.
 *
 * Every successful sign-in goes through finishSignIn (platform method policy, disabled
 * accounts, 2FA second step, sessions, platform-admin env grant).
 */

const Email = z.string().trim().toLowerCase().email().max(200);
const Device = z.string().trim().max(100).optional();

const LIMITS = {
  emailSendPerIp: { max: 30, windowMs: 60 * 60_000 },
  emailSendPerAddress: { max: 5, windowMs: 15 * 60_000 },
  emailVerifyPerAddress: { max: 10, windowMs: 15 * 60_000 },
  verifyPerIp: { max: 100, windowMs: 15 * 60_000 },
  noncePerIp: { max: 60, windowMs: 15 * 60_000 },
} satisfies Record<string, Limit>;

const appleCallbackUrl = () => `${config.apiPublicUrl}/api/auth/apple/callback`;
const safeNext = (n: string | null | undefined) => (n && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n.slice(0, 500) : null);

// ---------------------------------------------------------------- Apple helpers

function appleIdentity(claims: AppleClaims, name: string | null, inviteToken: string | null): ExternalIdentity {
  return {
    provider: 'apple',
    sub: claims.sub,
    email: claims.email ?? null,
    // Apple only hands out addresses it has verified (relay addresses included); honour the claim when present.
    emailVerified: claims.email_verified === undefined ? !!claims.email : truthy(claims.email_verified),
    privateEmail: truthy(claims.is_private_email),
    name,
    inviteToken,
  };
}

async function appleAuthorizeUrl(o: { platform: 'web' | 'mobile'; redirect: string; next: string | null; inviteToken: string | null; linkUserId: string | null }) {
  const a = appleRuntime();
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  await q(`DELETE FROM oauth_states WHERE expires_at < now()`);
  await q(
    `INSERT INTO oauth_states (state_hash, provider, code_verifier, platform, redirect, next, nonce, invite_token, link_user_id, expires_at)
     VALUES ($1,'apple',$2,$3,$4,$5,$6,$7,$8, now() + interval '10 minutes')`,
    [sha256(state), verifier, o.platform, o.redirect, o.next, nonce, o.inviteToken, o.linkUserId],
  );
  return withParams(a.authUrl, {
    client_id: a.servicesId.value,
    redirect_uri: appleCallbackUrl(),
    response_type: 'code',
    // Apple requires form_post whenever name or email is requested.
    response_mode: 'form_post',
    scope: 'name email',
    state,
    nonce,
    ...(a.usePkce ? { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' } : {}),
  });
}

/** A server-issued nonce for native sign-in is single use: consumed here, after the token checks out. */
async function consumeNativeNonce(nonce: string) {
  const r = await one(`DELETE FROM oauth_states WHERE state_hash=$1 AND provider='apple_native' AND expires_at > now() RETURNING 1`, [sha256(nonce)]);
  if (!r) throw unauthorized('This Apple sign-in expired. Please try again.');
}

const NativeToken = z.object({
  identityToken: z.string().min(20).max(8000),
  nonce: z.string().min(16).max(200),
});

async function verifyNative(b: { identityToken: string; nonce: string }) {
  const a = appleRuntime();
  if (!signInMethodEnabled('apple') || !a.nativeConfigured) throw notFound('Sign in with Apple is not set up on this server');
  let claims: AppleClaims;
  try {
    claims = await verifyAppleIdToken(b.identityToken, { audiences: a.bundleIds.value, nonce: b.nonce });
  } catch (e) {
    if (e instanceof AppleTokenError) throw unauthorized('Apple sign-in couldn’t be verified. Please try again.');
    throw e;
  }
  await consumeNativeNonce(b.nonce);
  return claims;
}

// ---------------------------------------------------------------- email sign-in helpers

const codeHash = (email: string, code: string) => createHmac('sha256', config.jwtSecret).update(`huddle-email-signin:${email}:${code}`).digest('hex');
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newCode = () => String(randomInt(0, 10 ** EMAIL_SIGNIN_CODE_LENGTH)).padStart(EMAIL_SIGNIN_CODE_LENGTH, '0');

const INVALID_CODE = () => new HttpError(401, 'invalid_code', 'That code is wrong or has expired. Check the newest email, or ask for a new code.');
const INVALID_LINK = () => new HttpError(401, 'invalid_token', 'This sign-in link has expired or was already used. Ask for a new one.');

/** Can an account be created for this address right now (sign-up policy / invites)? */
async function mayRegister(email: string, inviteToken: string | null) {
  try {
    await assertCanRegister(email, inviteToken);
    return true;
  } catch (e) {
    if (e instanceof HttpError && (e.code === 'signup_closed' || e.code === SIGNUPS_CLOSED_CODE)) return false; // comingsoon too
    throw e;
  }
}

/**
 * The address is proven (link or code): sign in, or create the account. Like Google, an
 * account whose email was never confirmed loses its password and sessions — whoever
 * registered it hadn't proven they own the address.
 */
async function emailSignInAccount(email: string, inviteToken: string | null): Promise<{ user: any; created: boolean }> {
  return tx(async (c) => {
    if (isReservedEmail(email)) throw INVALID_CODE(); // harden: bot identities
    const u = await one(`SELECT * FROM users WHERE email=$1 FOR UPDATE`, [email], c);
    if (u) {
      if (u.is_bot) throw INVALID_CODE();
      if (u.disabled_at) throw accountDisabled();
      if (!u.email_verified_at) {
        await q(`UPDATE users SET password_hash=NULL WHERE id=$1`, [u.id], c);
        await revokeSessions(u.id, {}, c);
      }
      return { user: await one(`UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1 RETURNING *`, [u.id], c), created: false };
    }
    await assertCanRegister(email, inviteToken, c); // policy may have changed since the email went out
    const user = await one(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at) VALUES ($1,NULL,$2,now()) RETURNING *`,
      [email, email.split('@')[0].slice(0, 80)],
      c,
    );
    return { user, created: true };
  });
}

// ---------------------------------------------------------------- routes

export async function signinRoutes(app: FastifyInstance) {
  // Apple's form_post callback (only this plugin parses url-encoded bodies).
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
    try {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  // ---- Sign in with Apple (web)
  app.get('/auth/apple/start', async (req, reply) => {
    if (!signInMethodEnabled('apple') || !appleRuntime().configured) throw notFound('Sign in with Apple is not set up on this server');
    const qy = parse(OAuthStartQuery, req.query);
    return reply.redirect(await appleAuthorizeUrl({ ...oauthReturn('apple', qy), inviteToken: qy.invite ?? null, linkUserId: null }));
  });

  const appleCallback = async (req: FastifyRequest, reply: FastifyReply) => {
    const f = { ...((req.query as Record<string, unknown>) ?? {}), ...((req.body as Record<string, unknown>) ?? {}) } as Record<string, unknown>;
    const str = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : undefined);
    const state = str('state');
    const st = state ? await one(`DELETE FROM oauth_states WHERE state_hash=$1 AND provider='apple' AND expires_at > now() RETURNING *`, [sha256(state)]) : null;
    // 303: the browser follows with a GET (the callback itself is a cross-site POST from Apple).
    if (!st) return reply.redirect(withParams(`${config.appUrl}/signin`, { error: 'Apple sign-in expired. Please try again.' }), 303);
    const back = (params: Record<string, string | null>) => reply.redirect(withParams(st.redirect, { ...params, next: st.next }), 303);
    const code = str('code');
    if (str('error') || !code)
      return back({ error: str('error') === 'user_cancelled_authorize' ? 'Apple sign-in was cancelled.' : 'Apple sign-in failed. Please try again.' });
    try {
      const claims = await exchangeAppleCode(code, appleCallbackUrl(), st.nonce, st.code_verifier);
      // Apple sends the name only on the first authorization, as JSON next to the code.
      let name: string | null = null;
      try {
        const u = str('user') ? JSON.parse(str('user')!.slice(0, 4000)) : null;
        name = appleDisplayName(u?.name);
      } catch {
        /* ignore a malformed user field */
      }
      const identity = appleIdentity(claims, name, st.invite_token);
      if (st.link_user_id) {
        await linkExternalIdentity(st.link_user_id, identity);
        return back({ linked: 'apple' });
      }
      const { user } = await upsertExternalUser(identity);
      if (user.disabled_at) throw accountDisabled(); // platform
      const once = randomToken();
      await q(`INSERT INTO login_codes (code_hash, user_id, method, expires_at) VALUES ($1,$2,'apple', now() + interval '2 minutes')`, [sha256(once), user.id]);
      return back({ code: once });
    } catch (e: any) {
      req.log?.warn?.({ err: e?.message }, 'apple sign-in failed');
      if (e instanceof HttpError && e.status < 500) return back({ error: e.message });
      return back({ error: 'Apple sign-in failed. Please try again.' });
    }
  };
  app.post('/auth/apple/callback', appleCallback);
  app.get('/auth/apple/callback', appleCallback);

  // ---- Sign in with Apple (native iOS)
  app.post('/auth/apple/nonce', async (req) => {
    if (!signInMethodEnabled('apple') || !appleRuntime().nativeConfigured) throw notFound('Sign in with Apple is not set up on this server');
    await hit(`applenonce:ip:${req.ip}`, LIMITS.noncePerIp);
    const nonce = randomToken();
    await q(
      `INSERT INTO oauth_states (state_hash, provider, code_verifier, platform, redirect, expires_at)
       VALUES ($1,'apple_native','', 'native', '', now() + interval '10 minutes')`,
      [sha256(nonce)],
    );
    return { nonce };
  });

  app.post('/auth/apple/native', async (req): Promise<LoginResult> => {
    const b = parse(
      NativeToken.extend({
        authorizationCode: z.string().max(4000).nullable().optional(),
        fullName: z.object({ givenName: z.string().max(100).nullable().optional(), familyName: z.string().max(100).nullable().optional() }).nullable().optional(),
        device: Device,
        inviteToken: z.string().max(200).optional(),
      }),
      req.body,
    );
    await hit(`applenative:ip:${req.ip}`, LIMITS.verifyPerIp);
    // The identity token is verified against Apple's keys; the authorization code isn't needed for sign-in.
    const claims = await verifyNative(b);
    const { user, created } = await upsertExternalUser(appleIdentity(claims, appleDisplayName(b.fullName), b.inviteToken ?? null));
    return finishSignIn(req, user, 'apple', b.device, created);
  });

  app.post('/auth/apple/native/link', async (req): Promise<{ security: AccountSecurity }> => {
    const s = requireSession(req);
    const b = parse(NativeToken.extend({ password: z.string().max(200).optional() }), req.body);
    await confirmPassword(await loadUser(s.userId), b.password);
    const claims = await verifyNative(b);
    await linkExternalIdentity(s.userId, appleIdentity(claims, null, null));
    return { security: await accountSecurity(s.userId) };
  });

  // ---- linking Google / Apple to the signed-in account
  const Provider = z.enum(['google', 'apple']);
  app.post('/auth/:provider/link', async (req) => {
    const s = requireSession(req);
    const provider = parse(z.object({ provider: Provider }), req.params).provider as LinkableProvider;
    const b = parse(
      z.object({ platform: z.enum(['web', 'mobile']).default('web'), redirect: z.string().max(500).optional(), next: z.string().max(500).optional(), password: z.string().max(200).optional() }),
      req.body ?? {},
    );
    const ready = provider === 'google' ? googleConfigured() : appleRuntime().configured;
    if (!signInMethodEnabled(provider) || !ready) throw notFound(`${PROVIDER_LABEL[provider]} sign-in is not set up on this server`);
    await hit(`link:${s.userId}`, { max: 20, windowMs: 15 * 60_000 });
    // Adding a way in is sensitive: confirm the password when the account has one.
    await confirmPassword(await loadUser(s.userId), b.password);
    const ret = { ...oauthReturn(provider, b), inviteToken: null, linkUserId: s.userId };
    return { url: provider === 'google' ? await googleAuthorizeUrl(ret) : await appleAuthorizeUrl(ret) };
  });

  app.post('/auth/:provider/unlink', async (req): Promise<{ security: AccountSecurity }> => {
    const s = requireSession(req);
    const provider = parse(z.object({ provider: Provider }), req.params).provider as LinkableProvider;
    const b = parse(z.object({ password: z.string().max(200).optional() }), req.body ?? {});
    const u = await loadUser(s.userId);
    await confirmPassword(u, b.password);
    const col = provider === 'google' ? 'google_sub' : 'apple_sub';
    if (!u[col]) throw badRequest(`${PROVIDER_LABEL[provider]} isn’t linked to your account`);
    const left = remainingSignInWays(
      { hasPassword: !!u.password_hash, googleLinked: !!u.google_sub, appleLinked: !!u.apple_sub, emailLinkAvailable: signInMethodEnabled('email_link') },
      provider,
    );
    if (left === 0)
      throw new HttpError(400, 'last_sign_in_method', `${PROVIDER_LABEL[provider]} is the only way you can sign in. Set a password first, so you don’t lose access.`);
    await q(
      provider === 'google' ? `UPDATE users SET google_sub=NULL WHERE id=$1` : `UPDATE users SET apple_sub=NULL, apple_email=NULL, apple_private_email=false WHERE id=$1`,
      [u.id],
    );
    // Devices that signed in with it are signed out (this one stays).
    const rows = await q<{ id: string }>(`SELECT id FROM sessions WHERE user_id=$1 AND method=$2 AND revoked_at IS NULL AND id<>$3`, [u.id, provider, s.sessionId]);
    for (const r of rows) await revokeSessions(u.id, { only: r.id });
    await auditUser(u.id, `security.${provider}_unlinked`);
    return { security: await accountSecurity(u.id) };
  });

  // ---- passwordless email sign-in
  /** Always answers { ok: true }, whether or not the address has an account. */
  app.post('/auth/email-link/send', async (req) => {
    const b = parse(
      z.object({
        email: Email,
        platform: z.enum(['web', 'mobile']).default('web'),
        next: z.string().max(500).optional(),
        inviteToken: z.string().max(200).optional(),
      }),
      req.body,
    );
    assertMethodEnabled('email_link');
    await hit(`emaillink:ip:${req.ip}`, LIMITS.emailSendPerIp);
    await hit(`emaillink:${req.ip}:${b.email}`, LIMITS.emailSendPerAddress);
    if (isReservedEmail(b.email)) return { ok: true as const }; // harden: nothing is ever sent to bot addresses
    const u = await one(`SELECT id, display_name, is_bot, disabled_at FROM users WHERE email=$1`, [b.email]);
    if (u && (u.is_bot || u.disabled_at)) return { ok: true as const }; // nothing to send; same answer
    const invite = b.inviteToken ?? null;
    if (!u && !(await mayRegister(b.email, invite))) {
      deliver(emailSignInNoAccountEmail({ to: b.email }));
      return { ok: true as const };
    }
    const token = randomToken();
    const code = newCode();
    await tx(async (c) => {
      // The newest request wins: older links and codes for this address stop working.
      await q(`UPDATE email_signin_tokens SET used_at=now() WHERE email=$1 AND used_at IS NULL`, [b.email], c);
      await q(`DELETE FROM email_signin_tokens WHERE expires_at < now() - interval '1 day'`, [], c);
      await q(
        `INSERT INTO email_signin_tokens (email, token_hash, code_hash, invite_token, next, ip, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7))`,
        [b.email, sha256(token), codeHash(b.email, code), invite, safeNext(b.next), req.ip ?? '', EMAIL_SIGNIN_TTL_MINUTES],
        c,
      );
    });
    deliver(
      emailSignInEmail({
        to: b.email,
        name: u?.display_name ?? null,
        url: `${config.appUrl}/auth/email?token=${token}`,
        appUrl: b.platform === 'mobile' ? appEmailSignInUrl(token) : null,
        code,
        newAccount: !u,
      }),
    );
    return { ok: true as const };
  });

  app.post('/auth/email-link/verify', async (req): Promise<LoginResult & { next?: string | null }> => {
    const b = parse(
      z.union([
        z.object({ token: z.string().min(10).max(200), device: Device }).strict(),
        z.object({ email: Email, code: z.string().max(20), device: Device }).strict(),
      ]),
      req.body,
    );
    assertMethodEnabled('email_link');
    await hit(`emaillinkuse:ip:${req.ip}`, LIMITS.verifyPerIp);
    let row: any;
    if ('token' in b) {
      row = await one(
        `UPDATE email_signin_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() AND attempts < $2 RETURNING *`,
        [sha256(b.token), EMAIL_SIGNIN_MAX_ATTEMPTS],
      );
      if (!row) throw INVALID_LINK();
    } else {
      await hit(`emailcode:${req.ip}:${b.email}`, LIMITS.emailVerifyPerAddress);
      await guardAccount('email_code', { email: b.email }); // harden: per account, whatever the IP
      const code = normalizeEmailCode(b.code);
      const live = await one(
        `SELECT * FROM email_signin_tokens WHERE email=$1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1`,
        [b.email],
      );
      if (!live || live.attempts >= EMAIL_SIGNIN_MAX_ATTEMPTS || !/^\d+$/.test(code) || !sameHash(live.code_hash, codeHash(b.email, code))) {
        if (live) await q(`UPDATE email_signin_tokens SET attempts=attempts+1 WHERE id=$1`, [live.id]);
        throw INVALID_CODE();
      }
      row = await one(`UPDATE email_signin_tokens SET used_at=now() WHERE id=$1 AND used_at IS NULL RETURNING *`, [live.id]);
      if (!row) throw INVALID_CODE();
      clearAccount('email_code', { email: b.email });
    }
    const { user, created } = await emailSignInAccount(row.email, row.invite_token);
    const r = await finishSignIn(req, user, 'email_link', b.device, created);
    return { ...r, next: row.next ?? null };
  });
}
