/* Setup Scanner service worker.
   The shell (HTML, CSS, JS, icons, sample) is cached so the home-screen app opens offline.
   JSON feeds are always network-first. live.json is never preferred from cache while the network answers. */
const CACHE = "setup-scanner-v3";
const SHELL = [
  "index.html",
  "styles.css",
  "app.js",
  "manifest.json",
  "sample.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-512-maskable.png",
  "icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function handleJson(req) {
  const cache = await caches.open(CACHE);
  const clean = req.url.split("?")[0];
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(clean, res.clone());
    return res;
  } catch (err) {
    const cached = await cache.match(clean);
    if (cached) return cached;
    throw err;
  }
}

async function handleNav(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const cached = await cache.match(req, {ignoreSearch: true});
    if (cached) return cached;
    const shell = await cache.match("index.html");
    if (shell) return shell;
    throw err;
  }
}

async function handleAsset(req) {
  // network-first so a new app.js / styles.css reaches the home-screen app on the next open; cache only as offline fallback
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const cached = await cache.match(req, {ignoreSearch: true});
    if (cached) return cached;
    return new Response("Offline", {status: 503, headers: {"Content-Type": "text/plain"}});
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith(".json")) {
    event.respondWith(handleJson(req));
    return;
  }
  if (req.mode === "navigate") {
    event.respondWith(handleNav(req));
    return;
  }
  event.respondWith(handleAsset(req));
});
