import jwt from 'jsonwebtoken';
import { createHash, createPublicKey, type KeyObject } from 'node:crypto';
import { DEFAULT_OIDC_CLAIMS, type SsoAttributeMap, type SsoProfile } from '@huddle/shared';
import { config } from '../../config';
import { checkIdpUrl, idpGet, idpPostForm, SsoHttpError } from './http';

/**
 * sso: OpenID Connect relying party (authorization code flow with PKCE, state and nonce).
 * The ID token's signature is checked against the issuer's JWKS (RS256/PS256/ES256 only —
 * never "none" or HMAC), and iss, aud, azp, exp, iat and nonce are checked.
 */

export class OidcError extends Error {}

export const oidcRedirectUri = () => `${config.apiPublicUrl}/api/auth/sso/oidc/callback`;

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

/** Validate an issuer URL as typed by an owner. */
export function normalizeIssuer(raw: string): string {
  const u = checkIdpUrl(raw.trim());
  if (u.search || u.hash) throw new SsoHttpError('The issuer URL can’t have a query or fragment');
  return trimSlash(u.toString());
}

/** Fetch and check the issuer's /.well-known/openid-configuration. */
export async function discover(issuer: string): Promise<OidcDiscovery> {
  const res = await idpGet(`${trimSlash(issuer)}/.well-known/openid-configuration`);
  if (res.status !== 200 || !res.json) throw new OidcError(`Discovery failed: the issuer answered ${res.status || 'nothing'} for /.well-known/openid-configuration`);
  const d = res.json as Partial<OidcDiscovery>;
  if (typeof d.issuer !== 'string' || trimSlash(d.issuer) !== trimSlash(issuer)) throw new OidcError(`The discovery document names a different issuer (${String(d.issuer)})`);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof d[k] !== 'string') throw new OidcError(`The discovery document has no ${k}`);
    checkIdpUrl(d[k] as string);
  }
  return {
    issuer: d.issuer,
    authorization_endpoint: d.authorization_endpoint!,
    token_endpoint: d.token_endpoint!,
    jwks_uri: d.jwks_uri!,
    token_endpoint_auth_methods_supported: Array.isArray(d.token_endpoint_auth_methods_supported) ? d.token_endpoint_auth_methods_supported.filter((x) => typeof x === 'string') : undefined,
  };
}

const b64url = (b: Buffer) => b.toString('base64url');

export function authorizeUrl(d: OidcDiscovery, o: { clientId: string; scopes: string; state: string; nonce: string; codeVerifier: string; loginHint?: string | null; prompt?: string }) {
  const u = new URL(d.authorization_endpoint);
  const p = u.searchParams;
  p.set('response_type', 'code');
  p.set('client_id', o.clientId);
  p.set('redirect_uri', oidcRedirectUri());
  p.set('scope', o.scopes.split(/\s+/).includes('openid') ? o.scopes : `openid ${o.scopes}`.trim());
  p.set('state', o.state);
  p.set('nonce', o.nonce);
  p.set('code_challenge', b64url(createHash('sha256').update(o.codeVerifier).digest()));
  p.set('code_challenge_method', 'S256');
  if (o.loginHint) p.set('login_hint', o.loginHint);
  if (o.prompt) p.set('prompt', o.prompt);
  return u.toString();
}

// ---------------------------------------------------------------- JWKS

type Alg = 'RS256' | 'RS384' | 'RS512' | 'PS256' | 'ES256' | 'ES384';
interface Key {
  key: KeyObject;
  algs: Alg[];
}
const jwksCache = new Map<string, { keys: Map<string, Key>; fetchedAt: number; forcedAt: number }>();
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_REFETCH_MS = 30_000;

async function fetchJwks(uri: string) {
  const res = await idpGet(uri);
  if (res.status !== 200 || !Array.isArray(res.json?.keys)) throw new OidcError(`The identity provider’s keys (jwks_uri) answered ${res.status}`);
  const keys = new Map<string, Key>();
  for (const k of res.json.keys) {
    if (!k || (k.use && k.use !== 'sig')) continue;
    const algs: Alg[] = k.kty === 'RSA' ? ['RS256', 'RS384', 'RS512', 'PS256'] : k.kty === 'EC' && k.crv === 'P-256' ? ['ES256'] : k.kty === 'EC' && k.crv === 'P-384' ? ['ES384'] : [];
    if (!algs.length) continue;
    try {
      keys.set(String(k.kid ?? ''), { key: createPublicKey({ key: k, format: 'jwk' }), algs: k.alg ? algs.filter((a) => a === k.alg) : algs });
    } catch {
      /* skip unusable keys */
    }
  }
  return keys;
}

async function signingKey(uri: string, kid: string): Promise<Key | null> {
  let c = jwksCache.get(uri);
  if (!c || Date.now() - c.fetchedAt > JWKS_TTL_MS) {
    c = { keys: await fetchJwks(uri), fetchedAt: Date.now(), forcedAt: c?.forcedAt ?? 0 };
    jwksCache.set(uri, c);
  }
  const find = () => c!.keys.get(kid) ?? (kid === '' && c!.keys.size === 1 ? [...c!.keys.values()][0] : undefined);
  let k = find();
  if (!k && Date.now() - c.forcedAt > JWKS_REFETCH_MS) {
    // Keys rotate: one refetch for an unknown kid.
    c = { keys: await fetchJwks(uri), fetchedAt: Date.now(), forcedAt: Date.now() };
    jwksCache.set(uri, c);
    k = find();
  }
  return k ?? null;
}

/** Tests only. */
export const resetOidcCaches = () => jwksCache.clear();

// ---------------------------------------------------------------- token exchange

export interface OidcClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nonce?: string;
  azp?: string;
  email?: string;
  email_verified?: boolean | string;
  [k: string]: unknown;
}

export async function verifyIdToken(idToken: string, o: { discovery: OidcDiscovery; issuer: string; clientId: string; nonce: string }): Promise<OidcClaims> {
  const decoded = jwt.decode(idToken, { complete: true });
  if (!decoded || typeof decoded === 'string') throw new OidcError('The ID token is malformed');
  const alg = decoded.header.alg as Alg;
  const key = await signingKey(o.discovery.jwks_uri, String(decoded.header.kid ?? ''));
  if (!key) throw new OidcError('The ID token is signed with an unknown key');
  if (!key.algs.includes(alg)) throw new OidcError(`The ID token uses an unexpected algorithm (${String(alg)})`);
  let claims: OidcClaims;
  try {
    claims = jwt.verify(idToken, key.key, { algorithms: [alg], issuer: [o.issuer, `${o.issuer}/`], audience: o.clientId, clockTolerance: 120 }) as OidcClaims;
  } catch (e: any) {
    throw new OidcError(`The ID token is not valid (${e?.message ?? 'verification failed'})`);
  }
  if (typeof claims.iat !== 'number' || typeof claims.exp !== 'number') throw new OidcError('The ID token has no iat/exp');
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== o.clientId) throw new OidcError('The ID token was issued to another client (azp)');
  if (!claims.nonce || claims.nonce !== o.nonce) throw new OidcError('The ID token’s nonce doesn’t match this sign-in');
  if (!claims.sub) throw new OidcError('The ID token has no subject');
  return claims;
}

/** Trade the authorization code for tokens and return the verified ID token claims. */
export async function exchangeCode(o: { discovery: OidcDiscovery; issuer: string; clientId: string; clientSecret: string; code: string; codeVerifier: string; nonce: string }): Promise<OidcClaims> {
  const methods = o.discovery.token_endpoint_auth_methods_supported;
  const usePost = !!methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post');
  const form: Record<string, string> = { grant_type: 'authorization_code', code: o.code, redirect_uri: oidcRedirectUri(), code_verifier: o.codeVerifier };
  const headers: Record<string, string> = {};
  if (usePost) Object.assign(form, { client_id: o.clientId, client_secret: o.clientSecret });
  else headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`;
  const res = await idpPostForm(o.discovery.token_endpoint, form, headers);
  if (res.status !== 200 || typeof res.json?.id_token !== 'string') {
    const why = typeof res.json?.error_description === 'string' ? res.json.error_description : typeof res.json?.error === 'string' ? res.json.error : `HTTP ${res.status}`;
    throw new OidcError(`The token endpoint refused the code (${String(why).slice(0, 200)})`);
  }
  return verifyIdToken(res.json.id_token, o);
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Map the ID token claims onto the profile. Email must not be marked unverified. */
export function oidcProfile(claims: OidcClaims, map: SsoAttributeMap): { profile: SsoProfile; attributes: Record<string, string | string[]> } {
  const attributes: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(claims)) {
    if (typeof v === 'string') attributes[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') attributes[k] = String(v);
    else if (Array.isArray(v)) attributes[k] = v.map(String);
  }
  const pick = (field: keyof SsoAttributeMap) => {
    for (const n of map[field] ? [map[field]!] : DEFAULT_OIDC_CLAIMS[field]) {
      const v = str(claims[n]);
      if (v) return v;
    }
    return null;
  };
  let email = pick('email');
  if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) email = null;
  if (claims.email_verified === false || claims.email_verified === 'false') email = null;
  return { profile: { subject: claims.sub, email: email?.toLowerCase() ?? null, firstName: pick('firstName'), lastName: pick('lastName'), displayName: pick('displayName') }, attributes };
}
