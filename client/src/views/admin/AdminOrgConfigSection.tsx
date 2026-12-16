import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, HardDrive, KeyRound, Mail, RefreshCw, Trash2 } from 'lucide-react';
import { api, formatBytes } from '../../api';
import type { OrgConfig } from '../../api';
import { formatDateTime } from '../../utils/fmt';

interface Props {
  onNotice?: (msg: string) => void;
  onGeminiKeyChange?: (configured: boolean) => void;
  onOpenMailGateway?: () => void;
}

/** R32 mục 1 bản gọn: khóa Gemini, chế độ dịch, mail và dung lượng của công ty trên một trang. */
export const AdminOrgConfigSection: React.FC<Props> = ({ onNotice, onGeminiKeyChange, onOpenMailGateway }) => {
  const { t, i18n } = useTranslation('adminConfig');
  const [cfg, setCfg] = useState<OrgConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | 'dict' | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = useCallback(
    (next: OrgConfig) => {
      setCfg(next);
      onGeminiKeyChange?.(next.ai.key.configured);
    },
    [onGeminiKeyChange],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      apply(await api.getOrgConfig());
    } catch (err: any) {
      setError(err?.message || t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [apply, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const runTest = async (useDraft: boolean) => {
    setBusy('test');
    setTestResult(null);
    try {
      const r = await api.testOrgGeminiKey(useDraft ? keyDraft.trim() : undefined);
      setTestResult({ ok: true, text: t('ai.testOk', { ms: r.latency_ms ?? 0 }) });
    } catch (err: any) {
      setTestResult({ ok: false, text: err?.message || t('ai.testFailed') });
    } finally {
      setBusy(null);
    }
  };

  const saveKey = async () => {
    setBusy('save');
    try {
      apply(await api.updateOrgAiConfig({ api_key: keyDraft.trim() }));
      setKeyDraft('');
      setTestResult(null);
      onNotice?.(t('ai.saved'));
    } catch (err: any) {
      onNotice?.(err?.message || t('saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const removeKey = async () => {
    if (!window.confirm(t('ai.removeConfirm'))) return;
    setBusy('remove');
    try {
      apply(await api.removeOrgGeminiKey());
      setTestResult(null);
      onNotice?.(t('ai.removed'));
    } catch (err: any) {
      onNotice?.(err?.message || t('saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const toggleDictionary = async () => {
    if (!cfg) return;
    setBusy('dict');
    try {
      apply(await api.updateOrgAiConfig({ dictionary_mode: !cfg.ai.dictionary_mode }));
    } catch (err: any) {
      onNotice?.(err?.message || t('saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const card = (icon: React.ReactNode, title: string, children: React.ReactNode, testId: string) => (
    <section className="rounded-xl border" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }} data-testid={testId}>
      <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        {icon}
        <h3 className="text-[13px] font-bold">{title}</h3>
      </div>
      <div className="px-4 py-3 space-y-2 text-xs">{children}</div>
    </section>
  );

  const muted = { color: 'var(--text-muted)' } as const;
  const draftOk = /^[A-Za-z0-9_-]{16,200}$/.test(keyDraft.trim());
  const usedPct =
    cfg && cfg.storage.quota_bytes > 0 ? Math.min(100, Math.round((cfg.storage.used_bytes / cfg.storage.quota_bytes) * 100)) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">{t('title')}</h2>
          <p className="text-xs" style={muted}>
            {t('subtitle')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="studio-btn-secondary px-3 py-2 rounded-lg text-xs cursor-pointer flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('reload')}
        </button>
      </div>

      {error && <div className="text-xs text-[var(--status-danger-text)]">{error}</div>}

      {cfg && (
        <>
          {card(
            <Bot className="w-4 h-4 text-[#0052FF]" />,
            t('ai.title'),
            <>
              <p style={muted}>{t('ai.description')}</p>
              <div className="flex items-center gap-2" data-testid="cfg-ai-status">
                <KeyRound className="w-3.5 h-3.5" style={muted} />
                {cfg.ai.key.configured ? (
                  <span>
                    {t('ai.keySaved', { masked: cfg.ai.key.masked || '••••' })}
                    {cfg.ai.key.updated_at && (
                      <span style={muted}> · {formatDateTime(cfg.ai.key.updated_at, undefined, i18n.language)}</span>
                    )}
                  </span>
                ) : (
                  <span style={{ color: 'var(--status-warning-text, #d97706)' }}>{t('ai.noKey')}</span>
                )}
              </div>
              {cfg.ai.key.configured && !cfg.ai.key.readable && (
                <p style={{ color: 'var(--status-danger-text, #dc2626)' }}>{t('ai.unreadable')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  placeholder={cfg.ai.key.configured ? t('ai.replacePlaceholder') : t('ai.placeholder')}
                  className="studio-input flex-1 min-w-[220px] rounded-lg px-3 py-2"
                  data-testid="cfg-ai-key-input"
                />
                <button
                  type="button"
                  onClick={() => void runTest(Boolean(keyDraft.trim()))}
                  disabled={busy !== null || (!keyDraft.trim() && !cfg.ai.key.configured) || (Boolean(keyDraft.trim()) && !draftOk)}
                  className="studio-btn-secondary px-3 py-2 rounded-lg cursor-pointer"
                  data-testid="cfg-ai-test"
                >
                  {busy === 'test' ? t('ai.testing') : t('ai.test')}
                </button>
                <button
                  type="button"
                  onClick={() => void saveKey()}
                  disabled={busy !== null || !draftOk}
                  className="studio-btn-primary px-3 py-2 rounded-lg cursor-pointer"
                  data-testid="cfg-ai-save"
                >
                  {t('ai.save')}
                </button>
                {cfg.ai.key.configured && (
                  <button
                    type="button"
                    onClick={() => void removeKey()}
                    disabled={busy !== null}
                    className="studio-btn-secondary px-3 py-2 rounded-lg cursor-pointer flex items-center gap-1"
                    title={t('ai.remove')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t('ai.remove')}
                  </button>
                )}
              </div>
              {keyDraft.trim() && !draftOk && <p style={{ color: 'var(--status-warning-text, #d97706)' }}>{t('ai.badFormat')}</p>}
              {testResult && (
                <p
                  data-testid="cfg-ai-test-result"
                  style={{ color: testResult.ok ? 'var(--status-success-text, #16a34a)' : 'var(--status-danger-text, #dc2626)' }}
                >
                  {testResult.text}
                </p>
              )}
              <p style={muted}>{t('ai.getKeyHint')}</p>
              <label className="flex items-start gap-2 pt-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.ai.dictionary_mode}
                  onChange={() => void toggleDictionary()}
                  disabled={busy !== null}
                  className="mt-0.5"
                  data-testid="cfg-dictionary-mode"
                />
                <span>
                  <span className="font-semibold">{t('ai.dictionaryLabel')}</span>
                  <span className="block" style={muted}>
                    {t('ai.dictionaryHint')}
                  </span>
                </span>
              </label>
            </>,
            'cfg-ai',
          )}

          {card(
            <Mail className="w-4 h-4 text-[#0E9F6E]" />,
            t('mail.title'),
            <>
              <div>
                <span className="font-semibold">{t('mail.company')}: </span>
                {cfg.mail.company_account.configured ? (
                  <span>
                    {cfg.mail.company_account.email}
                    <span style={muted}> · {cfg.mail.company_account.smtp_host}</span>
                    {cfg.mail.company_account.has_error && (
                      <span style={{ color: 'var(--status-danger-text, #dc2626)' }}> · {t('mail.hasError')}</span>
                    )}
                  </span>
                ) : (
                  <span style={muted}>{t('mail.companyNone')}</span>
                )}
              </div>
              <div>
                <span className="font-semibold">{t('mail.system')}: </span>
                {cfg.mail.system_driver ? (
                  <span>{cfg.mail.system_driver.toUpperCase()}</span>
                ) : (
                  <span style={{ color: 'var(--status-warning-text, #d97706)' }}>{t('mail.systemNone')}</span>
                )}
              </div>
              <p style={muted}>{t('mail.hint')}</p>
              {onOpenMailGateway && (
                <button type="button" onClick={onOpenMailGateway} className="studio-btn-secondary px-3 py-2 rounded-lg cursor-pointer">
                  {t('mail.open')}
                </button>
              )}
            </>,
            'cfg-mail',
          )}

          {card(
            <HardDrive className="w-4 h-4 text-[#7C3AED]" />,
            t('storage.title'),
            <>
              <div className="flex items-center justify-between">
                <span>
                  {t('storage.used', {
                    used: formatBytes(cfg.storage.used_bytes),
                    quota: formatBytes(cfg.storage.quota_bytes),
                  })}
                </span>
                <span className="font-semibold">{usedPct}%</span>
              </div>
              <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--bg-hover)' }}>
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${usedPct}%`,
                    background: usedPct >= 90 ? 'var(--status-danger-text, #dc2626)' : usedPct >= 75 ? '#d97706' : '#0052FF',
                  }}
                />
              </div>
              <p style={muted}>
                {t('storage.plan', { plan: cfg.storage.plan || '-' })} · {t('storage.hint')}
              </p>
            </>,
            'cfg-storage',
          )}
        </>
      )}
    </div>
  );
};
