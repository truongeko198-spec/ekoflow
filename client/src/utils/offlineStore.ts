const DB_NAME = 'ekoflow-offline-v1';
const DB_VERSION = 2;

export interface OfflineOutboxConflict {
  status: number;
  message: string;
  at: string;
}

export interface OfflineOutboxItem {
  id?: number;
  kind: 'chat:send' | 'attendance:toggle' | 'doc:patch' | 'sheet:patch';
  channel_id?: string;
  entity_id?: string;
  payload: any;
  temp_id?: string;
  created_at: string;
  retries: number;
  conflict?: OfflineOutboxConflict;
}

// Statuses that only mean "not now": keep the item and try again on the next flush.
// 401 is here so an expired session never throws queued edits away.
export function isRetryLaterStatus(status?: number): boolean {
  return !status || status === 401 || status === 408 || status === 425 || status === 429 || status >= 500;
}

// A Doc/Sheet edit the server refused (409 changed meanwhile, 403 no longer allowed, 404 deleted,
// 400/413/422 not accepted) is never dropped: it stays in the outbox marked as a conflict until the
// user saves it as a copy or overwrites.
export function isSyncConflictStatus(kind: OfflineOutboxItem['kind'], status?: number): boolean {
  if (kind !== 'doc:patch' && kind !== 'sheet:patch') return false;
  return Number(status) >= 400 && Number(status) < 500 && !isRetryLaterStatus(status);
}

export function mergeOfflinePatchPayload(
  prevPayload: Record<string, any> | null | undefined,
  nextPayload: Record<string, any> | null | undefined,
): Record<string, any> {
  const baselineVersion =
    prevPayload?.expected_version !== undefined
      ? prevPayload.expected_version
      : nextPayload?.expected_version;
  return {
    ...(prevPayload && typeof prevPayload === 'object' ? prevPayload : {}),
    ...(nextPayload && typeof nextPayload === 'object' ? nextPayload : {}),
    ...(baselineVersion !== undefined ? { expected_version: baselineVersion } : {}),
  };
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
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs');
        if (!db.objectStoreNames.contains('sheets')) db.createObjectStore('sheets');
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

export async function saveDocsListCache(serverKey: string, docs: any[]): Promise<void> {
  const list = Array.isArray(docs) ? docs : [];
  await idbPut('kv', `docs_list:${serverKey || 'default'}`, { saved_at: Date.now(), docs: list });
}

export async function loadDocsListCache(serverKey: string): Promise<any[] | null> {
  const rec = await idbGet<{ saved_at: number; docs: any[] }>('kv', `docs_list:${serverKey || 'default'}`);
  return Array.isArray(rec?.docs) ? rec.docs : null;
}

export async function saveDocCache(serverKey: string, doc: any): Promise<void> {
  if (!doc?.id) return;
  await idbPut('docs', `${serverKey || 'default'}:${doc.id}`, { saved_at: Date.now(), doc });
}

export async function loadDocCache(serverKey: string, docId: string): Promise<any | null> {
  if (!docId) return null;
  const rec = await idbGet<{ saved_at: number; doc: any }>('docs', `${serverKey || 'default'}:${docId}`);
  return rec?.doc ?? null;
}

export async function saveSheetsListCache(serverKey: string, sheets: any[]): Promise<void> {
  const list = Array.isArray(sheets) ? sheets : [];
  await idbPut('kv', `sheets_list:${serverKey || 'default'}`, { saved_at: Date.now(), sheets: list });
}

export async function loadSheetsListCache(serverKey: string): Promise<any[] | null> {
  const rec = await idbGet<{ saved_at: number; sheets: any[] }>('kv', `sheets_list:${serverKey || 'default'}`);
  return Array.isArray(rec?.sheets) ? rec.sheets : null;
}

export async function saveSheetCache(serverKey: string, sheet: any): Promise<void> {
  if (!sheet?.id) return;
  await idbPut('sheets', `${serverKey || 'default'}:${sheet.id}`, { saved_at: Date.now(), sheet });
}

export async function loadSheetCache(serverKey: string, sheetId: string): Promise<any | null> {
  if (!sheetId) return null;
  const rec = await idbGet<{ saved_at: number; sheet: any }>('sheets', `${serverKey || 'default'}:${sheetId}`);
  return rec?.sheet ?? null;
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

export async function upsertEntityOutboxItem(
  kind: 'doc:patch' | 'sheet:patch',
  entityId: string,
  payload: Record<string, any>,
): Promise<number | null> {
  if (!entityId) return null;
  const existing = await listOutbox();
  const match = existing.find((item) => item.kind === kind && item.entity_id === entityId && item.id !== undefined);
  if (match && match.id !== undefined) {
    const merged: OfflineOutboxItem = {
      ...match,
      payload: mergeOfflinePatchPayload(match.payload, payload),
      created_at: new Date().toISOString(),
    };
    delete merged.conflict;
    await idbPut('outbox', undefined, merged);
    return match.id;
  }
  return enqueueOutbox({
    kind,
    entity_id: entityId,
    payload,
    created_at: new Date().toISOString(),
    retries: 0,
  });
}

export async function hasPendingEntityOutbox(kind: 'doc:patch' | 'sheet:patch', entityId: string): Promise<boolean> {
  if (!entityId) return false;
  const items = await listOutbox();
  return items.some((item) => item.kind === kind && item.entity_id === entityId);
}

export async function getEntityOutboxItem(
  kind: 'doc:patch' | 'sheet:patch',
  entityId: string,
): Promise<OfflineOutboxItem | null> {
  if (!entityId) return null;
  const items = await listOutbox();
  return items.find((item) => item.kind === kind && item.entity_id === entityId) || null;
}

export async function markOutboxConflict(
  id: number,
  conflict: { status: number; message: string; at?: string },
): Promise<OfflineOutboxItem | null> {
  const items = await listOutbox();
  const target = items.find((it) => it.id === id);
  if (!target) return null;
  const updated: OfflineOutboxItem = {
    ...target,
    conflict: {
      status: Number(conflict.status) || 409,
      message: String(conflict.message || ''),
      at: conflict.at || new Date().toISOString(),
    },
  };
  await idbPut('outbox', undefined, updated);
  return updated;
}

export async function processOutboxQueue(ops: {
  listItems?: () => Promise<OfflineOutboxItem[]>;
  execItem: (item: OfflineOutboxItem) => Promise<void>;
  removeItem?: (id: number) => Promise<void>;
  markConflict?: (id: number, conflict: { status: number; message: string; at?: string }) => Promise<any>;
  onConflict?: (item: OfflineOutboxItem, conflict: OfflineOutboxConflict) => void;
}): Promise<void> {
  const listFn = ops.listItems || listOutbox;
  const removeFn = ops.removeItem || removeOutbox;
  const markFn = ops.markConflict || markOutboxConflict;
  const queued = await listFn();
  for (const item of queued) {
    if (!item.id) continue;
    // Skip items awaiting user conflict resolution so auto-sync does not retry or discard them
    if (item.conflict) continue;
    try {
      await ops.execItem(item);
      await removeFn(item.id);
    } catch (err: any) {
      if (isRetryLaterStatus(err?.status)) break; // offline, signed out or server busy: keep everything
      if (isSyncConflictStatus(item.kind, err.status)) {
        const conflict: OfflineOutboxConflict = {
          status: Number(err.status),
          message: String(err?.message || `HTTP ${err.status}`),
          at: new Date().toISOString(),
        };
        await markFn(item.id, conflict);
        ops.onConflict?.(item, conflict);
        continue;
      }
      if (err.status >= 400 && err.status < 500) {
        await removeFn(item.id); // chat/attendance the server rejected for good
      }
    }
  }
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
      const stores = ['kv', 'messages', 'docs', 'sheets', 'outbox'].filter((s) => db.objectStoreNames.contains(s));
      const tx = db.transaction(stores, 'readwrite');
      for (const s of stores) tx.objectStore(s).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
