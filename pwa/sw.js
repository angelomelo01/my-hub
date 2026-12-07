const cacheName = 'my-hub-interface-v1';
const offlinePage = '/pwa/offline.html';
const scripts = new Set(['/workspace.js', '/notebook.js', '/reminders.js', '/files.js', '/todos.js', '/links.js', '/pages.js', '/collections.js', '/markdown-renderer.js']);
const icons = new Set(['/pwa/apple-touch-icon.png', '/pwa/icon-192.png', '/pwa/icon-512.png']);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const response = await fetch(offlinePage, { cache: 'reload', redirect: 'error' });
    if (!response.ok) throw new Error('Offline page unavailable.');
    await (await caches.open(cacheName)).put(offlinePage, response);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('my-hub-interface-') && name !== cacheName) await caches.delete(name);
    }
    if (self.registration.navigationPreload) {
      await self.registration.navigationPreload.enable().catch(() => {});
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/^\/(?:api|internal)(?:\/|$)/.test(url.pathname) || url.pathname === '/sign-out') return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await Promise.resolve(event.preloadResponse).catch(() => null) || await fetch(request);
      } catch {
        return await (await caches.open(cacheName)).match(offlinePage) || Response.error();
      }
    })());
    return;
  }

  // Cache only content-versioned scripts and the three non-personal app icons.
  const script = scripts.has(url.pathname) && /^\?v=[0-9a-f]{16}$/.test(url.search);
  if (!script && (url.search || !icons.has(url.pathname))) return;
  const expectedType = script ? 'javascript' : 'image/png';
  event.respondWith((async () => {
    const cache = await caches.open(cacheName).catch(() => null);
    const stored = await cache?.match(request);
    if (stored) return stored;
    const response = await fetch(request);
    if (cache && response.ok && !response.redirected && response.url === request.url &&
        (response.headers.get('Content-Type') || '').includes(expectedType)) {
      try {
        await cache.put(request, response.clone());
        if (script) {
          const previous = (await cache.keys()).filter(entry =>
            entry.url !== request.url && new URL(entry.url).pathname === url.pathname);
          await Promise.all(previous.map(entry => cache.delete(entry)));
        }
      } catch { /* Cache failure does not prevent the asset from loading. */ }
    }
    return response;
  })());
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch { /* Always display a visible notification. */ }
  const test = data.type === 'test';
  const count = Number.isSafeInteger(data.count) && data.count > 0 ? data.count : 1;
  event.waitUntil(self.registration.showNotification('My Hub', {
    body: test ? 'Reminder notifications are working.' : count === 1 ? 'You have a due reminder.' : `You have ${count} due reminders.`,
    tag: typeof data.tag === 'string' ? data.tag : 'my-hub-reminders',
    icon: '/pwa/icon-192.png'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL('/reminders.html', self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url === target);
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  })());
});
