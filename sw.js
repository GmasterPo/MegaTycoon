/*
 * Mega City Tycoon service worker.
 *
 * The game is a static ES-module app. Chrome needs a fetch-capable service
 * worker before it will offer WebAPK / standalone installation, so this worker
 * precaches the app shell and toolkit, then serves same-origin GET requests
 * from cache with network fallback. Bump CACHE_VERSION whenever the app shell
 * or module graph changes.
 */

const CACHE_VERSION = 'mct-pwa-2026-12-07-76';
const CACHE_NAME = `mega-city-tycoon-${CACHE_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/game.css',
  './icons/icon-32.png',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/main.js',
  './js/map/archetypes.js',
  './js/map/camera.js',
  './js/map/cities.js',
  './js/map/geometry.js',
  './js/map/layout.js',
  './js/map/mechanics.js',
  './data/cities_25.json',
  './js/data/cityGen.js',
  './js/core/audio.js',
  './js/core/bunkers.js',
  './js/core/business.js',
  './js/core/crisis.js',
  './js/core/economy.js',
  './js/core/events.js',
  './js/core/exchange.js',
  './js/core/idleEvents.js',
  './js/core/incidentSupport.js',
  './js/core/leaseCrisis.js',
  './js/core/managers.js',
  './js/core/meta.js',
  './js/core/progression.js',
  './js/core/promoCodes.js',
  './js/core/secrets.js',
  './js/core/state.js',
  './js/core/store.js',
  './js/core/strike.js',
  './js/core/timeSkip.js',
  './js/core/trade.js',
  './js/core/vip.js',
  './js/core/workers.js',
  './js/core/world.js',
  './js/data/bunkers.js',
  './js/data/config.js',
  './js/data/crisis.js',
  './js/data/facilities.js',
  './js/data/idleEvents.js',
  './js/data/managers.js',
  './js/data/specializations.js',
  './js/data/store.js',
  './js/data/trade.js',
  './js/data/vip.js',
  './js/data/world.js',
  './js/render/city.js',
  './js/render/interior.js',
  './js/ui/screens.js',
  './js/ui/worldScreens.js',
  './game-dev/tycoon-toolkit/src/business/leases.js',
  './game-dev/tycoon-toolkit/src/business/ownership.js',
  './game-dev/tycoon-toolkit/src/business/stations.js',
  './game-dev/tycoon-toolkit/src/config.js',
  './game-dev/tycoon-toolkit/src/economy/currency.js',
  './game-dev/tycoon-toolkit/src/economy/scaling.js',
  './game-dev/tycoon-toolkit/src/idle/income.js',
  './game-dev/tycoon-toolkit/src/idle/offline-income.js',
  './game-dev/tycoon-toolkit/src/index.js',
  './game-dev/tycoon-toolkit/src/progression/districts.js',
  './game-dev/tycoon-toolkit/src/save/save.js',
  './game-dev/tycoon-toolkit/src/support/random.js',
  './game-dev/tycoon-toolkit/src/workers/draws.js',
  './game-dev/tycoon-toolkit/src/workers/pity.js',
  './game-dev/tycoon-toolkit/src/workers/worker-progression.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('mega-city-tycoon-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

// Incident notifications focus the installed app (or open it) when tapped.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow('./');
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The save and code API always reaches the server. A cached save would come
  // back with a stale revision, which the server would then refuse.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request));
    return;
  }

  // Navigations prefer the network so a new build is seen promptly, but the
  // installed app still opens offline from the cached shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html'))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});
