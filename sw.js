/* Generated into app/sw.js by tools/build_sw.py. Do not edit app/sw.js by hand. */
const VERSION = "7a1c2e90d69c";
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
const PAYLOAD = "sw-payload-" + VERSION + ".json";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Fetch a uniquely named payload so an older, still-active worker cannot
    // satisfy the request from its cache (it matches with ignoreSearch).
    const res = await fetch(PAYLOAD, { cache: "reload" });
    if (!res.ok) throw new Error("payload " + res.status);
    const data = await res.json();
    const cache = await caches.open(CACHE);
    await Promise.all(Object.keys(data).map((u) => {
      const item = data[u];
      const raw = atob(item.b);
      const buf = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
      return cache.put(new Request(u), new Response(buf, { headers: { "Content-Type": item.t, "Cache-Control": "no-cache" } }));
    }));
    await self.skipWaiting();
  })());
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
  // Prefer the network for reload/no-store (so a newly installing worker can
  // precache fresh files). If the network is down, fall back to this cache so a
  // regular page refresh still works offline.
  if (req.cache === "reload" || req.cache === "no-store") {
    event.respondWith((async () => {
      try { return await fetch(req); }
      catch (e) {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        if (req.mode === "navigate") {
          const idx = await cache.match("./") || await cache.match("index.html");
          if (idx) return idx;
        }
        return new Response("Offline", { status: 503, statusText: "Offline" });
      }
    })());
    return;
  }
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
