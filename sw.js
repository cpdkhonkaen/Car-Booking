const offlinePage = new URL('./offline.html', self.registration.scope).href;
const cachePrefix = `car-booking-offline:${self.registration.scope}:`;
const cacheName = `${cachePrefix}v1`;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
  event.waitUntil(caches.open(cacheName).then(cache => {
    return cache.add(new Request(offlinePage, { cache: 'reload' }));
  }));
});

self.addEventListener('push', event => {
  event.waitUntil((async()=>{
    const subscription=await self.registration.pushManager.getSubscription();
    if(!subscription)return;
    const response=await fetch('https://car-booking-production-bridge.cpd-khonkaen-car-booking.workers.dev/api',{
      method:'POST',credentials:'include',redirect:'error',cache:'no-store',
      headers:{'Content-Type':'text/plain;charset=UTF-8'},
      body:JSON.stringify({fn:'checkBookingPush',args:[subscription.endpoint]})
    });
    if(!response.ok||!(await response.json()).result?.enabled)return;
    await self.registration.showNotification('มีรายการจองรถใหม่',{
      body:'แตะเพื่อดูรายการรออนุมัติ',tag:'car-booking-new',
      actions:[{action:'view-bookings',title:'ดูรายการจอง'}],
      icon:new URL('icons/app-192.png',self.registration.scope).href
    });
  })().catch(()=>{}));
});

self.addEventListener('notificationclick',event=>{
  if(event.notification.tag!=='car-booking-new'||(event.action&&event.action!=='view-bookings'))return;
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL('?booking-notifications=1',self.registration.scope).href));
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
