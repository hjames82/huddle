/**
 * "Back to top": a small round button, bottom right, once the page has scrolled about a screen. It scrolls
 * smoothly (instantly with reduced motion) and moves focus to the top of the content (#main, the skip
 * link's target), so keyboard and screen-reader users land where a sighted user does. Hidden while the
 * mobile menu is open; sits above the preview banner when there is one (site.css). Used by index.html and
 * public.html.
 */
export function initBackToTop() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'to-top';
  btn.setAttribute('aria-label', 'Back to top');
  btn.title = 'Back to top';
  btn.innerHTML =
    '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 16V4M4.5 9.5 10 4l5.5 5.5"/></svg>';
  document.body.appendChild(btn);

  const header = document.querySelector<HTMLElement>('.site-header');
  let queued = false;
  const update = () => {
    queued = false;
    const show = window.scrollY > window.innerHeight * 0.9 && !header?.classList.contains('open');
    btn.classList.toggle('show', show);
  };
  const queue = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(update);
    }
  };
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  if (header) new MutationObserver(queue).observe(header, { attributes: true, attributeFilter: ['class'] });
  update();

  btn.addEventListener('click', () => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    document.getElementById('main')?.focus({ preventScroll: true });
  });
}
