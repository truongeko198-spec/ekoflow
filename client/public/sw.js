const CACHE_NAME = 'ekoflow-shell-v6';
const ASSET_CACHE = 'ekoflow-assets-v6';
const SHELL_ASSETS = ['/', '/manifest.webmanifest', '/brand/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {})),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== ASSET_CACHE).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/ws')) return;

  // Cache-First for immutable hashed JS/CSS chunks and local fonts (offloads >90% static traffic)
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/')) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const fresh = await fetch(event.request);
        if (fresh && fresh.status === 200) {
          cache.put(event.request, fresh.clone()).catch(() => {});
        }
        return fresh;
      }),
    );
    return;
  }

  // Stale-While-Revalidate for brand icons and manifest
  if (url.pathname.startsWith('/brand/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        const netPromise = fetch(event.request)
          .then((res) => {
            if (res && res.status === 200) cache.put(event.request, res.clone()).catch(() => {});
            return res;
          })
          .catch(() => null);
        return cached || (await netPromise) || new Response('Offline', { status: 503 });
      }),
    );
    return;
  }

  // Network-first with offline fallback for HTML navigation
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && event.request.mode === 'navigate') {
          caches.open(CACHE_NAME).then((c) => c.put('/', res.clone()).catch(() => {}));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          const rootCached = await caches.match('/');
          if (rootCached) return rootCached;
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      }),
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Thông báo mới từ EkoFlow',
    body: '',
    type: 'info',
    target_tab: 'home',
    target_id: null,
    urgent: false,
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    try {
      payload.body = event.data ? event.data.text() : '';
    } catch {}
  }

  const isCall = payload.type === 'call';
  event.waitUntil(
    self.registration.showNotification(payload.title || 'EkoFlow', {
      body: payload.body || '',
      icon: '/brand/icon-192.png',
      badge: '/brand/icon-192.png',
      tag: isCall && payload.target_id ? `ekoflow-call-${payload.target_id}` : `ekoflow-${payload.type || 'info'}-${payload.notification_id || Date.now()}`,
      renotify: Boolean(payload.urgent || isCall),
      requireInteraction: Boolean(payload.urgent || isCall),
      vibrate: isCall ? [250, 120, 250, 120, 350] : [140, 80, 140],
      data: payload,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'ekoflow:open-notification', payload: data });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    }),
  );
});
