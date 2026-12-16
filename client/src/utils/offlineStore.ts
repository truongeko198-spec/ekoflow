const DB_NAME = 'ekoflow-offline-v1';
const DB_VERSION = 1;

export interface OfflineOutboxItem {
  id?: number;
  kind: 'chat:send' | 'attendance:toggle';
  channel_id?: string;
  payload: any;
  temp_id?: string;
  created_at: string;
  retries: number;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('messages')) db.createObjectStore('messages');
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(storeName: string, key: string | undefined, value: any): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      if (key !== undefined) store.put(value, key);
      else store.put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveBootstrapCache(serverKey: string, payload: any): Promise<void> {
  await idbPut('kv', `boot:${serverKey || 'default'}`, { saved_at: Date.now(), payload });
}

export async function loadBootstrapCache(serverKey: string): Promise<any | null> {
  const rec = await idbGet<{ saved_at: number; payload: any }>('kv', `boot:${serverKey || 'default'}`);
  return rec?.payload ?? null;
}

export async function saveChannelMessagesCache(serverKey: string, channelId: string, messages: any[]): Promise<void> {
  const trimmed = Array.isArray(messages) ? messages.slice(-120) : [];
  await idbPut('messages', `${serverKey || 'default'}:${channelId}`, { saved_at: Date.now(), messages: trimmed });
}

export async function loadChannelMessagesCache(serverKey: string, channelId: string): Promise<any[] | null> {
  const rec = await idbGet<{ saved_at: number; messages: any[] }>('messages', `${serverKey || 'default'}:${channelId}`);
  return Array.isArray(rec?.messages) ? rec.messages : null;
}

export async function enqueueOutbox(item: Omit<OfflineOutboxItem, 'id'>): Promise<number | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('outbox', 'readwrite');
      const req = tx.objectStore('outbox').add(item);
      req.onsuccess = () => resolve(Number(req.result) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function listOutbox(): Promise<OfflineOutboxItem[]> {
  const db = await openOfflineDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('outbox', 'readonly');
      const req = tx.objectStore('outbox').getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function removeOutbox(id: number): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('outbox', 'readwrite');
      tx.objectStore('outbox').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function countOutbox(): Promise<number> {
  const list = await listOutbox();
  return list.length;
}

export async function clearOfflineCaches(): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(['kv', 'messages', 'outbox'], 'readwrite');
      tx.objectStore('kv').clear();
      tx.objectStore('messages').clear();
      tx.objectStore('outbox').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
