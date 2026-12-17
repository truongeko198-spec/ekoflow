import { api } from '../api';
import i18next from '../i18n';

const SHARD_DB_NAME = 'ekoflow-device-shards-v1';
const SHARD_STORE = 'shards';
const NODE_MAP_KEY = 'ekoflow-device-mesh-nodes-v1';

export interface LocalShardStats {
  storageMode: 'electron-disk' | 'indexeddb-opfs';
  nodeId: string | null;
  shardCount: number;
  usedBytes: number;
  dirPath?: string;
  lastSyncedAt?: string | null;
}

function openShardDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(SHARD_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARD_STORE)) {
        db.createObjectStore(SHARD_STORE, { keyPath: 'shardId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Open shard IDB failed'));
  });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function sha256HexBuffer(buf: ArrayBuffer): Promise<string | null> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {}
  return null;
}

function getDeviceNodeMap(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NODE_MAP_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function saveDeviceNodeId(orgId: string, userId: string, nodeId: string) {
  try {
    const map = getDeviceNodeMap();
    map[`${orgId}:${userId}`] = nodeId;
    localStorage.setItem(NODE_MAP_KEY, JSON.stringify(map));
  } catch {}
}

export function getRegisteredDeviceNodeId(orgId: string, userId: string): string | null {
  const map = getDeviceNodeMap();
  return map[`${orgId}:${userId}`] || null;
}

async function writeLocalShard(shardId: string, buf: ArrayBuffer): Promise<{ sizeBytes: number; verifiedHex: string | null }> {
  if (window.ekoflowDesktop?.meshWriteShard) {
    const res = await window.ekoflowDesktop.meshWriteShard(shardId, arrayBufferToBase64(buf));
    return { sizeBytes: res.sizeBytes, verifiedHex: res.sha256 || null };
  }
  const db = await openShardDb();
  const verifiedHex = await sha256HexBuffer(buf);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SHARD_STORE, 'readwrite');
    tx.objectStore(SHARD_STORE).put({
      shardId,
      data: buf,
      sizeBytes: buf.byteLength,
      sha256: verifiedHex || shardId,
      savedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return { sizeBytes: buf.byteLength, verifiedHex };
}

export async function getLocalDeviceShardStats(orgId?: string, userId?: string): Promise<LocalShardStats> {
  const nodeId = orgId && userId ? getRegisteredDeviceNodeId(orgId, userId) : null;
  if (window.ekoflowDesktop?.meshStats) {
    try {
      const s = await window.ekoflowDesktop.meshStats();
      return {
        storageMode: 'electron-disk',
        nodeId,
        shardCount: s.shardCount,
        usedBytes: s.usedBytes,
        dirPath: s.dirPath,
      };
    } catch {}
  }
  try {
    const db = await openShardDb();
    const rows = await new Promise<any[]>((resolve, reject) => {
      const tx = db.transaction(SHARD_STORE, 'readonly');
      const req = tx.objectStore(SHARD_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const usedBytes = rows.reduce((s, r) => s + Number(r.sizeBytes || 0), 0);
    return {
      storageMode: 'indexeddb-opfs',
      nodeId,
      shardCount: rows.length,
      usedBytes,
    };
  } catch {
    return {
      storageMode: window.ekoflowDesktop?.isElectron ? 'electron-disk' : 'indexeddb-opfs',
      nodeId,
      shardCount: 0,
      usedBytes: 0,
    };
  }
}

export async function ensureAndSyncDeviceShards(params: {
  orgId: string;
  userId: string;
  userName?: string;
}): Promise<{ nodeId: string | null; synced: number }> {
  const { orgId, userId, userName } = params;
  if (!orgId || !userId || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { nodeId: null, synced: 0 };
  }

  const isElectron = Boolean(window.ekoflowDesktop?.isElectron);
  const platform: 'desktop' | 'mobile' = isElectron
    ? 'desktop'
    : /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '')
      ? 'mobile'
      : 'desktop';

  let nodeId = getRegisteredDeviceNodeId(orgId, userId);

  try {
    const topo = await api.getMeshTopology();
    const valid = (topo.nodes || []).find((n) => n.id === nodeId && !n.decommissioned_at);
    if (!valid) {
      const existingOwn = (topo.nodes || []).find(
        (n) => n.user_id === userId && n.platform === platform && !n.decommissioned_at,
      );
      if (existingOwn) {
        nodeId = existingOwn.id;
      } else {
        const memberName = userName || i18next.t('drive:deviceAgent.defaultMember');
        const label = isElectron
          ? i18next.t('drive:deviceAgent.laptopLabel', { name: memberName })
          : platform === 'mobile'
            ? i18next.t('drive:deviceAgent.phoneLabel', { name: memberName })
            : i18next.t('drive:deviceAgent.browserLabel', { name: memberName });
        const created = await api.registerMeshNode({
          device_name: label,
          platform,
          allocated_gb: platform === 'mobile' ? 8 : 32,
          endpoint_hint: isElectron ? 'electron-local-disk' : 'browser-indexeddb',
        });
        nodeId = created.id;
      }
      if (nodeId) saveDeviceNodeId(orgId, userId, nodeId);
    }

    if (!nodeId) return { nodeId: null, synced: 0 };

    const pendingRes = await api.getPendingNodeShards(nodeId);
    const items = (pendingRes.pending || []).slice(0, 8);
    let synced = 0;

    for (const item of items) {
      try {
        const buf = await api.fetchNodeShardPayload(nodeId, item.shard_id);
        const { sizeBytes, verifiedHex } = await writeLocalShard(item.shard_id, buf);
        if (verifiedHex && verifiedHex.toLowerCase() !== item.sha256.toLowerCase()) {
          continue;
        }
        await api.ackNodeShard(nodeId, item.shard_id, {
          sha256: item.sha256,
          size_bytes: sizeBytes,
        });
        synced += 1;
      } catch {
        // retry on next cycle
      }
    }

    return { nodeId, synced };
  } catch {
    return { nodeId, synced: 0 };
  }
}
