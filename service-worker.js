const BUILD_ID = '__BUILD_ID__';
const APP_CACHE = `histoires-app-${BUILD_ID}`;
const AUDIO_CACHE = 'histoires-audio-__AUDIO_STYLE_VERSION__';
const PRECACHE = __PRECACHE_MANIFEST__;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(APP_CACHE).then(cache => cache.addAll(PRECACHE)));
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('histoires-app-') && key !== APP_CACHE).map(key => caches.delete(key)));
    await Promise.all(keys.filter(key => key.startsWith('histoires-audio-') && key !== AUDIO_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(request, fallback = './index.html') {
  try {
    const fresh = await fetch(request, { cache: 'no-store' });
    if (fresh.ok) (await caches.open(APP_CACHE)).put(request, fresh.clone());
    return fresh;
  } catch {
    return (await caches.match(request, { ignoreSearch: true })) || (await caches.match(fallback));
  }
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const refresh = fetch(request).then(async response => {
    if (response.ok) (await caches.open(APP_CACHE)).put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || refresh || Response.error();
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if(url.pathname.startsWith('/api/')||url.pathname==='/admin.html'||url.pathname.startsWith('/admin/'))return;
  if(/^\/media\/[a-f0-9]{64}\.jpg$/.test(url.pathname)){event.respondWith((async()=>{const cache=await caches.open('histoires-media-v3');const saved=await cache.match(event.request);if(saved)return saved;const fresh=await fetch(event.request);if(fresh.ok)await cache.put(event.request,fresh.clone());return fresh;})());return;}
  if (url.pathname.includes('/audio/') && /\.(mp3|m4a|ogg|wav)$/i.test(url.pathname)) {
    event.respondWith(caches.open(AUDIO_CACHE).then(async cache => {
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) cache.put(event.request, response.clone());
      return response;
    }));
    return;
  }
  if (event.request.mode === 'navigate') {
    event.respondWith(networkFirst(event.request));
    return;
  }
  if (/\/(version\.json|stories\/.*\.json)$/i.test(url.pathname)) {
    event.respondWith(networkFirst(event.request, './stories/catalog.json'));
    return;
  }
  event.respondWith(staleWhileRevalidate(event.request));
});

self.addEventListener('push',event=>{
 let p={title:'SichoHistoire',body:'Une création est disponible.'};try{p={...p,...event.data.json()};}catch{}
 event.waitUntil(self.registration.showNotification(p.title,{body:p.body,icon:'./assets/icons/icon.svg',data:{url:'./'}}));
});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const windows=await clients.matchAll({type:'window',includeUncontrolled:true});if(windows.length)return windows[0].focus();return clients.openWindow('./');})());});
