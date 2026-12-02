import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PUBLIC_SITE_PATHS, SITE_PATHS, isPublicSitePath, isSitePath } from './sitePaths';

const caddy = readFileSync(new URL('../../../../deploy/Caddyfile', import.meta.url), 'utf8');
const caddyLine = (start: string) => caddy.split('\n').find((l) => l.trim().startsWith(start))!.trim();

describe('website paths', () => {
  it('knows the website pages and leaves the app alone', () => {
    for (const p of ['/', '/pricing', '/pricing/', '/help', '/help/huddles', '/checkout/success', '/features/huddles', '/terms', '/privacy', '/delete-account', '/compare', '/compare/slack', '/compare/microsoft-teams']) expect(isSitePath(p)).toBe(true);
    for (const p of ['/signin', '/signup', '/developers', '/workspaces', '/account', '/w/abc', '/w/abc/admin/billing', '/pricing/extra', '/terms/x', '/invite/t', '/home/index.html']) expect(isSitePath(p)).toBe(false);
  });

  it('keeps only the legal and help pages public while the website is offline', () => {
    for (const p of ['/privacy', '/terms', '/terms/', '/acceptable-use', '/delete-account', '/help', '/help/huddles']) expect(isPublicSitePath(p)).toBe(true);
    for (const p of ['/', '/pricing', '/features', '/start', '/checkout', '/contact', '/about', '/docs', '/compare', '/compare/slack', '/help/a/b', '/home/index.html', '/assets/home-x.js', '/signin'])
      expect(isPublicSitePath(p)).toBe(false);
    for (const p of PUBLIC_SITE_PATHS) expect(isSitePath(p)).toBe(true);
  });

  it('matches the paths deploy/Caddyfile serves the website at', () => {
    const served = caddyLine('@site path').split(/\s+/).slice(2);
    for (const p of SITE_PATHS) expect(served).toContain(p);
    for (const p of ['/features/*', '/docs/*', '/help/*', '/checkout/*', '/compare/*']) expect(served).toContain(p);
  });

  it('gates only the website in deploy/Caddyfile (Coming Soon)', () => {
    // Every website page and the website's own files are checked by the server; the app never is.
    expect(caddy).toMatch(/forward_auth @site server:4000 \{\s*uri \/api\/site-gate\s*copy_headers X-Site-Page\s*\}/);
    expect(caddy).toMatch(/forward_auth @siteFiles server:4000 \{\s*uri \/api\/site-gate\s*\}/);
    expect(caddy.match(/^\s*forward_auth /gm)).toHaveLength(2);
    expect(caddyLine('path /home')).toBe('path /home /home/* /assets/home-*');
    expect(caddyLine('not path /home/public.html')).toBe('not path /home/public.html');
    // Only the gate's answer picks the public page, before the website rewrite.
    expect(caddy.indexOf('request_header -X-Site-Page')).toBeLessThan(caddy.indexOf('forward_auth @site'));
    expect(caddy.indexOf('rewrite @publicPage /home/public.html')).toBeLessThan(caddy.indexOf('rewrite @site /home/index.html'));
  });

  it('keeps everything but the help and legal pages out of public.html', () => {
    const page = readFileSync(new URL('../../home/public.html', import.meta.url), 'utf8');
    const shared = readFileSync(new URL('../../home/partials/public-pages.html', import.meta.url), 'utf8');
    const views = [...shared.matchAll(/data-view="([\w-]+)"/g)].map((m) => m[1]);
    expect(views.sort()).toEqual(['article', 'aup', 'delete-account', 'help', 'notfound', 'privacy', 'terms']);
    expect(page).toContain('<!-- include:public-pages -->');
    expect(page).not.toMatch(/<div class="view"/); // its pages come only from the partial
    expect(page).toContain('src="/home/public.ts"');
    const entry = readFileSync(new URL('../../home/public.ts', import.meta.url), 'utf8');
    for (const m of ['pricing', 'checkout', 'start', 'demos', 'plans', './main']) expect(entry).not.toContain(`from './${m.replace('./', '')}`);
  });
});
