const CACHE_VERSION = "tabinote-v2.0.0";
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const API_CACHE = `${CACHE_VERSION}-api`;

// 核心靜態資源（使用逐筆容錯快取，避免開發分批上傳期間安裝失敗）
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/theme.css",
  "./js/config.js",
  "./js/supabase-client.js",
  "./js/store.js",
  "./js/app.js",
  "./js/modules/itinerary.js",
  "./js/modules/expenses.js",
  "./js/modules/logistics.js",
  "./js/modules/collab.js",
  "./js/modules/ai.js",
  "./js/modules/system.js",
  "./js/modules/export-image.js",
  "./apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(async (cache) => {
      await Promise.allSettled(
        CORE_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => null)
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => !key.startsWith(CACHE_VERSION))
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// 支援頁面通知更新或登出時清空個人 API 快取
self.addEventListener("message", (event) => {
  const type = event.data?.type;
  if (type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (type === "CLEAR_USER_CACHE") {
    event.waitUntil(caches.delete(API_CACHE));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 略過非 http/https 協定（如 chrome-extension）
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // 1. Supabase Auth 與 Edge Functions：絕不快取，離線時明確回報錯誤
  if (url.pathname.includes("/auth/v1/") || url.pathname.includes("/functions/v1/")) {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(
          JSON.stringify({
            error: "目前處於離線模式，無法執行登入、AI、備份或協作寫入操作，請於網路恢復後重試。",
            offline: true
          }),
          { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
        )
      )
    );
    return;
  }

  // 2. 非 GET 寫入請求（POST / PATCH / PUT / DELETE）：離線時禁止假成功
  if (request.method !== "GET") {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(
          JSON.stringify({
            error: "離線模式僅支援檢視已快取資料，不支援編輯或記帳寫入。",
            offline: true
          }),
          { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
        )
      )
    );
    return;
  }

  // 3. Supabase REST 資料讀取與天氣 API：網路優先，離線時回傳最近快取供唯讀檢視
  if (url.pathname.includes("/rest/v1/") || url.hostname.includes("open-meteo.com")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(API_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return new Response(
            JSON.stringify({ error: "離線狀態且無此資料的本機快取", offline: true }),
            { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
          );
        })
    );
    return;
  }

  // 4. 頁面導覽請求：網路優先，離線退回快取的 index.html
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  // 5. 同源與外部靜態資源（CSS / JS / 字體 / 圖示）：Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && (response.ok || response.type === "opaque")) {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
