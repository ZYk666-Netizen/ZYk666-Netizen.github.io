"use strict";
/* 词境离线版 Service Worker：预缓存整站（含 PDF 组件与字体）；导航与 data.js 网络优先、其余缓存优先。 */
const VERSION = "20261217-175246";
const CACHE = "lexiread-" + VERSION;
const PRECACHE = [
  "/", "/index.html", "/data.js", "/manifest.webmanifest",
  "/static/style.css", "/static/store.js", "/static/offline.js", "/static/notes.js", "/static/pdf.js", "/static/app.js",
  "/static/cover.webp",
  "/vendor/perfect-freehand.js", "/vendor/pdf-lib.min.js", "/vendor/fontkit.umd.min.js",
  "/fonts/pdf/zh-regular.ttf", "/fonts/pdf/zh-bold.ttf", "/fonts/pdf/en-regular.ttf", "/fonts/pdf/en-bold.ttf",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png",
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("lexiread-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function store(request, response) {
  if (response && response.ok) {
    const copy = response.clone();
    caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => store("/index.html", response.clone()))
        .catch(() => caches.match("/index.html").then(hit => hit || caches.match("/")))
    );
    return;
  }
  if (url.pathname === "/data.js") {
    event.respondWith(
      fetch(request)
        .then(response => store(request, response))
        .catch(() => caches.match(request).then(hit => hit || caches.match("/data.js")))
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(hit => hit || fetch(request).then(response => store(request, response)))
  );
});
