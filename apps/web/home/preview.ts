/**
 * comingsoon: platform admins can see the website while it's offline (a pass from signing in). They get a
 * small banner saying so, with a switch to put it online and a link to Platform → Overview → Website.
 * Visitors never get here: while the website is offline the server sends them the Coming Soon page.
 */
import { API, call } from './api';

interface SiteGateStatus {
  offline: boolean;
  preview: boolean;
}

export async function initPreviewBanner() {
  let s: SiteGateStatus;
  try {
    const r = await fetch(`${API}/site-gate/status`, { cache: 'no-store' });
    if (!r.ok) return;
    s = await r.json();
  } catch {
    return;
  }
  if (!s.offline || !s.preview) return;

  const bar = document.createElement('div');
  bar.className = 'preview-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML =
    '<span><b>Preview</b> — the website is offline to visitors</span>' +
    '<span class="preview-sep" aria-hidden="true">·</span><button type="button" data-preview-on>Turn on</button>' +
    '<span class="preview-sep" aria-hidden="true">/</span><a href="/platform">Manage</a>';
  document.body.appendChild(bar);

  const on = bar.querySelector<HTMLButtonElement>('[data-preview-on]')!;
  on.addEventListener('click', async () => {
    if (!confirm('Put the website online for everyone?')) return;
    on.disabled = true;
    try {
      await call('PUT', '/platform/site', { offline: false });
      bar.innerHTML = '<span><b>Online</b> — everyone can see the website now</span>';
      setTimeout(() => bar.remove(), 5000);
    } catch {
      location.href = '/platform'; // not signed in here (or no longer an admin): the console asks
    }
  });
}
