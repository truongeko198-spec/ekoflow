import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, LogOut, Moon, ShieldAlert, ShieldCheck, Sun, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, setAuthToken } from '../../api';
import { AdminPlatformOpsSection } from './AdminPlatformOpsSection';
import type { ThemeMode, User } from '../../types';

export const PlatformOpsPortal: React.FC = () => {
  const { t } = useTranslation('adminSectionsB');
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [requires2fa, setRequires2fa] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [twoFaModalOpen, setTwoFaModalOpen] = useState(false);
  const [twoFaSetup, setTwoFaSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [twoFaVerifyCode, setTwoFaVerifyCode] = useState('');
  const [twoFaBusy, setTwoFaBusy] = useState(false);
  const [twoFaErr, setTwoFaErr] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem('ekoflow-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('ekoflow-theme', theme);
    } catch {}
  }, [theme]);

  async function checkMe() {
    setChecking(true);
    try {
      const me = await api.me();
      setUser(me?.user || null);
    } catch {
      setUser(null);
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    checkMe();
  }, []);

  function flash(msg: string) {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2800);
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginErr(null);
    setBusy(true);
    try {
      const res = await api.login(email.trim(), password, requires2fa ? totpCode.trim() : undefined);
      setAuthToken(res.token);
      setUser(res.user);
      setPassword('');
      setRequires2fa(false);
      setTotpCode('');
    } catch (err: any) {
      if (err?.requires_2fa) {
        setRequires2fa(true);
      }
      setLoginErr(err?.message || t('platformPortal.login.failed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpen2faModal() {
    setTwoFaErr(null);
    setTwoFaVerifyCode('');
    setTwoFaSetup(null);
    setTwoFaModalOpen(true);
    if (!user?.totp_enabled) {
      setTwoFaBusy(true);
      try {
        const res = await api.setup2fa();
        setTwoFaSetup(res);
      } catch (err: any) {
        setTwoFaErr(err?.message || t('platformPortal.twoFa.initFailed'));
      } finally {
        setTwoFaBusy(false);
      }
    }
  }

  async function handleConfirm2fa(e: React.FormEvent) {
    e.preventDefault();
    setTwoFaErr(null);
    setTwoFaBusy(true);
    try {
      if (user?.totp_enabled) {
        await api.disable2fa(twoFaVerifyCode.trim());
        setUser((prev) => (prev ? { ...prev, totp_enabled: false } : prev));
        flash(t('platformPortal.twoFa.disabledNotice'));
      } else {
        await api.verify2fa(twoFaVerifyCode.trim());
        setUser((prev) => (prev ? { ...prev, totp_enabled: true } : prev));
        flash(t('platformPortal.twoFa.enabledNotice'));
      }
      setTwoFaModalOpen(false);
      setTwoFaVerifyCode('');
      setTwoFaSetup(null);
    } catch (err: any) {
      setTwoFaErr(err?.message || t('platformPortal.twoFa.invalidCode'));
    } finally {
      setTwoFaBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {}
    setAuthToken(null);
    setUser(null);
  }

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center text-xs" style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
        {t('platformPortal.checking')}
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}>
        <form
          onSubmit={handleLogin}
          data-testid="ops-login-form"
          className="studio-card rounded-2xl p-6 w-full max-w-sm space-y-4 border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5">
            <img src="/brand/ekotech-appicon-blue.svg" alt="EkoTech" className="w-9 h-9 rounded-xl" />
            <div>
              <h1 className="text-base font-extrabold">{t('platformPortal.brandName')}</h1>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('platformPortal.login.subtitle')}
              </p>
            </div>
          </div>

          {loginErr && (
            <div className="rounded-lg px-3 py-2 text-xs bg-red-500/12 text-[#DC2626] font-medium">
              {loginErr}
            </div>
          )}

          <div className="space-y-2.5 text-xs">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('platformPortal.login.emailPlaceholder')}
              className="studio-input w-full px-3 py-2 rounded-[6px]"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('platformPortal.login.passwordPlaceholder')}
              className="studio-input w-full px-3 py-2 rounded-[6px]"
            />
            {requires2fa && (
              <div className="space-y-1 pt-1">
                <label className="block text-[11px] font-semibold text-[#0052FF]">
                  {t('platformPortal.login.totpLabel')}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="000000"
                  data-testid="ops-totp-input"
                  className="studio-input w-full px-3 py-2 rounded-[6px] font-mono tracking-widest text-center"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={busy}
            className="studio-btn-primary w-full py-2 rounded-[6px] text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            {busy
              ? t('platformPortal.login.verifying')
              : requires2fa
                ? t('platformPortal.login.confirm2fa')
                : t('platformPortal.login.submit')}
          </button>
        </form>
      </div>
    );
  }

  if (!user.is_platform_admin) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}>
        <div
          data-testid="ops-forbidden-panel"
          className="studio-card rounded-2xl p-6 max-w-md w-full text-center space-y-3 border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <ShieldAlert className="w-10 h-10 text-[#DC2626] mx-auto" />
          <h2 className="text-base font-extrabold">{t('platformPortal.forbidden.title')}</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('platformPortal.forbidden.description')}
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <a
              href="/"
              className="px-3.5 py-2 rounded-[6px] border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {t('platformPortal.forbidden.backToWorkspace')}
            </a>
            <button
              type="button"
              onClick={handleLogout}
              className="studio-btn-primary px-3.5 py-2 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> {t('platformPortal.logout')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }} data-testid="standalone-ops-portal">
      <header
        className="h-[54px] px-4 sm:px-6 border-b flex items-center justify-between gap-3 shrink-0"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2.5">
          <img src="/brand/ekotech-appicon-blue.svg" alt="EkoTech Ops" className="w-7 h-7 rounded-lg" />
          <span className="text-sm font-extrabold">{t('platformPortal.brandName')}</span>
          <span className="hidden sm:inline-block px-2 py-0.5 rounded-[4px] bg-[#0052FF]/12 text-[#0052FF] text-[10.5px] font-bold">
            {t('platformPortal.consoleBadge')}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {notice && (
            <span className="hidden md:inline-block px-2.5 py-1 rounded-[6px] bg-emerald-500/12 text-[#0F9D76] font-semibold">
              {notice}
            </span>
          )}
          <span className="hidden sm:inline text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {user.name} ({user.email})
          </span>
          <button
            type="button"
            data-testid="ops-2fa-btn"
            onClick={handleOpen2faModal}
            className={`px-2.5 py-1.5 rounded-[6px] border font-semibold flex items-center gap-1.5 cursor-pointer ${
              user.totp_enabled
                ? 'bg-emerald-500/12 text-[#0F9D76] border-emerald-500/30'
                : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={user.totp_enabled ? undefined : { borderColor: 'var(--border-subtle)' }}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{user.totp_enabled ? t('platformPortal.header.twoFaEnabled') : t('platformPortal.header.twoFaSetup')}</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme((th) => (th === 'light' ? 'dark' : 'light'))}
            className="p-1.5 rounded-[6px] border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
            title={t('platformPortal.header.toggleTheme')}
          >
            {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="px-2.5 py-1.5 rounded-[6px] border font-semibold text-[#DC2626] hover:bg-red-500/10 cursor-pointer flex items-center gap-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <LogOut className="w-3.5 h-3.5" /> {t('platformPortal.logout')}
          </button>
        </div>
      </header>

      {twoFaModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirm2fa}
            data-testid="ops-2fa-modal"
            className="studio-card rounded-2xl p-5 w-full max-w-md space-y-4 border"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <ShieldCheck className="w-4 h-4 text-[#0052FF]" />
                <span>{user.totp_enabled ? t('platformPortal.twoFaModal.disableTitle') : t('platformPortal.twoFaModal.setupTitle')}</span>
              </div>
              <button
                type="button"
                onClick={() => setTwoFaModalOpen(false)}
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {twoFaErr && (
              <div className="rounded-lg px-3 py-2 text-xs bg-red-500/12 text-[#DC2626] font-medium">
                {twoFaErr}
              </div>
            )}

            {!user.totp_enabled && twoFaSetup && (
              <div className="space-y-2 text-xs">
                <p style={{ color: 'var(--text-muted)' }}>
                  {t('platformPortal.twoFaModal.scanHint')}
                </p>
                <div
                  className="p-2.5 rounded-lg border font-mono text-[11px] break-all select-all"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                  data-testid="ops-2fa-secret"
                >
                  {twoFaSetup.secret}
                </div>
                <div
                  className="p-2 rounded-lg border font-mono text-[10px] break-all opacity-75"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {twoFaSetup.otpauth_uri}
                </div>
              </div>
            )}

            <div className="space-y-1.5 text-xs">
              <label className="block font-semibold">
                {user.totp_enabled ? t('platformPortal.twoFaModal.disablePrompt') : t('platformPortal.twoFaModal.enablePrompt')}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={twoFaVerifyCode}
                onChange={(e) => setTwoFaVerifyCode(e.target.value)}
                placeholder="123456"
                data-testid="ops-2fa-code-input"
                className="studio-input w-full px-3 py-2 rounded-[6px] font-mono tracking-widest text-center"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1 text-xs">
              <button
                type="button"
                onClick={() => setTwoFaModalOpen(false)}
                className="px-3 py-1.5 rounded-[6px] border cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('platformPortal.twoFaModal.close')}
              </button>
              <button
                type="submit"
                disabled={twoFaBusy}
                className="px-3.5 py-1.5 rounded-[6px] bg-[#0052FF] text-white font-bold cursor-pointer disabled:opacity-60"
              >
                {twoFaBusy
                  ? t('platformPortal.twoFaModal.processing')
                  : user.totp_enabled
                    ? t('platformPortal.twoFaModal.confirmDisable')
                    : t('platformPortal.twoFaModal.confirmEnable')}
              </button>
            </div>
          </form>
        </div>
      )}

      <main className="flex-1 p-4 sm:p-6">
        <div className="max-w-7xl mx-auto">
          <AdminPlatformOpsSection onNotice={flash} />
        </div>
      </main>
    </div>
  );
};
