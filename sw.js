const CACHE_NAME = 'axionlab-hud-shell-v11';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './crypto.js',
  './db.js',
  './md-parser.js',
  './onedrive.js',
  './manifest.webmanifest',
  './icons/axionlab-logo.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(APP_SHELL_ASSETS.map((asset) => new Request(asset, { cache: 'reload' })))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isAppRootNavigation(url) {
  const basePath = new URL('./', self.location.href).pathname;
  return url.pathname === basePath || url.pathname === `${basePath}index.html`;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  // Never intercept or cache Microsoft OAuth, Graph API, or external download URLs
  if (url.origin !== self.location.origin) {
    return;
  }

  // For app root navigation (including OAuth callback ?code=...&state=...), serve cached index.html & revalidate
  if (request.mode === 'navigate') {
    if (isAppRootNavigation(url)) {
      event.respondWith(
        caches.match('./index.html').then((cached) => {
          const networkPromise = fetch(request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.ok && !url.search) {
                return caches.open(CACHE_NAME).then((cache) => {
                  cache.put('./index.html', networkResponse.clone());
                  return networkResponse;
                });
              }
              return networkResponse;
            })
            .catch(() => null);

          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          return networkPromise.then((res) => res || Response.error());
        })
      );
      return;
    }

    // Non-root HTML pages (e.g. test-runner.html) should not be hijacked by index.html
    event.respondWith(
      fetch(request).catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  // Stale-While-Revalidate for app shell static assets on same origin
  const basePath = new URL('./', self.location.href).pathname;
  if (!url.pathname.startsWith(basePath)) {
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      const networkFetch = fetch(request, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.ok && !url.pathname.includes('/tests/')) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }

      return networkFetch.then((res) => res || Response.error());
    })
  );
});
