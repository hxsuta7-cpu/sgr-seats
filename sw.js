// Network first, so seat data is always as fresh as possible; the last copy is used only when offline.
const C='sgr-v1';
self.addEventListener('install',e=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const k=u.origin+u.pathname;const cp=r.clone();caches.open(C).then(c=>c.put(k,cp))}return r})
    .catch(()=>caches.open(C).then(c=>c.match(u.origin+u.pathname)).then(m=>m||Response.error())));
});
