/**
 * The public website's paths and the Coming Soon rules, shared by the web build (apps/web/src/lib/sitePaths.ts,
 * the website's router) and the server's gate (apps/server/src/lib/siteGate.ts).
 *
 * The website (apps/web/home, built to /home/index.html) answers SITE_PATHS; everything else is the web app.
 * Keep in step with deploy/Caddyfile (@site), which serves /home/index.html for them (a test checks it).
 */
export const SITE_PATHS = [
  '/',
  '/features',
  '/pricing',
  '/compare',
  '/apps',
  '/for-developers',
  '/security',
  '/docs',
  '/help',
  '/download',
  '/start',
  '/checkout',
  '/contact',
  '/about',
  '/terms',
  '/privacy',
  '/acceptable-use',
  '/delete-account', // App Store / Google Play account-deletion page
] as const;

/** Paths whose sub-paths are website pages too (/help/huddles, /checkout/success, /features/huddles, /compare/slack). */
const WITH_CHILDREN = new Set(['/features', '/docs', '/help', '/checkout', '/compare']);

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/** True when a pathname (no query or hash) is a website page. */
export function isSitePath(pathname: string): boolean {
  const p = trimSlash(pathname);
  if ((SITE_PATHS as readonly string[]).includes(p)) return true;
  const top = '/' + (p.split('/')[1] ?? '');
  return WITH_CHILDREN.has(top) && p.length > top.length;
}

/**
 * comingsoon: website pages that stay visible to everyone while the website is offline: the legal pages
 * (store reviewers need the privacy policy and the account-deletion page) and the Help Center. They are
 * served from their own small page (apps/web/home/public.html) that holds nothing else of the website.
 */
export const PUBLIC_SITE_PATHS = ['/privacy', '/terms', '/acceptable-use', '/delete-account', '/help'] as const;

/** True when a website pathname stays visible while the website is offline (/help/<article> included). */
export function isPublicSitePath(pathname: string): boolean {
  const p = trimSlash(pathname);
  return (PUBLIC_SITE_PATHS as readonly string[]).includes(p) || /^\/help\/[^/]+$/.test(p);
}

/** GET /api/site-gate/status: whether the website is offline, and whether this browser sees it anyway. */
export interface SiteGateStatus {
  offline: boolean;
  /** A platform admin's pass: this browser sees the real website while it is offline. */
  preview: boolean;
}

/** Platform console → Website. */
export interface PlatformSiteStatus {
  /** The website shows Coming Soon to visitors. */
  offline: boolean;
  /** 'db': switched in the console; 'env': the server's COMING_SOON setting (the default). */
  source: 'db' | 'env';
  /** What COMING_SOON in the server's environment says (used when the console hasn't set it). */
  envDefault: boolean;
}

export const SIGNUPS_CLOSED_CODE = 'signups_closed';
export const SIGNUPS_CLOSED_MESSAGE = 'Broken isn’t open for sign-ups yet. Ask your team for an invite.';

/** A sign-up refused because the server only takes invited people (Coming Soon, or the invite-only policy). */
export function isSignupClosedError(e: unknown): boolean {
  const code = e && typeof e === 'object' && 'code' in e ? (e as { code?: unknown }).code : null;
  return code === SIGNUPS_CLOSED_CODE || code === 'signup_closed';
}
