import React, { useEffect, useState } from 'react';
import { TwoFactorSetup } from './TwoFactorSetup';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import {
  User as UserIcon,
  QrCode,
  UserPlus,
  Settings,
  LogOut,
  ExternalLink,
  Pencil,
  Check,
  Plus,
  Laptop,
  KeyRound,
  Sun,
  Moon,
  Trash2,
  Copy,
  Wifi,
  WifiOff,
  ChevronDown,
  Building2,
  Bell,
  Volume2,
  Activity,
  BellOff,
  Clock,
  ShieldCheck,
  RefreshCw,
  Smartphone,
  Server,
  Globe,
} from 'lucide-react';
import {
  api,
  formatDateShort,
  formatTimeShort,
  getAuthToken,
  getDefaultServerUrl,
  getServerBaseUrl,
  probeServerHealth,
  publicUrl,
  setServerBaseUrl,
} from '../api';
import { setAppLocale, type AppLocale } from '../i18n';
import { DEFAULT_APP_TIME_ZONE, setAppTimeZone } from '../utils/fmt';
import { EKO_SPRING, MotionModal, SegmentedTabs, StatusBadge } from './ui';
import { QrCodeSvg } from './QrCodeSvg';
import { PermissionCenter } from './PermissionCenter';
import { LanguageSwitcher } from './LanguageSwitcher';
import {
  getBrowserPushStatus,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
} from '../utils/notificationEngine';
import type { NotificationPreferences, SavedAccountEntry, SystemDiagnostics, ThemeMode, User, UserSessionItem } from '../types';

interface ProfilePopoverProps {
  open: boolean;
  onClose: () => void;
  currentUser: User | null;
  orgName: string;
  users: User[];
  savedAccounts: SavedAccountEntry[];
  theme: ThemeMode;
  onToggleTheme: () => void;
  wsConnected: boolean;
  canOpenAdmin: boolean;
  onOpenAdminConsole: () => void;
  onDemoSwitch: (userId: string) => void;
  onSwitchSavedAccount: (token: string) => Promise<void>;
  onAddAccount: (email: string, password: string) => Promise<void>;
  onProfileUpdated: (user: User) => void;
  onNotificationPrefsUpdated?: (prefs: NotificationPreferences) => void;
  onOpenWorkspaceModal?: () => void;
  onLogout: () => void;
  twoFactorRequired?: boolean;
}

const DEFAULT_READY_VIBE = 'S\u1EB5n s\u00E0ng';

const STATUS_PRESET_DEFS = [
  { key: 'ready', emoji: '⚡' },
  { key: 'focus', emoji: '🎯' },
  { key: 'meeting', emoji: '📅' },
  { key: 'travel', emoji: '🚗' },
  { key: 'leave', emoji: '🌴' },
] as const;

type ActiveModal = null | 'profile' | 'qr' | 'accounts' | 'settings';

export const ProfilePopover: React.FC<ProfilePopoverProps> = ({
  twoFactorRequired = false,
  open,
  onClose,
  currentUser,
  orgName,
  users,
  savedAccounts,
  theme,
  onToggleTheme,
  wsConnected,
  canOpenAdmin,
  onOpenAdminConsole,
  onDemoSwitch,
  onSwitchSavedAccount,
  onAddAccount,
  onProfileUpdated,
  onNotificationPrefsUpdated,
  onOpenWorkspaceModal,
  onLogout,
}) => {
  const { t } = useTranslation('settings');
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [localeBusy, setLocaleBusy] = useState(false);
  const [localeErr, setLocaleErr] = useState<string | null>(null);
  const [tzBusy, setTzBusy] = useState(false);
  const [tzErr, setTzErr] = useState<string | null>(null);
  const [tzOptions] = useState<string[]>(() => {
    try {
      const list = (Intl as any).supportedValuesOf?.('timeZone') as string[] | undefined;
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {}
    return ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Sydney', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'UTC'];
  });
  const browserTimeZone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      return '';
    }
  })();
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [bioDraft, setBioDraft] = useState('');
  const [bioSavedNotice, setBioSavedNotice] = useState(false);
  const [statusPickerOpen, setStatusPickerOpen] = useState(false);

  // Profile modal fields
  const [phoneDraft, setPhoneDraft] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);

  // QR modal state
  const [qrConfirmCode, setQrConfirmCode] = useState('');
  const [qrConfirmMsg, setQrConfirmMsg] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Multi-account modal state
  const [addEmail, setAddEmail] = useState('');
  const [addPassword, setAddPassword] = useState('');
  const [addErr, setAddErr] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [qaRolesOpen, setQaRolesOpen] = useState(false);

  // Settings modal state
  const [settingsTab, setSettingsTab] = useState<
    'security' | 'devices' | 'permissions' | 'multidevice' | 'notifications' | 'appearance' | 'diagnostics'
  >('security');
  const [cleanMode, setCleanMode] = useState(false);
  const [lanInfo, setLanInfo] = useState<{ port: number; hostname?: string; lan_urls: string[] } | null>(null);
  const [selectedPairUrl, setSelectedPairUrl] = useState('');
  const [pairCopied, setPairCopied] = useState(false);
  const [serverDraft, setServerDraft] = useState(() => getServerBaseUrl());
  const [serverCheckMsg, setServerCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [desktopMode, setDesktopMode] = useState<'remote' | 'local' | null>(null);
  const [desktopDefaultUrl, setDesktopDefaultUrl] = useState(() => getDefaultServerUrl());
  const [statusDuration, setStatusDuration] = useState<number>(60);
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null);
  const [diagRttMs, setDiagRttMs] = useState<number | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [updateCheckBusy, setUpdateCheckBusy] = useState(false);
  const [updateCheckInfo, setUpdateCheckInfo] = useState<{
    currentVersion: string;
    updateAvailable: boolean;
    downloadUrl?: string | null;
    message: string;
  } | null>(null);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [autoStartSupported, setAutoStartSupported] = useState(false);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [autoStartErr, setAutoStartErr] = useState<string | null>(null);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sessions, setSessions] = useState<UserSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  // Notifications & Push preferences
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [pushStatus, setPushStatus] = useState<{ supported: boolean; permission: string; subscribed: boolean }>({
    supported: false,
    permission: 'default',
    subscribed: false,
  });
  const [pushSubCount, setPushSubCount] = useState(0);
  const [notifNotice, setNotifNotice] = useState<string | null>(null);
  const [notifBusy, setNotifBusy] = useState(false);

  async function loadNotificationSettings() {
    try {
      const [prefs, subs, status] = await Promise.all([
        api.getNotificationPrefs().catch(() => null),
        api.getPushSubscriptions().catch(() => ({ count: 0 })),
        getBrowserPushStatus(),
      ]);
      if (prefs) setNotifPrefs(prefs);
      setPushSubCount(subs?.count || 0);
      setPushStatus(status);
    } catch {}
  }

  useEffect(() => {
    if (activeModal === 'settings' && settingsTab === 'notifications') {
      loadNotificationSettings();
    }
    if (activeModal === 'settings' && settingsTab === 'diagnostics' && window.ekoflowDesktop?.getLoginItem) {
      setAutoStartErr(null);
      window.ekoflowDesktop
        .getLoginItem()
        .then((res) => {
          setAutoStartEnabled(Boolean(res?.openAtLogin));
          setAutoStartSupported(Boolean(res?.supported));
        })
        .catch((err) => {
          setAutoStartErr(err instanceof Error ? err.message : t('diagnostics.autoStartReadError'));
        });
    }
  }, [activeModal, settingsTab, t]);

  async function handleLocaleChange(next: AppLocale) {
    setAppLocale(next);
    setLocaleErr(null);
    if (!getAuthToken()) return;
    setLocaleBusy(true);
    try {
      const res = await api.updateMyLocale(next);
      if (res?.user) {
        onProfileUpdated(res.user);
      }
    } catch (err: unknown) {
      setLocaleErr(
        err instanceof Error && err.message
          ? err.message
          : t('appearance.languageUpdateError'),
      );
    } finally {
      setLocaleBusy(false);
    }
  }

  async function handleTimeZoneChange(next: string) {
    setTzErr(null);
    if (!getAuthToken()) return;
    setTzBusy(true);
    try {
      const res = await api.updateMyTimezone(next || null);
      setAppTimeZone(res?.user?.timezone);
      if (res?.user) onProfileUpdated(res.user);
    } catch (err: unknown) {
      setTzErr(err instanceof Error && err.message ? err.message : t('appearance.timezoneUpdateError'));
    } finally {
      setTzBusy(false);
    }
  }

  async function patchNotifPref(patch: Record<string, any>) {
    try {
      const updated = await api.updateNotificationPrefs(patch);
      setNotifPrefs(updated);
      onNotificationPrefsUpdated?.(updated);
    } catch {}
  }

  useEffect(() => {
    setNameDraft(currentUser?.name || '');
    setBioDraft(currentUser?.bio || '');
    setPhoneDraft(currentUser?.phone || '');
  }, [currentUser?.id, currentUser?.name, currentUser?.bio, currentUser?.phone]);
  const [showLastSeen, setShowLastSeen] = useState(currentUser?.show_last_seen !== false);
  useEffect(() => {
    setShowLastSeen(currentUser?.show_last_seen !== false);
  }, [currentUser?.id, currentUser?.show_last_seen]);

  async function saveInlineName() {
    if (!nameDraft.trim() || !currentUser || nameDraft.trim() === currentUser.name) {
      setEditingName(false);
      return;
    }
    const updated = await api.updateMyProfile({ name: nameDraft.trim() });
    onProfileUpdated(updated);
    setEditingName(false);
  }

  async function saveInlineBio() {
    if (!currentUser || bioDraft === (currentUser.bio || '')) return;
    const updated = await api.updateMyProfile({ bio: bioDraft });
    onProfileUpdated(updated);
    setBioSavedNotice(true);
    window.setTimeout(() => setBioSavedNotice(false), 1800);
  }

  async function pickStatus(emoji: string, text: string) {
    const updated = await api.updatePresence({
      status_emoji: emoji,
      status_text: text,
      status_duration_minutes: statusDuration,
    });
    onProfileUpdated(updated);
    setStatusPickerOpen(false);
  }

  async function runDiagnostics() {
    setDiagBusy(true);
    const t0 = performance.now();
    try {
      const res = await api.getSystemDiagnostics();
      setDiagRttMs(Math.max(1, Math.round(performance.now() - t0)));
      setDiagnostics(res);
    } catch {
      setDiagnostics(null);
    } finally {
      setDiagBusy(false);
    }
  }

  async function loadSessions() {
    setSessionsLoading(true);
    try {
      const list = await api.getMySessions();
      setSessions(list || []);
    } catch {
      setSessions([]);
    } finally {
      setSessionsLoading(false);
    }
  }

  useEffect(() => {
    api
      .getAuthProviders()
      .then((p) => setCleanMode(Boolean(p?.clean_mode)))
      .catch((err: unknown) => { console.warn('Failed to load auth providers:', err); });
  }, []);

  useEffect(() => {
    if (activeModal === 'settings' && settingsTab === 'devices') {
      loadSessions();
    }
    if (activeModal === 'settings' && settingsTab === 'diagnostics') {
      runDiagnostics();
    }
    if (activeModal === 'settings' && settingsTab === 'multidevice') {
      api
        .getNetworkInfo()
        .then((info) => {
          setLanInfo(info);
          const fallback = info?.lan_urls?.[0] || window.location.origin;
          setSelectedPairUrl((prev) => prev || fallback);
        })
        .catch((err) => {
          console.warn('getNetworkInfo failed:', err);
          setSelectedPairUrl((prev) => prev || window.location.origin);
        });
      window.ekoflowDesktop
        ?.getServerConfig?.()
        .then((cfg) => {
          setDesktopMode(cfg.mode);
          if (cfg.defaultServerUrl) setDesktopDefaultUrl(cfg.defaultServerUrl);
          if (cfg.mode === 'remote' && cfg.serverUrl && !serverDraft) {
            setServerDraft(cfg.serverUrl);
          }
        })
        .catch((err) => {
          console.warn('getServerConfig failed:', err);
        });
    }
  }, [activeModal, settingsTab]);

  useEffect(() => {
    const onOpenPerms = () => {
      setSettingsTab('permissions');
      setActiveModal('settings');
    };
    window.addEventListener('ekoflow:open-permissions', onOpenPerms);
    return () => window.removeEventListener('ekoflow:open-permissions', onOpenPerms);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const profileShareUrl = publicUrl(`/?u=${encodeURIComponent(currentUser?.id || '')}`);

  return (
    <>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={onClose} />
            <motion.div
              data-testid="profile-popover"
              initial={{ opacity: 0, y: -4, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.97 }}
              transition={EKO_SPRING}
              className="studio-popover fixed top-14 right-3 md:right-auto md:left-3 md:top-14 w-[316px] max-w-[calc(100vw-24px)] rounded-2xl p-4 z-50 space-y-3"
            >
            {/* Header matching Image 6 */}
            <div className="flex items-start gap-3">
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center text-white text-sm font-bold shrink-0"
                style={{ background: currentUser?.avatar_color || '#0052FF' }}
              >
                {currentUser?.avatar_initials || 'EK'}
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                {editingName ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') saveInlineName();
                        if (e.key === 'Escape') setEditingName(false);
                      }}
                      className="studio-input rounded px-2 py-0.5 text-sm font-semibold w-full min-w-0"
                    />
                    <button type="button" onClick={saveInlineName} className="p-1 text-[#10B981] cursor-pointer">
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[15px] font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                      {currentUser?.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingName(true)}
                      title={t('popover.editDisplayName')}
                      className="p-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                  {orgName}
                </div>

                <div className="relative inline-block pt-0.5">
                  <button
                    type="button"
                    data-testid="profile-status-btn"
                    onClick={() => setStatusPickerOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11.5px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {currentUser?.vibe_text &&
                    currentUser.vibe_text !== DEFAULT_READY_VIBE &&
                    currentUser.vibe_text !== t('statusPresets.ready') ? (
                      <span>
                        {currentUser.vibe_emoji} {currentUser.vibe_text}
                      </span>
                    ) : (
                      <>
                        <Plus className="w-3 h-3" /> {t('popover.statusPlaceholder')}
                      </>
                    )}
                  </button>

                  {statusPickerOpen && (
                    <div className="studio-popover absolute left-0 top-7 w-56 rounded-xl p-2 z-50 space-y-1.5">
                      <div className="space-y-0.5">
                        {STATUS_PRESET_DEFS.map((st) => {
                          const label = t(`statusPresets.${st.key}`);
                          return (
                            <button
                              key={st.key}
                              type="button"
                              onClick={() => pickStatus(st.emoji, label)}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                            >
                              <span>{st.emoji}</span>
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <div className="text-[10px] font-semibold mb-1 px-1 flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                          <Clock className="w-3 h-3" /> {t('popover.autoClearStatusAfter')}
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {[
                            { label: t('popover.durations.never'), mins: 0 },
                            { label: t('popover.durations.30m'), mins: 30 },
                            { label: t('popover.durations.1h'), mins: 60 },
                            { label: t('popover.durations.4h'), mins: 240 },
                          ].map((opt) => (
                            <button
                              key={opt.mins}
                              type="button"
                              onClick={() => setStatusDuration(opt.mins)}
                              className={`py-1 rounded-[5px] text-[10.5px] font-semibold cursor-pointer ${
                                statusDuration === opt.mins
                                  ? 'bg-[#0052FF] text-white'
                                  : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Inline Bio Field matching Image 6 */}
            <div className="relative">
              <input
                value={bioDraft}
                onChange={(e) => setBioDraft(e.target.value)}
                onBlur={saveInlineBio}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                data-testid="profile-bio-input"
                placeholder={t('popover.bioPlaceholder')}
                className="w-full rounded-lg px-3 py-2 text-xs outline-none transition"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              />
              {bioSavedNotice && (
                <span className="absolute right-2 top-2 text-[10px] font-semibold text-[#10B981]">
                  {t('popover.bioSaved')}
                </span>
              )}
            </div>

            {/* Quick Timed Do Not Disturb (Lark Desktop DND) */}
            <div
              className="rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]"
              style={{ background: 'var(--bg-subtle)' }}
              data-testid="profile-dnd-bar"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <BellOff className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span className="font-semibold truncate">
                  {currentUser?.dnd_until && new Date(currentUser.dnd_until).getTime() > Date.now()
                    ? t('popover.dndUntil', { time: formatTimeShort(currentUser.dnd_until) })
                    : t('popover.dnd')}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {currentUser?.dnd_until && new Date(currentUser.dnd_until).getTime() > Date.now() ? (
                  <button
                    type="button"
                    data-testid="profile-dnd-clear"
                    onClick={async () => {
                      const updated = await api.updatePresence({ clear_dnd: true });
                      onProfileUpdated(updated);
                    }}
                    className="px-2 py-0.5 rounded-[5px] bg-[#0052FF] text-white font-semibold text-[10.5px] cursor-pointer"
                  >
                    {t('popover.dndOff')}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      data-testid="profile-dnd-1h"
                      onClick={async () => {
                        const updated = await api.updatePresence({ dnd_minutes: 60 });
                        onProfileUpdated(updated);
                      }}
                      className="px-2 py-0.5 rounded-[5px] border font-semibold text-[10.5px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {t('popover.durations.1h')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const updated = await api.updatePresence({ dnd_minutes: 240 });
                        onProfileUpdated(updated);
                      }}
                      className="px-2 py-0.5 rounded-[5px] border font-semibold text-[10.5px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {t('popover.durations.4h')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Quick Theme & Language Controls */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="popover-theme-toggle"
                onClick={onToggleTheme}
                title={theme === 'light' ? t('appearance.switchToDark') : t('appearance.switchToLight')}
                className="flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] cursor-pointer transition"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                {theme === 'light' ? (
                  <Moon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                ) : (
                  <Sun className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                )}
                <span className="truncate">
                  {theme === 'light' ? t('appearance.themeLight') : t('appearance.themeDark')}
                </span>
              </button>
              <LanguageSwitcher
                variant="compact"
                disabled={localeBusy}
                onChange={handleLocaleChange}
              />
            </div>
            {localeErr && (
              <div className="text-[11px] font-medium text-[#DC2626] px-1" role="alert">
                {localeErr}
              </div>
            )}

            {/* Clean Vertical Menu matching Image 6 */}
            <div className="space-y-0.5 text-[13px] pt-1">
              <button
                type="button"
                data-testid="menu-profile-detail"
                onClick={() => {
                  onClose();
                  setActiveModal('profile');
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <UserIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <span>{t('popover.menu.profile')}</span>
              </button>

              <button
                type="button"
                data-testid="menu-profile-qr"
                onClick={() => {
                  onClose();
                  setActiveModal('qr');
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <QrCode className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <span>{t('popover.menu.qrAndLink')}</span>
              </button>

              <button
                type="button"
                data-testid="menu-workspace-switch"
                onClick={() => {
                  onClose();
                  onOpenWorkspaceModal?.();
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <Building2 className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <span>{t('popover.menu.switchWorkspace', { orgName })}</span>
              </button>

              <button
                type="button"
                data-testid="menu-multi-account"
                onClick={() => {
                  onClose();
                  setActiveModal('accounts');
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <UserPlus className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <span>{t('popover.menu.multiAccount')}</span>
              </button>

              <button
                type="button"
                data-testid="menu-profile-permissions"
                onClick={() => {
                  onClose();
                  setSettingsTab('permissions');
                  setActiveModal('settings');
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 shrink-0 text-[#0052FF]" />
                <span>{t('popover.menu.permissions')}</span>
              </button>

              <button
                type="button"
                data-testid="menu-profile-settings"
                onClick={() => {
                  onClose();
                  setActiveModal('settings');
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
              >
                <Settings className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                <span>{t('popover.menu.settings')}</span>
              </button>

              <button
                type="button"
                data-testid="logout-btn"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-red-500/10 text-left font-medium text-[#DC2626] cursor-pointer"
              >
                <LogOut className="w-4 h-4 shrink-0" />
                <span>{t('popover.menu.logout')}</span>
              </button>
            </div>

            {canOpenAdmin && (
              <div className="pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  data-testid="open-admin-console-link"
                  onClick={() => {
                    onClose();
                    onOpenAdminConsole();
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left text-[13px] font-medium cursor-pointer"
                >
                  <span>{t('popover.menu.adminConsole')}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                </button>
              </div>
            )}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* 1. Profile Details Modal */}
      <MotionModal
        open={activeModal === 'profile'}
        onClose={() => setActiveModal(null)}
        size="md"
        title={t('profileModal.title')}
        bodyClassName="p-5"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setProfileBusy(true);
            try {
              const updated = await api.updateMyProfile({
                name: nameDraft.trim(),
                bio: bioDraft,
                phone: phoneDraft,
              });
              onProfileUpdated(updated);
              setActiveModal(null);
            } finally {
              setProfileBusy(false);
            }
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('profileModal.fullName')}</label>
              <input value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} className="studio-input w-full rounded-lg px-3 py-2" required />
            </div>
            <div>
              <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('profileModal.phone')}</label>
              <input value={phoneDraft} onChange={(e) => setPhoneDraft(e.target.value)} placeholder={t('profileModal.phonePlaceholder')} className="studio-input w-full rounded-lg px-3 py-2 tabular-nums" />
            </div>
            <div>
              <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('profileModal.workEmail')}</label>
              <div className="px-3 py-2 rounded-lg text-xs truncate bg-[var(--bg-surface-2)] text-[var(--text-muted)]">{currentUser?.email}</div>
            </div>
            <div>
              <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('profileModal.titleAndDept')}</label>
              <div className="px-3 py-2 rounded-lg text-xs truncate bg-[var(--bg-surface-2)] text-[var(--text-muted)]">{currentUser?.role} · {currentUser?.department}</div>
            </div>
          </div>

          <div className="text-xs">
            <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('profileModal.bio')}</label>
            <textarea rows={2} value={bioDraft} onChange={(e) => setBioDraft(e.target.value)} className="studio-input w-full rounded-lg px-3 py-2" />
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setActiveModal(null)} className="px-3.5 py-2 rounded-lg text-xs font-semibold hover:bg-[var(--bg-surface-hover)] cursor-pointer transition">{t('profileModal.cancel')}</button>
            <button type="submit" disabled={profileBusy} className="studio-btn-primary px-4 py-2 rounded-lg text-xs cursor-pointer">{t('profileModal.save')}</button>
          </div>
        </form>
      </MotionModal>

      {/* 2. QR & Profile Link Modal */}
      <MotionModal
        open={activeModal === 'qr'}
        onClose={() => setActiveModal(null)}
        size="sm"
        title={t('qrModal.title')}
        bodyClassName="p-5 space-y-4"
      >
        <div className="flex flex-col items-center text-center space-y-2">
          <QrCodeSvg value={`ekoflow:${currentUser?.id}:${currentUser?.email}`} size={160} />
          <div className="text-xs font-bold">{currentUser?.name}</div>
          <div className="text-[11px] text-[var(--text-muted)]">{orgName} · {currentUser?.email}</div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(profileShareUrl);
              setCopiedLink(true);
              window.setTimeout(() => setCopiedLink(false), 1800);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs font-semibold hover:bg-[var(--bg-surface-hover)] cursor-pointer transition"
          >
            <Copy className="w-3.5 h-3.5" strokeWidth={1.75} /> {copiedLink ? t('qrModal.copiedLink') : t('qrModal.copyLink')}
          </button>
        </div>

        <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2">
          <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
            {t('qrModal.confirmDeviceTitle')}
          </div>
          <div className="flex gap-1.5">
            <input
              value={qrConfirmCode}
              onChange={(e) => setQrConfirmCode(e.target.value)}
              placeholder={t('qrModal.codePlaceholder')}
              className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs font-mono"
            />
            <button
              type="button"
              onClick={async () => {
                if (!qrConfirmCode.trim()) return;
                try {
                  await api.qrConfirm(qrConfirmCode.trim());
                  setQrConfirmMsg(t('qrModal.confirmSuccess'));
                  setQrConfirmCode('');
                } catch (err: any) {
                  setQrConfirmMsg(err?.message || t('qrModal.confirmInvalid'));
                }
              }}
              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs cursor-pointer shrink-0"
            >
              {t('qrModal.confirmBtn')}
            </button>
          </div>
          {qrConfirmMsg && <div className="text-[11px] text-[var(--accent)] font-medium">{qrConfirmMsg}</div>}
        </div>
      </MotionModal>

      {/* 3. Multi-Account Switcher & Add Account Modal */}
      <MotionModal
        open={activeModal === 'accounts'}
        onClose={() => setActiveModal(null)}
        size="md"
        title={t('accountsModal.title')}
        bodyClassName="p-5 space-y-4"
      >
        <div className="space-y-1.5">
          {savedAccounts.map((acc) => {
            const isMe = acc.user.id === currentUser?.id;
            return (
              <button
                key={acc.user.id}
                type="button"
                onClick={async () => {
                  if (isMe) return;
                  await onSwitchSavedAccount(acc.token);
                  setActiveModal(null);
                }}
                className={`w-full flex items-center gap-2.5 p-2.5 rounded-xl border text-left cursor-pointer transition ${
                  isMe
                    ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]'
                    : 'border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                  style={{ background: acc.user.avatar_color }}
                >
                  {acc.user.avatar_initials}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold truncate">{acc.user.name}</div>
                  <div className="text-[11px] truncate text-[var(--text-muted)]">
                    {acc.user.email} · {acc.user.role_key.toUpperCase()}
                  </div>
                </div>
                {isMe ? (
                  <span className="text-[10px] font-bold text-[var(--accent)]">{t('accountsModal.current')}</span>
                ) : (
                  <span className="text-[11px] font-semibold text-[var(--accent)]">{t('accountsModal.switch')}</span>
                )}
              </button>
            );
          })}
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setAddErr(null);
            setAddBusy(true);
            try {
              await onAddAccount(addEmail.trim(), addPassword);
              setAddEmail('');
              setAddPassword('');
              setActiveModal(null);
            } catch (err: any) {
              setAddErr(err?.message || t('accountsModal.addError'));
            } finally {
              setAddBusy(false);
            }
          }}
          className="pt-3 border-t border-[var(--border-hairline)] space-y-2.5"
        >
          <div className="text-xs font-bold">{t('accountsModal.addTitle')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="email"
              required
              value={addEmail}
              onChange={(e) => setAddEmail(e.target.value)}
              placeholder={t('accountsModal.emailPlaceholder')}
              className="studio-input rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="password"
              required
              value={addPassword}
              onChange={(e) => setAddPassword(e.target.value)}
              placeholder={t('accountsModal.passwordPlaceholder')}
              className="studio-input rounded-lg px-3 py-2 text-xs"
            />
          </div>
          {addErr && <div className="text-[11px] text-[var(--status-danger-text)] font-medium">{addErr}</div>}
          <button type="submit" disabled={addBusy} className="studio-btn-primary w-full py-2 rounded-lg text-xs cursor-pointer">
            {addBusy ? t('accountsModal.signingIn') : t('accountsModal.signInAndSave')}
          </button>
        </form>

        {!cleanMode && (
          <div className="pt-2 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => setQaRolesOpen((v) => !v)}
              className="flex items-center gap-1 text-[11px] font-medium cursor-pointer text-[var(--text-muted)]"
            >
              <span>{t('accountsModal.quickDemoSwitch')}</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${qaRolesOpen ? 'rotate-180' : ''}`} strokeWidth={1.75} />
            </button>
            {qaRolesOpen && (
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {users.filter((u) => u.id !== 'u-ekobot').map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    data-testid={`switch-role-${u.id}`}
                    onClick={() => {
                      onDemoSwitch(u.id);
                      setActiveModal(null);
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] text-left text-[11px] hover:border-[var(--accent)] cursor-pointer truncate transition"
                  >
                    <b>{u.name}</b> · {u.role_key}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </MotionModal>

      {/* 4. Personal Settings Modal (Security, Active Sessions, Theme) */}
      <MotionModal
        open={activeModal === 'settings'}
        onClose={() => setActiveModal(null)}
        size="2xl"
        title={t('modal.title')}
        bodyClassName="p-5 space-y-4"
      >
        <SegmentedTabs
          value={settingsTab}
          onChange={setSettingsTab}
          layoutId="profile-settings-tabs"
          ariaLabel={t('modal.tabsAriaLabel')}
          className="w-full justify-start overflow-x-auto"
          items={[
            { id: 'security', label: t('tabs.security'), icon: KeyRound, dataTestId: 'settings-tab-security' },
            { id: 'devices', label: t('tabs.devices'), icon: Laptop, dataTestId: 'settings-tab-devices' },
            { id: 'permissions', label: t('tabs.permissions'), icon: ShieldCheck, dataTestId: 'settings-tab-permissions' },
            { id: 'multidevice', label: t('tabs.multidevice'), icon: Smartphone, dataTestId: 'settings-tab-multidevice' },
            { id: 'notifications', label: t('tabs.notifications'), icon: Bell, dataTestId: 'settings-tab-notifications' },
            { id: 'appearance', label: t('tabs.appearance'), icon: Sun, dataTestId: 'settings-tab-appearance' },
            { id: 'diagnostics', label: t('tabs.diagnostics'), icon: Activity, dataTestId: 'settings-tab-diagnostics' },
          ]}
        />

        {settingsTab === 'permissions' && <PermissionCenter />}

        {settingsTab === 'multidevice' && (
          <div className="space-y-4 text-xs" data-testid="multidevice-panel">
            <div className="rounded-xl border border-[var(--border-hairline)] p-4 flex flex-col sm:flex-row gap-4 items-center sm:items-start">
              <div className="shrink-0 flex flex-col items-center gap-1.5">
                <QrCodeSvg
                  value={
                    selectedPairUrl
                      ? `${selectedPairUrl.replace(/\/+$/, '')}/?server=${encodeURIComponent(selectedPairUrl.replace(/\/+$/, ''))}`
                      : window.location.origin
                  }
                  size={156}
                />
                <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  {t('multidevice.scanHint')}
                </span>
              </div>

              <div className="flex-1 min-w-0 space-y-2.5 w-full">
                <div>
                  <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                    {t('multidevice.title')}
                  </div>
                </div>

                {lanInfo && lanInfo.lan_urls.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {lanInfo.lan_urls.map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setSelectedPairUrl(u)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono cursor-pointer transition ${
                          selectedPairUrl === u
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-semibold'
                            : 'border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={
                      selectedPairUrl
                        ? `${selectedPairUrl.replace(/\/+$/, '')}/?server=${encodeURIComponent(selectedPairUrl.replace(/\/+$/, ''))}`
                        : window.location.origin
                    }
                    className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-mono min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const full = selectedPairUrl
                        ? `${selectedPairUrl.replace(/\/+$/, '')}/?server=${encodeURIComponent(selectedPairUrl.replace(/\/+$/, ''))}`
                        : window.location.origin;
                      navigator.clipboard?.writeText(full).catch((err) => {
                        console.warn('Clipboard copy denied:', err);
                      });
                      setPairCopied(true);
                      window.setTimeout(() => setPairCopied(false), 1800);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#0052FF] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {pairCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {pairCopied ? t('multidevice.copied') : t('multidevice.copy')}
                  </button>
                </div>

                <div className="rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] p-2.5 space-y-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  <div><b>{t('multidevice.iosLabel')}</b> {t('multidevice.iosSteps')}</div>
                  <div><b>{t('multidevice.androidLabel')}</b> {t('multidevice.androidSteps')}</div>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] p-4 space-y-2.5">
              <div className="flex items-center gap-2 font-bold">
                <Server className="w-4 h-4 text-[#0052FF]" />
                <span>{t('multidevice.serverUrlTitle')}</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  data-testid="settings-server-url-input"
                  value={serverDraft}
                  onChange={(e) => setServerDraft(e.target.value)}
                  placeholder={t('multidevice.serverUrlPlaceholder', { defaultHost: desktopDefaultUrl })}
                  className="studio-input flex-1 rounded-lg px-3 py-1.5 text-xs font-mono"
                />
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <button
                    type="button"
                    disabled={serverBusy}
                    onClick={async () => {
                      setServerBaseUrl('');
                      setServerDraft(desktopDefaultUrl);
                      if (window.ekoflowDesktop?.setServerConfig) {
                        await window.ekoflowDesktop
                          .setServerConfig({ mode: 'remote', serverUrl: desktopDefaultUrl })
                          .catch((err) => console.warn('setServerConfig reset failed:', err));
                        setDesktopMode('remote');
                      }
                      setServerCheckMsg({ ok: true, text: t('multidevice.serverResetOk', { host: desktopDefaultUrl }) });
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    {t('multidevice.resetDefaultBtn')}
                  </button>
                  <button
                    type="button"
                    disabled={serverBusy}
                    onClick={async () => {
                      setServerBusy(true);
                      const res = await probeServerHealth(serverDraft);
                      setServerBusy(false);
                      setServerCheckMsg(
                        res.ok
                          ? { ok: true, text: t('multidevice.serverOk', { ms: res.latencyMs }) }
                          : { ok: false, text: res.error || t('multidevice.serverUnreachable') },
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    {t('multidevice.testBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const saved = setServerBaseUrl(serverDraft);
                      setServerDraft(saved);
                      if (window.ekoflowDesktop?.setServerConfig && saved) {
                        await window.ekoflowDesktop
                          .setServerConfig({ mode: 'remote', serverUrl: saved })
                          .catch((err) => console.warn('setServerConfig failed:', err));
                        setDesktopMode('remote');
                      }
                      setServerBusy(true);
                      const res = await probeServerHealth(saved);
                      setServerBusy(false);
                      setServerCheckMsg(
                        res.ok
                          ? { ok: true, text: t('multidevice.serverSavedOk', { ms: res.latencyMs }) }
                          : { ok: false, text: res.error || t('multidevice.serverSavedUnverified') },
                      );
                    }}
                    className="studio-btn-primary px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                  >
                    {t('multidevice.saveBtn')}
                  </button>
                </div>
              </div>
              {serverCheckMsg && (
                <div className={`text-[11px] font-semibold font-num ${serverCheckMsg.ok ? 'text-[#0E9F6E]' : 'text-[#DC2626]'}`}>
                  {serverCheckMsg.text}
                </div>
              )}

              {desktopMode !== null && window.ekoflowDesktop?.setServerConfig && (
                <div className="pt-2.5 mt-2.5 border-t border-[var(--border-hairline)] space-y-2">
                  <div className="font-semibold text-[var(--text-primary)]">{t('multidevice.desktopModeTitle')}</div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDesktopMode('remote');
                        window.ekoflowDesktop
                          ?.setServerConfig?.({ mode: 'remote', serverUrl: serverDraft || desktopDefaultUrl })
                          .catch((err) => console.warn('Switch to remote failed:', err));
                      }}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                        desktopMode === 'remote'
                          ? 'bg-[#0052FF] text-white border-[#0052FF]'
                          : 'border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {t('multidevice.desktopModeRemote')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDesktopMode('local');
                        window.ekoflowDesktop
                          ?.setServerConfig?.({ mode: 'local' })
                          .catch((err) => console.warn('Switch to local failed:', err));
                      }}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                        desktopMode === 'local'
                          ? 'bg-[#0052FF] text-white border-[#0052FF]'
                          : 'border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {t('multidevice.desktopModeLocal')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {settingsTab === 'security' && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setPwMsg(null);
              try {
                await api.changePassword(currentUser?.has_password === false ? '' : curPw, newPw);
                setCurPw('');
                setNewPw('');
                if (currentUser && currentUser.has_password === false) {
                  onProfileUpdated({ ...currentUser, has_password: true });
                }
                setPwMsg({ ok: true, text: t('security.passwordUpdated') });
              } catch (err: any) {
                setPwMsg({ ok: false, text: err?.message || t('security.passwordError') });
              }
            }}
            className="space-y-3 text-xs"
          >
            {currentUser?.has_password === false ? (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                {t('security.noPasswordHint')}
              </div>
            ) : (
              <div>
                <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('security.currentPassword')}</label>
                <input type="password" required value={curPw} onChange={(e) => setCurPw(e.target.value)} className="studio-input w-full rounded-lg px-3 py-2" />
              </div>
            )}
            <div>
              <label className="block font-semibold mb-1 text-[var(--text-muted)]">{t('security.newPassword')}</label>
              <input type="password" required minLength={6} value={newPw} onChange={(e) => setNewPw(e.target.value)} className="studio-input w-full rounded-lg px-3 py-2" />
            </div>
            {pwMsg && (
              <div className={`text-xs font-medium ${pwMsg.ok ? 'text-[var(--status-success-text)]' : 'text-[var(--status-danger-text)]'}`}>{pwMsg.text}</div>
            )}
            <button type="submit" className="studio-btn-primary px-4 py-2 rounded-lg text-xs cursor-pointer">
              {currentUser?.has_password === false ? t('security.setPasswordBtn') : t('security.updatePasswordBtn')}
            </button>
          </form>
        )}

        {settingsTab === 'security' && currentUser && (
          <div className="mt-3">
            <TwoFactorSetup
              enabled={Boolean(currentUser.totp_enabled)}
              required={twoFactorRequired}
              onChanged={(enabled) => onProfileUpdated({ ...currentUser, totp_enabled: enabled })}
            />
          </div>
        )}

        {settingsTab === 'devices' && (
          <div className="space-y-2" data-testid="settings-devices-list">
            {sessions.filter((s) => !s.is_current).length > 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  data-testid="settings-sign-out-others"
                  onClick={async () => {
                    if (!window.confirm(t('devices.signOutOthersConfirm'))) return;
                    try {
                      await api.revokeMyOtherSessions();
                      await loadSessions();
                    } catch (err: any) {
                      window.alert(err?.message || t('devices.signOutOthersError'));
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold text-[#DC2626] cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {t('devices.signOutOthers')}
                </button>
              </div>
            )}
            {sessionsLoading ? (
              <div className="text-xs py-4 text-center text-[var(--text-muted)]">{t('devices.loading')}</div>
            ) : sessions.length === 0 ? (
              <div className="text-xs py-4 text-center text-[var(--text-muted)]">{t('devices.empty')}</div>
            ) : (
              sessions.map((s) => (
                <div
                  key={s.token_prefix}
                  className="rounded-xl border border-[var(--border-hairline)] p-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold flex items-center gap-1.5">
                      <span className="truncate max-w-[240px]" title={s.device_info}>{s.device_label || s.device_info}</span>
                      {s.is_current && <StatusBadge tone="success" label={t('devices.currentBadge')} />}
                    </div>
                    <div className="text-[11px] tabular-nums mt-0.5 text-[var(--text-muted)]">
                      {t('devices.sessionMeta', {
                        ip: s.ip_address,
                        date: formatDateShort(s.last_active_at),
                        time: formatTimeShort(s.last_active_at),
                      })}
                    </div>
                  </div>
                  {!s.is_current && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.revokeMySession(s.token_prefix);
                        loadSessions();
                      }}
                      className="p-1.5 rounded-lg text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] cursor-pointer shrink-0 transition"
                      title={t('devices.revokeTitle')}
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {settingsTab === 'notifications' && (
          <div className="space-y-3 text-xs max-h-[60vh] overflow-y-auto pr-0.5" data-testid="settings-notifications-panel">
            <div className="rounded-[8px] border border-[var(--border-hairline)] p-3 flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold">{t('notifications.pushTitle')}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {pushStatus.subscribed
                    ? t('notifications.pushEnabledDesc')
                    : pushStatus.permission === 'denied'
                    ? t('notifications.pushDeniedDesc')
                    : t('notifications.pushDefaultDesc')}
                  {pushSubCount > 0 ? ` · ${t('notifications.activeDevicesCount', { count: pushSubCount })}` : ''}
                </div>
              </div>
              <button
                type="button"
                data-testid="toggle-browser-push-btn"
                disabled={notifBusy}
                onClick={async () => {
                  setNotifBusy(true);
                  setNotifNotice(null);
                  try {
                    if (pushStatus.subscribed) {
                      await unsubscribeBrowserPush();
                      await patchNotifPref({ push_enabled: false });
                      setNotifNotice(t('notifications.pushDisabledNotice'));
                    } else {
                      const res = await subscribeBrowserPush();
                      await patchNotifPref({ push_enabled: true });
                      setNotifNotice(res.message);
                    }
                    await loadNotificationSettings();
                  } finally {
                    setNotifBusy(false);
                  }
                }}
                className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer shrink-0 transition ${
                  pushStatus.subscribed
                    ? 'border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)]'
                    : 'bg-[#0052FF] hover:bg-[#0345D6] text-white'
                }`}
              >
                {pushStatus.subscribed ? t('notifications.disablePushBtn') : t('notifications.enablePushBtn')}
              </button>
            </div>

            {notifPrefs && (
              <>
                <div className="rounded-[8px] border border-[var(--border-hairline)] p-3 space-y-2.5">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="flex items-center gap-2 font-medium">
                      <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      {t('notifications.soundAndRingtone')}
                    </span>
                    <input
                      type="checkbox"
                      checked={notifPrefs.sound_enabled}
                      onChange={(e) => patchNotifPref({ sound_enabled: e.target.checked })}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="font-medium">{t('notifications.desktopPopup')}</span>
                    <input
                      type="checkbox"
                      checked={notifPrefs.desktop_enabled}
                      onChange={(e) => patchNotifPref({ desktop_enabled: e.target.checked })}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="font-medium">{t('notifications.showPreview')}</span>
                    <input
                      type="checkbox"
                      data-testid="notif-show-preview"
                      checked={notifPrefs.show_preview !== false}
                      onChange={(e) => patchNotifPref({ show_preview: e.target.checked })}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium">{t('notifications.keywords')}</span>
                    <input
                      type="text"
                      data-testid="notif-keywords"
                      key={(notifPrefs.keywords || []).join(',')}
                      defaultValue={(notifPrefs.keywords || []).join(', ')}
                      placeholder={t('notifications.keywordsPlaceholder')}
                      maxLength={450}
                      onBlur={(e) => {
                        const next = e.target.value;
                        if (next.trim() !== (notifPrefs.keywords || []).join(', ')) patchNotifPref({ keywords: next });
                      }}
                      className="studio-input w-full rounded px-2 py-1 text-xs"
                    />
                    <span className="block text-[10px] text-[var(--text-muted)]">{t('notifications.keywordsHint')}</span>
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="font-medium">{t('notifications.showLastSeen')}</span>
                    <input
                      type="checkbox"
                      data-testid="privacy-show-last-seen"
                      checked={showLastSeen}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setShowLastSeen(next);
                        api.updatePrivacy({ show_last_seen: next }).catch(() => setShowLastSeen(!next));
                      }}
                    />
                  </label>
                  <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2">
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <span className="font-semibold">{t('notifications.dndMode')}</span>
                      <input
                        type="checkbox"
                        checked={notifPrefs.dnd_enabled}
                        onChange={(e) => patchNotifPref({ dnd_enabled: e.target.checked })}
                      />
                    </label>
                    {notifPrefs.dnd_enabled && (
                      <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        <span>{t('notifications.dndFrom')}</span>
                        <input
                          type="time"
                          value={notifPrefs.dnd_start}
                          onChange={(e) => patchNotifPref({ dnd_start: e.target.value })}
                          className="studio-input px-2 py-1 text-[11px]"
                        />
                        <span>{t('notifications.dndTo')}</span>
                        <input
                          type="time"
                          value={notifPrefs.dnd_end}
                          onChange={(e) => patchNotifPref({ dnd_end: e.target.value })}
                          className="studio-input px-2 py-1 text-[11px]"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-[8px] border border-[var(--border-hairline)] p-3 space-y-2">
                  <div className="font-bold text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                    {t('notifications.eventTypesTitle')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {[
                      { key: 'mute_chat', label: t('notifications.categories.mute_chat') },
                      { key: 'mute_tasks', label: t('notifications.categories.mute_tasks') },
                      { key: 'mute_calls', label: t('notifications.categories.mute_calls') },
                      { key: 'mute_mail', label: t('notifications.categories.mute_mail') },
                      { key: 'mute_approvals', label: t('notifications.categories.mute_approvals') },
                      { key: 'mute_calendar', label: t('notifications.categories.mute_calendar') },
                    ].map((cat) => (
                      <label key={cat.key} className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-[6px] bg-[var(--bg-surface-2)] cursor-pointer">
                        <span className="truncate">{cat.label}</span>
                        <input
                          type="checkbox"
                          checked={!Boolean((notifPrefs as any)[cat.key])}
                          onChange={(e) => patchNotifPref({ [cat.key]: !e.target.checked })}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="test-push-btn"
                disabled={notifBusy}
                onClick={async () => {
                  setNotifBusy(true);
                  setNotifNotice(null);
                  try {
                    await api.sendTestPush();
                    setNotifNotice(t('notifications.testSent'));
                  } catch {
                    setNotifNotice(t('notifications.testFailed'));
                  } finally {
                    setNotifBusy(false);
                  }
                }}
                className="studio-btn-primary px-3 py-1.5 text-xs cursor-pointer"
              >
                {t('notifications.sendTestBtn')}
              </button>
              <button
                type="button"
                data-testid="run-overdue-check-btn"
                disabled={notifBusy}
                onClick={async () => {
                  setNotifBusy(true);
                  setNotifNotice(null);
                  try {
                    const r = await api.runNotificationChecks();
                    setNotifNotice(
                      t('notifications.checkResult', {
                        overdue: r.overdue_notified,
                        dueSoon: r.due_soon_notified,
                        calendar: r.calendar_notified,
                      }),
                    );
                  } finally {
                    setNotifBusy(false);
                  }
                }}
                className="px-3 py-1.5 rounded-[6px] border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer"
              >
                {t('notifications.scanOverdueBtn')}
              </button>
              {notifNotice && (
                <span className="text-[11px] font-medium text-[var(--accent)]">{notifNotice}</span>
              )}
            </div>
          </div>
        )}

        {settingsTab === 'appearance' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-[var(--border-hairline)] p-3 flex items-center justify-between">
              <div>
                <div className="font-semibold">{t('appearance.themeTitle')}</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {t('appearance.currentTheme', {
                    mode: theme === 'light' ? t('appearance.themeLight') : t('appearance.themeDark'),
                  })}
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleTheme}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-surface-hover)] cursor-pointer transition"
              >
                {theme === 'light' ? <Moon className="w-3.5 h-3.5" strokeWidth={1.75} /> : <Sun className="w-3.5 h-3.5" strokeWidth={1.75} />}
                {theme === 'light' ? t('appearance.switchToDark') : t('appearance.switchToLight')}
              </button>
            </div>

            <div
              data-testid="appearance-language-card"
              className="rounded-xl border border-[var(--border-hairline)] p-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                <div className="min-w-0">
                  <div className="font-semibold">{t('appearance.languageTitle')}</div>
                </div>
              </div>
              <LanguageSwitcher
                variant="pills"
                disabled={localeBusy}
                onChange={handleLocaleChange}
              />
            </div>
            {localeErr && (
              <div className="text-[11px] font-medium text-[#DC2626] px-1" role="alert">
                {localeErr}
              </div>
            )}

            <div
              data-testid="appearance-timezone-card"
              className="rounded-xl border border-[var(--border-hairline)] p-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Clock className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                <div className="min-w-0">
                  <div className="font-semibold">{t('appearance.timezoneTitle')}</div>
                </div>
              </div>
              <select
                aria-label={t('appearance.timezoneTitle')}
                className="text-[12px] rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 py-1 max-w-[220px]"
                disabled={tzBusy}
                value={currentUser?.timezone || ''}
                onChange={(e) => void handleTimeZoneChange(e.target.value)}
              >
                <option value="">{t('appearance.timezoneDefault', { tz: DEFAULT_APP_TIME_ZONE })}</option>
                {browserTimeZone && browserTimeZone !== currentUser?.timezone && (
                  <option value={browserTimeZone}>{t('appearance.timezoneDevice', { tz: browserTimeZone })}</option>
                )}
                {tzOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>
            {tzErr && (
              <div className="text-[11px] font-medium text-[#DC2626] px-1" role="alert">
                {tzErr}
              </div>
            )}

            <div className="rounded-xl border border-[var(--border-hairline)] p-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {wsConnected ? <Wifi className="w-4 h-4 text-[var(--success)]" strokeWidth={1.75} /> : <WifiOff className="w-4 h-4 text-[var(--warning)]" strokeWidth={1.75} />}
                <div>
                  <div className="font-semibold">{t('appearance.realtimeSyncTitle')}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {wsConnected ? t('appearance.realtimeConnected') : t('appearance.realtimeReconnecting')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'diagnostics' && (
          <div className="space-y-3 text-xs" data-testid="diagnostics-panel">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-bold">{t('diagnostics.title')}</div>
              </div>
              <button
                type="button"
                onClick={runDiagnostics}
                disabled={diagBusy}
                className="px-3 py-1.5 rounded-[6px] border border-[var(--border-hairline)] font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${diagBusy ? 'animate-spin' : ''}`} />
                {t('diagnostics.recheckBtn')}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-1">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('diagnostics.realtimeLabel')}</div>
                <div className="font-bold flex items-center gap-1.5">
                  {wsConnected ? <Wifi className="w-4 h-4 text-[#0F9D76]" /> : <WifiOff className="w-4 h-4 text-[#D97706]" />}
                  <span>{wsConnected ? t('diagnostics.realtimeStable') : t('diagnostics.realtimeReconnecting')}</span>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-1">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('diagnostics.latencyLabel')}</div>
                <div className="font-bold font-num">
                  {diagRttMs !== null ? `${diagRttMs} ms` : t('diagnostics.measuring')}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-1">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('diagnostics.sessionsAndPushLabel')}</div>
                <div className="font-bold font-num">
                  {t('diagnostics.sessionsAndPushValue', {
                    sessions: diagnostics?.active_sessions ?? 0,
                    devices: diagnostics?.push_subscriptions ?? 0,
                  })}
                </div>
              </div>
            </div>

            {window.ekoflowDesktop?.checkForUpdates && (
              <div className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">{t('diagnostics.desktopClientTitle')}</div>
                    {updateCheckInfo?.message && (
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {updateCheckInfo.message}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {updateCheckInfo?.updateAvailable && updateCheckInfo.downloadUrl && (
                      <a
                        href={updateCheckInfo.downloadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white"
                      >
                        {t('diagnostics.downloadUpdateBtn')}
                      </a>
                    )}
                    <button
                      type="button"
                      disabled={updateCheckBusy}
                      onClick={async () => {
                        if (!window.ekoflowDesktop?.checkForUpdates) return;
                        setUpdateCheckBusy(true);
                        try {
                          const res = await window.ekoflowDesktop.checkForUpdates();
                          setUpdateCheckInfo(res);
                        } finally {
                          setUpdateCheckBusy(false);
                        }
                      }}
                      className="studio-btn-ghost px-3 py-1.5 rounded-lg text-[11px] font-semibold border border-[var(--border-subtle)] cursor-pointer disabled:opacity-60"
                    >
                      {updateCheckBusy ? t('diagnostics.checkingUpdates') : t('diagnostics.checkUpdatesBtn')}
                    </button>
                  </div>
                </div>
                {autoStartSupported && window.ekoflowDesktop?.setLoginItem && (
                  <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1">
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <div>
                        <div className="font-medium">{t('diagnostics.autoStartTitle')}</div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={autoStartBusy}
                        checked={autoStartEnabled}
                        onChange={async (e) => {
                          const next = e.target.checked;
                          if (!window.ekoflowDesktop?.setLoginItem) return;
                          setAutoStartBusy(true);
                          setAutoStartErr(null);
                          try {
                            const res = await window.ekoflowDesktop.setLoginItem(next);
                            if (res?.ok) {
                              setAutoStartEnabled(Boolean(res.openAtLogin));
                            } else {
                              setAutoStartErr(res?.error || t('diagnostics.autoStartUpdateFailed'));
                            }
                          } catch (err) {
                            setAutoStartErr(err instanceof Error ? err.message : t('diagnostics.autoStartUpdateError'));
                          } finally {
                            setAutoStartBusy(false);
                          }
                        }}
                      />
                    </label>
                    {autoStartErr && <div className="text-[11px] text-rose-600">{autoStartErr}</div>}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </MotionModal>
    </>
  );
};
