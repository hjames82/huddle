import jwt from 'jsonwebtoken';
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { appleRuntime } from './runtimeConfig';

/**
 * Sign in with Apple, server side:
 *  - the client secret: a short-lived ES256 JWT signed with the .p8 key (Team ID, Key ID, Services ID);
 *  - Apple's signing keys (JWKS), cached;
 *  - identity token verification: signature, iss, aud, exp and nonce.
 */

export const APPLE_ISSUER = 'https://appleid.apple.com';

/** Claims we use from an Apple identity token. */
export interface AppleClaims {
  iss: string;
  aud: string;
  sub: string;
  exp: number;
  iat: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean | 'true' | 'false';
  is_private_email?: boolean | 'true' | 'false';
}

export const truthy = (v: unknown) => v === true || v === 'true';

/** Throws (with a clear message) when the text isn't an EC P-256 private key in PEM (.p8) form. */
export function normalizeApplePrivateKey(text: string): string {
  // Accept the file as pasted, flattened onto one line (single-line inputs drop newlines), or the base64 body alone.
  const body = text
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) (EC )?PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const s = `-----BEGIN PRIVATE KEY-----\n${body.replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END PRIVATE KEY-----\n`;
  let key: KeyObject;
  try {
    key = createPrivateKey(s);
  } catch {
    throw new Error('That doesn’t look like an Apple .p8 private key. Paste the whole file, including the BEGIN/END lines.');
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new Error('Apple keys are EC P-256 (.p8). That key is a different type.');
  return s;
}

let secretCache: { fp: string; value: string; exp: number } | null = null;

/** client_secret for Apple's token endpoint. Regenerated hourly (Apple allows up to 6 months). */
export function appleClientSecret(now = Date.now()): string {
  const a = appleRuntime();
  if (!a.configured) throw new Error('Sign in with Apple is not set up');
  const fp = createHash('sha256').update([a.teamId.value, a.keyId.value, a.servicesId.value, a.privateKey.value].join('|')).digest('hex');
  if (secretCache && secretCache.fp === fp && secretCache.exp - 5 * 60_000 > now) return secretCache.value;
  const iat = Math.floor(now / 1000);
  const exp = iat + 60 * 60;
  const value = jwt.sign({ iss: a.teamId.value, iat, exp, aud: APPLE_ISSUER, sub: a.servicesId.value }, createPrivateKey(normalizeApplePrivateKey(a.privateKey.value)), {
    algorithm: 'ES256',
    keyid: a.keyId.value,
    noTimestamp: true,
  });
  secretCache = { fp, value, exp: exp * 1000 };
  return value;
}

// ---------------------------------------------------------------- JWKS

interface CachedKey {
  key: KeyObject;
  alg: 'RS256' | 'ES256';
}
let jwks: { url: string; keys: Map<string, CachedKey>; fetchedAt: number } | null = null;
let lastForcedFetch = 0;
const JWKS_TTL_MS = 60 * 60_000;
/** An unknown kid triggers at most one refetch per this period (Apple rotates keys rarely). */
const JWKS_REFETCH_MS = 60_000;

async function fetchJwks(url: string) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Apple keys endpoint ${res.status}`);
  const data: any = await res.json();
  const keys = new Map<string, CachedKey>();
  for (const k of Array.isArray(data?.keys) ? data.keys : []) {
    if (!k?.kid) continue;
    try {
      // The algorithm is pinned per key type, so a token can't pick a weaker one.
      const alg = k.kty === 'RSA' ? 'RS256' : k.kty === 'EC' && k.crv === 'P-256' ? 'ES256' : null;
      if (!alg || (k.alg && k.alg !== alg)) continue;
      keys.set(k.kid, { key: createPublicKey({ key: k, format: 'jwk' }), alg });
    } catch {
      /* skip unusable keys */
    }
  }
  jwks = { url, keys, fetchedAt: Date.now() };
}

async function signingKey(kid: string): Promise<CachedKey | null> {
  const url = appleRuntime().keysUrl;
  if (!jwks || jwks.url !== url || Date.now() - jwks.fetchedAt > JWKS_TTL_MS) await fetchJwks(url);
  let k = jwks!.keys.get(kid);
  if (!k && Date.now() - lastForcedFetch > JWKS_REFETCH_MS) {
    lastForcedFetch = Date.now();
    await fetchJwks(url);
    k = jwks!.keys.get(kid);
  }
  return k ?? null;
}

/** Tests only. */
export function resetAppleCaches() {
  jwks = null;
  lastForcedFetch = 0;
  secretCache = null;
}

export class AppleTokenError extends Error {}

/**
 * Verify an Apple identity token. `audiences`: the Services ID (web) or the app's bundle IDs
 * (native). `nonce`: the value we generated; Apple embeds it as given (web) or the app may have
 * passed its SHA-256 (native), so either form is accepted.
 */
export async function verifyAppleIdToken(idToken: string, o: { audiences: string[]; nonce: string | null }): Promise<AppleClaims> {
  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded && typeof decoded === 'object' ? decoded.header?.kid : undefined;
  if (!kid) throw new AppleTokenError('malformed identity token');
  const k = await signingKey(kid);
  if (!k) throw new AppleTokenError('unknown signing key');
  if (decoded!.header.alg !== k.alg) throw new AppleTokenError('unexpected algorithm');
  if (!o.audiences.length) throw new AppleTokenError('no allowed audience');
  let claims: AppleClaims;
  try {
    claims = jwt.verify(idToken, k.key, {
      algorithms: [k.alg],
      issuer: APPLE_ISSUER,
      audience: o.audiences as [string, ...string[]],
      clockTolerance: 60,
    }) as AppleClaims;
  } catch (e: any) {
    throw new AppleTokenError(e?.message ?? 'invalid identity token');
  }
  if (!claims.sub || typeof claims.exp !== 'number') throw new AppleTokenError('missing claims');
  if (o.nonce !== null) {
    const hashed = createHash('sha256').update(o.nonce).digest('hex');
    if (!claims.nonce || (claims.nonce !== o.nonce && claims.nonce !== hashed)) throw new AppleTokenError('nonce mismatch');
  }
  return claims;
}

/** Trade the authorization code from the web callback for tokens; returns the verified id_token claims. */
export async function exchangeAppleCode(code: string, redirectUri: string, nonce: string, codeVerifier?: string | null): Promise<AppleClaims> {
  const a = appleRuntime();
  const body = new URLSearchParams({
    client_id: a.servicesId.value,
    client_secret: appleClientSecret(),
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  if (a.usePkce && codeVerifier) body.set('code_verifier', codeVerifier);
  const res = await fetch(a.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || typeof data.id_token !== 'string') throw new AppleTokenError(`token endpoint ${res.status} ${data?.error ?? ''}`.trim());
  // Even though it came straight from Apple over TLS, verify it fully (and the nonce binds it to this flow).
  return verifyAppleIdToken(data.id_token, { audiences: [a.servicesId.value], nonce });
}

/** Display name from Apple's first-authorization `user` JSON or the native fullName. */
export function appleDisplayName(n: { firstName?: unknown; lastName?: unknown; givenName?: unknown; familyName?: unknown } | null | undefined): string | null {
  if (!n) return null;
  const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim() : '');
  const name = [clean(n.firstName ?? n.givenName), clean(n.lastName ?? n.familyName)].filter(Boolean).join(' ').slice(0, 80);
  return name || null;
}
