const CACHE = 'alexander-os-redesign-2-0-7';
const ASSETS = [
  './',
  './index.html',
  './redesign.css?v=2.0.3',
  './assets/redesign/europe.webp',
  './assets/redesign/gift.webp',
  './assets/redesign/macbook.webp',
  './assets/redesign/mercedes.webp',
  './assets/redesign/mountain.webp',
  './assets/redesign/mountain-home.webp',
  './assets/redesign/playstation.webp',
  './assets/redesign/porsche.webp',
  './assets/redesign/watch.webp',
  './expense-design.css?v=2.0-emerald',
  './sync-push.css?v=2.0-emerald',
  './styles.css?v=2.0-emerald',
  './styles-v15.css?v=15.8.0',
  './finance-v151.css?v=15.8.0',
  './features-v152.css?v=15.8.0',
  './senyaav-ai-v157.css?v=15.8.0',
  './motion-v155.css?v=15.8.0',
  './senyaav-ai-v157.js?v=2.0-emerald',
  './app.js?v=2.0-emerald',
  './brand-theme.css?v=15.8.0-home2',
  './iphone-interface.css?v=2.0-emerald',
  './brand-sheets.js?v=2.0-emerald',
  './assets/home/imgA.svg',
  './assets/home/imgIconEye.svg',
  './assets/home/imgIconPlus.svg',
  './assets/home/imgIconSheets.svg',
  './tasks-weekly.css?v=15.8.0',
  './runtime-v155.js?v=2.0-emerald',
  './manifest.webmanifest?v=emerald-icon-1',
  './icon-180.png?v=emerald-icon-1',
  './icon-192.png?v=emerald-icon-1',
  './icon-512.png?v=emerald-icon-1'
];
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil((async()=>{ const keys=await caches.keys(); await Promise.all(keys.filter(key=>key.startsWith('alexander-os-')&&key!==CACHE).map(key=>caches.delete(key))); await self.clients.claim(); })()); });
self.addEventListener('message', event => { if (event.data === 'SKIP_WAITING') self.skipWaiting(); });
async function networkWithFallback(request, cacheKey) {
  try {
    const response = await fetch(request, {cache:'no-store'});
    if (!response.ok) return (await caches.match(cacheKey)) || response;
    const cache = await caches.open(CACHE);
    await cache.put(cacheKey,response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const cached = await caches.match(cacheKey);
    if (cached) return cached;
    throw error;
  }
}
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const request=event.request; const url=new URL(request.url);
  if (request.mode === 'navigate') {
    const home = new URL('./', self.registration.scope);
    const index = new URL('./index.html', home);
    if (url.origin !== home.origin || ![home.pathname, index.pathname].includes(url.pathname)) return;
    event.respondWith(networkWithFallback(request,'./index.html'));
    return;
  }
  if (url.origin === self.location.origin && ASSETS.some(asset => new URL(asset,self.registration.scope).href === url.href)) event.respondWith(networkWithFallback(request,request));
});
self.addEventListener('notificationclick', event => { event.notification.close(); event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{ for(const client of list) if('focus' in client) return client.focus(); return clients.openWindow('./?build=2.1'); })); });
