/**
 * sso: a tiny OpenID Connect identity provider (and a TXT-only DNS server) for tests and local
 * end-to-end runs. Not for production — it signs in whoever you type.
 *
 *   tsx test/fixtures/mockIdp.ts --port 5690 --dns-port 5353 --client-id huddle --client-secret s3cret
 *
 * OIDC: /.well-known/openid-configuration, /authorize (a form: "Sign in as …"), /token
 * (authorization code + PKCE S256, client_secret_basic or _post), /jwks.
 * DNS: answers TXT queries from a table; POST /dns {"name":"acme.test","value":"huddle-verification=…"} adds one.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createSocket, type Socket } from 'node:dgram';
import { createHash, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import jwt from 'jsonwebtoken';

export interface MockIdpOptions {
  port?: number;
  host?: string;
  clientId: string;
  clientSecret: string;
}

export interface MockIdp {
  issuer: string;
  server: Server;
  close: () => Promise<void>;
  /** Extra / overriding claims for the next ID tokens (cleared with {}). */
  claims: Record<string, unknown>;
  /** Break the next ID tokens on purpose. */
  tamper: { nonce?: string; aud?: string; evilKey?: boolean; expIn?: number; iss?: string };
  tokenRequests: number;
}

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function startMockIdp(o: MockIdpOptions): Promise<MockIdp> {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const evil = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'mock-key-1';
  const codes = new Map<string, { email: string; nonce: string; redirectUri: string; challenge: string; clientId: string; exp: number }>();
  const idp: MockIdp = { issuer: '', server: null as any, close: async () => {}, claims: {}, tamper: {}, tokenRequests: 0 };

  const sign = (claims: Record<string, unknown>, k: KeyObject) => jwt.sign(claims, k, { algorithm: 'RS256', keyid: kid });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', idp.issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: idp.issuer,
        authorization_endpoint: `${idp.issuer}/authorize`,
        token_endpoint: `${idp.issuer}/token`,
        jwks_uri: `${idp.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] });
    if (url.pathname === '/authorize' && req.method === 'GET') {
      const p = url.searchParams;
      if (p.get('client_id') !== o.clientId) return json(400, { error: 'unauthorized_client' });
      const hidden = ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'scope']
        .map((k) => `<input type="hidden" name="${k}" value="${esc(p.get(k) ?? '')}">`)
        .join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Mock IdP</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f4f8;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:32px;border-radius:12px;box-shadow:0 2px 12px #0002;width:320px}h1{font-size:20px;margin:0 0 4px}
p{color:#667;margin:0 0 20px;font-size:14px}input[type=email]{width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccd;border-radius:8px;font-size:15px}
button{margin-top:16px;width:100%;padding:11px;border:0;border-radius:8px;background:#2b5cd9;color:#fff;font-weight:600;font-size:15px}</style></head>
<body><form method="post" action="/authorize"><h1>Example Corp sign-in</h1><p>Mock identity provider (tests only)</p>${hidden}
<label>Work email<br><input type="email" name="email" value="${esc(p.get('login_hint') ?? '')}" required></label>
<button type="submit">Sign in</button></form></body></html>`);
    }
    if (url.pathname === '/authorize' && req.method === 'POST') {
      const f = new URLSearchParams(await read(req));
      const code = randomBytes(16).toString('hex');
      codes.set(code, {
        email: f.get('email') ?? '',
        nonce: f.get('nonce') ?? '',
        redirectUri: f.get('redirect_uri') ?? '',
        challenge: f.get('code_challenge') ?? '',
        clientId: f.get('client_id') ?? '',
        exp: Date.now() + 60_000,
      });
      const back = new URL(f.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', f.get('state') ?? '');
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      idp.tokenRequests++;
      const f = new URLSearchParams(await read(req));
      let id = f.get('client_id');
      let secret = f.get('client_secret');
      const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (basic) [id, secret] = Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent);
      if (id !== o.clientId || secret !== o.clientSecret) return json(401, { error: 'invalid_client' });
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      if (!c || c.exp < Date.now() || c.redirectUri !== f.get('redirect_uri') || c.clientId !== id) return json(400, { error: 'invalid_grant' });
      const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== c.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      const now = Math.floor(Date.now() / 1000);
      const local = c.email.split('@')[0] ?? 'user';
      const given = local.charAt(0).toUpperCase() + local.slice(1);
      const t = idp.tamper;
      const claims = {
        iss: t.iss ?? idp.issuer,
        aud: t.aud ?? o.clientId,
        sub: `mock|${c.email}`,
        iat: now,
        exp: now + (t.expIn ?? 300),
        nonce: t.nonce ?? c.nonce,
        email: c.email,
        email_verified: true,
        given_name: given,
        family_name: 'Example',
        name: `${given} Example`,
        ...idp.claims,
      };
      return json(200, { access_token: randomBytes(16).toString('hex'), token_type: 'Bearer', expires_in: 300, id_token: sign(claims, t.evilKey ? evil.privateKey : key.privateKey) });
    }
    if (url.pathname === '/dns' && req.method === 'POST') {
      const b = JSON.parse((await read(req)) || '{}');
      if (typeof b.name === 'string' && typeof b.value === 'string') dnsRecords.set(b.name.toLowerCase(), [...(dnsRecords.get(b.name.toLowerCase()) ?? []), b.value]);
      return json(200, { ok: true });
    }
    json(404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, o.host ?? '127.0.0.1', r));
  const port = (server.address() as any).port;
  idp.issuer = `http://${o.host ?? '127.0.0.1'}:${port}`;
  idp.server = server;
  idp.close = () => new Promise((r) => server.close(() => r()));
  return idp;
}

// ---------------------------------------------------------------- a TXT-only DNS server

export const dnsRecords = new Map<string, string[]>();

/** Answers TXT queries from `dnsRecords` (NXDOMAIN otherwise). UDP only, enough for node's resolver. */
export function startTxtDns(port: number, host = '127.0.0.1'): Promise<Socket> {
  const sock = createSocket('udp4');
  sock.on('message', (msg, rinfo) => {
    if (msg.length < 12) return;
    let i = 12;
    const labels: string[] = [];
    while (i < msg.length && msg[i] !== 0) {
      const len = msg[i];
      labels.push(msg.subarray(i + 1, i + 1 + len).toString('ascii'));
      i += len + 1;
    }
    const qEnd = i + 5; // zero byte + QTYPE + QCLASS
    const qtype = msg.readUInt16BE(i + 1);
    const name = labels.join('.').toLowerCase();
    const values = qtype === 16 ? (dnsRecords.get(name) ?? []) : [];
    const known = dnsRecords.has(name);
    const header = Buffer.alloc(12);
    msg.copy(header, 0, 0, 2); // id
    header.writeUInt16BE(0x8180 | (known ? 0 : 3), 2); // response, RD+RA, NOERROR / NXDOMAIN
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(values.length, 6);
    const answers = values.map((v) => {
      const txt = Buffer.from(v, 'utf8');
      const a = Buffer.alloc(12 + 1 + txt.length);
      a.writeUInt16BE(0xc00c, 0); // pointer to the question name
      a.writeUInt16BE(16, 2);
      a.writeUInt16BE(1, 4);
      a.writeUInt32BE(60, 6);
      a.writeUInt16BE(txt.length + 1, 10);
      a[12] = txt.length;
      txt.copy(a, 13);
      return a;
    });
    sock.send(Buffer.concat([header, msg.subarray(12, qEnd), ...answers]), rinfo.port, rinfo.address);
  });
  return new Promise((r) => sock.bind(port, host, () => r(sock)));
}

// ---------------------------------------------------------------- CLI

if (process.argv[1] && /mockIdp\.ts$/.test(process.argv[1])) {
  const arg = (n: string, d: string) => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const dnsPort = Number(arg('dns-port', '0'));
  startMockIdp({ port: Number(arg('port', '5690')), host: arg('host', 'localhost'), clientId: arg('client-id', 'huddle'), clientSecret: arg('client-secret', 's3cret') }).then(async (idp) => {
    if (dnsPort) await startTxtDns(dnsPort);
    console.log(`mock IdP at ${idp.issuer}${dnsPort ? `, DNS on 127.0.0.1:${dnsPort}` : ''}`);
  });
}
