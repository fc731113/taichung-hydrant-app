const CACHE_VERSION = "v2.0.3";
const STATIC_CACHE = `water-static-${CACHE_VERSION}`;
const DATA_CACHE = `water-data-${CACHE_VERSION}`;
const TILE_CACHE = `water-tiles-${CACHE_VERSION}`;

const CORE_FILES = [
  "./",
  "./index.html",
  "./config.json",
  "./manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) =>
      Promise.allSettled(CORE_FILES.map((url) => cache.add(url)))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  const validCaches = new Set([STATIC_CACHE, DATA_CACHE, TILE_CACHE]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (validCaches.has(k) ? null : caches.delete(k)))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // 1. 全國計數器 GAS 請求：僅走網路，不快取
  if (url.hostname.includes("script.google.com") || url.hostname.includes("script.googleusercontent.com")) {
    return;
  }

  // 2. config.json：Network-First，離線退回快取
  if (url.pathname.endsWith("/config.json") || url.pathname === "/config.json") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // 3a. 行政區門牌檔（/data/addr/）：Cache-First（查過即存，離線可用）
  if (url.pathname.includes("/data/addr/")) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        } catch (_) {
          return new Response("[]", { headers: { "Content-Type": "application/json; charset=utf-8" } });
        }
      })
    );
    return;
  }

  // 3b. 消防栓主檔與其他 /data/ 水源資料：Network-First（抓到新版順便更新快取，離線/失敗退回快取）
  if (url.pathname.includes("/data/")) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        try {
          const res = await fetch(req);
          if (res && res.ok) {
            cache.put(req, res.clone());
          }
          return res;
        } catch (_) {
          const cached = await cache.match(req);
          return cached || new Response("[]", { headers: { "Content-Type": "application/json; charset=utf-8" } });
        }
      })
    );
    return;
  }

  // 4. 國土測繪與 OpenStreetMap 圖磚：Cache-First 並控管快取上限
  if (url.hostname.includes("wmts.nlsc.gov.tw") || url.hostname.includes("tile.openstreetmap.org")) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res.ok) {
            cache.put(req, res.clone());
            trimCache(TILE_CACHE, 600);
          }
          return res;
        } catch (_) {
          return new Response("", { status: 504 });
        }
      })
    );
    return;
  }

  // 5. 其餘靜態資源：Cache-First 搭配背景更新
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res.ok && (url.origin === self.location.origin || url.hostname.includes("unpkg.com"))) {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await cache.delete(keys[0]);
  }
}
