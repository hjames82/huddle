import { X509Certificate, randomBytes } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SAML, SamlStatusError, ValidateInResponseTo, type CacheProvider, type Profile } from '@node-saml/node-saml';
import { DEFAULT_SAML_ATTRIBUTES, type SsoAttributeMap, type SsoCertificateInfo, type SsoProfile } from '@huddle/shared';
import { config } from '../../config';
import { one, q } from '../../db';

/**
 * sso: SAML 2.0 service provider, built on @node-saml/node-saml (MIT), which verifies XML
 * signatures with xml-crypto against the configured IdP certificates only (never a key embedded
 * in the message), and checks the issuer, audience, NotBefore / NotOnOrAfter (with clock skew),
 * the SubjectConfirmation window and InResponseTo. On top of that we require:
 *  - a signed assertion (wantAssertionsSigned; a signed Response alone is not enough);
 *  - a bearer SubjectConfirmation whose Recipient is our ACS URL;
 *  - every assertion ID only once (replay cache in Postgres, shared by all server instances);
 *  - an InResponseTo matching a request we sent, unless IdP-initiated sign-in is turned on.
 */

export const SAML_CLOCK_SKEW_MS = 3 * 60_000;
const REQUEST_TTL_MS = 10 * 60_000;
const MAX_XML = 256 * 1024;

export class SamlError extends Error {}

export const spEntityId = (connectionId: string) => `${config.apiPublicUrl}/api/auth/sso/saml/${connectionId}/metadata`;
export const spAcsUrl = (connectionId: string) => `${config.apiPublicUrl}/api/auth/sso/saml/${connectionId}/acs`;

// ---------------------------------------------------------------- certificates

/** PEM or bare base64 → base64 DER body. Throws SamlError when it isn't an X.509 certificate. */
export function normalizeCertificate(input: string): string {
  const body = input
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) throw new SamlError('That doesn’t look like a certificate. Paste the PEM text, including the BEGIN/END lines.');
  try {
    new X509Certificate(Buffer.from(body, 'base64'));
  } catch {
    throw new SamlError('That certificate couldn’t be read. Paste the identity provider’s signing certificate (PEM).');
  }
  return body;
}

export function certificateInfo(b64: string): SsoCertificateInfo {
  try {
    const c = new X509Certificate(Buffer.from(b64, 'base64'));
    return { fingerprint: c.fingerprint256, subject: c.subject.replace(/\n/g, ', '), notAfter: new Date(c.validTo).toISOString(), expired: new Date(c.validTo).getTime() < Date.now() };
  } catch {
    return { fingerprint: '', subject: 'Unreadable certificate', notAfter: new Date(0).toISOString(), expired: true };
  }
}

const toPem = (b64: string) => `-----BEGIN CERTIFICATE-----\n${b64.replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----`;

// ---------------------------------------------------------------- IdP metadata

function parseXml(xml: string) {
  if (xml.length > MAX_XML) throw new SamlError('That metadata file is too large.');
  if (/<!DOCTYPE/i.test(xml)) throw new SamlError('Metadata with a DOCTYPE isn’t accepted.');
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(xml, 'text/xml');
  if (errors.length || !doc?.documentElement) throw new SamlError('That isn’t valid XML.');
  return doc;
}

const MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const BINDING_REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const BINDING_POST = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

export interface IdpMetadata {
  entityId: string;
  ssoUrl: string;
  binding: 'redirect' | 'post';
  certificates: string[];
}

/** Entity ID, sign-in URL (HTTP-Redirect preferred) and signing certificates from IdP metadata XML. */
export function parseIdpMetadata(xml: string): IdpMetadata {
  const doc = parseXml(xml.trim());
  const entities = Array.from(doc.getElementsByTagNameNS(MD, 'EntityDescriptor'));
  const entity = entities.find((e) => e.getElementsByTagNameNS(MD, 'IDPSSODescriptor').length > 0);
  if (!entity) throw new SamlError('This metadata has no identity provider (IDPSSODescriptor). Make sure it’s the IdP metadata, not the SP’s.');
  const idp = entity.getElementsByTagNameNS(MD, 'IDPSSODescriptor')[0];
  const services = Array.from(idp.getElementsByTagNameNS(MD, 'SingleSignOnService'));
  const redirect = services.find((s) => s.getAttribute('Binding') === BINDING_REDIRECT);
  const post = services.find((s) => s.getAttribute('Binding') === BINDING_POST);
  const svc = redirect ?? post;
  if (!svc?.getAttribute('Location')) throw new SamlError('This metadata has no HTTP-Redirect or HTTP-POST sign-in URL.');
  const certificates: string[] = [];
  for (const kd of Array.from(idp.getElementsByTagNameNS(MD, 'KeyDescriptor'))) {
    const use = kd.getAttribute('use');
    if (use && use !== 'signing') continue;
    for (const c of Array.from(kd.getElementsByTagNameNS(DS, 'X509Certificate'))) {
      const b64 = normalizeCertificate(c.textContent ?? '');
      if (!certificates.includes(b64)) certificates.push(b64);
    }
  }
  if (!certificates.length) throw new SamlError('This metadata has no signing certificate.');
  return { entityId: entity.getAttribute('entityID') ?? '', ssoUrl: svc.getAttribute('Location')!, binding: redirect ? 'redirect' : 'post', certificates };
}

// ---------------------------------------------------------------- request ID / replay cache

/** node-saml's cache (request IDs it sent, assertion IDs it saw), in Postgres, per connection. */
export function pgCacheProvider(connectionId: string): CacheProvider {
  const sweep = () => q(`DELETE FROM sso_saml_cache WHERE expires_at < now()`).catch(() => {});
  return {
    async saveAsync(key, value) {
      await sweep();
      const r = await one(
        `INSERT INTO sso_saml_cache (connection_id, key, value, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))
         ON CONFLICT (connection_id, key) DO NOTHING RETURNING value, created_at`,
        [connectionId, key, value, REQUEST_TTL_MS / 1000],
      );
      return r ? { value: r.value, createdAt: new Date(r.created_at).getTime() } : null;
    },
    async getAsync(key) {
      const r = await one(`SELECT value FROM sso_saml_cache WHERE connection_id=$1 AND key=$2 AND expires_at > now()`, [connectionId, key]);
      return r?.value ?? null;
    },
    async removeAsync(key) {
      if (key === null) return null;
      const r = await one(`DELETE FROM sso_saml_cache WHERE connection_id=$1 AND key=$2 RETURNING value`, [connectionId, key]);
      return r?.value ?? null;
    },
    async consumeAsync(key) {
      const r = await one(`DELETE FROM sso_saml_cache WHERE connection_id=$1 AND key=$2 AND expires_at > now() RETURNING value`, [connectionId, key]);
      return r?.value ?? null;
    },
    async saveIfAbsentAsync(key, value, expiresAtMs) {
      await q(`DELETE FROM sso_saml_cache WHERE connection_id=$1 AND key=$2 AND expires_at <= now()`, [connectionId, `seen:${key}`]);
      const r = await one(
        `INSERT INTO sso_saml_cache (connection_id, key, value, expires_at) VALUES ($1,$2,$3, to_timestamp($4 / 1000.0))
         ON CONFLICT (connection_id, key) DO NOTHING RETURNING 1`,
        [connectionId, `seen:${key}`, value, Math.max(expiresAtMs, Date.now() + SAML_CLOCK_SKEW_MS)],
      );
      return !!r;
    },
  };
}

// ---------------------------------------------------------------- the service provider

export interface SamlConnectionRow {
  id: string;
  idp_entity_id: string;
  idp_sso_url: string;
  idp_binding: 'redirect' | 'post';
  idp_certs: string[];
  idp_initiated: boolean;
  attribute_map: SsoAttributeMap;
}

function samlFor(c: SamlConnectionRow, requestId?: string) {
  if (!c.idp_certs.length) throw new SamlError('No identity provider certificate is set up');
  return new SAML({
    callbackUrl: spAcsUrl(c.id),
    entryPoint: c.idp_sso_url || undefined,
    issuer: spEntityId(c.id),
    audience: spEntityId(c.id),
    idpCert: c.idp_certs.map(toPem),
    idpIssuer: c.idp_entity_id || undefined,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: SAML_CLOCK_SKEW_MS,
    validateInResponseTo: c.idp_initiated ? ValidateInResponseTo.ifPresent : ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: REQUEST_TTL_MS,
    rejectReplayedAssertions: true,
    cacheProvider: pgCacheProvider(c.id),
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    disableRequestedAuthnContext: true,
    authnRequestBinding: c.idp_binding === 'post' ? 'HTTP-POST' : 'HTTP-Redirect',
    // HTTP-POST carries the request base64-encoded only (SAML Bindings §3.5.4); HTTP-Redirect deflates it.
    skipRequestCompression: c.idp_binding === 'post',
    signatureAlgorithm: 'sha256',
    generateUniqueId: () => requestId ?? `_${randomBytes(20).toString('hex')}`,
  });
}

/** SP-initiated sign-in: the AuthnRequest as a redirect URL, or an auto-posting HTML form (HTTP-POST binding). */
export async function samlAuthnRequest(
  c: SamlConnectionRow,
  relayState: string,
  forceAuthn = false,
): Promise<{ requestId: string; url?: string; form?: { action: string; fields: Record<string, string> } }> {
  const requestId = `_${randomBytes(20).toString('hex')}`;
  const saml = samlFor(c, requestId);
  if (forceAuthn) saml.options.forceAuthn = true;
  if (c.idp_binding === 'post') {
    const msg = await saml.getAuthorizeMessageAsync(relayState, undefined, {});
    const fields = Object.fromEntries(Object.entries(msg).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
    return { requestId, form: { action: c.idp_sso_url, fields } };
  }
  return { requestId, url: await saml.getAuthorizeUrlAsync(relayState, undefined, {}) };
}

export function samlSpMetadata(c: Pick<SamlConnectionRow, 'id'>): string {
  // Certificates only matter for decryption / signed requests, which we don't use.
  const saml = new SAML({ callbackUrl: spAcsUrl(c.id), issuer: spEntityId(c.id), idpCert: 'unused', wantAssertionsSigned: true });
  return saml.generateServiceProviderMetadata(null, null);
}

export interface SamlResult {
  profile: SsoProfile;
  attributes: Record<string, string | string[]>;
  inResponseTo: string | null;
}

const asText = (v: unknown): string | null => {
  if (typeof v === 'string') return v.trim() || null;
  if (Array.isArray(v)) return asText(v[0]);
  return null;
};

/** Map the asserted attributes onto email / first / last / display name. */
export function samlProfile(nameId: string, nameIdFormat: string | null, attributes: Record<string, string | string[]>, map: SsoAttributeMap): SsoProfile {
  const pick = (field: keyof SsoAttributeMap) => {
    const names = map[field] ? [map[field]!] : DEFAULT_SAML_ATTRIBUTES[field];
    for (const n of names) {
      const v = asText(attributes[n]);
      if (v) return v;
    }
    return null;
  };
  let email = pick('email');
  if (!email && !map.email && (nameIdFormat?.endsWith(':emailAddress') || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nameId))) email = nameId;
  return {
    subject: nameId,
    email: email && /^[^@\s]+@[^@\s]+$/.test(email) ? email.toLowerCase() : null,
    firstName: pick('firstName'),
    lastName: pick('lastName'),
    displayName: pick('displayName'),
  };
}

function plainAttributes(p: Profile): Record<string, string | string[]> {
  const raw = (p.attributes ?? {}) as Record<string, unknown>;
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  }
  return out;
}

/** The ACS URL must be the Recipient of a bearer SubjectConfirmation (SAML Profiles §4.1.4.2). */
function assertRecipient(p: Profile, acs: string) {
  const a = (p.getAssertion?.() as any)?.Assertion;
  const confirmations: any[] = a?.Subject?.[0]?.SubjectConfirmation ?? [];
  const ok = confirmations.some(
    (sc) => sc?.$?.Method === 'urn:oasis:names:tc:SAML:2.0:cm:bearer' && (sc?.SubjectConfirmationData ?? []).some((d: any) => d?.$?.Recipient === acs),
  );
  if (!ok) throw new SamlError(`The assertion’s Recipient isn’t this service’s ACS URL (${acs})`);
}

/** Plain-language reason for a rejected response (shown to owners in test results and logs). */
export function samlErrorMessage(e: unknown): string {
  if (e instanceof SamlStatusError) return `The identity provider refused the sign-in (${e.message})`;
  const m = String((e as any)?.message ?? e);
  if (/signature/i.test(m)) return 'The response isn’t signed by the configured certificate (a signed assertion is required)';
  if (/audience/i.test(m)) return `The assertion is for a different audience. Set the Audience / SP entity ID to this connection’s entity ID.`;
  if (/expired|NotOnOrAfter|NotBefore|not yet valid|subject confirmation/i.test(m)) return 'The assertion has expired or isn’t valid yet (check the clocks of the identity provider and this server)';
  if (/InResponseTo|request id/i.test(m)) return 'This response doesn’t answer a sign-in we started (or it was already used). Start the sign-in again from Huddle.';
  if (/replay|already/i.test(m)) return 'This assertion was already used';
  if (/issuer/i.test(m)) return 'The response comes from a different identity provider (issuer / entity ID mismatch)';
  return m.slice(0, 300);
}

/** Validate a SAMLResponse (base64, from the ACS form post). Throws SamlError / node-saml errors. */
export async function validateSamlResponse(c: SamlConnectionRow, samlResponse: string): Promise<SamlResult> {
  if (samlResponse.length > MAX_XML * 2) throw new SamlError('The SAML response is too large');
  const saml = samlFor(c);
  const { profile, loggedOut } = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
  if (loggedOut || !profile) throw new SamlError('That wasn’t a sign-in response');
  assertRecipient(profile, spAcsUrl(c.id));
  const inResponseTo = typeof (profile as any).inResponseTo === 'string' ? ((profile as any).inResponseTo as string) : null;
  if (!inResponseTo && !c.idp_initiated) throw new SamlError('Sign-ins started from the identity provider are turned off for this connection. Start from Huddle’s sign-in page.');
  if (!profile.nameID) throw new SamlError('The assertion has no NameID');
  const attributes = plainAttributes(profile);
  return { profile: samlProfile(profile.nameID, profile.nameIDFormat ?? null, attributes, c.attribute_map ?? {}), attributes, inResponseTo };
}
