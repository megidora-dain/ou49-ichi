// 同一オリジンの静的ファイルのみネットワーク優先でキャッシュ。GTFS-RT・地図タイルはキャッシュしない。
const C = "o49-v1";
const A = ["./", "index.html", "app.js", "manifest.webmanifest", "data/o49.json", "icons/icon-192.png"];
self.oninstall = e => e.waitUntil(caches.open(C).then(c => c.addAll(A)).then(() => self.skipWaiting()));
self.onactivate = e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim()));
self.onfetch = e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(C).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request)));
};
