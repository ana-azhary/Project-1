// ═══════════════════════════════════════════════════════════════════════
// BangCairoT_ POS — Service Worker v1.0
// Date: 2026-12-30
// Strategy: Cache static (network-first for API) + offline fallback
// ═══════════════════════════════════════════════════════════════════════

const CACHE_VERSION = 'bct-v1.0.0';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const API_CACHE = `${CACHE_VERSION}-api`;
const IMAGE_CACHE = `${CACHE_VERSION}-images`;

// ─── Assets ที่ cache ตอน install ───
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

// ─── API paths ที่ไม่ cache (always network) ───
const NO_CACHE_API = [
  '/api/me',
  '/api/register',
  '/api/org/migrate',
  '/api/org/request-trial',
  '/api/org/sales',      // POST checkout ต้อง online
  '/api/admin/',         // admin routes always fresh
];

// ─── API paths ที่ cache ได้ (network-first, fallback cache) ───
const CACHEABLE_API = [
  '/api/org/products',
  '/api/org/categories',
  '/api/org/countries',
  '/api/org/settings',
  '/api/org/sales',      // GET only
  '/api/org/stock/history',
  '/api/org/trash',
  '/api/org/variants',
  '/api/org/qr-config',
];

// ═══════════════════════════════════════════════════════════════════════
// INSTALL — precache static assets
// ═══════════════════════════════════════════════════════════════════════
self.addEventListener('install', (event) => {
  console.log('[SW] Install v' + CACHE_VERSION);
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then(cache => cache.addAll(PRECACHE_URLS).catch(err => {
        console.warn('[SW] Precache partial fail:', err);
      }))
      .then(() => self.skipWaiting())  // activate ทันที
  );
});

// ═══════════════════════════════════════════════════════════════════════
// ACTIVATE — clear old caches
// ═══════════════════════════════════════════════════════════════════════
self.addEventListener('activate', (event) => {
  console.log('[SW] Activate v' + CACHE_VERSION);
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys
          .filter(key => !key.startsWith(CACHE_VERSION))
          .map(key => {
            console.log('[SW] Delete old cache:', key);
            return caches.delete(key);
          })
      );
    }).then(() => self.clients.claim())  // ควบคุม clients ทันที
  );
});

// ═══════════════════════════════════════════════════════════════════════
// FETCH — route requests
// ═══════════════════════════════════════════════════════════════════════
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET (POST/PATCH/DELETE ต้อง online เสมอ)
  if (request.method !== 'GET') {
    return; // ปล่อยผ่าน → browser จัดการ
  }

  // Skip cross-origin (Firebase, Google Fonts, Worker)
  // → ปล่อย browser จัดการ
  if (url.origin !== self.location.origin) {
    return;
  }

  // Skip chrome-extension, devtools
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }

  // ─── API calls ───
  if (url.pathname.startsWith('/api/')) {
    // Always network (no cache)
    if (NO_CACHE_API.some(p => url.pathname.startsWith(p))) {
      event.respondWith(networkOnly(request));
      return;
    }
    // Network-first with cache fallback
    if (CACHEABLE_API.some(p => url.pathname.startsWith(p))) {
      event.respondWith(networkFirst(request, API_CACHE));
      return;
    }
    // Default API → network only
    event.respondWith(networkOnly(request));
    return;
  }

  // ─── Images ───
  if (request.destination === 'image' ||
      /\.(png|jpg|jpeg|gif|webp|svg|ico)$/i.test(url.pathname)) {
    event.respondWith(cacheFirst(request, IMAGE_CACHE));
    return;
  }

  // ─── Fonts (Google Fonts etc.) — cross-origin ถูก skip ไปแล้ว ───

  // ─── HTML / JS / CSS / Manifest → network-first ───
  event.respondWith(networkFirst(request, STATIC_CACHE));
});

// ═══════════════════════════════════════════════════════════════════════
// STRATEGIES
// ═══════════════════════════════════════════════════════════════════════

// ─── Network only (always fresh, no cache) ───
async function networkOnly(request) {
  try {
    return await fetch(request);
  } catch (err) {
    // Return offline JSON for API
    return new Response(JSON.stringify({
      error: 'offline',
      message: 'ไม่มีการเชื่อมต่ออินเทอร์เน็ต',
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// ─── Cache first (images — rarely change) ───
async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Return placeholder for image
    if (request.destination === 'image') {
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect fill="#e4e4e7" width="100" height="100"/><text x="50" y="50" text-anchor="middle" fill="#a1a1aa" font-size="12">No Image</text></svg>',
        { headers: { 'Content-Type': 'image/svg+xml' } }
      );
    }
    throw err;
  }
}

// ─── Network first (HTML/JS/CSS/API — fresh preferred, cache fallback) ───
async function networkFirst(request, cacheName) {
  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      // Cache successful response
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Offline → try cache
    const cached = await caches.match(request);
    if (cached) {
      console.log('[SW] Offline — serving from cache:', request.url);
      return cached;
    }

    // No cache → offline response
    if (request.destination === 'document') {
      // HTML page → return offline page
      return new Response(`
        <!DOCTYPE html>
        <html lang="th">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>ออฟไลน์ — BangCairoT_ POS</title>
          <style>
            body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 2rem; display: flex; align-items: center; justify-content: center; min-height: 100vh; background: #0f1110; color: #f0f5f2; text-align: center; }
            .card { max-width: 400px; }
            h1 { font-size: 1.5rem; margin-bottom: 1rem; color: #2dd47e; }
            p { opacity: 0.7; line-height: 1.6; }
            button { margin-top: 1.5rem; padding: 0.75rem 1.5rem; background: #2dd47e; color: #0f1110; border: none; border-radius: 0.5rem; font-weight: 600; cursor: pointer; font-size: 1rem; }
            button:active { transform: scale(0.95); }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>📡 ออฟไลน์</h1>
            <p>ไม่มีการเชื่อมต่ออินเทอร์เน็ต<br>กรุณาเชื่อมต่อเพื่อใช้งาน</p>
            <button onclick="location.reload()">ลองใหม่</button>
          </div>
        </body>
        </html>
      `, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // Other resource → 503
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════
// MESSAGE — from client (skipWaiting, clear cache, etc.)
// ═══════════════════════════════════════════════════════════════════════
self.addEventListener('message', (event) => {
  const { type } = event.data || {};

  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  }

  if (type === 'CLEAR_CACHE') {
    event.waitUntil(
      caches.keys().then(keys =>
        Promise.all(keys.map(key => caches.delete(key)))
      ).then(() => {
        event.ports[0]?.postMessage({ ok: true, cleared: true });
      })
    );
  }

  if (type === 'GET_VERSION') {
    event.ports[0]?.postMessage({ version: CACHE_VERSION });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// SYNC — background sync (optional — เพิ่มภายหลัง)
// ═══════════════════════════════════════════════════════════════════════
self.addEventListener('sync', (event) => {
  if (event.tag === 'bct-sync-queue') {
    console.log('[SW] Background sync triggered');
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then(clients => {
        clients.forEach(client => {
          client.postMessage({ type: 'TRIGGER_FLUSH_QUEUE' });
        });
      })
    );
  }
});

console.log('[SW] Loaded:', CACHE_VERSION);