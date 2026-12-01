/**
 * Entry for the public website (apps/web/home/index.html, served at /, /pricing, /help …). A separate
 * Vite entry from the web app, so none of this is in the app's bundle and the app isn't loaded here.
 */
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import './site.css';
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
  },
  afterRender: () => demos?.armReveal(),
});

// The header says "Open Broken" only for a session that still works.
if (document.documentElement.classList.contains('has-session')) void currentUser();

// comingsoon: platform admins previewing the website while it's offline get a banner saying so.
void initPreviewBanner();
