// Persistent 2-Tier Audio Cache (L1 in-memory ObjectURL Map + L2 IndexedDB ArrayBuffer store)
// Shared across VoiceTeacherView, AgentModeOverlay, and RevisionView.
// Replays hit in <50ms at 0 API cost even after browser reload!

const DB_NAME = 'kuwaiti_guru_audio_cache_v1';
const STORE_NAME = 'clips';
const DB_VERSION = 1;
const MAX_L1_ENTRIES = 60;
const MAX_L2_ENTRIES = 80;
const MAX_L2_BYTES = 25 * 1024 * 1024; // ~25 MB cap for mobile storage hygiene

const l1UrlCache = new Map(); // key -> { url, size, lastUsedAt }
let dbPromise = null;
let idbUnavailable = false;

function normalizeForHash(text = '') {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 700);
}

/**
 * Fast deterministic 32-bit FNV-1a hash (hex) for compact cache keys.
 */
export function hashAudioText(text = '') {
  const s = normalizeForHash(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function buildAudioCacheKey({
  ttsModel = 'gemini-3.8-flash-tts',
  voiceName = 'Charon',
  arabicOnly = false,
  text = '',
} = {}) {
  const model = String(ttsModel || 'gemini-3.8-flash-tts').trim().toLowerCase();
  const voice = String(voiceName || 'Charon').trim().toLowerCase();
  const mode = arabicOnly ? 'ar' : 'mix';
  return `${model}:${voice}:${mode}:${hashAudioText(text)}`;
}

function openDb() {
  if (idbUnavailable || typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('lastUsedAt', 'lastUsedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        idbUnavailable = true;
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      idbUnavailable = true;
      resolve(null);
    }
  });
  return dbPromise;
}

function isL1UrlReferenced(targetUrl) {
  for (const entry of l1UrlCache.values()) {
    if (entry.url === targetUrl) return true;
  }
  return false;
}

function setL1Url(key, url, size = 0) {
  const prev = l1UrlCache.get(key);
  if (prev) l1UrlCache.delete(key); // refresh LRU order
  l1UrlCache.set(key, { url, size, lastUsedAt: Date.now() });
  if (prev && prev.url !== url && !isL1UrlReferenced(prev.url)) {
    try {
      URL.revokeObjectURL(prev.url);
    } catch {}
  }
  while (l1UrlCache.size > MAX_L1_ENTRIES) {
    const oldestKey = l1UrlCache.keys().next().value;
    if (!oldestKey || oldestKey === key) break;
    const oldEntry = l1UrlCache.get(oldestKey);
    l1UrlCache.delete(oldestKey);
    if (oldEntry?.url && !isL1UrlReferenced(oldEntry.url)) {
      try {
        URL.revokeObjectURL(oldEntry.url);
      } catch {}
    }
  }
}

export function getCachedAudioUrlSync(key) {
  if (!key) return '';
  const hit = l1UrlCache.get(key);
  if (!hit) return '';
  l1UrlCache.delete(key);
  hit.lastUsedAt = Date.now();
  l1UrlCache.set(key, hit);
  return hit.url;
}

/**
 * Checks L1 memory first (0ms), then L2 IndexedDB (~5-25ms across reloads!).
 */
export async function getCachedAudioUrlAsync(key) {
  if (!key) return '';
  const l1 = getCachedAudioUrlSync(key);
  if (l1) return l1;

  const db = await openDb();
  if (!db) return '';
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const row = req.result;
        if (!row?.buffer) {
          resolve('');
          return;
        }
        try {
          row.lastUsedAt = Date.now();
          store.put(row);
        } catch {}
        try {
          const blob = new Blob([row.buffer], { type: row.mimeType || 'audio/wav' });
          const url = URL.createObjectURL(blob);
          setL1Url(key, url, row.size || row.buffer.byteLength || 0);
          resolve(url);
        } catch {
          resolve('');
        }
      };
      req.onerror = () => resolve('');
    } catch {
      resolve('');
    }
  });
}

async function evictL2IfNeeded(db) {
  if (!db) return;
  try {
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        let totalBytes = rows.reduce((sum, r) => sum + (Number(r.size) || 0), 0);
        if (rows.length <= MAX_L2_ENTRIES && totalBytes <= MAX_L2_BYTES) {
          resolve();
          return;
        }
        rows.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
        let remainingCount = rows.length;
        for (const row of rows) {
          if (remainingCount <= MAX_L2_ENTRIES && totalBytes <= MAX_L2_BYTES) break;
          store.delete(row.key);
          remainingCount -= 1;
          totalBytes -= Number(row.size) || 0;
        }
        resolve();
      };
      req.onerror = () => resolve();
    });
  } catch {}
}

/**
 * Stores a synthesized WAV/audio ArrayBuffer in both L1 memory and L2 IndexedDB.
 * Returns the playable ObjectURL immediately.
 */
export async function putCachedAudioBuffer(key, arrayBuffer, mimeType = 'audio/wav') {
  if (!key || !arrayBuffer) return '';
  const buf =
    arrayBuffer instanceof ArrayBuffer
      ? arrayBuffer
      : arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);
  if (!buf || buf.byteLength < 64) return '';

  let url = '';
  try {
    const blob = new Blob([buf], { type: mimeType || 'audio/wav' });
    url = URL.createObjectURL(blob);
    setL1Url(key, url, buf.byteLength);
  } catch {
    return '';
  }

  // Persist asynchronously in IndexedDB
  const db = await openDb();
  if (db) {
    try {
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put({
          key,
          buffer: buf,
          mimeType: mimeType || 'audio/wav',
          size: buf.byteLength,
          lastUsedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      await evictL2IfNeeded(db);
    } catch {}
  }

  return url;
}

export async function getAudioCacheStats() {
  const db = await openDb();
  if (!db) {
    let bytes = 0;
    for (const e of l1UrlCache.values()) bytes += Number(e.size) || 0;
    return { count: l1UrlCache.size, bytes, persistent: false };
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const bytes = rows.reduce((sum, r) => sum + (Number(r.size) || Number(r.buffer?.byteLength) || 0), 0);
        resolve({ count: rows.length, bytes, persistent: true });
      };
      req.onerror = () => resolve({ count: l1UrlCache.size, bytes: 0, persistent: false });
    } catch {
      resolve({ count: l1UrlCache.size, bytes: 0, persistent: false });
    }
  });
}

export function revokeL1AudioUrls() {
  const unique = new Set();
  for (const e of l1UrlCache.values()) unique.add(e.url);
  l1UrlCache.clear();
  for (const url of unique) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
}

export async function clearPersistentAudioCache() {
  revokeL1AudioUrls();
  const db = await openDb();
  if (!db) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
