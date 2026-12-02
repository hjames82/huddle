/**
 * comingsoon: entry for public.html, the Help Center and legal pages on their own (served while the website
 * is offline; see public.html). Only what those pages need: no pricing, demos, checkout or sign-up code, so
 * nothing else of the website is in this bundle. Links to other website pages load normally (and show
 * Coming Soon while the website is offline).
 */
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import './site.css';
import { initAppearance } from './appearance';
import { initRouter } from './router';
import { findArticle, renderArticle, renderHelp } from './help';
import { fillConfig } from './config';
import { isPublicSitePath } from '../src/lib/sitePaths';
import { initBackToTop } from './backtotop';

initAppearance();
fillConfig();
initBackToTop();

// Opened as /home/public.html (not through a public address): show the Help Center.
if (!isPublicSitePath(location.pathname)) history.replaceState(null, '', '/help' + location.search + location.hash);

initRouter({
  findArticle,
  owns: isPublicSitePath,
  onEnter(route, params) {
    if (route.view === 'help') renderHelp(params);
    else if (route.view === 'article' && route.slug) renderArticle(route.slug);
  },
});
