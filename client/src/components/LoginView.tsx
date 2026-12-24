import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { api, apiUrl, createOAuthAppPkce, getDefaultServerUrl, getServerBaseUrl, probeServerHealth, setServerBaseUrl } from '../api';
import { LanguageSwitcher } from './LanguageSwitcher';
import { SegmentedTabs } from './ui';
import { QrCodeSvg } from './QrCodeSvg';
import type { User } from '../types';
import { setPasswordResetSession } from '../utils/passwordReset';

interface LoginViewProps {
  onLogin: (email: string, password: string, totpCode?: string) => Promise<void>;
  onDemoSwitch: (userId: string) => Promise<void>;
  onTokenLogin: (token: string, user?: User, onboarding?: boolean) => Promise<void>;
  initialAuthError?: string | null;
}

const DEMO_ACCOUNTS = [
  { id: 'u-thaovy', nameKey: 'demo.accounts.thaovy.name', roleKey: 'demo.accounts.thaovy.role', email: 'thaovy@ekotech.io.vn', badge: 'MANAGER', color: '#10B981' },
  { id: 'u-ducminh', nameKey: 'demo.accounts.ducminh.name', roleKey: 'demo.accounts.ducminh.role', email: 'ducminh@ekotech.io.vn', badge: 'MEMBER', color: '#D97706' },
  { id: 'u-guest', nameKey: 'demo.accounts.guest.name', roleKey: 'demo.accounts.guest.role', email: 'koc.linh@ekotech.io.vn', badge: 'GUEST', color: '#475569' },
] as const;

export const LoginView: React.FC<LoginViewProps> = ({ onLogin, onDemoSwitch, onTokenLogin, initialAuthError = null }) => {
  const { t, i18n } = useTranslation('auth');

  function describeAuthError(raw: string | null): string | null {
    if (!raw) return null;
    if (/^(SSO|OAUTH)_[A-Z_]+$/.test(raw)) return t(`sso.errors.${raw}`, { defaultValue: t('sso.errors.generic') });
    return raw;
  }
  const urlInviteCode = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('invite')?.trim() || '' : '';

  const [mode, setMode] = useState<'otp' | 'password' | 'register' | 'qr'>('otp');

  // Password login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [remember, setRemember] = useState(true);
  const [forgotTip, setForgotTip] = useState(false);
  const [resetMode, setResetMode] = useState(false);
  // Mã xác thực 2FA (TOTP): chỉ hiện khi máy chủ báo tài khoản đã bật 2FA.
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [demoExpanded, setDemoExpanded] = useState(false);
  const [error, setError] = useState<string | null>(() => describeAuthError(initialAuthError));
  const [ssoOpen, setSsoOpen] = useState(false);
  const [ssoEmail, setSsoEmail] = useState('');
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Email OTP state
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpName, setOtpName] = useState('');
  const [otpInviteCode, setOtpInviteCode] = useState(urlInviteCode);
  const [otpStep, setOtpStep] = useState<'email' | 'code'>('email');
  const [otpCooldown, setOtpCooldown] = useState(0);

  // Self-signup + Optional Create Company / Invite state
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regCompany, setRegCompany] = useState('');
  const [regInviteCode, setRegInviteCode] = useState(urlInviteCode);

  // Auth providers state
  const [googleConfigured, setGoogleConfigured] = useState(false);
  const [otpConfigured, setOtpConfigured] = useState(true);
  const [serverDefaultUrl, setServerDefaultUrl] = useState(() => getDefaultServerUrl());
  const [cleanMode, setCleanMode] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);

  // Multi-platform Server Connection state
  const [serverOpen, setServerOpen] = useState(false);
  const [serverDraft, setServerDraft] = useState(() => getServerBaseUrl() || getDefaultServerUrl());
  const [activeServer, setActiveServer] = useState(() => getServerBaseUrl());
  const [serverProbe, setServerProbe] = useState<{
    checking: boolean;
    ok?: boolean;
    latencyMs?: number;
    message?: string;
  }>({ checking: false });

  // QR Login state
  const [qrId, setQrId] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<'idle' | 'pending' | 'expired' | 'confirmed'>('idle');
  const [qrLoading, setQrLoading] = useState(false);

  useEffect(() => {
    if (initialAuthError) setError(describeAuthError(initialAuthError));
  }, [initialAuthError]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const id = window.setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [otpCooldown]);

  const loadProviders = () => {
    api
      .getAuthProviders()
      .then((p) => {
        setGoogleConfigured(Boolean(p.google_configured));
        setOtpConfigured(p.otp_configured !== false);
        if (p.default_server_url) setServerDefaultUrl(p.default_server_url);
        setCleanMode(Boolean(p.clean_mode));
        setDemoEnabled(Boolean(p.demo));
      })
      .catch((err) => {
        console.warn('getAuthProviders error:', err);
        setDemoEnabled(false);
      });
  };

  useEffect(() => {
    loadProviders();
  }, []);

  async function handleTestServer(target?: string) {
    setServerProbe({ checking: true });
    const res = await probeServerHealth(target !== undefined ? target : serverDraft);
    if (res.ok) {
      setServerProbe({
        checking: false,
        ok: true,
        latencyMs: res.latencyMs,
        message: res.version
          ? t('server.probeSuccessWithVersion', { latency: res.latencyMs, version: res.version })
          : t('server.probeSuccess', { latency: res.latencyMs }),
      });
    } else {
      setServerProbe({
        checking: false,
        ok: false,
        latencyMs: res.latencyMs,
        message: res.error || t('server.probeFailed'),
      });
    }
  }

  async function handleApplyServer() {
    const saved = setServerBaseUrl(serverDraft);
    setServerDraft(saved || getDefaultServerUrl());
    setActiveServer(saved);
    if (window.ekoflowDesktop?.setServerConfig && saved) {
      await window.ekoflowDesktop.setServerConfig({ mode: 'remote', serverUrl: saved }).catch((err) => {
        console.warn('setServerConfig failed:', err);
      });
    }
    await handleTestServer(saved);
    loadProviders();
  }

  async function initQr() {
    setQrLoading(true);
    try {
      const res = await api.qrInit();
      setQrId(res.challenge_id);
      setQrStatus('pending');
    } catch {
      setQrId(null);
      setQrStatus('idle');
    } finally {
      setQrLoading(false);
    }
  }

  useEffect(() => {
    if (mode !== 'qr') return;
    if (!qrId || qrStatus === 'expired') {
      initQr();
    }
  }, [mode]);

  useEffect(() => {
    if (mode !== 'qr' || !qrId || qrStatus !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.qrStatus(qrId);
        if (res.status === 'expired') {
          setQrStatus('expired');
        } else if (res.status === 'confirmed' && res.token) {
          setQrStatus('confirmed');
          await onTokenLogin(res.token, res.user);
        }
      } catch {
        // ignore transient poll error
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [mode, qrId, qrStatus, onTokenLogin]);

  // Quên mật khẩu: đăng nhập bằng mã OTP qua email rồi đặt mật khẩu mới.
  // Máy chủ chưa cấu hình gửi mail thì chỉ có thể nhờ quản trị viên.
  function startForgotPassword() {
    setError(null);
    if (!otpConfigured) {
      setForgotTip((v) => !v);
      return;
    }
    setResetMode(true);
    setOtpEmail(email.trim());
    setOtpCode('');
    setOtpStep('email');
    setMode('otp');
  }

  useEffect(() => {
    if (mode !== 'otp') setResetMode(false);
    setNeedsTotp(false);
    setTotpCode('');
  }, [mode]);

  const totpField = needsTotp ? (
    <div>
      <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
        {t('login.totpLabel')}
      </label>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        autoFocus
        value={totpCode}
        onChange={(e) => setTotpCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
        data-testid="login-totp-code"
        className="studio-input w-full rounded-xl px-3.5 py-2.5 text-center text-lg font-mono tracking-[0.35em] font-bold"
        placeholder="000000"
      />
    </div>
  ) : null;

  async function handleRequestOtp(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setError(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      const res = await api.requestEmailOtp(otpEmail.trim(), i18n.language);
      setOtpStep('code');
      setOtpCooldown(res.cooldown_sec || 60);
    } catch (err: any) {
      if (err?.code === 'MAIL_NOT_CONFIGURED' || err?.status === 503) {
        setOtpConfigured(false);
      }
      setError(err?.message || t('errors.otpRequestFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.verifyEmailOtp({
        email: otpEmail.trim(),
        code: otpCode.trim(),
        ...(otpName.trim() ? { name: otpName.trim() } : {}),
        ...(otpInviteCode.trim() ? { invite_code: otpInviteCode.trim() } : {}),
        locale: i18n.language,
        ...(resetMode ? { purpose: 'reset_password' as const } : {}),
        ...(needsTotp && totpCode ? { totp_code: totpCode } : {}),
      });
      setPasswordResetSession(Boolean(res.password_reset_via_otp));
      await onTokenLogin(res.token, res.user, Boolean(res.needs_onboarding));
    } catch (err: any) {
      if (err?.requires_2fa) setNeedsTotp(true);
      if (err?.code === 'OTP_MAX_ATTEMPTS') {
        setNeedsTotp(false);
        setTotpCode('');
      }
      if (err?.code === 'SSO_REQUIRED') {
        setSsoEmail(otpEmail.trim());
        setSsoOpen(true);
      }
      setError(err?.message || t('errors.otpVerifyFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onLogin(email.trim(), password, needsTotp && totpCode ? totpCode : undefined);
    } catch (err: any) {
      if (err?.requires_2fa) setNeedsTotp(true);
      if (err?.code === 'SSO_REQUIRED') {
        setSsoEmail(email.trim());
        setSsoOpen(true);
      }
      setError(err?.message || t('errors.loginFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.registerAccount({
        name: regName.trim(),
        email: regEmail.trim(),
        password: regPassword,
        ...(regCompany.trim() ? { company_name: regCompany.trim() } : {}),
        ...(regInviteCode.trim() ? { invite_code: regInviteCode.trim() } : {}),
      });
      await onTokenLogin(res.token, res.user, Boolean(res.needs_onboarding));
    } catch (err: any) {
      setError(err?.message || t('errors.registerFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function openProviderAuth(path: string, extra: Record<string, string>, failKey: string, openingKey: string) {
    setError(null);
    setInfoMsg(null);
    const isDesktop = Boolean(window.ekoflowDesktop?.isElectron);
    const isNativeMobile = Boolean((window as any)?.Capacitor?.isNativePlatform?.());
    const platform = isDesktop ? 'desktop' : isNativeMobile ? 'android' : 'web';
    const sp = new URLSearchParams(extra);
    sp.set('platform', platform);
    sp.set('locale', i18n.language || 'vi');
    if (platform === 'web') {
      sp.set('return', `${window.location.pathname}${window.location.search}`);
    } else {
      const { challenge } = await createOAuthAppPkce();
      sp.set('app_challenge', challenge);
    }
    const startUrl = apiUrl(`${path}?${sp.toString()}`);

    if (isDesktop && window.ekoflowDesktop?.openExternalAuth) {
      setBusy(true);
      try {
        const res = await window.ekoflowDesktop.openExternalAuth(startUrl);
        if (!res?.ok) {
          setError(res?.error || t(failKey));
        } else {
          setInfoMsg(t(openingKey));
        }
      } catch (err: any) {
        setError(err?.message || t(failKey));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (isNativeMobile) {
      window.open(startUrl, '_system');
      setInfoMsg(t(openingKey));
      return;
    }

    window.location.href = startUrl;
  }

  async function handleGoogleOAuthStart() {
    const extra: Record<string, string> = {};
    const inviteToUse = otpInviteCode.trim() || urlInviteCode;
    if (inviteToUse) extra.invite = inviteToUse;
    await openProviderAuth('/api/auth/google/start', extra, 'errors.googleLoginFailed', 'login.googleOpeningExternal');
  }

  async function handleSsoStart(e: React.FormEvent) {
    e.preventDefault();
    const target = ssoEmail.trim().toLowerCase();
    if (!target) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.lookupSso(target);
      if (!res.sso) {
        setError(t('sso.notConfigured'));
        return;
      }
    } catch (err: any) {
      setError(err?.message || t('sso.errors.generic'));
      return;
    } finally {
      setBusy(false);
    }
    await openProviderAuth('/api/auth/sso/start', { email: target }, 'sso.errors.generic', 'sso.openingExternal');
  }

  const displayedDefaultHost = (activeServer || serverDefaultUrl || getDefaultServerUrl()).replace(/^https?:\/\//i, '');

  return (
    <div
      className="relative h-full w-full overflow-y-auto flex flex-col p-4 sm:p-6"
      style={{ background: 'var(--bg-subtle)' }}
    >
      <div className="w-full flex justify-end shrink-0 pb-2 sm:pb-0 sm:absolute sm:top-5 sm:right-6 sm:w-auto z-10">
        <LanguageSwitcher variant="compact" />
      </div>

      <div className="my-auto mx-auto w-full max-w-[448px] space-y-5">
        {/* Top Application Header */}
        <div className="flex flex-col items-center text-center space-y-1.5">
          <div className="flex items-center justify-center gap-2">
            <img
              src="/brand/ekotech-mark-blue.svg"
              alt="EkoFlow"
              className="w-7 h-7 shrink-0"
            />
            <span className="text-xl font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              EkoFlow
            </span>
          </div>
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {t('header.subtitle')}
          </div>
        </div>

        {/* Clean White Enterprise Card */}
        <div
          className="rounded-2xl border p-6 sm:p-7 space-y-4"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          {/* Mode Tabs */}
          <SegmentedTabs
            fullWidth
            size="md"
            value={mode}
            onChange={(next) => {
              setMode(next);
              setError(null);
              setInfoMsg(null);
            }}
            layoutId="login-mode-tabs"
            ariaLabel={t('tabs.ariaLabel')}
            items={[
              { id: 'otp', label: t('tabs.otp'), icon: KeyRound, dataTestId: 'login-tab-otp' },
              { id: 'password', label: t('tabs.login'), icon: Lock, dataTestId: 'login-tab-password' },
              { id: 'register', label: t('tabs.register'), icon: UserPlus, dataTestId: 'login-tab-register' },
              { id: 'qr', label: t('tabs.qr'), icon: QrCode, dataTestId: 'login-tab-qr' },
            ]}
          />

          {(mode === 'otp' || mode === 'password') && (
            <>
              {googleConfigured ? (
                <>
                  <button
                    type="button"
                    data-testid="login-google-btn"
                    disabled={busy}
                    onClick={handleGoogleOAuthStart}
                    className="w-full rounded-xl border py-2.5 px-4 text-[13px] font-semibold flex items-center justify-center gap-2.5 hover:bg-[var(--bg-hover)] cursor-pointer transition disabled:opacity-60"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)', background: 'var(--bg-elevated)' }}
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                      <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.09.73-2.48 1.16-4.22 1.16-3.24 0-5.99-2.19-6.97-5.13H1.03v3.14C3.05 21.17 7.21 24 12 24Z" />
                      <path fill="#FBBC05" d="M5.03 14.02A7.18 7.18 0 0 1 4.65 12c0-.7.13-1.39.38-2.02V6.84H1.03A11.96 11.96 0 0 0 0 12c0 1.93.46 3.76 1.03 5.16l4-3.14Z" />
                      <path fill="#EA4335" d="M12 4.75c1.79 0 3.41.62 4.68 1.83l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.83 1.03 6.84l4 3.14c.98-2.94 3.73-5.23 6.97-5.23Z" />
                    </svg>
                    <span>{t('login.continueWithGoogle')}</span>
                  </button>

                  <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    <div className="flex-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                    <span>{t('login.orUseWorkEmail')}</span>
                    <div className="flex-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                  </div>
                </>
              ) : null}
              {ssoOpen ? (
                <form onSubmit={handleSsoStart} className="space-y-2" data-testid="login-sso-form">
                  <label className="block text-[12px] font-semibold" htmlFor="login-sso-email">
                    {t('sso.emailLabel')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="login-sso-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={ssoEmail}
                      onChange={(e) => setSsoEmail(e.target.value)}
                      placeholder={t('sso.emailPlaceholder')}
                      className="studio-input flex-1 rounded-xl px-3.5 py-2.5 text-[13.5px]"
                      data-testid="login-sso-email"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="studio-btn-primary rounded-xl px-4 text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                      data-testid="login-sso-submit"
                    >
                      {t('sso.continue')}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSsoOpen(false)}
                    className="text-[11.5px] font-semibold hover:underline cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t('sso.back')}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  data-testid="login-sso-btn"
                  disabled={busy}
                  onClick={() => {
                    setSsoEmail((prev) => prev || email.trim() || otpEmail.trim());
                    setSsoOpen(true);
                  }}
                  className="w-full rounded-xl border py-2.5 px-4 text-[13px] font-semibold flex items-center justify-center gap-2.5 hover:bg-[var(--bg-hover)] cursor-pointer transition disabled:opacity-60"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)', background: 'var(--bg-elevated)' }}
                >
                  <ShieldCheck className="w-4 h-4 shrink-0 text-[#0052FF]" />
                  <span>{t('sso.button')}</span>
                </button>
              )}
            </>
          )}

          {infoMsg && (
            <div className="text-xs font-medium text-[#0E9F6E] bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2">
              {infoMsg}
            </div>
          )}

          {mode === 'otp' && (
            <div className="space-y-3.5">
              {resetMode && (
                <div
                  data-testid="login-reset-banner"
                  className="text-[11.5px] rounded-xl border px-3 py-2.5 leading-relaxed"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                >
                  {t('otp.resetBanner')}
                </div>
              )}

              {otpStep === 'email' ? (
                <form onSubmit={handleRequestOtp} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                      {t('otp.emailLabel')}
                    </label>
                    <div className="relative">
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={otpEmail}
                        onChange={(e) => setOtpEmail(e.target.value)}
                        data-testid="login-otp-email"
                        className="studio-input w-full rounded-xl pl-3.5 pr-9 py-2.5 text-[13.5px]"
                        placeholder={t('otp.emailPlaceholder')}
                      />
                      <Mail className="w-4 h-4 absolute right-3 top-3" style={{ color: 'var(--text-muted)' }} />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                      {t('otp.inviteCodeLabel')}
                    </label>
                    <input
                      type="text"
                      value={otpInviteCode}
                      onChange={(e) => setOtpInviteCode(e.target.value)}
                      data-testid="login-otp-invite"
                      className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px] font-mono"
                      placeholder={t('otp.inviteCodePlaceholder')}
                    />
                  </div>

                  {error && (
                    <div className="text-xs font-medium text-[#DC2626] bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    data-testid="login-otp-send"
                    className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{busy ? t('otp.sending') : t('otp.sendCode')}</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="space-y-3">
                  <div
                    className="text-[11.5px] rounded-xl border px-3 py-2 leading-relaxed"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <Trans t={t} i18nKey="otp.sentHint" values={{ email: otpEmail }} components={{ b: <b /> }} />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                      {t('otp.codeLabel')}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
                      data-testid="login-otp-code"
                      className="studio-input w-full rounded-xl px-3.5 py-2.5 text-center text-lg font-mono tracking-[0.35em] font-bold"
                      placeholder={t('otp.codePlaceholder')}
                    />
                  </div>

                  {totpField}

                  <div>
                    <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                      {t('otp.nameLabel')}
                    </label>
                    <input
                      type="text"
                      value={otpName}
                      onChange={(e) => setOtpName(e.target.value)}
                      className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px]"
                      placeholder={t('otp.namePlaceholder')}
                    />
                  </div>

                  {error && (
                    <div className="text-xs font-medium text-[#DC2626] bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy || otpCode.length !== 6 || (needsTotp && totpCode.length !== 6)}
                    data-testid="login-otp-submit"
                    className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{busy ? t('otp.verifying') : t('otp.verifySubmit')}</span>
                  </button>

                  <div className="flex items-center justify-between text-[11.5px] pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setOtpStep('email');
                        setOtpCode('');
                        setError(null);
                      }}
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <ArrowLeft className="w-3 h-3" /> {t('otp.changeEmail')}
                    </button>

                    <button
                      type="button"
                      disabled={busy || otpCooldown > 0}
                      onClick={() => handleRequestOtp()}
                      className="font-semibold text-[#0052FF] hover:underline disabled:opacity-50 disabled:no-underline cursor-pointer"
                    >
                      {otpCooldown > 0 ? t('otp.resendWait', { seconds: otpCooldown }) : t('otp.resendNow')}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {mode === 'password' && (
            <form onSubmit={handlePasswordSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  {t('login.emailLabel')}
                </label>
                <div className="relative">
                  <input
                    type="email"
                    required
                    autoComplete="username"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    data-testid="login-email"
                    className="studio-input w-full rounded-xl pl-3.5 pr-9 py-2.5 text-[13.5px]"
                    placeholder={t('login.emailPlaceholder')}
                  />
                  <Mail className="w-4 h-4 absolute right-3 top-3" style={{ color: 'var(--text-muted)' }} />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    {t('login.passwordLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={startForgotPassword}
                    className="text-[11px] font-medium text-[#0052FF] hover:underline cursor-pointer"
                  >
                    {t('login.forgotPassword')}
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    data-testid="login-password"
                    placeholder={t('login.passwordPlaceholder')}
                    className="studio-input w-full rounded-xl pl-3.5 pr-10 py-2.5 text-[13.5px]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    aria-label={showPass ? t('login.hidePassword') : t('login.showPassword')}
                    className="absolute right-2.5 top-2.5 p-0.5 rounded cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {totpField}

              {forgotTip && (
                <div
                  className="text-[11.5px] rounded-xl border px-3 py-2.5 leading-relaxed"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                >
                  <Trans t={t} i18nKey="login.forgotNoMail" components={{ b: <b /> }} />
                </div>
              )}

              <label className="flex items-center gap-2 text-xs cursor-pointer select-none" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
                />
                <span>{t('login.rememberMe')}</span>
              </label>

              {error && (
                <div className="text-xs font-medium text-[#DC2626] bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                data-testid="login-submit"
                className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{busy ? t('login.submitting') : t('login.submit')}</span>
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegisterSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  {t('register.fullNameLabel')}
                </label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder={t('register.fullNamePlaceholder')}
                  className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  {t('register.workEmailLabel')}
                </label>
                <input
                  type="email"
                  required
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder={t('register.workEmailPlaceholder')}
                  className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  {t('register.passwordLabel')}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder="••••••••"
                  className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  {t('register.companyNameLabel')}
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={regCompany}
                    onChange={(e) => setRegCompany(e.target.value)}
                    placeholder={t('register.companyNamePlaceholder')}
                    className="studio-input w-full rounded-xl pl-3.5 pr-9 py-2 text-[13px]"
                  />
                  <Building2 className="w-4 h-4 absolute right-3 top-2.5" style={{ color: 'var(--text-muted)' }} />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  {t('register.inviteCodeLabel')}
                </label>
                <input
                  type="text"
                  value={regInviteCode}
                  onChange={(e) => setRegInviteCode(e.target.value)}
                  placeholder={t('register.inviteCodePlaceholder')}
                  className="studio-input w-full rounded-xl px-3.5 py-2 text-[13px] font-mono"
                />
              </div>
              {error && (
                <div className="text-xs font-medium text-[#DC2626] bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
                  {error}
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                className="studio-btn-primary w-full rounded-xl py-2.5 px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>{busy ? t('register.submitting') : t('register.submit')}</span>
              </button>
            </form>
          )}

          {mode === 'qr' && (
            <div className="py-2 flex flex-col items-center text-center space-y-3" data-testid="login-qr-panel">
              {qrLoading || !qrId ? (
                <div className="w-[172px] h-[172px] rounded-xl border flex items-center justify-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  {t('qr.generating')}
                </div>
              ) : (
                <div className="relative">
                  <QrCodeSvg value={qrId} size={172} />
                  {qrStatus === 'expired' && (
                    <div className="absolute inset-0 rounded-xl bg-[var(--bg-surface-1)]/92 flex flex-col items-center justify-center gap-2 p-3">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">{t('qr.expired')}</span>
                      <button
                        type="button"
                        onClick={initQr}
                        className="px-3 py-1.5 rounded-lg studio-btn-primary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('qr.refresh')}
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-1">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('qr.scanTitle')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <Trans
                    t={t}
                    i18nKey="qr.instructions"
                    values={{ code: qrId || '...' }}
                    components={{ b: <b />, code: <code className="font-mono font-semibold" /> }}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={initQr}
                className="text-xs font-medium text-[#0052FF] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" /> {t('qr.generateNew')}
              </button>
            </div>
          )}

        </div>

        {/* Collapsible Internal QA Switcher (Only visible when /api/health reports demo:true) */}
        {demoEnabled && !cleanMode ? (
          <div className="text-center space-y-2">
            <button
              type="button"
              data-testid="toggle-demo-accounts"
              onClick={() => setDemoExpanded((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>{t('demo.toggleLabel')}</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${demoExpanded ? 'rotate-180' : ''}`} />
            </button>

            {demoExpanded && (
              <div
                className="rounded-xl border p-3 grid grid-cols-2 gap-2 text-left"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {DEMO_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    data-testid={`demo-login-${acc.id}`}
                    disabled={busy}
                    onClick={async () => {
                      setError(null);
                      setBusy(true);
                      try {
                        await onDemoSwitch(acc.id);
                      } catch (err: any) {
                        setError(err?.message || t('errors.demoSwitchFailed'));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border px-2.5 py-2 hover:border-[#0052FF] transition cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {t(acc.nameKey)}
                      </span>
                      <span
                        className="text-[9px] font-num font-bold px-1.5 py-0.5 rounded text-white shrink-0"
                        style={{ background: acc.color }}
                      >
                        {acc.badge}
                      </span>
                    </div>
                    <div className="text-[10px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {t(acc.roleKey)}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {/* Multi-Device Enterprise Server Selector */}
        <div className="text-center space-y-2 pt-1">
          <button
            type="button"
            data-testid="login-server-toggle"
            onClick={() => setServerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium hover:underline cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <Server className="w-3.5 h-3.5 text-[#0052FF]" />
            <span>
              {activeServer
                ? t('server.current', { host: activeServer.replace(/^https?:\/\//i, '') })
                : t('server.currentDefault', { host: displayedDefaultHost })}
            </span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${serverOpen ? 'rotate-180' : ''}`} />
          </button>

          {serverOpen && (
            <div
              data-testid="login-server-panel"
              className="rounded-xl border p-3.5 space-y-2.5 text-left"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  {t('server.title')}
                </span>
              </div>
              <input
                type="url"
                data-testid="login-server-input"
                value={serverDraft}
                onChange={(e) => setServerDraft(e.target.value)}
                placeholder={t('server.urlPlaceholder')}
                className="studio-input w-full rounded-xl px-3 py-2 text-xs font-mono"
              />
              {serverProbe.message && (
                <div
                  data-testid="login-server-status"
                  className={`flex items-center gap-1.5 text-[11px] font-semibold font-num ${
                    serverProbe.ok ? 'text-[#0E9F6E]' : 'text-[#DC2626]'
                  }`}
                >
                  {serverProbe.ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
                  <span>{serverProbe.message}</span>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const defUrl = getDefaultServerUrl();
                    setServerBaseUrl('');
                    setServerDraft(defUrl);
                    setActiveServer('');
                    setServerProbe({ checking: false });
                    if (window.ekoflowDesktop?.setServerConfig) {
                      window.ekoflowDesktop.setServerConfig({ mode: 'remote', serverUrl: defUrl }).catch((err) => {
                        console.warn('setServerConfig reset failed:', err);
                      });
                    }
                    loadProviders();
                  }}
                  className="px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  {t('server.resetDefault')}
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="login-server-test-btn"
                    disabled={serverProbe.checking}
                    onClick={() => handleTestServer()}
                    className="px-3 py-1.5 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  >
                    {serverProbe.checking ? t('server.testing') : t('server.testConnection')}
                  </button>
                  <button
                    type="button"
                    data-testid="login-server-save-btn"
                    onClick={handleApplyServer}
                    className="studio-btn-primary px-3 py-1.5 rounded-lg text-[11px] cursor-pointer"
                  >
                    {t('server.apply')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
