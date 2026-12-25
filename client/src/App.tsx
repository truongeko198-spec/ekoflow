import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { TwoFactorSetup } from './components/TwoFactorSetup';
import { messageWindowsFromPolicies } from './utils/messageWindows';
import { useTranslation } from 'react-i18next';
import { MotionConfig } from 'motion/react';
import { AlertCircle, X } from 'lucide-react';
import { api, consumeOAuthAppVerifier } from './api';
import { formatDate, formatTime } from './utils/fmt';
import { useWorkspace } from './store/useWorkspace';
import { LoginView } from './components/LoginView';
import { isPasswordResetSession, setPasswordResetSession } from './utils/passwordReset';
import { UninvitedOnboardingView } from './components/UninvitedOnboardingView';
import { AppShell } from './components/AppShell';
import { WorkspaceModal } from './components/WorkspaceModal';
import { FavoritesDrawer } from './components/FavoritesDrawer';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { PublicBaseFormPage } from './components/PublicBaseFormPage';
import { HuddleBar } from './components/HuddleBar';
import { IncomingCallModal } from './components/IncomingCallModal';
import { NotificationToastStack } from './components/NotificationToastStack';
import { WatermarkOverlay } from './components/WatermarkOverlay';
import { BillingUpgradeModal } from './components/BillingUpgradeModal';
import { ViewErrorBoundary } from './components/ViewErrorBoundary';
import { JoinInviteDialog, captureInviteFromUrl, clearPendingInvite } from './components/chat/JoinInviteDialog';
import type { EmailItem, FileRecord, NotificationItem, ReminderItem, User } from './types';

const CommandPalette = lazy(() => import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })));
const CallRoomModal = lazy(() => import('./components/CallRoomModal').then((m) => ({ default: m.CallRoomModal })));
const MediaLightbox = lazy(() => import('./components/MediaLightbox').then((m) => ({ default: m.MediaLightbox })));
const SlashSkillModal = lazy(() => import('./components/SlashSkillModal').then((m) => ({ default: m.SlashSkillModal })));

const HomeView = lazy(() => import('./views/HomeView').then((m) => ({ default: m.HomeView })));
const WorkdayView = lazy(() => import('./views/WorkdayView').then((m) => ({ default: m.WorkdayView })));
const CloudView = lazy(() => import('./views/CloudView').then((m) => ({ default: m.CloudView })));
const ChatView = lazy(() => import('./views/ChatView').then((m) => ({ default: m.ChatView })));
const MailView = lazy(() => import('./views/MailView').then((m) => ({ default: m.MailView })));
const CalendarView = lazy(() => import('./views/CalendarView').then((m) => ({ default: m.CalendarView })));
const SheetView = lazy(() => import('./views/SheetView').then((m) => ({ default: m.SheetView })));
const BaseView = lazy(() => import('./views/BaseView').then((m) => ({ default: m.BaseView })));
const TasksView = lazy(() => import('./views/TasksView').then((m) => ({ default: m.TasksView })));
const AttendanceView = lazy(() => import('./views/AttendanceView').then((m) => ({ default: m.AttendanceView })));
const DocsView = lazy(() => import('./views/DocsView').then((m) => ({ default: m.DocsView })));
const AdminView = lazy(() => import('./views/AdminView').then((m) => ({ default: m.AdminView })));
const ApprovalsView = lazy(() => import('./views/ApprovalsView').then((m) => ({ default: m.ApprovalsView })));
const GoalsView = lazy(() => import('./views/GoalsView').then((m) => ({ default: m.GoalsView })));
const MeetingsView = lazy(() => import('./views/MeetingsView').then((m) => ({ default: m.MeetingsView })));
const WorkplaceView = lazy(() => import('./views/WorkplaceView').then((m) => ({ default: m.WorkplaceView })));
const ContactsView = lazy(() => import('./views/ContactsView').then((m) => ({ default: m.ContactsView })));
const MomentsView = lazy(() => import('./views/MomentsView').then((m) => ({ default: m.MomentsView })));
const LingoView = lazy(() => import('./views/LingoView').then((m) => ({ default: m.LingoView })));

const ViewSkeleton: React.FC = () => {
  const { t } = useTranslation('shell');
  return (
    <div className="h-full w-full flex flex-col items-center justify-center gap-2.5 p-6" style={{ background: 'var(--bg-canvas)' }}>
      <div className="w-7 h-7 rounded-full border-2 border-[#0052FF]/25 border-t-[#0052FF] animate-spin" />
      <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>{t('app.loadingWorkspace')}</span>
    </div>
  );
};

export default function App() {
  const publicFormToken = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('public_form')?.trim() || '';
  }, []);
  if (publicFormToken) {
    return (
      <MotionConfig reducedMotion="user">
        <PublicBaseFormPage token={publicFormToken} />
      </MotionConfig>
    );
  }
  return <MainWorkspaceApp />;
}

function MainWorkspaceApp() {
  const { t } = useTranslation('shell');
  const { t: tAuth } = useTranslation('auth');
  const { t: tSettings } = useTranslation('settings');
  const ws = useWorkspace();
  const [pendingInvite, setPendingInvite] = useState<string | null>(() => captureInviteFromUrl());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [workspaceModalTab, setWorkspaceModalTab] = useState<'list' | 'create' | 'join'>('list');
  const [skillModalKey, setSkillModalKey] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<FileRecord | null>(null);
  const [recentEmails, setRecentEmails] = useState<EmailItem[]>([]);
  const [forceCurPw, setForceCurPw] = useState('');
  const [forceNewPw, setForceNewPw] = useState('');
  const [forceErr, setForceErr] = useState<string | null>(null);
  const [reminderOverrides, setReminderOverrides] = useState<Record<string, boolean>>({});
  const [extraReminders, setExtraReminders] = useState<ReminderItem[]>([]);
  const [quickCreateError, setQuickCreateError] = useState<string | null>(null);
  const [callRoomExpanded, setCallRoomExpanded] = useState(false);
  const [globalBillingOpen, setGlobalBillingOpen] = useState(false);
  const [authExchangeError, setAuthExchangeError] = useState<string | null>(null);
  // Đăng nhập Google cho tài khoản đã bật 2FA: giữ mã một lần (và app_verifier) để gửi lại kèm mã TOTP.
  const [oauthTotp, setOauthTotp] = useState<{ code: string; verifier?: string } | null>(null);
  const [oauthTotpCode, setOauthTotpCode] = useState('');
  const [oauthTotpBusy, setOauthTotpBusy] = useState(false);
  const runOAuthExchangeRef = useRef<(code: string, verifier?: string, totp?: string) => Promise<void>>(async () => {});
  runOAuthExchangeRef.current = async (code: string, verifier?: string, totp?: string) => {
    try {
      const res = await api.exchangeAuthCode(code, verifier, totp);
      setOauthTotp(null);
      setOauthTotpCode('');
      await ws.completeTokenLogin(res.token, res.user, Boolean(res.needs_onboarding));
    } catch (err: any) {
      if (err?.requires_2fa) {
        setOauthTotp({ code, verifier });
        if (totp) setAuthExchangeError(err?.message || null);
        return;
      }
      setOauthTotp(null);
      setAuthExchangeError(err?.message || 'OAuth exchange failed');
    }
  };
  const [pendingJumpMessage, setPendingJumpMessage] = useState<{ channelId: string; messageId: string } | null>(null);
  const [pendingOpenTaskId, setPendingOpenTaskId] = useState<string | null>(null);
  const [pendingOpenDocTarget, setPendingOpenDocTarget] = useState<{ docId: string; blockId?: string | null } | null>(null);
  const [pendingOpenApprovalId, setPendingOpenApprovalId] = useState<string | null>(null);
  const [pendingOpenEventId, setPendingOpenEventId] = useState<string | null>(null);
  const [pendingOpenEmailId, setPendingOpenEmailId] = useState<string | null>(null);
  const [pendingOpenFileId, setPendingOpenFileId] = useState<string | null>(null);
  const [homePane, setHomePane] = useState<'workday' | 'overview'>('workday');

  useEffect(() => {
    if (!ws.activeHuddle || !ws.activeHuddle.active) {
      setCallRoomExpanded(false);
    }
  }, [ws.activeHuddle]);

  useEffect(() => {
    const onHuddleExpired = (ev: Event) => {
      const detail = (ev as CustomEvent).detail || {};
      if (detail?.type !== 'huddle:expired') return;
      setCallRoomExpanded(false);
      const reason = String(detail.payload?.reason || '').trim();
      const canAgain = t('calls:canCallAgain');
      setQuickCreateError(reason ? `${reason} — ${canAgain}` : canAgain);
    };
    window.addEventListener('ekoflow:huddle-event', onHuddleExpired);
    return () => window.removeEventListener('ekoflow:huddle-event', onHuddleExpired);
  }, [t]);

  useEffect(() => {
    setReminderOverrides({});
    setExtraReminders((prev) => prev.filter((e) => !ws.reminders.some((r) => r.id === e.id)));
  }, [ws.reminders]);

  function handleOpenNotificationTarget(
    n: Partial<NotificationItem> & {
      target_tab?: any;
      target_type?: string | null;
      target_id?: string | null;
      channel_id?: string;
      meta?: Record<string, any>;
    },
  ) {
    if (n?.id) {
      ws.markNotificationRead(n.id, true);
      ws.dismissToast(n.id);
    }
    const tType = n?.target_type || '';
    const tTab = n?.target_tab;
    const tId = n?.target_id ? String(n.target_id) : '';
    const metaCh = n?.channel_id || n?.meta?.channel_id;
    const metaMsg = n?.meta?.message_id;

    if (tType === 'message' || tTab === 'chat') {
      const [cidFromId, midFromId] = tId.includes('#') ? tId.split('#') : [tId, ''];
      const targetCh = metaCh || cidFromId;
      const targetMsg = metaMsg || midFromId;
      if (targetCh) {
        ws.selectChannel(targetCh);
        if (targetMsg) setPendingJumpMessage({ channelId: targetCh, messageId: targetMsg });
      }
      ws.setActiveTab('chat');
      return;
    }
    if (tType === 'task' || tTab === 'tasks') {
      if (tId) setPendingOpenTaskId(tId);
      ws.setActiveTab('tasks');
      return;
    }
    if (tType === 'doc' || tTab === 'notes') {
      const [docId, blockId] = tId.split('#');
      if (docId) {
        setPendingOpenDocTarget({ docId, blockId: blockId || null });
      }
      ws.setActiveTab('notes');
      return;
    }
    if (tType === 'approval' || tTab === 'approvals') {
      if (tId) setPendingOpenApprovalId(tId);
      ws.setActiveTab('approvals');
      return;
    }
    if (tType === 'event' || tTab === 'calendar') {
      if (tId) setPendingOpenEventId(tId);
      ws.setActiveTab('calendar');
      return;
    }
    if (tType === 'email' || tTab === 'mail') {
      if (tId) setPendingOpenEmailId(tId);
      ws.setActiveTab('mail');
      return;
    }
    if (tType === 'file' || tTab === 'cloud') {
      if (tId) setPendingOpenFileId(tId);
      ws.setActiveTab('cloud');
      return;
    }
    if (tType === 'base_record' || tTab === 'base') {
      ws.setActiveTab('base');
      return;
    }
    if (tTab) {
      ws.setActiveTab(tTab);
    }
  }

  const openTargetRef = useRef(handleOpenNotificationTarget);
  openTargetRef.current = handleOpenNotificationTarget;
  const queuedDeepLinkRef = useRef<any>(null);

  useEffect(() => {
    const onOpenCustom = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail) openTargetRef.current(detail);
    };
    const onNavTab = (ev: Event) => {
      const tab = (ev as CustomEvent)?.detail?.tab;
      if (tab) ws.setActiveTab(tab);
    };
    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'ekoflow:open-notification' && ev.data?.payload) {
        openTargetRef.current(ev.data.payload);
      }
    };
    window.addEventListener('ekoflow:open-notification', onOpenCustom);
    window.addEventListener('ekoflow:navigate-tab', onNavTab);
    navigator.serviceWorker?.addEventListener?.('message', onSwMessage);
    const offDesktopNotif = window.ekoflowDesktop?.onOpenNotification?.((payload) => {
      if (!payload) return;
      if (ws.authenticated) openTargetRef.current(payload);
      else queuedDeepLinkRef.current = payload;
    });
    const offDeepLink = window.ekoflowDesktop?.onDeepLink?.((payload) => {
      if (!payload) return;
      if (payload.target_type === 'auth_code') {
        if (payload.auth_code) {
          setAuthExchangeError(null);
          const verifier = consumeOAuthAppVerifier();
          void runOAuthExchangeRef.current(payload.auth_code, verifier || undefined);
        } else if (payload.error) {
          setAuthExchangeError(payload.error);
        }
        return;
      }
      if (ws.authenticated) openTargetRef.current(payload);
      else queuedDeepLinkRef.current = payload;
    });
    return () => {
      window.removeEventListener('ekoflow:open-notification', onOpenCustom);
      window.removeEventListener('ekoflow:navigate-tab', onNavTab);
      navigator.serviceWorker?.removeEventListener?.('message', onSwMessage);
      offDesktopNotif?.();
      offDeepLink?.();
    };
  }, [ws.authenticated, ws.completeTokenLogin]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
    if (rawHash && (rawHash.includes('auth_code=') || rawHash.includes('auth_error='))) {
      const hp = new URLSearchParams(rawHash);
      const authCode = hp.get('auth_code');
      const authError = hp.get('auth_error');
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
      if (authError) {
        setAuthExchangeError(authError);
      } else if (authCode) {
        setAuthExchangeError(null);
        void runOAuthExchangeRef.current(authCode);
      }
    }

    window.ekoflowDesktop
      ?.consumePendingDeepLink?.()
      .then((payload) => {
        if (!payload) return;
        if (payload.target_type === 'auth_code') {
          if (payload.auth_code) {
            const verifier = consumeOAuthAppVerifier();
            void runOAuthExchangeRef.current(payload.auth_code, verifier || undefined);
          } else if (payload.error) {
            setAuthExchangeError(payload.error);
          }
          return;
        }
        if (ws.authenticated) openTargetRef.current(payload);
        else queuedDeepLinkRef.current = payload;
      })
      .catch((err: unknown) => console.warn('Failed to consume initial pending deep link:', err));
  }, []);

  useEffect(() => {
    if (!ws.authenticated) return;
    if (queuedDeepLinkRef.current) {
      const queued = queuedDeepLinkRef.current;
      queuedDeepLinkRef.current = null;
      openTargetRef.current(queued);
    }
  }, [ws.authenticated]);

  useEffect(() => {
    setReminderOverrides({});
    setExtraReminders([]);
  }, [ws.currentUserId, ws.organization?.id]);

  useEffect(() => {
    if (ws.authenticated && ws.activeTab === 'home') {
      api
        .getEmails('inbox', '', '', '', { limit: 20 })
        .then((r) => setRecentEmails(r.emails || []))
        .catch((err: unknown) => {
          console.warn('Failed to load recent emails on Home:', err);
        });
    }
  }, [ws.authenticated, ws.activeTab, ws.currentUserId]);

  useEffect(() => {
    if (ws.authenticated && ws.needsOnboarding && ws.organization) {
      setWorkspaceModalTab('create');
      setWorkspaceModalOpen(true);
    }
  }, [ws.authenticated, ws.needsOnboarding, ws.organization]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = document.activeElement as HTMLElement | null;
        const tag = el?.tagName?.toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Muted and archived chats don't count toward the badge (like Telegram); a mention in one still does.
  const unreadTotal = useMemo(
    () =>
      ws.channels.reduce((sum, c) => {
        const quiet = c.archived || c.notification_mode === 'mute';
        return sum + (quiet ? c.mention_count || 0 : c.unread_count || 0);
      }, 0),
    [ws.channels],
  );
  const unreadNotifCount = useMemo(
    () => ws.notifications.filter((n) => !n.is_read && n.type !== 'chat' && n.type !== 'mention').length,
    [ws.notifications],
  );
  const desktopBadgeCount = ws.authenticated ? unreadTotal + unreadNotifCount : 0;

  useEffect(() => {
    window.ekoflowDesktop
      ?.setBadgeCount?.(desktopBadgeCount)
      .catch((err: unknown) => console.warn('Failed to update taskbar badge count:', err));
    // Installed web app: the same number on its icon, where the browser supports it.
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!window.ekoflowDesktop && typeof nav.setAppBadge === 'function') {
      const p = desktopBadgeCount > 0 ? nav.setAppBadge(desktopBadgeCount) : nav.clearAppBadge?.();
      p?.catch?.(() => {
        /* not allowed here (e.g. not installed): ignore */
      });
    }
    // And in the browser tab title, so a background tab shows there is something new.
    const base = document.title.replace(/^\(\d+\+?\)\s*/, '');
    document.title = desktopBadgeCount > 0 ? `(${desktopBadgeCount > 99 ? '99+' : desktopBadgeCount}) ${base}` : base;
  }, [desktopBadgeCount]);
  const openTasksCount = useMemo(
    () => ws.tasks.filter((t) => t.status !== 'done').length,
    [ws.tasks],
  );

  const mergedReminders = useMemo(() => {
    const seen = new Set<string>();
    const combined: ReminderItem[] = [];
    for (const r of extraReminders) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        combined.push(r);
      }
    }
    for (const r of ws.reminders) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        combined.push(r);
      }
    }
    return combined.map((r) => ({
      ...r,
      done: reminderOverrides[r.id] !== undefined ? reminderOverrides[r.id] : Boolean(r.done),
    }));
  }, [ws.reminders, extraReminders, reminderOverrides]);

  async function handleToggleReminder(id: string, nextDone?: boolean) {
    const current = mergedReminders.find((r) => r.id === id);
    const resolvedNextDone = nextDone !== undefined ? nextDone : !Boolean(current?.done);
    const hadOverride = Object.prototype.hasOwnProperty.call(reminderOverrides, id);
    const prevOverride = reminderOverrides[id];
    setReminderOverrides((prev) => ({ ...prev, [id]: resolvedNextDone }));
    try {
      const updated = (await api.toggleReminder(id, resolvedNextDone)) as { done?: boolean } | undefined;
      if (updated && typeof updated.done === 'boolean') {
        setReminderOverrides((prev) => ({ ...prev, [id]: Boolean(updated.done) }));
      }
    } catch (err) {
      setReminderOverrides((prev) => {
        const clone = { ...prev };
        if (hadOverride) clone[id] = prevOverride;
        else delete clone[id];
        return clone;
      });
      throw err;
    }
  }

  async function handleSubmitSkill(key: string, data: any) {
    if (key === 'approve') await api.requestApprovalFlow(data);
    else if (key === 'task') await api.createTask(data);
    else if (key === 'poll') await api.createPoll(data);
    else if (key === 'standup') await api.createStandup(data);
    else if (key === 'kudos') await api.createKudos(data);
    else if (key === 'deal') await api.createDeal(data);
    else if (key === 'doc') await api.createDoc(data);
    else if (key === 'huddle') await api.startHuddle(data);
    else if (key === 'remind') {
      const created = (await api.createReminder(data)) as ReminderItem | undefined;
      if (created?.id) {
        setExtraReminders((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      }
    }
  }

  useEffect(() => {
    if (!ws.authenticated) return;
    const w = window as any;
    const preload = () => {
      void import('./views/ChatView');
      void import('./views/AttendanceView');
      void import('./views/MailView');
    };
    const handle = typeof w.requestIdleCallback === 'function'
      ? w.requestIdleCallback(preload, { timeout: 1500 })
      : window.setTimeout(preload, 1000);
    return () => {
      if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [ws.authenticated]);

  if (ws.loading) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="h-full flex flex-col items-center justify-center gap-3 studio-surface">
          <img src="/brand/ekotech-appicon-blue.svg" alt="EkoFlow" className="w-12 h-12 rounded-xl" />
          <div className="text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            {t('app.booting')}
          </div>
        </div>
      </MotionConfig>
    );
  }

  if (!ws.authenticated) {
    return (
      <MotionConfig reducedMotion="user">
        <LoginView
          onLogin={ws.login}
          onDemoSwitch={ws.demoSwitch}
          onTokenLogin={ws.completeTokenLogin}
          initialAuthError={authExchangeError}
        />
        {oauthTotp && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/50">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!oauthTotp || oauthTotpBusy) return;
                setOauthTotpBusy(true);
                setAuthExchangeError(null);
                try {
                  await runOAuthExchangeRef.current(oauthTotp.code, oauthTotp.verifier, oauthTotpCode.trim());
                } finally {
                  setOauthTotpBusy(false);
                }
              }}
              className="studio-popover w-full max-w-sm rounded-2xl p-5 space-y-3"
            >
              <h3 className="text-sm font-bold">{tAuth('oauth2fa.title')}</h3>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {tAuth('oauth2fa.description')}
              </p>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                required
                maxLength={8}
                value={oauthTotpCode}
                onChange={(e) => setOauthTotpCode(e.target.value.replace(/\s+/g, ''))}
                placeholder={tAuth('oauth2fa.placeholder')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs tracking-widest"
              />
              {authExchangeError && <div className="text-xs text-[var(--status-danger-text)]">{authExchangeError}</div>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOauthTotp(null);
                    setOauthTotpCode('');
                    setAuthExchangeError(null);
                  }}
                  className="studio-btn-secondary w-full py-2 rounded-lg text-xs cursor-pointer"
                >
                  {tAuth('oauth2fa.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={oauthTotpBusy}
                  className="studio-btn-primary w-full py-2 rounded-lg text-xs cursor-pointer"
                >
                  {tAuth('oauth2fa.submit')}
                </button>
              </div>
            </form>
          </div>
        )}
      </MotionConfig>
    );
  }

  if (ws.twoFactorPending) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="min-h-screen flex items-center justify-center p-4" style={{ background: 'var(--bg-canvas)' }}>
          <div className="studio-popover w-full max-w-md rounded-2xl p-5 space-y-4" data-testid="two-factor-gate">
            <div>
              <h2 className="text-base font-bold">{tSettings('twoFactor.gateTitle')}</h2>
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                {tSettings('twoFactor.gateBody')}
              </p>
            </div>
            <TwoFactorSetup enabled={false} required onChanged={() => ws.refreshBootstrap()} />
            <button type="button" onClick={ws.logout} className="text-xs font-semibold cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              {tSettings('twoFactor.signOut')}
            </button>
          </div>
        </div>
      </MotionConfig>
    );
  }

  if (!ws.organization && ws.organizations.length === 0) {
    return (
      <MotionConfig reducedMotion="user">
        <UninvitedOnboardingView
          user={ws.currentUser}
          onCreateOrg={ws.createOrganization}
          onJoinOrg={ws.joinOrganization}
          onAcceptInvite={ws.acceptOrgInvite}
          onRefresh={ws.refreshBootstrap}
          onLogout={ws.logout}
        />
      </MotionConfig>
    );
  }

  async function startAndOpenCall(
    channelId: string,
    title: string,
    extra?: { calendar_event_id?: string; participant_ids?: string[] },
  ) {
    setQuickCreateError(null);
    try {
      await api.startHuddle({
        channel_id: channelId || ws.activeChannelId || 'ch-general',
        title: title || t('quickCreateDefaults.meetingTitle'),
        ...(extra || {}),
      });
      setCallRoomExpanded(true);
    } catch (err: any) {
      setQuickCreateError(err?.message || t('errors.openMeetingFailed'));
    }
  }

  async function openDmWithUser(userId: string) {
    const ch = await api.createDm(userId);
    await ws.refreshChannels();
    ws.selectChannel(ch.id);
    ws.setActiveTab('chat');
    return ch;
  }

  async function handleQuickCreate(kind: 'mail' | 'sheet' | 'base' | 'doc' | 'task' | 'call') {
    setQuickCreateError(null);
    try {
      if (kind === 'call') {
        await startAndOpenCall(ws.activeChannelId, t('quickCreateDefaults.meetingTitle'));
      } else if (kind === 'mail') {
        ws.setActiveTab('mail');
      } else if (kind === 'sheet') {
        await api.createSheet({ title: t('quickCreateDefaults.sheetTitle', { date: formatDate(new Date()) }) });
        ws.setActiveTab('sheets');
      } else if (kind === 'base') {
        await api.createBaseTable({ name: t('quickCreateDefaults.baseTitle', { time: formatTime(new Date()) }) });
        ws.setActiveTab('base');
      } else if (kind === 'doc') {
        await api.createDoc({ title: t('quickCreateDefaults.docTitle'), doc_type: 'note' });
        ws.setActiveTab('notes');
      } else if (kind === 'task') {
        setSkillModalKey('task');
      }
    } catch (err: any) {
      setQuickCreateError(err?.message || t('errors.quickCreateFailed'));
    }
  }

  if (ws.activeTab === 'admin' && !ws.currentUser?.must_change_password) {
    return (
      <MotionConfig reducedMotion="user">
        <ViewErrorBoundary resetKey="admin">
        <Suspense fallback={<ViewSkeleton />}>
          <AdminView
            hasPerm={ws.hasPerm}
            getUser={ws.getUser}
            onRefreshBootstrap={ws.refreshBootstrap}
            onExitAdmin={() => ws.setActiveTab('chat')}
          />
        </Suspense>
        </ViewErrorBoundary>
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <AppShell
      activeTab={ws.activeTab}
      onTabChange={ws.setActiveTab}
      openTabs={ws.openTabs}
      onCloseTab={ws.closeOpenTab}
      theme={ws.theme}
      onToggleTheme={() => ws.setTheme(ws.theme === 'light' ? 'dark' : 'light')}
      currentUser={ws.currentUser}
      organization={ws.organization}
      organizations={ws.organizations}
      users={ws.users}
      savedAccounts={ws.savedAccounts}
      canOpenAdmin={ws.hasPerm('*') || ws.hasPerm('audit:read')}
      onDemoSwitch={ws.demoSwitch}
      onSwitchSavedAccount={ws.switchSavedAccount}
      onAddAccount={ws.addAccount}
      onProfileUpdated={(u) => ws.setCurrentUser(u)}
      onOpenWorkspaceModal={() => {
        setWorkspaceModalTab('list');
        setWorkspaceModalOpen(true);
      }}
      onLogout={ws.logout}
      onOpenSearch={() => setPaletteOpen(true)}
      onOpenFavorites={() => setFavoritesOpen(true)}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onQuickCreate={handleQuickCreate}
      unreadTotal={unreadTotal}
      unreadMailCount={ws.unreadMailCount}
      openTasksCount={openTasksCount}
      notifications={ws.notifications}
      unreadNotificationCount={ws.unreadNotificationCount}
      pendingApprovalsCount={ws.pendingApprovalsCount}
      hasActiveCall={Boolean(ws.activeHuddle?.active)}
      onMarkNotificationRead={ws.markNotificationRead}
      onSnoozeNotification={ws.snoozeNotification}
      onMarkAllNotificationsRead={ws.markAllNotificationsRead}
      onNotificationPrefsUpdated={ws.setNotificationPrefs}
      onOpenNotificationTarget={handleOpenNotificationTarget}
      wsConnected={ws.wsConnected}
      isOnline={ws.isOnline}
      outboxCount={ws.outboxCount}
    >
      <ViewErrorBoundary resetKey={ws.activeTab}>
      <Suspense fallback={<ViewSkeleton />}>
      {ws.activeTab === 'home' && homePane === 'workday' && (
        <WorkdayView
          currentUser={ws.currentUser}
          tasks={ws.tasks}
          approvals={ws.approvals}
          channels={ws.channels}
          canDecideApproval={ws.hasPerm('approval:decide')}
          onDecideApproval={async (id, status, comment) => {
            await api.decideApprovalStep(id, {
              decision: status,
              comment: comment?.trim() || (status === 'approved' ? t('approvals.defaultApproveComment') : ''),
            });
          }}
          onOpenChannel={(chId) => ws.selectChannel(chId)}
          onNavigateTab={ws.setActiveTab}
          onShowOverview={() => setHomePane('overview')}
        />
      )}
      {ws.activeTab === 'home' && homePane === 'overview' && (
        <HomeView
          currentUser={ws.currentUser}
          organizationName={ws.organization?.name}
          users={ws.users}
          channels={ws.channels}
          tasks={ws.tasks}
          docs={ws.docs}
          checkins={ws.checkins}
          approvals={ws.approvals}
          reminders={mergedReminders}
          cloudStats={ws.cloudStats}
          unreadMailCount={ws.unreadMailCount}
          recentEmails={recentEmails}
          spreadsheets={ws.spreadsheets}
          baseTables={ws.baseTables}
          canDecideApproval={ws.hasPerm('approval:decide')}
          getUser={ws.getUser}
          onNavigateTab={ws.setActiveTab}
          onOpenChannel={(chId) => ws.selectChannel(chId)}
          onToggleCheckin={async (mode) => {
            await api.toggleCheckin({ mode });
          }}
          onDecideApproval={async (id, status, comment) => {
            await api.decideApprovalStep(id, {
              decision: status,
              comment: comment?.trim() || (status === 'approved' ? t('approvals.defaultApproveComment') : ''),
            });
          }}
          onToggleTaskDone={async (task) => {
            await api.patchTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' });
          }}
          onToggleReminder={handleToggleReminder}
          onOpenSkill={(key) => setSkillModalKey(key)}
          onQuickCreate={handleQuickCreate}
          onOpenWorkday={() => setHomePane('workday')}
        />
      )}

      {ws.activeTab === 'mail' && (
        <MailView
          users={ws.users}
          currentUser={ws.currentUser}
          channels={ws.channels}
          cloudFiles={ws.cloudFiles}
          activeChannelId={ws.activeChannelId}
          initialEmailId={pendingOpenEmailId}
          onClearInitialEmailId={() => setPendingOpenEmailId(null)}
          onUnreadCountChange={ws.setUnreadMailCount}
          onNavigateTab={ws.setActiveTab}
          onPreviewFile={setPreviewFile}
        />
      )}

      {ws.activeTab === 'calendar' && (
        <CalendarView
          users={ws.users}
          channels={ws.channels}
          activeChannelId={ws.activeChannelId}
          getUser={ws.getUser}
          projects={ws.projects}
          cloudFiles={ws.cloudFiles}
          currentUserId={ws.currentUserId}
          canWriteTask={ws.hasPerm('task:write')}
          initialEventId={pendingOpenEventId}
          onClearInitialEventId={() => setPendingOpenEventId(null)}
          onStartHuddle={(channel_id, title) => {
            void startAndOpenCall(channel_id, title);
          }}
          onNavigateTab={ws.setActiveTab}
          onRefreshChannels={ws.refreshChannels}
          onOpenChannel={(chId) => {
            ws.selectChannel(chId);
            ws.setActiveTab('chat');
          }}
        />
      )}

      {ws.activeTab === 'sheets' && (
        <SheetView
          spreadsheets={ws.spreadsheets}
          users={ws.users}
          departments={ws.departments}
          activeChannelId={ws.activeChannelId}
          organization={ws.organization}
        />
      )}

      {ws.activeTab === 'base' && (
        <BaseView
          baseTables={ws.baseTables}
          users={ws.users}
          channels={ws.channels}
          activeChannelId={ws.activeChannelId}
          organization={ws.organization}
          getUser={ws.getUser}
        />
      )}

      {ws.activeTab === 'cloud' && (
        <CloudView
          folders={ws.cloudFolders}
          files={ws.cloudFiles}
          shares={ws.cloudShares}
          stats={ws.cloudStats}
          users={ws.users}
          departments={ws.departments}
          initialFileId={pendingOpenFileId}
          onClearInitialFileId={() => setPendingOpenFileId(null)}
          getUser={ws.getUser}
          hasPerm={ws.hasPerm}
          onRefresh={ws.refreshCloud}
          onPreviewFile={setPreviewFile}
          hasMoreFiles={ws.hasMoreCloudFiles}
          onLoadMoreFiles={ws.loadMoreCloudFiles}
          onLoadMatchingFiles={ws.loadCloudFilesMatching}
        />
      )}

      {ws.activeTab === 'chat' && (
        <ChatView
          messageWindows={messageWindowsFromPolicies(ws.organization?.policies as Record<string, unknown> | undefined)}
          channels={ws.channels}
          activeChannelId={ws.activeChannelId}
          onSelectChannel={ws.selectChannel}
          messages={ws.messagesByChannel[ws.activeChannelId] || []}
          users={ws.users}
          cloudFiles={ws.cloudFiles}
          docs={ws.docs}
          tasks={ws.tasks}
          approvals={ws.approvals}
          currentUserId={ws.currentUserId}
          getUser={ws.getUser}
          hasPerm={ws.hasPerm}
          skills={ws.skills}
          typingUserIds={ws.typingByChannel[ws.activeChannelId] || []}
          onSendTyping={(typing) => ws.sendTyping(ws.activeChannelId, typing)}
          onOpenSkillModal={(key) => setSkillModalKey(key)}
          onPreviewFile={setPreviewFile}
          onNavigateTab={ws.setActiveTab}
          onStartHuddle={(channel_id, title) => {
            void startAndOpenCall(channel_id, title);
          }}
          onRefreshChannels={ws.refreshChannels}
          onMarkUnread={ws.markChannelUnread}
          onReloadMessages={ws.loadMessages}
          hasMoreMessages={Boolean(ws.channelPaging[ws.activeChannelId]?.hasMore)}
          loadingOlderMessages={Boolean(ws.channelPaging[ws.activeChannelId]?.loadingMore)}
          onLoadOlderMessages={() => ws.loadOlderMessages(ws.activeChannelId)}
          onSendMessageResilient={ws.sendMessageResilient}
          activeOrgId={ws.organization?.id || ''}
          onOpenBilling={() => setGlobalBillingOpen(true)}
          draftsByChannel={ws.draftsByChannel}
          onDraftUpdated={(channelId, content) => {
            ws.setDraftsByChannel((prev) => ({ ...prev, [channelId]: content }));
            ws.setChannels((prev) =>
              prev.map((c) => (c.id === channelId ? { ...c, draft_content: content } : c)),
            );
          }}
          onMergeMessages={ws.mergeChannelMessages}
          onThreadReadLocal={(channelId, rootId) => {
            ws.setMessagesByChannel((prev) => ({
              ...prev,
              [channelId]: (prev[channelId] || []).map((m) =>
                m.id === rootId ? { ...m, thread_unread_count: 0 } : m,
              ),
            }));
            ws.setChannels((prev) =>
              prev.map((c) => (c.id === channelId ? { ...c, thread_unread_count: 0 } : c)),
            );
          }}
          onToggleSavedLocal={(channelId, msgId, saved) => {
            ws.setMessagesByChannel((prev) => ({
              ...prev,
              [channelId]: (prev[channelId] || []).map((m) =>
                m.id === msgId ? { ...m, is_saved: saved } : m,
              ),
            }));
          }}
          notificationPrefs={ws.notificationPrefs}
          onNotificationPrefsUpdated={ws.setNotificationPrefs}
          projects={ws.projects}
          pendingJumpMessageId={
            pendingJumpMessage && pendingJumpMessage.channelId === ws.activeChannelId ? pendingJumpMessage.messageId : null
          }
          onClearPendingJumpMessage={() => setPendingJumpMessage(null)}
        />
      )}

      {ws.activeTab === 'tasks' && (
        <TasksView
          tasks={ws.tasks}
          hasOlderDoneTasks={ws.hasOlderDoneTasks}
          onLoadOlderDoneTasks={ws.loadOlderDoneTasks}
          tasksMeta={ws.tasksMeta}
          loadingMoreTasks={ws.loadingMoreTasks}
          onLoadMoreTasks={ws.loadMoreTasks}
          projects={ws.projects}
          channels={ws.channels}
          cloudFiles={ws.cloudFiles}
          users={ws.users}
          currentUserId={ws.currentUserId}
          getUser={ws.getUser}
          hasPerm={ws.hasPerm}
          initialTaskId={pendingOpenTaskId}
          onClearInitialTaskId={() => setPendingOpenTaskId(null)}
          onJumpToChannel={(chId, msgId) => {
            ws.selectChannel(chId);
            ws.setActiveTab('chat');
            if (msgId) setPendingJumpMessage({ channelId: chId, messageId: msgId });
          }}
          onPreviewFile={setPreviewFile}
        />
      )}

      {ws.activeTab === 'attendance' && (
        <AttendanceView
          currentUser={ws.currentUser}
          users={ws.users}
          departments={ws.departments}
          getUser={ws.getUser}
          tasks={ws.tasks}
          approvals={ws.approvals}
          checkins={ws.checkins}
          reminders={mergedReminders}
          hasPerm={ws.hasPerm}
          onToggleCheckin={async (mode, note) => {
            await api.toggleCheckin({ mode, note });
          }}
          onRefreshBootstrap={() => ws.refreshBootstrap({ silent: true })}
          onDecideApproval={async (id, status, comment) => {
            await api.decideApprovalStep(id, {
              decision: status,
              comment: comment?.trim() || (status === 'approved' ? t('approvals.defaultApproveComment') : ''),
            });
          }}
          onToggleTaskDone={async (task) => {
            await api.patchTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' });
          }}
          onToggleReminder={handleToggleReminder}
          onNavigateTab={ws.setActiveTab}
          onOpenSkill={(key) => setSkillModalKey(key)}
        />
      )}

      {ws.activeTab === 'approvals' && (
        <ApprovalsView
          approvals={ws.approvals}
          hasOlderApprovals={ws.approvalsHasMore}
          onLoadOlderApprovals={ws.loadOlderApprovals}
          onEnsureApproval={ws.ensureApprovalLoaded}
          users={ws.users}
          cloudFiles={ws.cloudFiles}
          currentUserId={ws.currentUserId}
          activeChannelId={ws.activeChannelId}
          initialApprovalId={pendingOpenApprovalId}
          onClearInitialApprovalId={() => setPendingOpenApprovalId(null)}
          getUser={ws.getUser}
          canDecide={ws.hasPerm('approval:decide')}
          isAdmin={ws.hasPerm('*')}
          onCreated={() => ws.refreshBootstrap()}
          onRefreshChannels={ws.refreshChannels}
          onOpenChannel={(chId) => {
            ws.selectChannel(chId);
            ws.setActiveTab('chat');
          }}
        />
      )}

      {ws.activeTab === 'moments' && (
        <MomentsView currentUser={ws.currentUser} hasPerm={ws.hasPerm} />
      )}

      {ws.activeTab === 'lingo' && (
        <LingoView />
      )}

      {ws.activeTab === 'goals' && (
        <GoalsView
          tasks={ws.tasks}
          deals={ws.deals}
          users={ws.users}
          currentUserId={ws.currentUserId}
          hasPerm={ws.hasPerm}
          getUser={ws.getUser}
          onRefresh={() => ws.refreshBootstrap()}
        />
      )}

      {ws.activeTab === 'meetings' && (
        <MeetingsView
          activeHuddle={ws.activeHuddle}
          users={ws.users}
          channels={ws.channels}
          activeChannelId={ws.activeChannelId}
          currentUserId={ws.currentUserId}
          getUser={ws.getUser}
          onStartCall={startAndOpenCall}
          onJoinCall={async (id) => {
            try {
              await api.joinHuddle(id);
              setCallRoomExpanded(true);
            } catch (err: unknown) {
              setQuickCreateError(err instanceof Error ? err.message : t('errors.joinCallFailed'));
            }
          }}
          onOpenCallRoom={() => setCallRoomExpanded(true)}
          onNavigateTab={ws.setActiveTab}
        />
      )}

      {ws.activeTab === 'workplace' && (
        <WorkplaceView
          currentUser={ws.currentUser}
          organizationName={ws.organization?.name}
          canOpenAdmin={ws.hasPerm('*') || ws.hasPerm('audit:read')}
          pendingApprovalsCount={ws.pendingApprovalsCount}
          unreadMailCount={ws.unreadMailCount}
          onNavigateTab={ws.setActiveTab}
          onOpenSkill={(key) => setSkillModalKey(key)}
          onOpenEkobot={async () => {
            try {
              const ch = await api.createDm('u-ekobot');
              await ws.refreshChannels();
              ws.selectChannel(ch.id);
              ws.setActiveTab('chat');
            } catch {
              ws.setActiveTab('chat');
            }
          }}
          onStartQuickCall={() => {
            void startAndOpenCall(ws.activeChannelId, t('quickCreateDefaults.meetingTitle'));
          }}
        />
      )}

      {ws.activeTab === 'contacts' && (
        <ContactsView
          users={ws.users}
          departments={ws.departments}
          channels={ws.channels}
          currentUserId={ws.currentUserId}
          onStartDm={async (uid) => {
            await openDmWithUser(uid);
          }}
          onStartCallWithUser={async (user: User) => {
            const ch = await openDmWithUser(user.id);
            await startAndOpenCall(ch.id, t('quickCreateDefaults.callWithUser', { name: user.name }), {
              participant_ids: [user.id],
            });
          }}
          onNavigateTab={ws.setActiveTab}
        />
      )}

      <WatermarkOverlay
        userName={ws.currentUser?.name || ''}
        userEmail={ws.currentUser?.email || ''}
        orgName={ws.organization?.name}
        enabled={Boolean(ws.organization?.policies?.watermark_enabled)}
      />

      {ws.activeTab === 'notes' && (
        <DocsView
          docs={ws.docs}
          cloudFiles={ws.cloudFiles}
          baseTables={ws.baseTables}
          users={ws.users}
          departments={ws.departments}
          tasks={ws.tasks}
          activeChannelId={ws.activeChannelId}
          organization={ws.organization}
          getUser={ws.getUser}
          hasPerm={ws.hasPerm}
          onPreviewFile={setPreviewFile}
          onNavigateTab={ws.setActiveTab}
          onQuickCreate={handleQuickCreate}
          pendingDocTarget={pendingOpenDocTarget}
          onConsumedDocTarget={() => setPendingOpenDocTarget(null)}
        />
      )}

      <Suspense fallback={null}>
      {ws.authenticated && pendingInvite && (
        <JoinInviteDialog
          code={pendingInvite}
          onClose={() => {
            clearPendingInvite();
            setPendingInvite(null);
          }}
          onSwitchOrg={async (orgId) => {
            await ws.switchOrganization(orgId);
          }}
          onOpenChannel={async (chId) => {
            await ws.refreshChannels();
            ws.selectChannel(chId);
            ws.setActiveTab('chat');
          }}
        />
      )}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelectChannel={(id) => ws.selectChannel(id)}
        onNavigateTab={ws.setActiveTab}
        onOpenTarget={(item) => handleOpenNotificationTarget({
          target_type: item.type,
          target_tab: item.target_tab,
          target_id: item.target_id || item.id,
          channel_id: item.channel_id,
          meta: item.channel_id ? { channel_id: item.channel_id, message_id: item.id } : undefined,
        })}
      />

      <FavoritesDrawer
        open={favoritesOpen}
        onClose={() => setFavoritesOpen(false)}
        onNavigateTab={ws.setActiveTab}
      />

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <SlashSkillModal
        skillKey={skillModalKey}
        onClose={() => setSkillModalKey(null)}
        currentUserId={ws.currentUserId}
        activeChannelId={ws.activeChannelId}
        users={ws.users}
        channels={ws.channels}
        onSubmitSkill={handleSubmitSkill}
      />

      <CallRoomModal
        open={Boolean(callRoomExpanded && ws.activeHuddle?.active)}
        huddle={ws.activeHuddle}
        users={ws.users}
        currentUserId={ws.currentUserId}
        getUser={ws.getUser}
        onMinimize={() => setCallRoomExpanded(false)}
        onLeave={async (id) => {
          setCallRoomExpanded(false);
          await api.leaveHuddle(id);
        }}
        onEnd={async (id, duration_text) => {
          setCallRoomExpanded(false);
          await api.endHuddle(id, { post_summary: true, duration_text });
        }}
        onOpenDocs={() => ws.setActiveTab('notes')}
      />
      </Suspense>

      <HuddleBar
        huddle={ws.activeHuddle}
        currentUserId={ws.currentUserId}
        getUser={ws.getUser}
        hidden={callRoomExpanded}
        onExpand={() => setCallRoomExpanded(true)}
        onJoin={async (id) => {
          try {
            await api.joinHuddle(id);
            setCallRoomExpanded(true);
          } catch (err: unknown) {
            setQuickCreateError(err instanceof Error ? err.message : t('errors.joinCallFailed'));
          }
        }}
        onEnd={(id, duration_text) => api.endHuddle(id, { post_summary: true, duration_text })}
      />

      <IncomingCallModal
        call={ws.incomingCall}
        soundEnabled={ws.notificationPrefs?.sound_enabled !== false}
        onAccept={async (call) => {
          ws.dismissIncomingCall(call.huddle_id);
          try {
            await api.joinHuddle(call.huddle_id);
            setCallRoomExpanded(true);
          } catch (err: unknown) {
            setQuickCreateError(err instanceof Error ? err.message : t('errors.joinCallFailed'));
          }
        }}
        onDecline={async (call) => {
          ws.dismissIncomingCall(call.huddle_id);
          try {
            await api.declineHuddle(call.huddle_id);
          } catch (err: unknown) {
            setQuickCreateError(err instanceof Error ? err.message : t('errors.declineCallFailed'));
          }
        }}
        onTimeoutDismiss={(hid) => ws.dismissIncomingCall(hid)}
      />

      <NotificationToastStack
        toasts={ws.liveToasts}
        onOpen={handleOpenNotificationTarget}
        onDismiss={ws.dismissToast}
      />

      <Suspense fallback={null}>
        <MediaLightbox file={previewFile} onClose={() => setPreviewFile(null)} />
      </Suspense>

      {quickCreateError && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-[80] max-w-sm flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--danger)]/25 shadow-[var(--shadow-popover)]"
        >
          <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="flex-1">{quickCreateError}</span>
          <button
            type="button"
            onClick={() => setQuickCreateError(null)}
            aria-label={t('errors.dismissAlert')}
            className="p-1 rounded hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>
      )}

      <WorkspaceModal
        open={workspaceModalOpen}
        onClose={() => {
          setWorkspaceModalOpen(false);
          ws.setNeedsOnboarding(false);
        }}
        currentOrg={ws.organization}
        organizations={ws.organizations}
        initialTab={workspaceModalTab}
        onSwitchOrg={ws.switchOrganization}
        onCreateOrg={ws.createOrganization}
        onJoinOrg={ws.joinOrganization}
          onAcceptInvite={ws.acceptOrgInvite}
        email={ws.currentUser?.email}
        emailVerified={ws.currentUser ? ws.currentUser.email_verified !== false : undefined}
        onEmailVerified={() => ws.refreshBootstrap({ silent: true })}
      />

      <BillingUpgradeModal
        open={globalBillingOpen}
        onClose={() => setGlobalBillingOpen(false)}
        onUpgraded={ws.refreshBootstrap}
      />

      {ws.currentUser?.must_change_password && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/60">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setForceErr(null);
              try {
                await api.changePassword(isPasswordResetSession() ? '' : forceCurPw, forceNewPw);
                setPasswordResetSession(false);
                setForceCurPw('');
                setForceNewPw('');
                await ws.refreshBootstrap();
              } catch (err: any) {
                setForceErr(err?.message || t('forcePassword.errorFallback'));
              }
            }}
            className="studio-popover w-full max-w-sm rounded-2xl p-5 space-y-3"
          >
            <h3 className="text-sm font-bold">{t('forcePassword.title')}</h3>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {isPasswordResetSession() ? t('forcePassword.resetDescription') : t('forcePassword.description')}
            </p>
            {!isPasswordResetSession() && (
              <input
                type="password"
                required
                value={forceCurPw}
                onChange={(e) => setForceCurPw(e.target.value)}
                placeholder={t('forcePassword.currentPlaceholder')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              />
            )}
            <input
              type="password"
              required
              minLength={6}
              value={forceNewPw}
              onChange={(e) => setForceNewPw(e.target.value)}
              placeholder={t('forcePassword.newPlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            {forceErr && <div className="text-xs text-[var(--status-danger-text)]">{forceErr}</div>}
            <button type="submit" className="studio-btn-primary w-full py-2 rounded-lg text-xs cursor-pointer">
              {t('forcePassword.submit')}
            </button>
          </form>
        </div>
      )}
      </Suspense>
      </ViewErrorBoundary>
    </AppShell>
    </MotionConfig>
  );
}
