// Round 33 (B) — local cache for the SyncEngine: saved file lists and
// endpoint ETags in IndexedDB (memory fallback when IndexedDB is
// unavailable, e.g. Node tests). NEVER holds a token — only public
// repo state (lists, ETags, HEAD SHAs, timestamps). The token stays on
// the device only, in localStorage, and is never written here.
const DB_NAME = 'ghm-sync';
const DB_VERSION = 1;
const LISTS = 'lists';
const ETAGS = 'etags';
const META = 'meta';

export const CACHE_SCHEMA_VERSION = 1;

// In-memory fallback (Node tests, or a browser without IndexedDB).
const mem = new Map(); // "store:key" -> value
let idbSupported = null;

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no-indexeddb')); return; }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        for (const store of [LISTS, ETAGS, META]) {
          if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (e) { reject(e); }
  });
}

async function idbGet(store, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(store, key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put({ key, value });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function storeGet(store, key) {
  if (idbSupported !== false) {
    try {
      const v = await idbGet(store, key);
      idbSupported = true;
      return v;
    } catch {
      idbSupported = false;
    }
  }
  const m = mem.get(`${store}:${key}`);
  return m === undefined ? null : m;
}

async function storePut(store, key, value) {
  if (idbSupported !== false) {
    try {
      await idbPut(store, key, value);
      idbSupported = true;
      return;
    } catch {
      idbSupported = false;
    }
  }
  mem.set(`${store}:${key}`, value);
}

// --- Saved file lists (cache-first open) ---
export function listCacheKey(repo, branch, path) {
  return `${repo}@${branch}:${path || ''}`;
}

export async function getCachedList(repo, branch, path) {
  const v = await storeGet(LISTS, listCacheKey(repo, branch, path));
  if (!v || v.schemaVersion !== CACHE_SCHEMA_VERSION) return null;
  return v; // { entries, headSha, savedAt, schemaVersion }
}

export async function saveCachedList(repo, branch, path, entries, headSha = null) {
  await storePut(LISTS, listCacheKey(repo, branch, path), {
    entries, headSha, savedAt: Date.now(), schemaVersion: CACHE_SCHEMA_VERSION,
  });
}

// --- Endpoint ETags (conditional GETs) ---
export async function getEtag(url) {
  const v = await storeGet(ETAGS, url);
  return v && typeof v.etag === 'string' ? v : null; // { etag, savedAt }
}

export async function saveEtag(url, etag) {
  if (!etag) return;
  await storePut(ETAGS, url, { etag, savedAt: Date.now() });
}

// --- Per-repo/branch sync meta (last known HEAD, last sync time) ---
export function metaKey(repo, branch) {
  return `${repo}@${branch}`;
}

export async function getMeta(repo, branch) {
  return storeGet(META, metaKey(repo, branch));
}

export async function saveMeta(repo, branch, value) {
  await storePut(META, metaKey(repo, branch), { ...value, schemaVersion: CACHE_SCHEMA_VERSION, updatedAt: Date.now() });
}
