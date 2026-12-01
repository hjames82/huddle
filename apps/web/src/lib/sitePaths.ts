/**
 * The public website (apps/web/home, built to /home/index.html) answers these paths; everything else is
 * the web app. The list lives in packages/shared/src/site.ts (the server's Coming Soon gate uses it too);
 * keep deploy/Caddyfile (@site) in step with it.
 *
 *  - Caddy and the Vite dev/preview servers rewrite these paths to /home/index.html (clean, shareable URLs).
 *  - The app sends a visitor who lands on one of them client-side (a `next=/checkout?...` after sign-in, say)
 *    to the server with a full page load, so the website opens.
 *
 * Imported straight from the file (not '@huddle/shared') so the website's bundle stays small.
 */
export { SITE_PATHS, PUBLIC_SITE_PATHS, isSitePath, isPublicSitePath } from '../../../../packages/shared/src/site';
