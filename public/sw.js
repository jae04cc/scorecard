// Scorecard Service Worker
// Strategy:
//  - Navigation requests: network-first with offline fallback
//  - API GET requests: network-first (no caching — data must be fresh)
//  - Round mutations (POST/PUT/DELETE to /api/sessions/*/rounds): queue when offline
//  - Static assets (_next/static): cache-first

const CACHE = "scorecard-v3";
const OFFLINE_PAGE = "/offline.html";

// ── Install: cache offline fallback page ───────────────────────────────────
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.add(OFFLINE_PAGE))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── Background sync queue for offline round submissions ───────────────────
const SYNC_TAG = "round-queue";
const DB_NAME = "scorecard-sw";
const STORE = "pending-requests";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function queueRequest(request) {
  const body = await request.text();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).add({
      url: request.url,
      method: request.method,
      body,
      headers: Object.fromEntries(request.headers.entries()),
      timestamp: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function readQueue() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const store = db.transaction(STORE, "readonly").objectStore(STORE);
    const items = store.getAll();
    const keys = store.getAllKeys();
    keys.onsuccess = () => resolve(items.result.map((item, i) => ({ ...item, key: keys.result[i] })));
    keys.onerror = () => reject(keys.error);
  });
}

async function removeQueued(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function sessionOf(url) {
  return new URL(url).pathname.split("/")[3];
}

async function hasQueued(sessionId) {
  const queue = await readQueue().catch(() => []);
  return queue.some((item) => sessionOf(item.url) === sessionId);
}

// Statuses that say nothing about the round itself: signed out, busy, or down
const isTemporary = (status) => status === 401 || status === 408 || status === 429 || status >= 500;

// Sends queued rounds in the order they were entered. A session whose round
// can't be sent yet keeps the rest of its queue, so rounds never swap places.
async function sendQueue() {
  const waiting = new Set();
  const rejected = [];

  for (;;) {
    // Read again each time round, to pick up anything queued in the meantime
    const item = (await readQueue()).find((i) => !waiting.has(sessionOf(i.url)));
    if (!item) break;
    const res = await fetch(item.url, {
      method: item.method,
      headers: item.headers,
      body: item.body || undefined,
    }).catch(() => null);
    // A page that isn't ours (a hotel or cafe sign-in page) answers with HTML
    const isApi = !!res && (res.headers.get("content-type") || "").includes("application/json");
    if (!isApi || isTemporary(res.status)) {
      waiting.add(sessionOf(item.url));
      continue;
    }
    await removeQueued(item.key);
    const alreadyGone = item.method === "DELETE" && res.status === 404;
    if (!res.ok && !alreadyGone) {
      const body = await res.json().catch(() => ({}));
      rejected.push(body.error || `Error ${res.status}`);
    }
  }

  for (const client of await self.clients.matchAll()) {
    client.postMessage({ type: "round-queue", waiting: [...waiting], rejected });
  }
  // Failing the sync event makes the browser try again later
  if (waiting.size > 0) throw new Error("Some rounds are still waiting to be sent");
}

// One run at a time, so a round is never sent by two of them at once
let running = null;
function flushQueue() {
  running ??= sendQueue().finally(() => { running = null; });
  return running;
}

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(flushQueue());
  }
});

// Safari has no Background Sync, so pages ask for this too
self.addEventListener("message", (event) => {
  if (event.data?.type === "sync-rounds") {
    event.waitUntil(flushQueue().catch(() => {}));
  }
});

async function queueRound(request) {
  await queueRequest(request);
  if (self.registration.sync) {
    await self.registration.sync.register(SYNC_TAG).catch(() => {});
  }
  return new Response(JSON.stringify({ queued: true, offline: true }), {
    status: 202,
    headers: { "Content-Type": "application/json" },
  });
}

async function sendRound(request) {
  const sessionId = sessionOf(request.url);
  // Rounds still waiting for this session go first
  if (await hasQueued(sessionId)) {
    await flushQueue().catch(() => {});
    if (await hasQueued(sessionId)) return queueRound(request);
  }
  const copy = request.clone();
  return fetch(request).catch(() => queueRound(copy));
}

// ── Fetch handler ──────────────────────────────────────────────────────────
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Static assets: cache-first
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(request, clone));
          return res;
        });
      })
    );
    return;
  }

  // Round mutations: queue when offline
  const isRoundMutation =
    ["POST", "PUT", "DELETE"].includes(request.method) &&
    url.pathname.match(/^\/api\/sessions\/[^/]+\/rounds/);

  if (isRoundMutation) {
    event.respondWith(sendRound(request));
    return;
  }

  // Navigation: network-first, fall back to offline page
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_PAGE).then((r) => r ?? new Response("Offline", { status: 503 }))
      )
    );
    return;
  }

  // Everything else: network only
});
