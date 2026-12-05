const offlinePage = new URL('./offline.html', self.registration.scope).href;
const cachePrefix = `car-booking-offline:${self.registration.scope}:`;
const cacheName = `${cachePrefix}v1`;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => {
    return cache.add(new Request(offlinePage, { cache: 'reload' }));
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;

  const url = new URL(request.url);
  url.search = '';
  if (url.href !== self.registration.scope &&
      url.href !== new URL('./index.html', self.registration.scope).href) return;

  // Only the public offline notice is cached. Booking requests and data use the network.
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(offlinePage) || Response.error();
  }));
});
