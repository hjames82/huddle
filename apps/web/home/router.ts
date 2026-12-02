/**
 * Clean-URL routing for the website. The server (deploy/Caddyfile, vite.config.ts) serves this page for
 * every path in src/lib/sitePaths.ts; this picks the view, keeps the address bar, title and canonical
 * link in step, and handles the back button. Links to the web app (/signin, /w/…) load normally.
 */
import { isSitePath } from '../src/lib/sitePaths';
import { COMPARE_CHECKED, compareApp } from './compare-core';

export interface Route {
  view: string;
  /** Element id to scroll to inside the view. */
  anchor?: string;
  /** /help/<slug> */
  slug?: string;
  title: string;
  description?: string;
}

const T = (s: string) => `${s} · Broken`;

const STATIC: Record<string, Omit<Route, 'anchor' | 'slug'>> = {
  '/': { view: 'home', title: 'Broken: every team is a little broken. Here’s the fix.', description: 'Every team is a little broken: pings at 11pm, 47 unreads, asks nobody owns. Broken is team chat that fixes the habits, with a Today inbox, messages that wait for working hours and a name on every ask. Free for small teams.' },
  '/features': { view: 'features', title: T('Features'), description: 'Every fix in Broken, in plain words: channels and client channels, the Today inbox, respectful delivery, action messages, huddles, canvases, lists, workflows, apps and admin controls.' },
  '/pricing': { view: 'pricing', title: T('Pricing'), description: 'Team chat that doesn’t break the budget: simple per-member pricing, free for small teams, guests and clients always free, cancel any time.' },
  '/compare': { view: 'compare', title: T('Broken vs the rest: how we’re different'), description: `How Broken compares with Slack, Microsoft Teams, Google Chat, Discord, Mattermost, Rocket.Chat, Zulip and Element: pricing, guests and clients, quiet hours, self-hosting, SSO and AI, with sources. Last checked ${COMPARE_CHECKED}.` },
  '/apps': { view: 'apps', title: T('App Directory') },
  '/for-developers': { view: 'developers', title: T('Developers'), description: 'Build apps for Broken with the REST API, events, slash commands and MCP.' },
  '/security': { view: 'security', title: T('Security'), description: 'SSO, SCIM, two-factor authentication, isolated workspaces and data controls.' },
  '/docs': { view: 'docs', title: T('Guides'), description: 'Guides for workspace admins, self-hosters and developers.' },
  '/help': { view: 'help', title: T('Help Center'), description: 'Answers about workspaces, channels, huddles, notifications, the mobile apps, admin and billing.' },
  '/download': { view: 'download', title: T('Download'), description: 'Broken for iPhone (including iPhone Duo), Android and the web.' },
  '/start': { view: 'signup', title: T('Create a workspace') },
  '/checkout': { view: 'checkout', title: T('Checkout') },
  '/checkout/success': { view: 'checkout-success', title: T('Thanks for upgrading') },
  '/checkout/cancel': { view: 'checkout-cancel', title: T('Checkout canceled') },
  '/contact': { view: 'contact', title: T('Contact'), description: 'Contact Broken support, sales or privacy.' },
  '/about': { view: 'about', title: T('About'), description: 'Why a team chat company is called Broken, and what we do about it.' },
  '/terms': { view: 'terms', title: T('Terms of Service') },
  '/privacy': { view: 'privacy', title: T('Privacy Policy') },
  '/acceptable-use': { view: 'aup', title: T('Acceptable Use Policy') },
  '/delete-account': { view: 'delete-account', title: T('Delete your account'), description: 'How to delete your Broken account in the app or on the web, and what happens to your data.' },
};

/** Old hash links (/home/#pricing, #features-huddles, #docs-sso, #signup) → clean paths. */
export function legacyHash(hash: string): string | null {
  const h = hash.replace(/^#/, '');
  if (!h) return null;
  if (h === 'signin') return '/signin';
  if (h === 'signup') return '/start';
  if (h === 'home') return '/';
  if (h === 'developers') return '/for-developers';
  const [view, ...rest] = h.split('-');
  const sub = rest.join('-');
  if (['features', 'docs'].includes(view)) return sub ? `/${view}/${sub}` : `/${view}`;
  if (STATIC['/' + h]) return '/' + h;
  return null;
}

export function resolve(pathname: string, findArticle: (slug: string) => { title: string; summary: string } | null): Route {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, '') : '/';
  if (p === '/home' || p === '/home/index.html') return STATIC['/'];
  if (STATIC[p]) return STATIC[p];
  const [, top, sub] = p.split('/');
  if (top === 'features' && sub) return { ...STATIC['/features'], anchor: `features-${sub}` };
  if (top === 'docs' && sub) return { ...STATIC['/docs'], anchor: `docs-${sub}` };
  const app = top === 'compare' && sub && p.split('/').length === 3 ? compareApp(sub) : null;
  if (app)
    return {
      view: 'compare-app',
      slug: app.slug,
      title: T(`Broken vs ${app.name}`),
      description: `Broken vs ${app.name}, honestly: who each is for, where ${app.name} is stronger, what a 25-person team pays, guests and clients, notifications, SSO, AI, exports and moving over. Sources linked; last checked ${COMPARE_CHECKED}.`,
    };
  if (top === 'help' && sub) {
    const a = findArticle(sub);
    if (a) return { view: 'article', slug: sub, title: T(a.title), description: a.summary };
  }
  return { view: 'notfound', title: T('Page not found') };
}

type Enter = (route: Route, params: URLSearchParams) => void;

export function initRouter(opts: {
  findArticle: Parameters<typeof resolve>[1];
  onEnter: Enter;
  afterRender?: () => void;
  /** Paths this page shows without a reload (default: every website path). public.html owns only its own. */
  owns?: (pathname: string) => boolean;
}) {
  const owns = opts.owns ?? isSitePath;
  const header = document.querySelector<HTMLElement>('.site-header')!;
  const toggle = document.getElementById('navToggle')!;
  const main = document.getElementById('main')!;
  let first = true;

  // /home/index.html?to=/checkout%3Fplan%3Dpro (the app's hand-off) and old /#pricing links: clean URL first.
  const here = new URL(location.href);
  const to = here.searchParams.get('to');
  if (to && to.startsWith('/') && !to.startsWith('//')) history.replaceState(null, '', to + here.hash);
  else if (here.pathname === '/' || here.pathname.startsWith('/home')) {
    const legacy = legacyHash(here.hash);
    if (legacy && legacy.startsWith('/signin')) location.replace(legacy);
    else if (legacy) history.replaceState(null, '', legacy);
    else if (here.pathname !== '/') history.replaceState(null, '', '/' + here.search + here.hash);
  }

  function setMeta(r: Route) {
    document.title = r.title;
    const desc = r.description ?? STATIC['/'].description!;
    document.querySelector('meta[name=description]')?.setAttribute('content', desc);
    const url = 'https://broken.team' + (location.pathname === '/' ? '/' : location.pathname);
    document.querySelector('link[rel=canonical]')?.setAttribute('href', url);
    document.querySelector('meta[property="og:url"]')?.setAttribute('content', url);
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', r.title);
    document.querySelector('meta[property="og:description"]')?.setAttribute('content', desc);
    let robots = document.querySelector<HTMLMetaElement>('meta[name=robots]');
    const noindex = ['notfound', 'checkout', 'checkout-success', 'checkout-cancel', 'signup'].includes(r.view);
    if (noindex && !robots) {
      robots = document.createElement('meta');
      robots.name = 'robots';
      document.head.appendChild(robots);
    }
    if (robots) robots.content = noindex ? 'noindex' : 'index,follow';
  }

  function render() {
    const r = resolve(location.pathname, opts.findArticle);
    document.querySelectorAll<HTMLElement>('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === r.view));
    const navKey = r.view === 'article' ? 'help' : r.view === 'compare-app' ? 'compare' : r.view;
    document.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((a) => {
      if (a.dataset.nav === navKey) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    header.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    setMeta(r);
    opts.onEnter(r, new URLSearchParams(location.search));
    const target = (location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))) || (r.anchor && document.getElementById(r.anchor));
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
    else if (!first) window.scrollTo(0, 0);
    // Screen readers: land at the top of the new page, like a full page load would.
    if (!first) main.focus({ preventScroll: true });
    first = false;
    opts.afterRender?.();
  }

  /** Go to a website path without a reload. */
  function go(url: string, replace = false) {
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    render();
  }

  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.('a');
    if (!a || a.target || a.hasAttribute('download')) return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('mailto:') || href.startsWith('tel:')) return;
    if (href.startsWith('#')) {
      // In-page anchors (legal tables of contents, #developers-build): scroll without leaving the view.
      const el = document.getElementById(decodeURIComponent(href.slice(1)));
      if (el) {
        e.preventDefault();
        history.replaceState(null, '', location.pathname + location.search + href);
        el.scrollIntoView({ block: 'start' });
      }
      return;
    }
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || !owns(url.pathname)) return; // the web app, another page, or another site
    e.preventDefault();
    if (url.pathname === location.pathname && url.search === location.search && url.hash) {
      document.getElementById(url.hash.slice(1))?.scrollIntoView({ block: 'start' });
      return;
    }
    go(url.pathname + url.search + url.hash);
  });
  window.addEventListener('popstate', render);
  toggle.addEventListener('click', () => {
    const open = header.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  render();
  return { go, render };
}
