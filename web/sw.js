/**
 * Service worker: makes the installed app work offline.
 *
 * Strategy is stale-while-revalidate — serve from cache immediately, refresh
 * the entry in the background. That means the app opens instantly and offline,
 * and a deploy is picked up on the load after the one that fetched it, with no
 * cache version to remember to bump. CACHE is versioned only so that a
 * deliberate break can evict everything at once.
 */
const CACHE = "scanner-v1";

/** The app shell. Everything the page needs with no network. */
const SHELL = [
  ".",
  "index.html",
  "styles.css",
  "neb_sites_data_embed.js",
  "scanner-core.js",
  "scanner-worker.js",
  "app.js",
  "manifest.webmanifest",
  "icons/favicon.svg",
  "icons/icon-32.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  // addAll is atomic: one bad entry fails the install rather than leaving a
  // half-populated cache that breaks offline in a hard-to-debug way.
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  // Other origins are none of our business, and opaque responses would just
  // pollute the cache.
  if (new URL(req.url).origin !== self.location.origin) return;

  e.respondWith(
    caches.open(CACHE).then((cache) =>
      // ignoreSearch so ?selftest resolves to the cached index.html
      cache.match(req, { ignoreSearch: true }).then((hit) => {
        const net = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => hit);
        return hit || net;
      })
    )
  );
});
