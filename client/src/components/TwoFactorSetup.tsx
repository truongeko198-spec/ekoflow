import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, ShieldCheck } from 'lucide-react';
import { api } from '../api';

interface TwoFactorSetupProps {
  enabled: boolean;
  required?: boolean;
  onChanged: (enabled: boolean) => void | Promise<void>;
}

export const TwoFactorSetup: React.FC<TwoFactorSetupProps> = ({ enabled, required = false, onChanged }) => {
  const { t } = useTranslation('settings');
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    setQrDataUrl('');
    if (!setup?.otpauth_uri) return undefined;
    import('qrcode')
      .then((mod) => mod.toDataURL(setup.otpauth_uri, { margin: 1, width: 176, errorCorrectionLevel: 'M' }))
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setup?.otpauth_uri]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      setSetup(await api.setup2fa());
    } catch (err: any) {
      setError(err?.message || t('twoFactor.error'));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (enabled) {
        await api.disable2fa(code.trim());
        await onChanged(false);
      } else {
        await api.verify2fa(code.trim());
        setSetup(null);
        await onChanged(true);
      }
      setCode('');
    } catch (err: any) {
      setError(err?.message || t('twoFactor.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border p-3 space-y-3 text-xs" style={{ borderColor: 'var(--border-subtle)' }} data-testid="two-factor-setup">
      <div className="flex items-start gap-2">
        <ShieldCheck className={`w-4 h-4 mt-0.5 shrink-0 ${enabled ? 'text-[#10B981]' : 'text-[var(--text-muted)]'}`} />
        <div>
          <div className="font-bold">{t('twoFactor.title')}</div>
          <div style={{ color: 'var(--text-muted)' }}>
            {enabled ? t('twoFactor.on') : required ? t('twoFactor.requiredByOrg') : t('twoFactor.off')}
          </div>
        </div>
      </div>

      {!enabled && !setup && (
        <button
          type="button"
          onClick={start}
          disabled={busy}
          data-testid="two-factor-start"
          className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
        >
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {t('twoFactor.start')}
        </button>
      )}

      {!enabled && setup && (
        <div className="space-y-2">
          <p style={{ color: 'var(--text-secondary)' }}>{t('twoFactor.step1')}</p>
          {qrDataUrl && (
            <img
              src={qrDataUrl}
              alt={t('twoFactor.qrAlt')}
              width={176}
              height={176}
              data-testid="two-factor-qr"
              className="rounded-lg border bg-white p-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          )}
          <div
            className="p-2.5 rounded-lg border font-mono text-[11px] break-all select-all"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
            data-testid="two-factor-secret"
          >
            {setup.secret}
          </div>
          <a href={setup.otpauth_uri} className="inline-block text-[#0052FF] font-semibold hover:underline">
            {t('twoFactor.openApp')}
          </a>
        </div>
      )}

      {(enabled || setup) && !(enabled && required) && (
        <form onSubmit={submit} className="space-y-1.5">
          <label className="block font-semibold">{enabled ? t('twoFactor.disableLabel') : t('twoFactor.verifyLabel')}</label>
          <div className="flex gap-2">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              data-testid="two-factor-code"
              className="studio-input flex-1 rounded-lg px-3 py-2 font-num tracking-widest"
            />
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className={`px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                enabled ? 'border text-[#DC2626]' : 'studio-btn-primary'
              }`}
              style={enabled ? { borderColor: 'var(--border-subtle)' } : undefined}
            >
              {enabled ? t('twoFactor.disable') : t('twoFactor.verify')}
            </button>
          </div>
        </form>
      )}

      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
    </div>
  );
};
