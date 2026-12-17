import { api } from '../api';
import i18next from '../i18n';
import type { NotificationPreferences } from '../types';

let ringTimer: number | null = null;
let ringAudioCtx: AudioContext | null = null;
let desktopMutedUntil = 0;

export function setDesktopMutedUntil(ts: number) {
  desktopMutedUntil = Number(ts) || 0;
}

export function isDesktopMutedNow(): boolean {
  return desktopMutedUntil > Date.now();
}

function getAudioContext(): AudioContext | null {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    if (!ringAudioCtx || ringAudioCtx.state === 'closed') {
      ringAudioCtx = new Ctx();
    }
    if (ringAudioCtx.state === 'suspended') {
      ringAudioCtx.resume().catch(() => { /* Trình duyệt chưa tương tác trước khi đổ chuông */ });
    }
    return ringAudioCtx;
  } catch {
    return null;
  }
}

export function playNotificationChime(urgent = false) {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const notes = urgent ? [880, 1174.66] : [659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.09);
      gain.gain.setValueAtTime(0.001, now + idx * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.26);
    });
  } catch {}
}

function playSingleRingBurst() {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    [587.33, 783.99, 987.77].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.12);
      gain.gain.setValueAtTime(0.001, now + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.11, now + i * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.12);
      osc.stop(now + i * 0.12 + 0.38);
    });
  } catch {}
}

export function startCallRingtone() {
  stopCallRingtone();
  playSingleRingBurst();
  ringTimer = window.setInterval(playSingleRingBurst, 1900);
}

export function stopCallRingtone() {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }
}

export function isPrefsMutedNow(
  prefs: NotificationPreferences | null | undefined,
  type: string,
  urgent = false,
  userDndUntil?: string | null,
): boolean {
  if (!urgent && isDesktopMutedNow()) return true;
  if (!urgent && userDndUntil) {
    const untilMs = Date.parse(userDndUntil);
    if (!Number.isNaN(untilMs) && untilMs > Date.now()) return true;
  }
  if (!prefs) return false;
  switch (type) {
    case 'chat':
    case 'mention':
      if (prefs.mute_chat) return true;
      break;
    case 'task':
    case 'task_overdue':
    case 'task_due_soon':
      if (prefs.mute_tasks) return true;
      break;
    case 'call':
      if (prefs.mute_calls) return true;
      break;
    case 'mail':
      if (prefs.mute_mail) return true;
      break;
    case 'approval':
      if (prefs.mute_approvals) return true;
      break;
    case 'calendar':
      if (prefs.mute_calendar) return true;
      break;
  }

  if (prefs.dnd_enabled && !(urgent && !prefs.mute_calls)) {
    const now = new Date();
    const vnMs = now.getTime() + 7 * 3600_000;
    const vnDate = new Date(vnMs);
    const curMins = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
    const parseHm = (hm: string, fb: number) => {
      const m = String(hm || '').match(/^(\d{1,2}):(\d{2})$/);
      return m ? Number(m[1]) * 60 + Number(m[2]) : fb;
    };
    const s = parseHm(prefs.dnd_start, 22 * 60);
    const e = parseHm(prefs.dnd_end, 7 * 60);
    if (s === e) return true;
    if (s < e ? curMins >= s && curMins < e : curMins >= s || curMins < e) return true;
  }
  return false;
}

export function showBrowserNotificationIfHidden(opts: {
  title: string;
  body?: string;
  target_tab?: string;
  target_id?: string | null;
  target_type?: string | null;
  channel_id?: string;
  meta?: Record<string, any>;
  urgent?: boolean;
  mention?: boolean;
}) {
  try {
    const isWindowFocused = document.visibilityState === 'visible' && document.hasFocus();
    if (isWindowFocused && !opts.urgent && !opts.mention) return;

    if (window.ekoflowDesktop?.isElectron && window.ekoflowDesktop?.showNotification) {
      void window.ekoflowDesktop
        .showNotification({
          title: opts.title,
          body: opts.body || '',
          targetTab: opts.target_tab as any,
          targetId: opts.target_id,
          targetType: opts.target_type,
          channelId: opts.channel_id,
          meta: opts.meta,
          urgent: Boolean(opts.urgent),
          mention: Boolean(opts.mention),
        })
        .catch((err) => {
          console.warn('Failed to send Electron OS notification:', err);
        });
      return;
    }

    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (isWindowFocused && !opts.urgent) return;
    const n = new Notification(opts.title, {
      body: opts.body || '',
      icon: '/brand/ekotech-appicon-blue.svg',
      badge: '/brand/ekotech-appicon-blue.svg',
      requireInteraction: Boolean(opts.urgent),
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // Trình duyệt có thể chặn focus() nếu tab đang bị thu nhỏ
      }
      window.dispatchEvent(
        new CustomEvent('ekoflow:open-notification', {
          detail: {
            target_tab: opts.target_tab,
            target_id: opts.target_id,
            target_type: opts.target_type,
            channel_id: opts.channel_id,
            meta: opts.meta,
          },
        }),
      );
      n.close();
    };
  } catch (err) {
    console.warn('Failed to display system notification:', err);
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getBrowserPushStatus(): Promise<{
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  endpoint: string | null;
}> {
  const supported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;
  if (!supported) {
    return { supported: false, permission: 'unsupported', subscribed: false, endpoint: null };
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return {
      supported: true,
      permission: Notification.permission,
      subscribed: Boolean(sub),
      endpoint: sub?.endpoint || null,
    };
  } catch {
    return { supported: true, permission: Notification.permission, subscribed: false, endpoint: null };
  }
}

export async function subscribeBrowserPush(): Promise<{ ok: boolean; message: string }> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, message: i18next.t('runtime:push.unsupported') };
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, message: i18next.t('runtime:push.permissionDenied') };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return { ok: true, message: i18next.t('runtime:push.enabledBrowser') };
  }
  try {
    const { publicKey } = await api.getVapidPublicKey();
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub && publicKey) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
      });
    }
    if (sub) {
      const deviceLabel = /Mobile|Android|iPhone|iPad/i.test(navigator.userAgent)
        ? i18next.t('runtime:push.deviceMobile')
        : i18next.t('runtime:push.deviceDesktop');
      await api.subscribePush({ subscription: sub.toJSON(), device_label: deviceLabel });
    }
    return { ok: true, message: i18next.t('runtime:push.activatedBackground') };
  } catch (err: any) {
    return { ok: false, message: err?.message || i18next.t('runtime:push.subscribeFailed') };
  }
}

export async function unsubscribeBrowserPush(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => { /* Subscription push đã hết hạn ở trình duyệt */ });
        await api.unsubscribePush(endpoint).catch(() => { /* Dọn subscription phía server best-effort */ });
        return;
      }
    }
    await api.unsubscribePush().catch(() => { /* Dọn subscription phía server best-effort */ });
  } catch {}
}
