import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { WORKFLOW_LIMITS } from '@huddle/shared';
import { checkAppUrl, AppUrlError } from '../apps/http';
import { guardedLookup } from '../unfurl';

/**
 * Outgoing requests from "Send an HTTP request" steps. Same SSRF protection as apps' requests
 * (lib/apps/http.ts → lib/unfurl.ts): http(s) only, standard ports, no credentials in the URL, our
 * own DNS resolution with every address checked against private / loopback / link-local / CGNAT /
 * metadata ranges and a connection to exactly the vetted address (no DNS rebinding), no redirects,
 * a 10 s timeout and a 256 KB response cap. APP_URL_ALLOW_HOSTS lifts the address check for named
 * hosts (self-hosted integrations on a private network, tests).
 */

export const WORKFLOW_HTTP = { maxBytes: 256 * 1024 };

export interface HttpResult {
  status: number;
  text: string;
  json: unknown;
  contentType: string;
  ms: number;
}

export class HttpStepError extends Error {
  /** Worth trying again (network error, timeout). */
  constructor(message: string, public retryable: boolean) {
    super(message);
  }
}

function allowListed(host: string): boolean {
  return (process.env.APP_URL_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());
}

export function workflowRequest(method: string, url: string, headers: Record<string, string>, body: string | null, timeoutMs: number = WORKFLOW_LIMITS.httpTimeoutMs): Promise<HttpResult> {
  let u: URL;
  try {
    u = checkAppUrl(url);
  } catch (e) {
    return Promise.reject(new HttpStepError(e instanceof AppUrlError ? e.message : 'This URL is not allowed', false));
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const mod = u.protocol === 'https:' ? https : http;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = mod.request(
      u,
      {
        method,
        agent: false,
        lookup: guardedLookup(allowListed(host)) as unknown as net.LookupFunction,
        headers: {
          'User-Agent': 'Huddle-Workflows/1.0',
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
          ...(body !== null ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          if (size < WORKFLOW_HTTP.maxBytes) chunks.push(c.subarray(0, WORKFLOW_HTTP.maxBytes - size));
          size += c.length;
          if (size >= WORKFLOW_HTTP.maxBytes) res.destroy();
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          const contentType = String(res.headers['content-type'] ?? '');
          let json: unknown = null;
          if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode ?? 0, text, json, contentType, ms: Date.now() - started });
        };
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', finish);
      },
    );
    const timer = setTimeout(() => req.destroy(new HttpStepError(`No response within ${timeoutMs / 1000}s`, true)), timeoutMs);
    req.on('error', (e: any) => {
      clearTimeout(timer);
      if (e instanceof HttpStepError) return reject(e);
      if (e?.code === 'EBLOCKED') return reject(new HttpStepError('This URL is not allowed (it points to a private or internal address)', false));
      reject(new HttpStepError(`Request failed: ${e?.code ?? e?.message ?? 'network error'}`, true));
    });
    req.end(body ?? undefined);
  });
}
