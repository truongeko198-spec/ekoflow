import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearOfflineCaches,
  countOutbox,
  getEntityOutboxItem,
  hasPendingEntityOutbox,
  listOutbox,
  loadDocCache,
  loadDocsListCache,
  loadSheetCache,
  loadSheetsListCache,
  markOutboxConflict,
  mergeOfflinePatchPayload,
  processOutboxQueue,
  removeOutbox,
  saveDocCache,
  saveDocsListCache,
  saveSheetCache,
  saveSheetsListCache,
  upsertEntityOutboxItem,
} from './offlineStore.ts';

function installMockIndexedDB() {
  const stores = new Map<string, Map<any, any>>();
  const storeOptions = new Map<string, { keyPath?: string; autoIncrement?: boolean }>();
  let autoId = 1;

  const makeObjectStoreNames = () => ({
    contains: (name: string) => stores.has(name),
  });

  const makeTx = () => {
    const tx: any = {
      oncomplete: null as null | (() => void),
      onerror: null as null | (() => void),
      objectStore: (name: string) => {
        const data = stores.get(name)!;
        const opts = storeOptions.get(name) || {};
        const wrapReq = (fn: () => any) => {
          const req: any = { result: undefined, onsuccess: null, onerror: null };
          queueMicrotask(() => {
            try {
              req.result = fn();
              req.onsuccess?.();
              tx.oncomplete?.();
            } catch {
              req.onerror?.();
              tx.onerror?.();
            }
          });
          return req;
        };
        return {
          get: (k: any) => wrapReq(() => data.get(k)),
          getAll: () => wrapReq(() => Array.from(data.values())),
          put: (v: any, k?: any) =>
            wrapReq(() => {
              const finalKey = k !== undefined ? k : opts.keyPath ? v[opts.keyPath] : undefined;
              data.set(finalKey, structuredClone(v));
              return finalKey;
            }),
          add: (v: any) =>
            wrapReq(() => {
              const id = opts.autoIncrement ? autoId++ : undefined;
              const rec = opts.keyPath && id !== undefined ? { ...structuredClone(v), [opts.keyPath]: id } : structuredClone(v);
              data.set(id, rec);
              return id;
            }),
          delete: (k: any) => wrapReq(() => data.delete(k)),
          clear: () => wrapReq(() => data.clear()),
        };
      },
    };
    return tx;
  };

  const dbObj: any = {
    get objectStoreNames() {
      return makeObjectStoreNames();
    },
    createObjectStore: (name: string, opts?: { keyPath?: string; autoIncrement?: boolean }) => {
      if (!stores.has(name)) stores.set(name, new Map());
      if (opts) storeOptions.set(name, opts);
      return {};
    },
    transaction: () => makeTx(),
  };

  (globalThis as any).indexedDB = {
    open: () => {
      const req: any = { result: dbObj, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

test('mergeOfflinePatchPayload merges title and sequential payload updates', () => {
  const m1 = mergeOfflinePatchPayload({ title: 'T1', blocks: [{ id: '1', type: 'p', text: 'a' }] }, { title: 'T2' });
  assert.equal(m1.title, 'T2');
  assert.equal(m1.blocks[0].text, 'a');

  const m2 = mergeOfflinePatchPayload(m1, { blocks: [{ id: '1', type: 'p', text: 'ab' }] });
  assert.equal(m2.title, 'T2');
  assert.equal(m2.blocks[0].text, 'ab');
});

test('offlineStore persists Docs and Sheets caches, coalesces entity outbox patches, and clears cleanly', async () => {
  installMockIndexedDB();

  await saveDocsListCache('srv1', [{ id: 'doc-1', title: 'Offline Spec' }]);
  await saveDocCache('srv1', { id: 'doc-1', title: 'Offline Spec', blocks: [{ id: 'b1', type: 'p', text: 'Cached' }] });
  const loadedDocsList = await loadDocsListCache('srv1');
  const loadedDoc = await loadDocCache('srv1', 'doc-1');
  assert.equal(loadedDocsList?.length, 1);
  assert.equal(loadedDoc?.blocks?.[0]?.text, 'Cached');

  await saveSheetsListCache('srv1', [{ id: 'sheet-1', title: 'Offline Budget' }]);
  await saveSheetCache('srv1', { id: 'sheet-1', title: 'Offline Budget', tabs: [{ id: 't1', name: 'Tab1', cells: { A1: { v: '42' } } }] });
  const loadedSheetsList = await loadSheetsListCache('srv1');
  const loadedSheet = await loadSheetCache('srv1', 'sheet-1');
  assert.equal(loadedSheetsList?.length, 1);
  assert.equal(loadedSheet?.tabs?.[0]?.cells?.A1?.v, '42');

  // Coalesce sequential patches for same doc & sheet
  const outId1 = await upsertEntityOutboxItem('doc:patch', 'doc-1', { title: 'Edited Title' });
  const outId2 = await upsertEntityOutboxItem('doc:patch', 'doc-1', { blocks: [{ id: 'b1', type: 'p', text: 'Updated offline' }] });
  assert.equal(outId1, outId2);
  await upsertEntityOutboxItem('sheet:patch', 'sheet-1', { title: 'Budget v2', tabs: [] });

  assert.equal(await hasPendingEntityOutbox('doc:patch', 'doc-1'), true);
  assert.equal(await hasPendingEntityOutbox('sheet:patch', 'sheet-1'), true);
  assert.equal(await countOutbox(), 2);

  const items = await listOutbox();
  const docPatch = items.find((i) => i.kind === 'doc:patch' && i.entity_id === 'doc-1');
  assert.equal(docPatch?.payload?.title, 'Edited Title');
  assert.equal(docPatch?.payload?.blocks?.[0]?.text, 'Updated offline');

  if (docPatch?.id !== undefined) await removeOutbox(docPatch.id);
  assert.equal(await hasPendingEntityOutbox('doc:patch', 'doc-1'), false);
  assert.equal(await countOutbox(), 1);

  await clearOfflineCaches();
  assert.equal(await loadDocCache('srv1', 'doc-1'), null);
  assert.equal(await loadSheetCache('srv1', 'sheet-1'), null);
  assert.equal(await countOutbox(), 0);
});

test('processOutboxQueue keeps doc:patch and sheet:patch on 409/403 conflicts instead of deleting them', async () => {
  installMockIndexedDB();

  // Preserve initial baseline expected_version across sequential offline edits
  await upsertEntityOutboxItem('doc:patch', 'doc-409', { title: 'Edit 1', expected_version: 2 });
  await upsertEntityOutboxItem('doc:patch', 'doc-409', { title: 'Edit 2', expected_version: 5 });
  await upsertEntityOutboxItem('sheet:patch', 'sheet-403', { title: 'Sheet Edit', expected_version: 1 });
  await upsertEntityOutboxItem('chat:send', 'ch-bad', { content: 'bad' });

  const conflictedEvents: any[] = [];
  const attempts: string[] = [];

  await processOutboxQueue({
    execItem: async (item) => {
      attempts.push(`${item.kind}:${item.entity_id || item.channel_id}`);
      if (item.entity_id === 'doc-409') {
        throw Object.assign(new Error('Version conflict'), { status: 409 });
      }
      if (item.entity_id === 'sheet-403') {
        throw Object.assign(new Error('Forbidden'), { status: 403 });
      }
      if (item.kind === 'chat:send') {
        throw Object.assign(new Error('Bad payload'), { status: 400 });
      }
    },
    onConflict: (item, conflict) => conflictedEvents.push({ kind: item.kind, entityId: item.entity_id, conflict }),
  });

  // Both doc-409 and sheet-403 MUST stay in outbox with conflict metadata; chat 400 is dropped
  assert.equal(conflictedEvents.length, 2);
  assert.equal(await countOutbox(), 2);

  const docItem = await getEntityOutboxItem('doc:patch', 'doc-409');
  assert.equal(docItem?.payload?.title, 'Edit 2');
  assert.equal(docItem?.payload?.expected_version, 2);
  assert.equal(docItem?.conflict?.status, 409);

  const sheetItem = await getEntityOutboxItem('sheet:patch', 'sheet-403');
  assert.equal(sheetItem?.conflict?.status, 403);

  // Subsequent auto-flush skips already-conflicted items instead of dropping or retrying them
  const secondAttempts: string[] = [];
  await processOutboxQueue({
    execItem: async (item) => {
      secondAttempts.push(`${item.kind}:${item.entity_id}`);
    },
  });
  assert.deepEqual(secondAttempts, []);
  assert.equal(await countOutbox(), 2);

  // Explicit user resolution (e.g. save as copy / overwrite) removes the outbox item cleanly
  if (docItem?.id) await removeOutbox(docItem.id);
  if (sheetItem?.id) await removeOutbox(sheetItem.id);
  assert.equal(await countOutbox(), 0);
  void markOutboxConflict;
});

test('processOutboxQueue never drops offline Doc/Sheet edits: 404/413 become conflicts, 401 keeps the whole queue', async () => {
  installMockIndexedDB();

  await upsertEntityOutboxItem('doc:patch', 'doc-deleted', { title: 'Offline title', expected_version: 3 });
  await upsertEntityOutboxItem('sheet:patch', 'sheet-big', { title: 'Huge paste', expected_version: 1 });

  const conflicts: any[] = [];
  await processOutboxQueue({
    execItem: async (item) => {
      if (item.entity_id === 'doc-deleted') throw Object.assign(new Error('Not found'), { status: 404 });
      if (item.entity_id === 'sheet-big') throw Object.assign(new Error('Too large'), { status: 413 });
    },
    onConflict: (item, conflict) => conflicts.push({ id: item.entity_id, status: conflict.status }),
  });
  assert.deepEqual(
    conflicts.sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: 'doc-deleted', status: 404 },
      { id: 'sheet-big', status: 413 },
    ],
  );
  assert.equal(await countOutbox(), 2);
  assert.equal((await getEntityOutboxItem('doc:patch', 'doc-deleted'))?.payload?.title, 'Offline title');
  assert.equal((await getEntityOutboxItem('doc:patch', 'doc-deleted'))?.conflict?.status, 404);

  // Expired session: nothing is removed or marked, the flush just stops and tries again later.
  installMockIndexedDB();
  await upsertEntityOutboxItem('doc:patch', 'doc-a', { title: 'A', expected_version: 1 });
  await upsertEntityOutboxItem('sheet:patch', 'sheet-b', { title: 'B', expected_version: 1 });
  let calls = 0;
  await processOutboxQueue({
    execItem: async () => {
      calls += 1;
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    },
  });
  assert.equal(calls, 1, 'stops at the first 401');
  assert.equal(await countOutbox(), 2);
  assert.equal((await getEntityOutboxItem('doc:patch', 'doc-a'))?.conflict, undefined);
  assert.equal((await getEntityOutboxItem('sheet:patch', 'sheet-b'))?.conflict, undefined);
});
