/**
 * The public website (apps/web/home, built to /home/index.html) answers these paths; everything else is
 * the web app. Keep in step with deploy/Caddyfile (@site), which serves /home/index.html for them.
 *
 *  - Caddy and the Vite dev/preview servers rewrite these paths to /home/index.html (clean, shareable URLs).
 *  - The app sends a visitor who lands on one of them client-side (a `next=/checkout?...` after sign-in, say)
 *    to the server with a full page load, so the website opens.
 */
export const SITE_PATHS = [
  '/',
  '/features',
  '/pricing',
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

/** Paths whose sub-paths are website pages too (/help/huddles, /checkout/success, /features/huddles). */
const WITH_CHILDREN = new Set(['/features', '/docs', '/help', '/checkout']);

/** True when a pathname (no query or hash) is a website page. */
export function isSitePath(pathname: string): boolean {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if ((SITE_PATHS as readonly string[]).includes(p)) return true;
  const top = '/' + (p.split('/')[1] ?? '');
  return WITH_CHILDREN.has(top) && p.length > top.length;
}
