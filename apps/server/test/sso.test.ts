import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { one, pool, q } from '../src/db';
import { config } from '../src/config';
import { resetRateLimits } from '../src/lib/ratelimit';
import { reloadRuntimeConfig, saveSettings } from '../src/lib/runtimeConfig';
import { setTxtResolver } from '../src/lib/sso/domains';
import { resetOidcCaches } from '../src/lib/sso/oidc';
import { totp } from '../src/lib/totp';
import { io as connect, type Socket } from 'socket.io-client';
import { attachRealtime, closeRealtime } from '../src/realtime';
import { Client, setup, signup, workspaceWith } from './helpers';
import { idpMetadata, IDP_ENTITY_ID, IDP_SSO_URL, makeKeyPair, requestIdFrom, samlResponse, type TestKeyPair } from './fixtures/samlIdp';
import { startMockIdp, type MockIdp } from './fixtures/mockIdp';

/**
 * sso: SAML (locally generated keys/certs), OIDC (a local mock IdP with JWKS), domain
 * verification (injected DNS), enforcement modes, JIT provisioning, 2FA trust, and SCIM 2.0
 * (Okta and Microsoft Entra request shapes, deactivation, groups, auth, cross-tenant isolation).
 */

let app: FastifyInstance;
let keys: TestKeyPair;
let otherKeys: TestKeyPair;
let idp: MockIdp;
const dns = new Map<string, string[]>();
let url = '';
const sockets: Socket[] = [];

beforeAll(async () => {
  app = await setup();
  await attachRealtime(app.server);
  await app.listen({ port: 0, host: '127.0.0.1' });
  url = `http://127.0.0.1:${(app.server.address() as any).port}`;
  keys = makeKeyPair('acme-idp');
  otherKeys = makeKeyPair('evil-idp');
  idp = await startMockIdp({ clientId: 'huddle-client', clientSecret: 'client-s3cret' });
  process.env.SSO_URL_ALLOW_HOSTS = '127.0.0.1';
  setTxtResolver(async (d) => {
    const v = dns.get(d);
    if (!v) throw Object.assign(new Error('no data'), { code: 'ENODATA' });
    return v.map((x) => [x]);
  });
});

afterAll(async () => {
  setTxtResolver(null);
  delete process.env.SSO_URL_ALLOW_HOSTS;
  for (const s of sockets) s.close();
  closeRealtime();
  await idp.close();
  await app.close();
});

beforeEach(() => resetRateLimits());

const raw = (method: string, url: string, o: { body?: unknown; token?: string; headers?: Record<string, string>; form?: Record<string, string> } = {}) =>
  app.inject({
    method: method as any,
    url,
    payload: o.form ? new URLSearchParams(o.form).toString() : (o.body as any),
    headers: {
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      ...(o.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...o.headers,
    },
  });

const param = (loc: string | undefined, k: string) => (loc ? new URL(loc).searchParams.get(k) : null);

async function newWorkspace(ownerEmail: string) {
  const owner = await signup(app, ownerEmail);
  const wid = await workspaceWith(app, owner);
  return { owner, wid };
}

async function verifyDomain(owner: Client, wid: string, domain: string) {
  const { domain: d } = await owner.ok('POST', `/w/${wid}/sso/domains`, { domain });
  dns.set(domain, ['v=spf1 -all', d.record]);
  const r = await owner.ok('POST', `/w/${wid}/sso/domains/${d.id}/verify`);
  expect(r.domain.verifiedAt).toBeTruthy();
  return r.domain;
}

async function samlConnection(owner: Client, wid: string, extra: Record<string, unknown> = {}) {
  const r = await owner.ok('POST', `/w/${wid}/sso/connections`, { protocol: 'saml', name: 'Acme Okta', metadataXml: idpMetadata(keys.certB64), ...extra });
  expect(r.problems).toEqual([]);
  await owner.ok('PATCH', `/w/${wid}/sso/connections/${r.connection.id}`, { enabled: true });
  return r.connection;
}

/** SP-initiated: start → the AuthnRequest ID and RelayState. */
async function startSaml(email: string, extra = '') {
  const res = await raw('GET', `/api/auth/sso/start?email=${encodeURIComponent(email)}${extra}`);
  expect(res.statusCode).toBe(302);
  expect(res.headers.location!.startsWith(IDP_SSO_URL)).toBe(true);
  return requestIdFrom(res.headers.location!);
}

async function postAcs(conn: any, SAMLResponse: string, RelayState?: string) {
  const res = await raw('POST', `/api/auth/sso/saml/${conn.id}/acs`, { form: { SAMLResponse, ...(RelayState ? { RelayState } : {}) } });
  expect(res.statusCode).toBe(302);
  return res.headers.location as string;
}

/** Full SP-initiated SAML sign-in; returns the redirect (code or error). */
async function samlSignIn(conn: any, email: string, o: Partial<Parameters<typeof samlResponse>[0]> = {}) {
  const { id, relayState } = await startSaml(email);
  const resp = samlResponse({ keys, acs: conn.saml.sp.acsUrl, audience: conn.saml.sp.entityId, inResponseTo: id, nameId: email, attributes: { email, firstName: 'Bob', lastName: 'Builder' }, ...o });
  return { location: await postAcs(conn, resp, relayState), resp, relayState, id };
}

async function exchange(code: string) {
  const r = await raw('POST', '/api/auth/exchange', { body: { code } });
  return { status: r.statusCode, body: r.json() };
}

/** Sign in through SSO and return a Client holding the session. */
async function ssoClient(location: string) {
  const code = param(location, 'code');
  expect(code, `expected a code in ${location}`).toBeTruthy();
  const r = await exchange(code!);
  expect(r.status).toBe(200);
  const c = new Client(app);
  c.token = r.body.token;
  c.userId = r.body.user.id;
  return c;
}

// ======================================================================== domains

describe('domain verification', () => {
  it('verifies a TXT record server-side; one workspace per verified domain; owners only', async () => {
    const { owner, wid } = await newWorkspace('owner@dom.test');
    expect((await owner.req('POST', `/w/${wid}/sso/domains`, { domain: 'not a domain' })).status).toBe(400);
    const { domain } = await owner.ok('POST', `/w/${wid}/sso/domains`, { domain: 'Dom.TEST.' });
    expect(domain.domain).toBe('dom.test');
    expect(domain.record).toMatch(/^huddle-verification=[0-9a-f]{32}$/);
    // No TXT yet.
    let r = await owner.ok('POST', `/w/${wid}/sso/domains/${domain.id}/verify`);
    expect(r.domain.verifiedAt).toBeNull();
    expect(r.domain.lastCheckError).toMatch(/No TXT records/);
    // Wrong value.
    dns.set('dom.test', ['huddle-verification=wrong']);
    r = await owner.ok('POST', `/w/${wid}/sso/domains/${domain.id}/verify`);
    expect(r.domain.verifiedAt).toBeNull();
    // Right value (split into two strings, as long TXT records are).
    dns.set('dom.test', []);
    setTxtResolver(async (d) => (d === 'dom.test' ? [[domain.record.slice(0, 10), domain.record.slice(10)]] : Promise.reject(Object.assign(new Error(), { code: 'ENOTFOUND' }))));
    r = await owner.ok('POST', `/w/${wid}/sso/domains/${domain.id}/verify`);
    expect(r.domain.verifiedAt).toBeTruthy();
    setTxtResolver(async (d) => {
      const v = dns.get(d);
      if (!v) throw Object.assign(new Error('no data'), { code: 'ENODATA' });
      return v.map((x) => [x]);
    });
    // Another workspace can't claim it now.
    const other = await newWorkspace('owner@else.test');
    const dup = await other.owner.req('POST', `/w/${other.wid}/sso/domains`, { domain: 'dom.test' });
    expect(dup.status).toBe(409);
    // Admins can look but not change.
    const admin = await signup(app, 'admin@dom.test');
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, { role: 'admin' });
    await admin.ok('POST', `/invites/${invite.token}/accept`);
    expect((await admin.req('GET', `/w/${wid}/sso`)).status).toBe(200);
    expect((await admin.req('POST', `/w/${wid}/sso/domains`, { domain: 'x.test' })).status).toBe(403);
    // Members can't even look.
    const member = await signup(app, 'member@dom.test');
    const inv2 = await owner.ok('POST', `/w/${wid}/invites`, { role: 'member' });
    await member.ok('POST', `/invites/${inv2.invite.token}/accept`);
    expect((await member.req('GET', `/w/${wid}/sso`)).status).toBe(403);
    const audit = await q(`SELECT action FROM audit_log WHERE workspace_id=$1 AND action LIKE 'sso.domain%'`, [wid]);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['sso.domain_added', 'sso.domain_verified']));
  });
});

// ======================================================================== SAML

describe('SAML', () => {
  let owner: Client;
  let wid: string;
  let conn: any;

  beforeAll(async () => {
    ({ owner, wid } = await newWorkspace('owner@acme.test'));
    await verifyDomain(owner, wid, 'acme.test');
    conn = await samlConnection(owner, wid);
  });

  it('parses IdP metadata, shows SP details, serves SP metadata', async () => {
    const s = await owner.ok('GET', `/w/${wid}/sso`);
    const c = s.connections[0];
    expect(c.saml.idpEntityId).toBe(IDP_ENTITY_ID);
    expect(c.saml.idpSsoUrl).toBe(IDP_SSO_URL);
    expect(c.saml.idpBinding).toBe('redirect');
    expect(c.saml.certificates[0].subject).toContain('acme-idp');
    expect(c.saml.sp.acsUrl).toBe(`${config.apiPublicUrl}/api/auth/sso/saml/${c.id}/acs`);
    expect(c.domains).toEqual(['acme.test']); // first connection gets the verified domains
    const md = await raw('GET', `/api/auth/sso/saml/${c.id}/metadata`);
    expect(md.statusCode).toBe(200);
    expect(md.body).toContain('AssertionConsumerService');
    expect(md.body).toContain(c.saml.sp.acsUrl);
    expect(md.body).toContain('WantAssertionsSigned="true"');
  });

  it('discovers SSO for the email domain (email-first sign-in)', async () => {
    const r = await raw('POST', '/api/auth/sso/discover', { body: { email: 'someone@ACME.test' } });
    expect(r.json().sso).toMatchObject({ workspaceId: wid, enforcement: 'optional', protocol: 'saml' });
    expect((await raw('POST', '/api/auth/sso/discover', { body: { email: 'x@nowhere.test' } })).json().sso).toBeNull();
  });

  it('JIT off: new people are refused; JIT on: account + membership are created', async () => {
    let r = await samlSignIn(conn, 'bob@acme.test');
    expect(param(r.location, 'error')).toMatch(/don’t have a Huddle account/);
    expect(await one(`SELECT 1 FROM users WHERE email='bob@acme.test'`)).toBeNull();

    await owner.ok('PATCH', `/w/${wid}/sso/settings`, { jitProvisioning: true });
    r = await samlSignIn(conn, 'bob@acme.test');
    expect(r.location.startsWith(`${config.appUrl}/auth/sso?`)).toBe(true);
    expect(param(r.location, 'next')).toBe(`/w/${wid}`);
    const bob = await ssoClient(r.location);
    const me = await bob.ok('GET', '/me');
    expect(me.user.displayName).toBe('Bob Builder');
    const u = await one(`SELECT password_hash, email_verified_at FROM users WHERE email='bob@acme.test'`);
    expect(u.password_hash).toBeNull();
    expect(u.email_verified_at).toBeTruthy();
    const s = await one(`SELECT method, sso_workspace_id FROM sessions WHERE user_id=$1`, [bob.userId]);
    expect(s).toMatchObject({ method: 'sso', sso_workspace_id: wid });
    const { member } = await bob.ok('GET', `/w/${wid}`);
    expect(member.role).toBe('member');
    expect(await one(`SELECT 1 FROM audit_log WHERE workspace_id=$1 AND action='sso.user_provisioned'`, [wid])).toBeTruthy();
  });

  it('signs an existing password account in and joins it', async () => {
    const carol = await signup(app, 'carol@acme.test');
    const r = await samlSignIn(conn, 'carol@acme.test', { attributes: { email: 'carol@acme.test' } });
    const c = await ssoClient(r.location);
    expect(c.userId).toBe(carol.userId);
  });

  it('rejects unsigned, wrongly signed, tampered, wrong audience / recipient / issuer, expired and early responses', async () => {
    const cases: [string, Partial<Parameters<typeof samlResponse>[0]>, RegExp][] = [
      ['unsigned', { sign: 'none' }, /signed/i],
      ['response-only signature', { sign: 'response' }, /signed/i],
      ['other key', { keys: otherKeys }, /signed/i],
      ['tampered', { tamperNameId: 'mallory@acme.test' }, /signed/i],
      ['wrong audience', { audience: 'https://other-sp.example/metadata' }, /audience/i],
      ['wrong recipient', { recipient: 'https://evil.example/acs' }, /Recipient/i],
      ['wrong issuer', { issuer: 'https://evil-idp.example' }, /issuer|different identity provider/i],
      ['expired', { notBefore: -900, notOnOrAfter: -600 }, /expired|isn’t valid/i],
      ['not yet valid', { notBefore: 600, notOnOrAfter: 900 }, /expired|isn’t valid/i],
    ];
    for (const [name, o, re] of cases) {
      const r = await samlSignIn(conn, 'bob@acme.test', o);
      expect(param(r.location, 'code'), name).toBeNull();
      expect(param(r.location, 'error'), name).toMatch(re);
    }
    const c = await one(`SELECT last_error FROM sso_connections WHERE id=$1`, [conn.id]);
    expect(c.last_error).toBeTruthy();
  });

  it('accepts a little clock skew', async () => {
    const r = await samlSignIn(conn, 'bob@acme.test', { notBefore: 60 }); // IdP clock 1 minute ahead
    expect(param(r.location, 'code')).toBeTruthy();
  });

  it('refuses replays and responses to requests it never sent', async () => {
    const first = await samlSignIn(conn, 'bob@acme.test');
    expect(param(first.location, 'code')).toBeTruthy();
    // Same response again (same RelayState): the flow and request ID are spent.
    const again = await postAcs(conn, first.resp, first.relayState);
    expect(param(again, 'code')).toBeNull();
    // Same response without RelayState (as if unsolicited).
    const again2 = await postAcs(conn, first.resp);
    expect(param(again2, 'code')).toBeNull();
    // InResponseTo we never issued.
    const { relayState } = await startSaml('bob@acme.test');
    const forged = samlResponse({ keys, acs: conn.saml.sp.acsUrl, audience: conn.saml.sp.entityId, inResponseTo: '_not-ours', nameId: 'bob@acme.test', attributes: { email: 'bob@acme.test' } });
    expect(param(await postAcs(conn, forged, relayState), 'error')).toBeTruthy();
  });

  it('IdP-initiated sign-in is off by default; when on, each assertion works once', async () => {
    const unsolicited = () => samlResponse({ keys, acs: conn.saml.sp.acsUrl, audience: conn.saml.sp.entityId, inResponseTo: null, nameId: 'bob@acme.test', attributes: { email: 'bob@acme.test' } });
    expect(param(await postAcs(conn, unsolicited()), 'error')).toMatch(/identity provider are turned off|doesn’t answer a sign-in we started/);
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { idpInitiated: true });
    const resp = unsolicited();
    const ok = await postAcs(conn, resp);
    expect(param(ok, 'code')).toBeTruthy();
    expect(param(await postAcs(conn, resp), 'code')).toBeNull(); // replay cache
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { idpInitiated: false });
  });

  it('only accepts verified domains, and maps custom attributes', async () => {
    const r = await samlSignIn(conn, 'bob@acme.test', { nameId: 'bob@other.test', attributes: { email: 'bob@other.test' } });
    expect(param(r.location, 'error')).toMatch(/isn’t a verified domain/);
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { attributeMap: { email: 'workEmail', displayName: 'fullName' } });
    const r2 = await samlSignIn(conn, 'dave@acme.test', { nameId: 'E12345', attributes: { workEmail: 'dave@acme.test', fullName: 'Dave Q. Example' } });
    const dave = await ssoClient(r2.location);
    expect((await dave.ok('GET', '/me')).user).toMatchObject({ email: 'dave@acme.test', displayName: 'Dave Q. Example' });
    // The subject now identifies Dave even if the IdP renames the address.
    expect(await one(`SELECT user_id FROM sso_identities WHERE connection_id=$1 AND subject='E12345'`, [conn.id])).toMatchObject({ user_id: dave.userId });
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { attributeMap: {} });
  });

  it('refuses disabled accounts and deactivated members', async () => {
    const erin = await signup(app, 'erin@acme.test');
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, {});
    await erin.ok('POST', `/invites/${invite.token}/accept`);
    await owner.ok('PATCH', `/w/${wid}/members/${erin.userId}`, { deactivated: true });
    expect(param((await samlSignIn(conn, 'erin@acme.test')).location, 'error')).toMatch(/deactivated/);
    await q(`UPDATE users SET disabled_at=now() WHERE id=$1`, [erin.userId]);
    expect(param((await samlSignIn(conn, 'erin@acme.test')).location, 'error')).toMatch(/disabled/);
  });

  it('test sign-in shows the received attributes and signs nobody in', async () => {
    const { url } = await owner.ok('POST', `/w/${wid}/sso/connections/${conn.id}/test`);
    const { id, relayState } = requestIdFrom(url);
    const before = await one(`SELECT count(*)::int AS n FROM login_codes`);
    const resp = samlResponse({ keys, acs: conn.saml.sp.acsUrl, audience: conn.saml.sp.entityId, inResponseTo: id, nameId: 'newbie@acme.test', attributes: { email: 'newbie@acme.test', firstName: 'New', department: ['Eng', 'Ops'] } });
    const loc = await postAcs(conn, resp, relayState);
    expect(loc).toContain(`/w/${wid}/admin/security?ssoTest=`);
    const testId = param(loc, 'ssoTest')!;
    const { result } = await owner.ok('GET', `/w/${wid}/sso/tests/${testId}`);
    expect(result.ok).toBe(true);
    expect(result.profile).toMatchObject({ email: 'newbie@acme.test', firstName: 'New' });
    expect(result.attributes.department).toEqual(['Eng', 'Ops']);
    expect(result.outcome).toMatch(/new account would be created/);
    expect((await one(`SELECT count(*)::int AS n FROM login_codes`)).n).toBe(before.n);
    expect(await one(`SELECT 1 FROM users WHERE email='newbie@acme.test'`)).toBeNull();
    // Only the owner who ran it sees it.
    const other = await signup(app, 'other-owner@x.test');
    expect((await other.req('GET', `/w/${wid}/sso/tests/${testId}`)).status).toBe(404);
  });

  it('supports the HTTP-POST binding for the AuthnRequest', async () => {
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { idpBinding: 'post' });
    const res = await raw('GET', `/api/auth/sso/start?email=bob@acme.test`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain(`action="${IDP_SSO_URL}"`);
    const field = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(res.body)?.[1] ?? '';
    const xml = Buffer.from(field('SAMLRequest'), 'base64').toString('utf8');
    const id = /ID="([^"]+)"/.exec(xml)![1];
    const resp = samlResponse({ keys, acs: conn.saml.sp.acsUrl, audience: conn.saml.sp.entityId, inResponseTo: id, nameId: 'bob@acme.test', attributes: { email: 'bob@acme.test' } });
    expect(param(await postAcs(conn, resp, field('RelayState')), 'code')).toBeTruthy();
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { idpBinding: 'redirect' });
  });

  it('platform policy can turn SSO off', async () => {
    await saveSettings({ policies: { signInMethods: ['password', 'email_link'] } as any }, null);
    await reloadRuntimeConfig();
    expect((await raw('POST', '/api/auth/sso/discover', { body: { email: 'bob@acme.test' } })).json().sso).toBeNull();
    const start = await raw('GET', `/api/auth/sso/start?email=bob@acme.test`);
    expect(param(start.headers.location, 'error')).toMatch(/turned off on this server/);
    await saveSettings({ policies: null }, null);
    await reloadRuntimeConfig();
  });

  it('PLATFORM_ADMIN_EMAILS bootstrap applies to SSO sign-ins', async () => {
    process.env.PLATFORM_ADMIN_EMAILS = 'boss@acme.test';
    try {
      const r = await samlSignIn(conn, 'boss@acme.test', { attributes: { email: 'boss@acme.test' } });
      const boss = await ssoClient(r.location);
      expect((await one(`SELECT is_platform_admin FROM users WHERE id=$1`, [boss.userId])).is_platform_admin).toBe(true);
    } finally {
      delete process.env.PLATFORM_ADMIN_EMAILS;
    }
  });
});

// ======================================================================== OIDC

describe('OpenID Connect', () => {
  let owner: Client;
  let wid: string;
  let conn: any;

  beforeAll(async () => {
    ({ owner, wid } = await newWorkspace('owner@oidc.test'));
    await verifyDomain(owner, wid, 'oidc.test');
    await owner.ok('PATCH', `/w/${wid}/sso/settings`, { jitProvisioning: true });
  });
  beforeEach(() => {
    idp.tamper = {};
    idp.claims = {};
    resetOidcCaches();
  });

  it('discovers the issuer and keeps the client secret write-only', async () => {
    const bad = await owner.req('POST', `/w/${wid}/sso/connections`, { protocol: 'oidc', issuer: 'http://intranet:8080' });
    expect(bad.status).toBe(400); // not https, not allow-listed
    const r = await owner.ok('POST', `/w/${wid}/sso/connections`, { protocol: 'oidc', name: 'Mock', issuer: idp.issuer, clientId: 'huddle-client', clientSecret: 'client-s3cret' });
    expect(r.discoveryError).toBeNull();
    expect(r.problems).toEqual([]);
    conn = r.connection;
    expect(conn.oidc.discovered.tokenEndpoint).toBe(`${idp.issuer}/token`);
    expect(conn.oidc.clientSecret).toMatchObject({ set: true });
    expect(JSON.stringify(await owner.ok('GET', `/w/${wid}/sso`))).not.toContain('client-s3cret');
    const stored = await one(`SELECT ciphertext FROM workspace_secrets WHERE workspace_id=$1`, [wid]);
    expect(stored.ciphertext).not.toContain('client-s3cret');
    await owner.ok('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { enabled: true });
  });

  /** start → mock IdP login form → our callback. Returns where the callback sent the browser. */
  async function oidcSignIn(email: string) {
    const start = await raw('GET', `/api/auth/sso/start?email=${encodeURIComponent(email)}`);
    expect(start.statusCode).toBe(302);
    const authz = new URL(start.headers.location!);
    expect(authz.origin + authz.pathname).toBe(`${idp.issuer}/authorize`);
    expect(authz.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authz.searchParams.get('login_hint')).toBe(email);
    const form = new URLSearchParams(Object.fromEntries(authz.searchParams));
    form.set('email', email);
    const res = await fetch(`${idp.issuer}/authorize`, { method: 'POST', body: form, redirect: 'manual' });
    const cb = new URL(res.headers.get('location')!);
    expect(cb.toString().startsWith(`${config.apiPublicUrl}/api/auth/sso/oidc/callback`)).toBe(true);
    const done = await raw('GET', cb.pathname + cb.search);
    expect(done.statusCode).toBe(302);
    return done.headers.location as string;
  }

  it('signs in with PKCE, state and nonce; JIT creates the member', async () => {
    const loc = await oidcSignIn('frank@oidc.test');
    const frank = await ssoClient(loc);
    expect((await frank.ok('GET', '/me')).user).toMatchObject({ email: 'frank@oidc.test', displayName: 'Frank Example' });
    expect((await frank.ok('GET', `/w/${wid}`)).member.role).toBe('member');
    // The state is single use.
    expect((await raw('GET', `/api/auth/sso/oidc/callback?state=whatever&code=x`)).headers.location).toContain('error=');
  });

  it('rejects bad ID tokens (signature, audience, nonce, issuer, expiry) and unverified email', async () => {
    const cases: [MockIdp['tamper'] | null, Record<string, unknown>, RegExp][] = [
      [{ evilKey: true }, {}, /not valid|signature/i],
      [{ aud: 'someone-else' }, {}, /not valid|audience/i],
      [{ nonce: 'replayed-nonce' }, {}, /nonce/i],
      [{ iss: 'http://127.0.0.1:1' }, {}, /not valid|issuer/i],
      [{ expIn: -600 }, {}, /not valid|expired/i],
      [null, { email_verified: false }, /email address/i],
    ];
    for (const [tamper, claims, re] of cases) {
      idp.tamper = tamper ?? {};
      idp.claims = claims;
      const loc = await oidcSignIn('gina@oidc.test');
      expect(param(loc, 'code'), JSON.stringify(tamper ?? claims)).toBeNull();
      expect(param(loc, 'error'), JSON.stringify(tamper ?? claims)).toMatch(re);
    }
  });

  it('trusting the IdP’s MFA skips Huddle 2FA (and satisfies require2fa); otherwise 2FA still applies', async () => {
    // Frank turns on Huddle 2FA.
    const loc = await oidcSignIn('frank@oidc.test');
    const frank = await ssoClient(loc);
    const { secret } = await frank.ok('POST', '/auth/2fa/setup');
    await frank.ok('POST', '/auth/2fa/enable', { code: totp(secret) });
    // Not trusted: second step.
    let r = await exchange(param(await oidcSignIn('frank@oidc.test'), 'code')!);
    expect(r.body.twoFactorRequired).toBe(true);
    // Trusted: straight in, and the workspace's require2fa counts as met for these sessions.
    await owner.ok('PATCH', `/w/${wid}/sso/settings`, { trustIdpMfa: true });
    r = await exchange(param(await oidcSignIn('frank@oidc.test'), 'code')!);
    expect(r.body.token).toBeTruthy();
    const harry = new Client(app);
    const h = await exchange(param(await oidcSignIn('harry@oidc.test'), 'code')!);
    harry.token = h.body.token;
    // Owner needs 2FA to require it.
    const { secret: os } = await owner.ok('POST', '/auth/2fa/setup');
    await owner.ok('POST', '/auth/2fa/enable', { code: totp(os) });
    await owner.ok('PATCH', `/w/${wid}`, { settings: { require2fa: true } });
    expect((await harry.req('GET', `/w/${wid}`)).status).toBe(200);
    await owner.ok('PATCH', `/w/${wid}/sso/settings`, { trustIdpMfa: false });
    expect((await harry.req('GET', `/w/${wid}`)).body.code).toBe('two_factor_setup_required');
    await owner.ok('PATCH', `/w/${wid}`, { settings: { require2fa: false } });
  });

  it('owner test login with OIDC shows the claims', async () => {
    const { url } = await owner.ok('POST', `/w/${wid}/sso/connections/${conn.id}/test`);
    const authz = new URL(url);
    expect(authz.searchParams.get('prompt')).toBe('login');
    const form = new URLSearchParams(Object.fromEntries(authz.searchParams));
    form.set('email', 'ivy@oidc.test');
    const res = await fetch(`${idp.issuer}/authorize`, { method: 'POST', body: form, redirect: 'manual' });
    const cb = new URL(res.headers.get('location')!);
    const done = await raw('GET', cb.pathname + cb.search);
    const { result } = await owner.ok('GET', `/w/${wid}/sso/tests/${param(done.headers.location, 'ssoTest')}`);
    expect(result.ok).toBe(true);
    expect(result.attributes).toMatchObject({ email: 'ivy@oidc.test', given_name: 'Ivy' });
    expect(await one(`SELECT 1 FROM users WHERE email='ivy@oidc.test'`)).toBeNull();
  });
});

// ======================================================================== enforcement

describe('SSO enforcement', () => {
  it('optional / required for members (owner break-glass) / required for everyone', async () => {
    const { owner, wid } = await newWorkspace('owner@enf.test');
    // Can't require SSO before a working connection + verified domain exist.
    expect((await owner.req('PATCH', `/w/${wid}/sso/settings`, { enforcement: 'members' })).status).toBe(400);
    await verifyDomain(owner, wid, 'enf.test');
    const conn = await samlConnection(owner, wid);
    const pat = await signup(app, 'pat@enf.test');
    const { invite } = await owner.ok('POST', `/w/${wid}/invites`, {});
    await pat.ok('POST', `/invites/${invite.token}/accept`);
    await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [pat.userId]);

    // Pat is connected (realtime) with a password session when SSO becomes required.
    const sock = await new Promise<Socket>((resolve, reject) => {
      const x = connect(url, { auth: { token: pat.token }, transports: ['websocket'], reconnection: false });
      sockets.push(x);
      x.on('connect', () => resolve(x));
      x.on('connect_error', reject);
    });
    const subscribe = () => new Promise((res) => sock.emit('workspace.subscribe', { workspaceId: wid }, (x: any) => res(x.ok)));
    expect(await subscribe()).toBe(true);
    const told = new Promise((res) => sock.on('workspace.access_changed', (p: any) => res(p.workspaceId)));
    await owner.ok('PATCH', `/w/${wid}/sso/settings`, { enforcement: 'members' });
    expect(await told).toBe(wid);
    expect(await subscribe()).toBe(false);
    expect((await raw('POST', '/api/auth/sso/discover', { body: { email: 'pat@enf.test' } })).json().sso.enforcement).toBe('members');
    // Pat (password session) is asked to use SSO; the owner keeps the password break-glass.
    const denied = await pat.req('GET', `/w/${wid}/channels`);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('sign_in_method_required');
    expect((await pat.ok('GET', `/workspaces/${wid}/access`)).problem).toMatchObject({ code: 'sign_in_method_required', methods: ['sso'] });
    expect((await owner.req('GET', `/w/${wid}`)).status).toBe(200);
    // Pat signs in with SSO and is let in.
    const r = await samlSignIn(conn, 'pat@enf.test');
    const patSso = await ssoClient(r.location);
    expect(patSso.userId).toBe(pat.userId);
    expect((await patSso.req('GET', `/w/${wid}`)).status).toBe(200);
    expect((await patSso.ok('GET', `/workspaces/${wid}/access`)).problem).toBeNull();

    // An SSO session from another workspace's IdP doesn't count here.
    const other = await newWorkspace('owner@enf2.test');
    await verifyDomain(other.owner, other.wid, 'enf2.test');
    const otherConn = await samlConnection(other.owner, other.wid);
    await other.owner.ok('PATCH', `/w/${other.wid}/sso/settings`, { jitProvisioning: true });
    const x = await samlSignIn(otherConn, 'x@enf2.test');
    const xs = await ssoClient(x.location);
    const inv = await owner.ok('POST', `/w/${wid}/invites`, {});
    await xs.ok('POST', `/invites/${inv.invite.token}/accept`);
    expect((await xs.req('GET', `/w/${wid}`)).body.code).toBe('sign_in_method_required');

    // Required for everyone: only once the owner has signed in with SSO themselves.
    const e = await owner.req('PATCH', `/w/${wid}/sso/settings`, { enforcement: 'everyone' });
    expect(e.status).toBe(400);
    expect(e.body.code).toBe('sso_sign_in_first');
    await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [owner.userId]); // else SSO would reset the unconfirmed account
    const ownerSso = await ssoClient((await samlSignIn(conn, 'owner@enf.test')).location);
    await ownerSso.ok('PATCH', `/w/${wid}/sso/settings`, { enforcement: 'everyone' });
    expect((await owner.req('GET', `/w/${wid}`)).body.code).toBe('sign_in_method_required'); // password session now refused
    expect((await ownerSso.req('GET', `/w/${wid}`)).status).toBe(200);
    // The last connection can't be switched off while SSO is required.
    expect((await ownerSso.req('PATCH', `/w/${wid}/sso/connections/${conn.id}`, { enabled: false })).status).toBe(400);
    expect((await ownerSso.req('DELETE', `/w/${wid}/sso/connections/${conn.id}`)).status).toBe(400);
    await ownerSso.ok('PATCH', `/w/${wid}/sso/settings`, { enforcement: 'optional' });
    expect((await pat.req('GET', `/w/${wid}`)).status).toBe(200);
    const audit = await one(`SELECT metadata FROM audit_log WHERE workspace_id=$1 AND action='security.policy_changed' ORDER BY created_at DESC LIMIT 1`, [wid]);
    expect(audit.metadata.sso.enforcement).toBe('optional');
  });
});

// ======================================================================== SCIM

describe('SCIM 2.0', () => {
  let owner: Client;
  let wid: string;
  let token: string;
  let otherWid: string;
  let otherToken: string;

  const scim = (method: string, path: string, body?: unknown, t = token, w = wid) =>
    raw(method, `/scim/v2/${w}${path}`, { body: body === undefined ? undefined : JSON.stringify(body), token: t, headers: body === undefined ? {} : { 'content-type': 'application/scim+json' } }).then((r) => ({
      status: r.statusCode,
      body: r.body ? JSON.parse(r.body) : undefined,
      type: r.headers['content-type'],
    }));

  beforeAll(async () => {
    ({ owner, wid } = await newWorkspace('owner@scim.test'));
    await verifyDomain(owner, wid, 'scim.test');
    const t = await owner.ok('POST', `/w/${wid}/sso/scim-tokens`, { label: 'Okta' });
    token = t.token;
    expect(t.baseUrl).toBe(`${config.apiPublicUrl}/scim/v2/${wid}`);
    const o = await newWorkspace('owner@scim2.test');
    otherWid = o.wid;
    await verifyDomain(o.owner, o.wid, 'scim2.test');
    otherToken = (await o.owner.ok('POST', `/w/${o.wid}/sso/scim-tokens`, {})).token;
  });

  it('authenticates with the workspace’s token only, stored hashed', async () => {
    expect((await scim('GET', '/Users', undefined, '')).status).toBe(401);
    const bad = await scim('GET', '/Users', undefined, 'hds_nope');
    expect(bad.status).toBe(401);
    expect(bad.body.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:Error']);
    expect(bad.type).toContain('application/scim+json');
    expect((await scim('GET', '/Users', undefined, otherToken)).status).toBe(401); // another workspace's token
    expect(await one(`SELECT 1 FROM scim_tokens WHERE token_hash=$1`, [token])).toBeNull();
    const state = await owner.ok('GET', `/w/${wid}/sso`);
    expect(state.scim.tokens[0]).toMatchObject({ label: 'Okta', prefix: token.slice(0, 10) });
    expect(JSON.stringify(state)).not.toContain(token);
  });

  it('serves ServiceProviderConfig, ResourceTypes and Schemas', async () => {
    const spc = await scim('GET', '/ServiceProviderConfig');
    expect(spc.body).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, filter: { supported: true } });
    const rt = await scim('GET', '/ResourceTypes');
    expect(rt.body.Resources.map((r: any) => r.id)).toEqual(['User', 'Group']);
    const sc = await scim('GET', '/Schemas');
    expect(sc.body.totalResults).toBe(2);
    expect((await scim('GET', '/Schemas/urn:ietf:params:scim:schemas:core:2.0:User')).body.name).toBe('User');
    expect((await scim('GET', '/Nope')).status).toBe(404);
  });

  let jane: any;

  it('Okta: GET filter, POST, GET, PATCH active=false (deactivates + signs out), PATCH active=true', async () => {
    // Okta looks the user up first.
    const look = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "jane.doe@scim.test"')}&startIndex=1&count=100`);
    expect(look.body).toMatchObject({ totalResults: 0, Resources: [] });
    const created = await scim('POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'jane.doe@scim.test',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ primary: true, value: 'jane.doe@scim.test', type: 'work' }],
      displayName: 'Jane Doe',
      locale: 'en-US',
      externalId: '00u1abcd',
      groups: [],
      password: 'ignored',
      active: true,
    });
    expect(created.status).toBe(201);
    jane = created.body;
    expect(jane).toMatchObject({ userName: 'jane.doe@scim.test', active: true, externalId: '00u1abcd', name: { givenName: 'Jane', familyName: 'Doe' } });
    expect(jane.meta.location).toBe(`${config.apiPublicUrl}/scim/v2/${wid}/Users/${jane.id}`);
    expect((await scim('POST', '/Users', { userName: 'jane.doe@scim.test' })).status).toBe(409);
    const found = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "Jane.Doe@scim.test"')}`);
    expect(found.body.totalResults).toBe(1);
    expect((await scim('GET', `/Users/${jane.id}`)).body.displayName).toBe('Jane Doe');
    // Jane signs in (SSO / email link would do; here a session row stands in for her device).
    const ses = await one(`INSERT INTO sessions (user_id, method, label) VALUES ($1,'email_link','test') RETURNING id`, [jane.id]);
    const { signSessionToken } = await import('../src/lib/auth');
    const janeClient = new Client(app);
    janeClient.token = signSessionToken(jane.id, ses.id);
    expect((await janeClient.req('GET', `/w/${wid}`)).status).toBe(200);
    // Okta deprovisions.
    const off = await scim('PATCH', `/Users/${jane.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] });
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    expect((await one(`SELECT deactivated_at FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [wid, jane.id])).deactivated_at).toBeTruthy();
    expect((await janeClient.req('GET', `/w/${wid}`)).status).toBe(404);
    const on = await scim('PATCH', `/Users/${jane.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: true } }] });
    expect(on.body.active).toBe(true);
    // Her old session was signed out of this workspace and stays out.
    expect((await janeClient.req('GET', `/w/${wid}`)).body?.code).toBe('session_ended');
    const actions = (await q(`SELECT action, metadata FROM audit_log WHERE workspace_id=$1 AND target_id=$2`, [wid, jane.id])).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['scim.user_provisioned', 'member.deactivated', 'member.reactivated', 'scim.user_updated']));
  });

  it('Microsoft Entra: PATCH with paths, capitalised ops and string booleans; PUT replaces', async () => {
    const r = await scim('PATCH', `/Users/${jane.id}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [
        { op: 'Replace', path: 'displayName', value: 'Jane Q. Doe' },
        { op: 'Replace', path: 'name.givenName', value: 'Janet' },
        { op: 'Add', path: 'title', value: 'Engineer' },
        { op: 'Replace', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'R&D' },
        { op: 'Replace', path: 'active', value: 'False' },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ displayName: 'Jane Q. Doe', active: false, name: { givenName: 'Janet' } });
    const p = await scim('PUT', `/Users/${jane.id}`, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'jane.doe@scim.test',
      externalId: 'entra-oid-1',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ value: 'jane.doe@scim.test', type: 'work', primary: 'True' }],
      displayName: 'Jane Doe',
      active: true,
    });
    expect(p.body).toMatchObject({ active: true, externalId: 'entra-oid-1', displayName: 'Jane Doe' });
    expect((await scim('GET', `/Users?filter=${encodeURIComponent('externalId eq "entra-oid-1"')}`)).body.totalResults).toBe(1);
    // Entra changes the address (on a verified domain).
    const moved = await scim('PATCH', `/Users/${jane.id}`, { Operations: [{ op: 'Replace', path: 'emails[type eq "work"].value', value: 'jane@scim.test' }] });
    expect(moved.body.emails[0].value).toBe('jane@scim.test');
    expect((await scim('PATCH', `/Users/${jane.id}`, { Operations: [{ op: 'Replace', path: 'userName', value: 'jane@elsewhere.test' }] })).status).toBe(400);
    expect((await scim('PATCH', `/Users/${jane.id}`, { Operations: [{ op: 'Explode', path: 'x' }] })).body.scimType).toBe('invalidSyntax');
  });

  it('refuses unverified domains, owners, bad filters; paginates', async () => {
    const u = await scim('POST', '/Users', { userName: 'kim@gmail.test', emails: [{ value: 'kim@gmail.test', primary: true }] });
    expect(u.status).toBe(400);
    expect(u.body.scimType).toBe('invalidValue');
    const ownerRow = (await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "owner@scim.test"')}`)).body.Resources[0];
    expect((await scim('PATCH', `/Users/${ownerRow.id}`, { Operations: [{ op: 'replace', path: 'active', value: false }] })).body.scimType).toBe('mutability');
    expect((await scim('GET', `/Users?filter=${encodeURIComponent('title co "x"')}`)).body.scimType).toBe('invalidFilter');
    for (const n of ['l1', 'l2', 'l3']) expect((await scim('POST', '/Users', { userName: `${n}@scim.test` })).status).toBe(201);
    const all = await scim('GET', '/Users');
    expect(all.body.totalResults).toBe(5); // owner, jane, l1-3
    const page = await scim('GET', '/Users?startIndex=2&count=2');
    expect(page.body).toMatchObject({ totalResults: 5, startIndex: 2, itemsPerPage: 2 });
    expect(page.body.Resources[0].id).toBe(all.body.Resources[1].id);
    expect((await scim('GET', '/Users?count=0')).body).toMatchObject({ totalResults: 5, Resources: [] });
  });

  it('links an existing account on a verified domain instead of duplicating it', async () => {
    const leo = await signup(app, 'leo@scim.test');
    await q(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [leo.userId]);
    const r = await scim('POST', '/Users', { userName: 'leo@scim.test', name: { givenName: 'Leo', familyName: 'L' } });
    expect(r.status).toBe(201);
    expect(r.body.id).toBe(leo.userId);
    expect((await leo.req('GET', `/w/${wid}`)).status).toBe(200);
    // An account whose email was never confirmed loses its password and sessions (whoever registered it can't be proven to own the address).
    const squat = await signup(app, 'nora@scim.test');
    expect((await scim('POST', '/Users', { userName: 'nora@scim.test' })).body.id).toBe(squat.userId);
    expect((await squat.req('GET', '/me')).status).toBe(401);
    expect((await one(`SELECT password_hash FROM users WHERE id=$1`, [squat.userId])).password_hash).toBeNull();
  });

  it('isolates workspaces', async () => {
    expect((await scim('GET', `/Users/${jane.id}`, undefined, otherToken, otherWid)).status).toBe(404);
    expect((await scim('PATCH', `/Users/${jane.id}`, { Operations: [{ op: 'replace', path: 'active', value: false }] }, otherToken, otherWid)).status).toBe(404);
    expect((await scim('GET', `/Users`, undefined, otherToken, otherWid)).body.Resources.map((u: any) => u.userName)).toEqual(['owner@scim2.test']);
    // The other workspace can't provision this workspace's domain.
    expect((await scim('POST', '/Users', { userName: 'mia@scim.test' }, otherToken, otherWid)).status).toBe(400);
  });

  it('Groups: create with members, Okta + Entra member patches, rename, filter, delete', async () => {
    const users = (await scim('GET', '/Users')).body.Resources;
    const [a, b, c] = users.filter((u: any) => /^l\d@/.test(u.userName));
    const g = await scim('POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'Design Team', externalId: 'grp-1', members: [{ value: a.id }, { value: '00000000-0000-0000-0000-000000000000' }] });
    expect(g.status).toBe(201);
    expect(g.body.members.map((m: any) => m.value)).toEqual([a.id]);
    const ug = await one(`SELECT handle, name FROM user_groups WHERE id=$1`, [g.body.id]);
    expect(ug).toEqual({ handle: 'design-team', name: 'Design Team' });
    // Okta: add, then remove with a value filter.
    await scim('PATCH', `/Groups/${g.body.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'add', path: 'members', value: [{ value: b.id, display: 'l2' }] }] });
    await scim('PATCH', `/Groups/${g.body.id}`, { Operations: [{ op: 'remove', path: `members[value eq "${a.id}"]` }] });
    // Entra: Add / Remove with value arrays, Replace displayName.
    await scim('PATCH', `/Groups/${g.body.id}`, { Operations: [{ op: 'Add', path: 'members', value: [{ value: c.id }] }] });
    await scim('PATCH', `/Groups/${g.body.id}`, { Operations: [{ op: 'Remove', path: 'members', value: [{ value: b.id }] }] });
    const renamed = await scim('PATCH', `/Groups/${g.body.id}`, { Operations: [{ op: 'Replace', path: 'displayName', value: 'Design' }] });
    expect(renamed.body.displayName).toBe('Design');
    expect(renamed.body.members.map((m: any) => m.value)).toEqual([c.id]);
    const byName = await scim('GET', `/Groups?filter=${encodeURIComponent('displayName eq "design"')}&excludedAttributes=members`);
    expect(byName.body.totalResults).toBe(1);
    expect(byName.body.Resources[0].members).toBeUndefined();
    // Okta "push groups" replace.
    const put = await scim('PUT', `/Groups/${g.body.id}`, { displayName: 'Design', members: [{ value: a.id }, { value: b.id }] });
    expect(put.body.members).toHaveLength(2);
    // Visible to members through the normal API.
    const groups = await owner.ok('GET', `/w/${wid}/groups`);
    expect(groups.groups.find((x: any) => x.id === g.body.id).memberIds.sort()).toEqual([a.id, b.id].sort());
    // Deleting a user removes them from groups; deleting the group removes it.
    expect((await scim('DELETE', `/Users/${b.id}`)).status).toBe(204);
    expect((await scim('GET', `/Users/${b.id}`)).body.active).toBe(false);
    expect((await scim('GET', `/Groups/${g.body.id}`)).body.members.map((m: any) => m.value)).toEqual([a.id]);
    expect((await scim('DELETE', `/Groups/${g.body.id}`)).status).toBe(204);
    expect((await scim('GET', `/Groups/${g.body.id}`)).status).toBe(404);
    // Another workspace's token can't see the group list.
    expect((await scim('GET', `/Groups`, undefined, otherToken, otherWid)).body.totalResults).toBe(0);
  });

  it('records last-sync status, revokes tokens, and rate-limits', async () => {
    const s = await owner.ok('GET', `/w/${wid}/sso`);
    expect(s.scim.lastRequestAt).toBeTruthy();
    expect(s.scim.provisionedUsers).toBeGreaterThan(0);
    let limited = 0;
    for (let i = 0; i < 605 && !limited; i++) if ((await scim('GET', '/ServiceProviderConfig')).status === 429) limited = i;
    expect(limited).toBeGreaterThan(500);
    resetRateLimits();
    await owner.ok('DELETE', `/w/${wid}/sso/scim-tokens/${s.scim.tokens[0].id}`);
    expect((await scim('GET', '/Users')).status).toBe(401);
  });
});

afterAll(async () => {
  await pool.query(`DELETE FROM sso_flows`).catch(() => {});
});
