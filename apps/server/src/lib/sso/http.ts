import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { guardedLookup, isBlockedIp } from '../unfurl';

/**
 * sso: HTTP to identity providers (OIDC discovery, JWKS, token endpoint) with the same SSRF
 * protections as link previews: https only, standard port, no credentials in the URL, every
 * resolved address must be public (checked at connect time, so no DNS rebinding), no redirects,
 * a deadline and a size cap.
 *
 * SSO_URL_ALLOW_HOSTS (comma-separated host names) lifts the https / address checks for named
 * hosts — an identity provider on the same private network as a self-hosted server, or a local
 * test identity provider. Leave it unset in production unless you need it.
 */

export class SsoHttpError extends Error {}

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 10_000;

function allowListed(host: string): boolean {
  const list = (process.env.SSO_URL_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(host.toLowerCase());
}

/** Throws SsoHttpError when we would never send a request to this URL. */
export function checkIdpUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsoHttpError('That is not a valid URL');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (allowListed(host)) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SsoHttpError('Use an https:// URL');
    return u;
  }
  if (u.protocol !== 'https:') throw new SsoHttpError('Use an https:// URL');
  if (u.username || u.password) throw new SsoHttpError('Remove the user name and password from the URL');
  if (u.port && u.port !== '443') throw new SsoHttpError('Use the standard https port (443)');
  if (net.isIP(host) && isBlockedIp(host)) throw new SsoHttpError('This address is not allowed');
  if (!host.includes('.') && !net.isIP(host)) throw new SsoHttpError('This host is not allowed');
  return u;
}

export interface IdpResponse {
  status: number;
  body: string;
  json: any;
}

function send(method: 'GET' | 'POST', url: string, headers: Record<string, string>, body?: string): Promise<IdpResponse> {
  const u = checkIdpUrl(url);
  const allowAny = allowListed(u.hostname.replace(/^\[|\]$/g, ''));
  const mod = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      u,
      {
        method,
        agent: false,
        lookup: guardedLookup(allowAny) as unknown as net.LookupFunction,
        timeout: TIMEOUT_MS,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Huddle-SSO/1.0',
          ...(body !== undefined ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) return res.destroy(new SsoHttpError('response too large'));
          chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, body: text, json });
        });
      },
    );
    req.on('timeout', () => req.destroy(new SsoHttpError('the identity provider did not answer in time')));
    req.on('error', (e) => reject(e instanceof SsoHttpError ? e : new SsoHttpError(`could not reach ${u.host} (${(e as any)?.code ?? e.message})`)));
    req.end(body);
  });
}

export const idpGet = (url: string) => send('GET', url, {});
export const idpPostForm = (url: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  send('POST', url, { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, new URLSearchParams(form).toString());
