/* Rokanime PWA service worker for GitHub Pages (/rokanime-web/).
 * App shell is cached; API and video streams always go to the network (the Worker). */
"use strict";

const CACHE_NAME = "rokanime-shell-v24";
const SHELL_ASSETS = [
  "./",
  "./404.html",
  "./style.css",
  "./app.js",
  "./rokanime-icon.svg",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});

function isShellAsset(url, scopeUrl) {
  if (url.origin !== scopeUrl.origin) return false;
  if (!url.pathname.startsWith(scopeUrl.pathname)) return false;
  const rel = url.pathname.slice(scopeUrl.pathname.length);
  return (
    rel === "" ||
    rel === "index.html" ||
    rel === "style.css" ||
    rel === "app.js" ||
    rel === "manifest.webmanifest" ||
    rel.endsWith(".png") ||
    rel.endsWith(".svg")
  );
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch (error) {
    const fallback = await cache.match(request, { ignoreSearch: true });
    if (fallback) return fallback;
    throw error;
  }
}

async function networkFirst(request, fallbackUrl) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(CACHE_NAME);
    const fallback =
      (fallbackUrl && (await cache.match(fallbackUrl, { ignoreSearch: true }))) ||
      (await cache.match(request, { ignoreSearch: true }));
    if (fallback) return fallback;
    return new Response(JSON.stringify({ error: "offline", offline: true }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Anything cross-origin (the Cloudflare Worker API, video, artwork) is never cacheable here.
  if (url.origin !== self.location.origin) return;
  // Never intercept API endpoints or video downloads (lets native download manager handle streams & 302 redirects).
  if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return;

  const scopeUrl = new URL(self.registration ? self.registration.scope : "./", self.location.href);
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, "./"));
    return;
  }
  if (isShellAsset(url, scopeUrl)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  event.respondWith(networkFirst(request, null));
});
