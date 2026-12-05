/* Generated into app/sw.js by tools/build_sw.py. Do not edit app/sw.js by hand. */
const VERSION = "475d0356e3b9";
const CACHE = "kb-app-" + VERSION;
const PRECACHE = [
 "./",
 "app.js",
 "content.json",
 "db.js",
 "icons/apple-touch-icon.png",
 "icons/favicon-64.png",
 "icons/icon-192.png",
 "icons/icon-512.png",
 "icons/icon-maskable-192.png",
 "icons/icon-maskable-512.png",
 "index.html",
 "lib.js",
 "manifest.webmanifest",
 "styles.css"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("kb-app-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // YouTube etc: straight to network, never cached
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(req); }
    catch (e) {
      if (req.mode === "navigate") { const idx = await cache.match("./"); if (idx) return idx; }
      return new Response("Offline", { status: 503, statusText: "Offline" });
    }
  })());
});
