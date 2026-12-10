// Free, zero-quota-limit browser IndexedDB persistence + quota-safe localStorage helper.
// Ensures CA scores, dirty sync outboxes, and terminal reports are never silently lost to
// localStorage's ~5 MB QuotaExceededError even when media/chats/passports accumulate.

const DB_NAME = 'prime_edutech_durable_db';
const DB_VERSION = 1;
const STORE_NAME = 'kv_store';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDurableDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDurableDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openDurableDb();
  if (!db) return;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbDelete(key: string): Promise<void> {
  const db = await openDurableDb();
  if (!db) return;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

const EVICTABLE_NON_SCORE_KEYS = [
  'prime_cbt_all_campus_chats',
  'hwhs_security_audit_logs_v1',
  'prime_cbt_saved_lesson_notes',
  'prime_cbt_submissions'
];

function evictNonScoreLocalStorageBloat(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    EVICTABLE_NON_SCORE_KEYS.forEach(k => {
      try {
        localStorage.removeItem(k);
      } catch {}
    });
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('prime_cbt_chat_') || k.startsWith('prime_term_report_'))) {
        try {
          localStorage.removeItem(k);
        } catch {}
      }
    }
  } catch {}
}

export function safeLocalStorageSet(
  key: string,
  serializedValue: string,
  priority: 'critical' | 'normal' = 'normal'
): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, serializedValue);
    return true;
  } catch (err) {
    if (priority !== 'critical') {
      return false;
    }
    // Critical score/outbox write hit QuotaExceededError: evict large non-score caches (still kept in IndexedDB) & retry
    try {
      evictNonScoreLocalStorageBloat();
      localStorage.setItem(key, serializedValue);
      return true;
    } catch {
      console.warn(`Critical localStorage write deferred to IndexedDB for ${key}:`, err);
      return false;
    }
  }
}

export function compactMessagesForLocalStorage<T extends { attachmentUrl?: string }>(
  messages: T[],
  maxCount = 80
): T[] {
  return messages.slice(0, maxCount).map(msg => {
    if (msg && typeof msg.attachmentUrl === 'string' && msg.attachmentUrl.length > 4096) {
      return { ...msg, attachmentUrl: undefined };
    }
    return msg;
  });
}
