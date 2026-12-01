import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SITE_PATHS, isSitePath } from './sitePaths';

describe('website paths', () => {
  it('knows the website pages and leaves the app alone', () => {
    for (const p of ['/', '/pricing', '/pricing/', '/help', '/help/huddles', '/checkout/success', '/features/huddles', '/terms', '/privacy', '/delete-account']) expect(isSitePath(p)).toBe(true);
    for (const p of ['/signin', '/signup', '/developers', '/workspaces', '/account', '/w/abc', '/w/abc/admin/billing', '/pricing/extra', '/terms/x', '/invite/t', '/home/index.html']) expect(isSitePath(p)).toBe(false);
  });

  it('matches the paths deploy/Caddyfile serves the website at', () => {
    const caddy = readFileSync(new URL('../../../../deploy/Caddyfile', import.meta.url), 'utf8');
    const line = caddy.split('\n').find((l) => l.trim().startsWith('@site path'))!;
    const served = line.trim().split(/\s+/).slice(2);
    for (const p of SITE_PATHS) expect(served).toContain(p);
    for (const p of ['/features/*', '/docs/*', '/help/*', '/checkout/*']) expect(served).toContain(p);
  });
});
