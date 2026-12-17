import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import i18next from '../i18n';

export interface CollabPeer {
  peerId: string;
  userId: string;
  name: string;
  color: string;
  activeId: string | null;
  activeLabel?: string | null;
}

export type CollabSyncState = 'synced' | 'saving' | 'disconnected' | 'error';

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isWsOpen(): boolean {
  return Boolean((window as any).__ekoflowWsOpen);
}

function emitWsCollab(type: string, payload: Record<string, any>): boolean {
  if (!isWsOpen()) return false;
  window.dispatchEvent(new CustomEvent('ekoflow:ws-send', { detail: { type, payload } }));
  return true;
}

export function useCollabRoom(opts: {
  roomType: 'doc' | 'sheet' | 'base';
  entityId: string | null | undefined;
  enabled?: boolean;
  onReset?: (payload: {
    title?: string | null;
    blocks?: any[];
    tabs?: any[];
    locale?: 'vi' | 'en' | string | null;
    version?: number | null;
    resetEpoch: number;
  }) => void;
}) {
  const { roomType, entityId, enabled = true, onReset } = opts;
  const [peers, setPeers] = useState<CollabPeer[]>([]);
  const [selfPeerId, setSelfPeerId] = useState<string | null>(null);
  const [deniedError, setDeniedError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<CollabSyncState>(() => (isWsOpen() ? 'synced' : 'disconnected'));
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [docGeneration, setDocGeneration] = useState(0);

  const ydocRef = useRef<Y.Doc>(new Y.Doc());
  const resetEpochRef = useRef<number>(1);
  const pendingLocalRef = useRef<boolean>(false);
  const mountedRef = useRef(true);
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;

  // Swap fresh Y.Doc whenever room identity changes
  useMemo(() => {
    try {
      ydocRef.current.destroy();
    } catch {}
    ydocRef.current = new Y.Doc();
    resetEpochRef.current = 1;
    pendingLocalRef.current = false;
  }, [roomType, entityId]);

  useEffect(() => {
    mountedRef.current = true;
    setDeniedError(null);
    setSavedVersion(null);
    setSyncState(isWsOpen() ? 'synced' : 'disconnected');
    return () => {
      mountedRef.current = false;
    };
  }, [roomType, entityId]);

  useEffect(() => {
    if (!enabled || !entityId) {
      setPeers([]);
      return;
    }

    let activeYdoc = ydocRef.current;

    const handleLocalUpdate = (update: Uint8Array, origin: any) => {
      if (origin === 'remote' || origin === 'server-reset') return;
      if (!isWsOpen()) {
        pendingLocalRef.current = true;
        setSyncState('disconnected');
        return;
      }
      setSyncState('saving');
      const sent = emitWsCollab('collab:update', {
        roomType,
        entityId,
        resetEpoch: resetEpochRef.current,
        updateB64: uint8ToBase64(update),
      });
      if (!sent) {
        pendingLocalRef.current = true;
        setSyncState('disconnected');
      }
    };

    activeYdoc.on('update', handleLocalUpdate);

    const onWsStatus = (ev: Event) => {
      const connected = Boolean((ev as CustomEvent)?.detail?.connected);
      if (!connected) {
        setSyncState('disconnected');
      } else {
        emitWsCollab('collab:join', { roomType, entityId });
      }
    };

    const onCollabEvent = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (!detail?.payload) return;
      const p = detail.payload;
      if (p.roomType !== roomType || p.entityId !== entityId) return;

      if (detail.type === 'collab:reset') {
        const nextEpoch = Number(p.resetEpoch || resetEpochRef.current + 1);
        resetEpochRef.current = nextEpoch;
        pendingLocalRef.current = false;
        activeYdoc.off('update', handleLocalUpdate);
        try {
          activeYdoc.destroy();
        } catch {}
        const fresh = new Y.Doc();
        if (typeof p.updateB64 === 'string' && p.updateB64.length > 0) {
          try {
            Y.applyUpdate(fresh, base64ToUint8(p.updateB64), 'server-reset');
          } catch {}
        }
        fresh.on('update', handleLocalUpdate);
        activeYdoc = fresh;
        ydocRef.current = fresh;
        setSyncState('synced');
        setDocGeneration((g) => g + 1);
        onResetRef.current?.({
          title: p.title,
          blocks: p.blocks,
          tabs: p.tabs,
          locale: p.locale,
          version: p.version,
          resetEpoch: nextEpoch,
        });
        return;
      }

      if (detail.type === 'collab:sync' || detail.type === 'collab:update') {
        if (p.selfPeerId) setSelfPeerId(p.selfPeerId);
        if (p.resetEpoch !== undefined) {
          resetEpochRef.current = Number(p.resetEpoch || 1);
        }
        if (typeof p.updateB64 === 'string' && p.updateB64.length > 0) {
          try {
            const bytes = base64ToUint8(p.updateB64);
            Y.applyUpdate(activeYdoc, bytes, 'remote');
          } catch {
            // ignore corrupted delta
          }
        }
        if (detail.type === 'collab:sync') {
          if (pendingLocalRef.current && isWsOpen()) {
            const fullState = Y.encodeStateAsUpdate(activeYdoc);
            emitWsCollab('collab:update', {
              roomType,
              entityId,
              resetEpoch: resetEpochRef.current,
              updateB64: uint8ToBase64(fullState),
            });
            pendingLocalRef.current = false;
            setSyncState('saving');
          } else {
            setSyncState(isWsOpen() ? 'synced' : 'disconnected');
          }
        }
      } else if (detail.type === 'collab:ack') {
        pendingLocalRef.current = false;
        setSyncState((prev) => (prev === 'disconnected' ? 'saving' : prev));
      } else if (detail.type === 'collab:saved') {
        pendingLocalRef.current = false;
        if (p.current_version) setSavedVersion(Number(p.current_version));
        setSyncState('synced');
      } else if (detail.type === 'collab:peers') {
        if (Array.isArray(p.peers)) {
          setPeers(p.peers);
        }
      } else if (detail.type === 'collab:denied') {
        setDeniedError(p.error || i18next.t('runtime:collab.denied'));
        setSyncState('error');
      }
    };

    window.addEventListener('ekoflow:collab-event', onCollabEvent);
    window.addEventListener('ekoflow:ws-status', onWsStatus);
    if (isWsOpen()) {
      emitWsCollab('collab:join', { roomType, entityId });
    } else {
      setSyncState('disconnected');
    }

    return () => {
      window.removeEventListener('ekoflow:collab-event', onCollabEvent);
      window.removeEventListener('ekoflow:ws-status', onWsStatus);
      activeYdoc.off('update', handleLocalUpdate);
      emitWsCollab('collab:leave', { roomType, entityId });
      try {
        activeYdoc.destroy();
      } catch {}
    };
  }, [roomType, entityId, enabled]);

  const setActiveCursor = useCallback(
    (activeId: string | null, activeLabel?: string) => {
      if (!enabled || !entityId) return;
      emitWsCollab('collab:awareness', { roomType, entityId, activeId, activeLabel: activeLabel || null });
    },
    [roomType, entityId, enabled],
  );

  const retrySync = useCallback(() => {
    if (!enabled || !entityId) return;
    if (!isWsOpen()) {
      window.dispatchEvent(new CustomEvent('ekoflow:ws-reconnect'));
      setSyncState('saving');
      return;
    }
    const fullState = Y.encodeStateAsUpdate(ydocRef.current);
    setSyncState('saving');
    emitWsCollab('collab:update', {
      roomType,
      entityId,
      resetEpoch: resetEpochRef.current,
      updateB64: uint8ToBase64(fullState),
    });
  }, [roomType, entityId, enabled]);

  const remotePeers = useMemo(
    () => (selfPeerId ? peers.filter((p) => p.peerId !== selfPeerId) : peers),
    [peers, selfPeerId],
  );

  return {
    ydoc: ydocRef.current,
    docGeneration,
    peers,
    remotePeers,
    setActiveCursor,
    deniedError,
    syncState,
    savedVersion,
    retrySync,
  };
}
