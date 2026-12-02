const CACHE_NAME = 'relieftrack-shell-v6';
const APP_SHELL = [
  './',
  './index.html',
  './dashboard.html',
  './resident-register.html',
  './staff-login.html',
  './qr-display.html',
  './css/style.css',
  './js/firebase.js',
  './js/offline.js',
  './js/index.js',
  './js/dashboard.js',
  './js/resident-register.js',
  './js/resident-ui.js',
  './js/qr-display.js',
  './js/staff-login.js',
  './js/ai-insights.js',
  './js/report-pdf.js',
  './js/report-stats.js',
  './js/xlsx-export.js',
  './js/logo-data.js',
  './js/vendor/html5-qrcode.min.js',
  './js/vendor/html2canvas.min.js',
  './barangay-logo.jpeg',
  './manifest.json',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-database-compat.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-functions-compat.js',
  'https://cdn.jsdelivr.net/npm/sweetalert2@11',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'
];

const PRETTY_HTML_MAP = {
  '/': './index.html',
  '/index': './index.html',
  '/dashboard': './dashboard.html',
  '/resident-register': './resident-register.html',
  '/staff-login': './staff-login.html',
  '/qr-display': './qr-display.html'
};

function cacheFallbackFor(req, requestUrl) {
  return caches.match(req, { ignoreSearch: true }).then(cached => {
    if (cached) return cached;
    const cleanPath = requestUrl.pathname.replace(/\/+$/, '') || '/';
    const mapped = PRETTY_HTML_MAP[cleanPath];
    if (mapped) return caches.match(mapped);
    if (req.mode === 'navigate') return caches.match('./index.html');
    return null;
  });
}

function isCacheableResponse(res) {
  return !!(res && (res.ok || res.type === 'opaque'));
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      cache.addAll(APP_SHELL.map(url => new Request(url, { cache: 'reload' }))).catch(() =>
        Promise.all(APP_SHELL.map(url => cache.add(url).catch(() => {})))
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const requestUrl = new URL(req.url);
  const sameOrigin = requestUrl.origin === self.location.origin;

  if (sameOrigin && (requestUrl.pathname.startsWith('/api/') || requestUrl.pathname.startsWith('/.netlify/'))) {
    return;
  }

  const cacheableExternal =
    /\.(js|css|woff2?|ttf|otf|png|jpe?g|svg)$/i.test(requestUrl.pathname) ||
    /qrcode\.min\.js|sweetalert2|firebase-/i.test(requestUrl.pathname);

  if (!sameOrigin && !cacheableExternal) return;

  if (sameOrigin) {
    event.respondWith(
      fetch(req).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy));
        }
        return response;
      }).catch(() =>
        cacheFallbackFor(req, requestUrl).then(hit => hit || new Response('', { status: 503, statusText: 'Offline resource unavailable' }))
      )
    );
    return;
  }

  // External CDN assets: cache-first when present (with URL fallback), otherwise fetch directly
  event.respondWith(
    caches.match(req).then(cached => cached || caches.match(req.url)).then(cached => {
      const netFetch = fetch(req).then(response => {
        if (isCacheableResponse(response)) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req.url, copy).catch(() => {}));
        }
        return response;
      });
      if (cached) {
        netFetch.catch(() => {});
        return cached;
      }
      return netFetch.catch(() => new Response('', { status: 503, statusText: 'Offline resource unavailable' }));
    })
  );
});
