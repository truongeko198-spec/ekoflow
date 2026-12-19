import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';

export interface PresenceInfo {
  user_id: string;
  online: boolean;
  last_seen_at: string | null;
  hidden?: boolean;
}

// One shared table of who is online, fed by fetches and live 'presence:update' events.
const table = new Map<string, PresenceInfo>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  listeners.forEach((l) => l());
}

export function applyPresence(items: PresenceInfo[]) {
  let changed = false;
  for (const p of items || []) {
    if (!p?.user_id) continue;
    table.set(p.user_id, { ...(table.get(p.user_id) || {}), ...p });
    changed = true;
  }
  if (changed) emit();
}

const pending = new Set<string>();
const fetchedAt = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

function requestPresence(ids: string[], force = false) {
  const now = Date.now();
  for (const id of ids) {
    if (id && (force || now - (fetchedAt.get(id) || 0) > 60_000)) pending.add(id);
  }
  if (!pending.size || timer) return;
  timer = setTimeout(async () => {
    timer = null;
    const batch = [...pending].slice(0, 200);
    batch.forEach((id) => {
      pending.delete(id);
      fetchedAt.set(id, Date.now());
    });
    try {
      const r = await api.getPresence(batch);
      applyPresence(r.items || []);
    } catch {
      /* presence is a nicety: ignore network errors */
    }
    if (pending.size) requestPresence([]);
  }, 60);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Live presence for the given people. Refreshes about once a minute while shown. */
export function usePresence(ids: Array<string | null | undefined>): Map<string, PresenceInfo> {
  const key = [...new Set(ids.filter(Boolean) as string[])].sort().join(',');
  useEffect(() => {
    if (!key) return;
    const list = key.split(',');
    requestPresence(list);
    const iv = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') requestPresence(list, true);
    }, 60_000);
    return () => clearInterval(iv);
  }, [key]);
  useSyncExternalStore(subscribe, () => version);
  return table;
}

export type PresenceKind =
  | { kind: 'hidden' | 'online' | 'justNow' | 'longAgo' }
  | { kind: 'minutes' | 'hours' | 'days'; n: number };

/** What to say about a person's activity, or null when there is nothing to show. */
export function presenceKind(p: PresenceInfo | undefined, now = Date.now()): PresenceKind | null {
  if (!p) return null;
  if (p.hidden) return { kind: 'hidden' };
  if (p.online) return { kind: 'online' };
  if (!p.last_seen_at) return null;
  const mins = Math.max(0, Math.floor((now - Date.parse(p.last_seen_at)) / 60_000));
  if (mins < 1) return { kind: 'justNow' };
  if (mins < 60) return { kind: 'minutes', n: mins };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { kind: 'hours', n: hours };
  const days = Math.floor(hours / 24);
  if (days < 7) return { kind: 'days', n: days };
  return { kind: 'longAgo' };
}
