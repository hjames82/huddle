import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { isPublicSitePath } from '@huddle/shared';
import { config } from '../config';
import { isPlatformAdmin } from './platform';
import { comingSoonRuntime, platformPolicies } from './runtimeConfig';

/**
 * comingsoon: while the website is offline (COMING_SOON in the server env, or the switch in Platform →
 * Overview → Website, which wins), the public marketing website is masked by a Coming Soon page. Only the
 * website: the web app (sign-in, /workspaces, /w/…, invites, account, admin, /platform), the API and the
 * mobile apps are never gated, so teams keep working while the website is offline. New accounts need an
 * invite meanwhile (lib/platform.ts, assertCanRegister).
 *
 * The gate runs on the server. Caddy asks GET /api/site-gate before it serves a website page (the @site
 * paths), the website's own files (/home/*) or its bundle (/assets/home-*), and passes the address asked
 * for in X-Forwarded-Uri (forward_auth in deploy/Caddyfile). The answer is one of:
 *  - 204: serve the real page (the website is online, or this browser holds a platform admin's pass);
 *  - 204 + `X-Site-Page: public`: a legal or Help Center page (PUBLIC_SITE_PATHS). Caddy serves
 *    /home/public.html instead: a separate small page with its own bundle that holds only those pages, so
 *    store reviewers can read the privacy policy and the account-deletion page while nothing else of the
 *    website is sent;
 *  - 503 + the Coming Soon page, for everything else Caddy asks about. Unknown addresses fail closed.
 *
 * Platform admins get a pass (an HttpOnly cookie signed with the server secret) when they sign in or open
 * the platform console. Each check also confirms the user is still an active platform admin, so removing
 * someone's admin role (or disabling them) closes the website to them at once. Signing out clears it.
 */

export const PASS_COOKIE = 'broken_site_pass';
const PASS_DAYS = 30;

export function comingSoonEnabled(): boolean {
  return comingSoonRuntime().value;
}

const sign = (data: string) => createHmac('sha256', `site-pass:${config.jwtSecret}`).update(data).digest('base64url');

export function makePass(userId: string, now = Date.now()): string {
  const data = `${userId}.${Math.floor(now / 1000) + PASS_DAYS * 86400}`;
  return `${data}.${sign(data)}`;
}

/** The user id in a valid, unexpired pass, else null. */
export function readPass(value: string | undefined, now = Date.now()): string | null {
  const parts = (value ?? '').split('.');
  if (parts.length !== 3) return null;
  const [uid, exp, sig] = parts;
  const expected = Buffer.from(sign(`${uid}.${exp}`));
  const got = Buffer.from(sig);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  if (!(Number(exp) * 1000 > now)) return null;
  return uid;
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const secure = () => (config.appUrl.startsWith('https:') ? '; Secure' : '');
export const passCookie = (userId: string) => `${PASS_COOKIE}=${makePass(userId)}; Path=/; Max-Age=${PASS_DAYS * 86400}; HttpOnly; SameSite=Lax${secure()}`;
export const clearPassCookie = () => `${PASS_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure()}`;

/** Whether the cookies carry a live platform admin's pass. */
export async function hasAdminPass(cookieHeader: string | undefined): Promise<boolean> {
  const uid = readPass(cookieValue(cookieHeader, PASS_COOKIE));
  return !!uid && (await isPlatformAdmin(uid));
}

/** The path of the address Caddy asked about (X-Forwarded-Uri), decoded and lower-cased the way Caddy matches paths. */
export function forwardedPath(uri: string | undefined): string | null {
  if (!uri) return null;
  let p = uri.split(/[?#]/)[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    return null;
  }
  p = p.replace(/\/{2,}/g, '/').toLowerCase();
  return p.startsWith('/') ? p : null;
}

export type GateDecision = 'open' | 'public' | 'closed';

/**
 * What to serve for a website address. Caddy only asks about the website's pages and files, so while the
 * website is offline anything that isn't a public page is closed, including an address that can't be read.
 */
export function gateDecision(o: { offline: boolean; pass: boolean; path: string | null }): GateDecision {
  if (!o.offline || o.pass) return 'open';
  if (o.path && isPublicSitePath(o.path)) return 'public';
  return 'closed';
}

export async function siteGateFor(req: FastifyRequest): Promise<GateDecision> {
  const offline = comingSoonEnabled();
  const pass = offline ? await hasAdminPass(req.headers.cookie) : false;
  const uri = req.headers['x-forwarded-uri'];
  return gateDecision({ offline, pass, path: forwardedPath(Array.isArray(uri) ? uri[0] : uri) });
}

/** GET /api/site-gate/status: the website's preview banner asks this. */
export async function siteStatusFor(cookieHeader: string | undefined) {
  const offline = comingSoonEnabled();
  return { offline, preview: offline && (await hasAdminPass(cookieHeader)) };
}

type PassRequest = FastifyRequest & { sitePassFor?: string };

/**
 * A platform admin who signs in (any method, in the app or at /platform) gets a pass to preview the website
 * while it's offline; app.ts's onSend hook sets the cookie. Not while the console is blocked for missing 2FA.
 */
export function grantSitePass(req: FastifyRequest, user: { id: string; is_platform_admin?: boolean; totp_enabled_at?: unknown; disabled_at?: unknown }) {
  if (!user.is_platform_admin || user.disabled_at) return;
  if (platformPolicies().require2faForAdmins && !user.totp_enabled_at) return;
  (req as PassRequest).sitePassFor = user.id;
}

export const sitePassFor = (req: FastifyRequest) => (req as PassRequest).sitePassFor;


/**
 * The page visitors get instead of the website. Self-contained: no scripts, fonts or other requests. Team
 * members find their way in from the footer (the web app itself is never gated).
 */
export function comingSoonPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Broken · Coming soon</title>
<meta name="description" content="Broken is a calmer place for your team to talk and get work done. Coming soon.">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(LOGO)}">
<style>
  :root { --bg:#f6f8f7; --ink:#10201c; --muted:#5b6b66; --accent:#0e7c6b; --soft:#e3f1ee; --line:#dfe7e4; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0d1513; --ink:#e8f0ed; --muted:#9aaba5; --accent:#3fbfa8; --soft:#13302a; --line:#22332e; } }
  * { box-sizing:border-box; }
  html, body { height:100%; margin:0; }
  body { background:var(--bg); color:var(--ink); font:16px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         display:flex; align-items:center; justify-content:center; padding:24px 24px 72px; overflow:hidden; }
  .glow { position:fixed; inset:auto; width:900px; height:900px; border-radius:50%; background:radial-gradient(circle, var(--soft) 0%, transparent 65%);
          top:50%; left:50%; transform:translate(-50%,-50%); z-index:0; pointer-events:none; }
  main { position:relative; z-index:1; max-width:560px; text-align:center; }
  .logo { width:64px; height:64px; margin:0 auto 28px; display:block; }
  .tag { display:inline-block; font-size:13px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; color:var(--accent);
         background:var(--soft); border:1px solid var(--line); border-radius:999px; padding:4px 14px; margin-bottom:20px; }
  h1 { font-size:clamp(34px, 7vw, 52px); line-height:1.08; letter-spacing:-.02em; margin:0 0 16px; }
  p { color:var(--muted); margin:0 auto; max-width:440px; font-size:18px; }
  footer { position:fixed; bottom:20px; left:16px; right:16px; text-align:center; font-size:13px; color:var(--muted); z-index:1; }
  footer a { color:inherit; text-underline-offset:3px; }
  footer a:hover, footer a:focus-visible { color:var(--accent); }
  .sep { margin:0 8px; opacity:.6; }
</style>
</head>
<body>
<div class="glow" aria-hidden="true"></div>
<main>
  <img class="logo" alt="Broken" src="data:image/svg+xml,${encodeURIComponent(LOGO)}">
  <span class="tag">Coming soon</span>
  <h1>A calmer place for your team to work.</h1>
  <p>Broken brings your team's conversations, huddles and work into one simple space. We're putting on the finishing touches.</p>
</main>
<footer>
  &copy; ${new Date().getFullYear()} Broken<span class="sep" aria-hidden="true">·</span><a href="/privacy">Privacy</a><span class="sep" aria-hidden="true">·</span><a href="/terms">Terms</a><span class="sep" aria-hidden="true">·</span>Team member? <a href="/signin">Sign in</a> or <a href="/workspaces">open your workspace</a>
</footer>
</body>
</html>`;
}

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="10" fill="#0E7C6B"/><path d="M8.5 11.5A3.5 3.5 0 0112 8h8a3.5 3.5 0 013.5 3.5v5A3.5 3.5 0 0120 20h-5l-4.6 3.6V20H12a3.5 3.5 0 01-3.5-3.5z" fill="#fff"/><path d="M17.2 8.4l-2.2 4 2.6 1.4-2.4 4.4" fill="none" stroke="#0E7C6B" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
