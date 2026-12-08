/*
 * StreamForge service worker: makes the app installable, keeps the app shell
 * available offline, and shows push notifications.
 *
 * Caching rules:
 *  - /api/* is never cached: it is live data behind a session.
 *  - Built assets (/assets/*, hashed file names) are cache-first.
 *  - Page loads are network-first, falling back to the cached shell so the
 *    app still opens (and says it's offline) without a connection.
 */

// Bumped to drop caches from older versions (which could hold HTML for a .js URL).
const CACHE = 'streamforge-v3';
const SHELL = ['/', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || Response.error())),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const type = res.headers.get('content-type') || '';
            if (res.ok && !type.includes('text/html')) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'StreamForge', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'StreamForge', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      data: { url: data.url || '/', act: data.act },
      tag: data.title,
      // Approve / Decline on a new request. The token lets this device decide it once.
      actions: Array.isArray(data.actions) && data.act ? data.actions.slice(0, 2) : undefined,
    }),
  );
});

/** Approve or Decline pressed: send the token back, then say how it went. */
async function runAction(action, data) {
  let message;
  try {
    const res = await fetch('/api/public/push-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: data.act, action }),
    });
    const body = await res.json().catch(() => ({}));
    message = body.message || (res.ok ? 'Done' : `Failed (HTTP ${res.status})`);
  } catch {
    message = 'Couldn’t reach StreamForge';
  }
  await self.registration.showNotification('StreamForge', { body: message, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: { url: data.url || '/' }, tag: 'push-action' });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if ((event.action === 'approve' || event.action === 'decline') && data.act) {
    event.waitUntil(runAction(event.action, data));
    return;
  }
  const url = new URL(data.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin) && 'focus' in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
