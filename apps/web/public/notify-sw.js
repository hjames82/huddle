/* Huddle service worker: shows browser push notifications when no Huddle tab is open. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let p = {};
  try {
    p = event.data ? event.data.json() : {};
  } catch (_) {
    p = { title: 'Huddle', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
      // A visible, focused Huddle tab already shows this in-app; don't double up.
      if (tabs.some((t) => t.visibilityState === 'visible' && t.focused)) return;
      return self.registration.showNotification(p.title || 'Huddle', {
        body: p.body || '',
        tag: p.id || undefined, // same tag as the in-tab notification, so the browser never shows both
        renotify: false,
        silent: p.sound === false,
        data: { path: p.path || '/' },
      });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.path) || '/';
  // Only ever open our own origin.
  const url = new URL(path.startsWith('/') ? path : '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
      const tab = tabs.find((t) => new URL(t.url).origin === self.location.origin);
      if (tab) {
        tab.postMessage({ type: 'huddle.open', path });
        return tab.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});
