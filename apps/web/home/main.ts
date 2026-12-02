/**
 * Entry for the public website (apps/web/home/index.html, served at /, /pricing, /help …). A separate
 * Vite entry from the web app, so none of this is in the app's bundle and the app isn't loaded here.
 */
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import './site.css';
import './landing.css';
import { initAppearance } from './appearance';
import { initRouter } from './router';
import { findArticle, renderArticle, renderHelp } from './help';
import { fillConfig, initPricing, pricingEntered } from './pricing';
import { startEntered } from './start';
import { cancelEntered, checkoutEntered, successEntered } from './checkout';
import { SITE } from './config';
import { currentUser } from './api';
import { initDemos } from './demos.js';
import { initPreviewBanner } from './preview';
import { initHeroBreak } from './hero';
import { initBackToTop } from './backtotop';

initAppearance();
fillConfig();
initPricing();

// Store links, once the apps are published (config.ts).
const store = (id: string, soonId: string, url: string | null) => {
  const a = document.getElementById(id) as HTMLAnchorElement | null;
  if (!a || !url) return;
  a.href = url;
  a.hidden = false;
  document.getElementById(soonId)?.setAttribute('hidden', '');
};
store('iosStore', 'iosSoon', SITE.appStoreUrl);
store('androidStore', 'androidSoon', SITE.playStoreUrl);
if (SITE.testFlightUrl) document.getElementById('iosBeta')?.setAttribute('href', SITE.testFlightUrl);

initHeroBreak();
initCheckLoader();
initBackToTop();

/** The comparison pages (/compare, /compare/<slug>) and their data load only when one opens. */
let compareMod: Promise<typeof import('./home-compare')> | null = null;
const loadCompare = () => (compareMod ??= import('./home-compare'));

let demos: { armReveal: () => void } | null = null;
try {
  demos = initDemos();
} catch (e) {
  console.warn('website previews failed to start', e);
}

initRouter({
  findArticle,
  onEnter(route, params) {
    if (route.view === 'help') renderHelp(params);
    else if (route.view === 'article' && route.slug) renderArticle(route.slug);
    else if (route.view === 'pricing') void pricingEntered();
    else if (route.view === 'signup') void startEntered(params);
    else if (route.view === 'checkout') void checkoutEntered(params);
    else if (route.view === 'checkout-success') void successEntered(params);
    else if (route.view === 'checkout-cancel') cancelEntered(params);
    else if (route.view === 'compare') void loadCompare().then((m) => m.renderCompareHub());
    else if (route.view === 'compare-app' && route.slug) {
      const slug = route.slug;
      void loadCompare().then((m) => m.renderCompareApp(slug));
    }
  },
  afterRender: () => demos?.armReveal(),
});

// The header says "Open Broken" only for a session that still works.
if (document.documentElement.classList.contains('has-session')) void currentUser();

// comingsoon: platform admins previewing the website while it's offline get a banner saying so.
void initPreviewBanner();

/**
 * "How broken is your team?" (home-check.ts) loads only when it's about to come into view, when someone
 * starts answering, or when the page was opened from a shared result (?check=…).
 */
function initCheckLoader() {
  const form = document.getElementById('checkForm') as HTMLFormElement | null;
  if (!form) return;
  let mod: Promise<typeof import('./home-check')> | null = null;
  const load = () =>
    (mod ??= import('./home-check').then((m) => {
      m.initCheck(form);
      return m;
    }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void load().then((m) => m.show());
  });
  form.addEventListener('focusin', () => void load(), { once: true });
  if (new URLSearchParams(location.search).has('check') || !('IntersectionObserver' in window)) return void load();
  const io = new IntersectionObserver(
    (es) => {
      if (es.some((e) => e.isIntersecting)) {
        io.disconnect();
        void load();
      }
    },
    { rootMargin: '600px 0px' },
  );
  io.observe(form);
}
