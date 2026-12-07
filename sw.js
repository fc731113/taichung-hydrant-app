/* =========================================================
 * 臺中水源查詢 PWA Service Worker (sw.js)
 * 修正重點：
 * 1. 快取名稱統一加上 tc- 前綴（tc-core / tc-data / tc-addr / tc-tiles），
 *    避免與同網域 github.io 其他縣市互相覆蓋
 * 2. activate 時自動清除舊版 water-* 快取（不誤刪其他縣市專案）
 * 3. index.html、config.json、hydrants.json、data/addr/*.json 改採
 *    Network-First (cache: 'no-store') with Cache Fallback
 * 4. 保留地圖圖磚快取（tc-tiles-v1）支援離線瀏覽
 * ========================================================= */

const CITY_PREFIX = "tc";
const LEGACY_PREFIX = "water-";

const CORE_CACHE = `${CITY_PREFIX}-core-v1`;
const DATA_CACHE = `${CITY_PREFIX}-data-v1`;
const ADDR_CACHE = `${CITY_PREFIX}-addr-v1`;
const TILE_CACHE = `${CITY_PREFIX}-tiles-v1`;
const ALLOWED_CACHES = new Set([CORE_CACHE, DATA_CACHE, ADDR_CACHE, TILE_CACHE]);

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./config.json",
  "./manifest.json",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png"
];

const PRECACHE_DATA = [
  "./data/hydrants.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CORE_CACHE).then((cache) =>
        Promise.allSettled(CORE_ASSETS.map((url) => cache.add(url)))
      ),
      caches.open(DATA_CACHE).then((cache) =>
        Promise.allSettled(PRECACHE_DATA.map((url) => cache.add(url)))
      )
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  // 僅清除臺中舊版快取（tc-* 舊版與舊命名 water-*），絕不誤刪其他縣市快取
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) =>
            (k.startsWith(`${CITY_PREFIX}-`) && !ALLOWED_CACHES.has(k)) ||
            k.startsWith(LEGACY_PREFIX)
          )
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, {
      cache: "no-store",
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function networkFirstWithFallback(request, cacheName, timeoutMs) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetchWithTimeout(request, timeoutMs);
    if (res && res.status === 200) {
      cache.put(request, res.clone()).catch(() => {});
      return res;
    }
    throw new Error(`HTTP ${res ? res.status : "ERR"}`);
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

function isMapTileRequest(url) {
  return (
    url.hostname.includes("tile.openstreetmap.org") ||
    url.hostname.includes("wmts.nlsc.gov.tw")
  );
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);

  // 1. 地圖圖磚：Cache-First（支援離線地圖瀏覽）
  if (isMapTileRequest(url)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const res = await fetch(event.request);
        if (res && (res.status === 200 || res.type === "opaque")) {
          cache.put(event.request, res.clone()).catch(() => {});
        }
        return res;
      })
    );
    return;
  }

  // 其餘外部 API（如 GAS 計數器）不介入快取
  if (url.origin !== self.location.origin) return;

  // sw.js 交由瀏覽器原生機制檢查更新
  if (url.pathname.endsWith("/sw.js")) return;

  // 2. 門牌檔：Network-First (no-store) + 離線回退
  if (url.pathname.includes("/data/addr/")) {
    event.respondWith(networkFirstWithFallback(event.request, ADDR_CACHE, 5000));
    return;
  }

  // 3. 消防栓與設定檔：Network-First (no-store) + 離線回退
  if (url.pathname.endsWith("/hydrants.json") || url.pathname.endsWith("/config.json")) {
    event.respondWith(networkFirstWithFallback(event.request, DATA_CACHE, 5000));
    return;
  }

  // 4. 頁面與 HTML：Network-First (no-store) + 離線回退
  if (event.request.mode === "navigate" || url.pathname.endsWith(".html")) {
    event.respondWith(networkFirstWithFallback(event.request, CORE_CACHE, 3500));
    return;
  }

  // 5. 靜態圖示與 manifest：Cache-First
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CORE_CACHE).then((cache) => cache.put(event.request, copy));
        }
        return res;
      });
    })
  );
});
