import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { guardedLookup, UnfurlError, vetUrl } from '../unfurl';

/**
 * POST JSON to an app's URL (Request URL, slash command URL, Interactivity URL) with the same
 * SSRF protection as link previews (lib/unfurl.ts): http(s) only, standard ports, no
 * credentials in the URL, DNS resolved by us and every address checked against private,
 * loopback, link-local and metadata ranges, then connected to exactly (no DNS rebinding).
 * Redirects are not followed. The response body is read up to 64 KB.
 *
 * APP_URL_ALLOW_HOSTS (comma-separated host names) lifts the address check for named hosts,
 * e.g. an integration running on the same private network as a self-hosted server, or a
 * local test app. Leave it unset in production unless you need it.
 */

export const APP_HTTP_LIMITS = { maxBytes: 64 * 1024 };

export class AppUrlError extends Error {}

function allowListed(host: string): boolean {
  const list = (process.env.APP_URL_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(host.toLowerCase());
}

/** Throws AppUrlError when the URL is not one we'd ever send to. */
export function checkAppUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new AppUrlError('That is not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new AppUrlError('Use an http:// or https:// URL');
  if (u.username || u.password) throw new AppUrlError('Remove the user name and password from the URL');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (allowListed(host)) return u;
  try {
    vetUrl(u);
  } catch (e) {
    throw new AppUrlError(e instanceof UnfurlError ? `This URL is not allowed (${e.message})` : 'This URL is not allowed');
  }
  return u;
}

export interface PostResult {
  status: number;
  body: string;
  contentType: string;
  ms: number;
}

export function postJson(url: string, body: string, headers: Record<string, string>, timeoutMs: number): Promise<PostResult> {
  const u = checkAppUrl(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const allowAny = allowListed(host);
  const mod = u.protocol === 'https:' ? https : http;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => req.destroy(new AppUrlError(`No response within ${timeoutMs / 1000}s`)), timeoutMs);
    const req = mod.request(
      u,
      {
        method: 'POST',
        agent: false,
        lookup: guardedLookup(allowAny) as unknown as net.LookupFunction,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'Huddle-Apps/1.0', ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          if (size < APP_HTTP_LIMITS.maxBytes) chunks.push(c.subarray(0, APP_HTTP_LIMITS.maxBytes - size));
          size += c.length;
          if (size >= APP_HTTP_LIMITS.maxBytes) res.destroy();
        });
        const done = () => {
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), contentType: String(res.headers['content-type'] ?? ''), ms: Date.now() - started });
        };
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end(body);
  });
}
