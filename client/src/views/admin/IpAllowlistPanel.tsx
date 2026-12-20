import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, Loader2 } from 'lucide-react';
import { api } from '../../api';

interface IpAllowlistPanelProps {
  rules: string[];
  isAdmin: boolean;
  onSaved: () => Promise<void> | void;
  onNotice: (msg: string) => void;
}

export const IpAllowlistPanel: React.FC<IpAllowlistPanelProps> = ({ rules, isAdmin, onSaved, onNotice }) => {
  const { t } = useTranslation('adminOrg');
  const [text, setText] = useState(rules.join('\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [myIp, setMyIp] = useState('');

  useEffect(() => {
    setText(rules.join('\n'));
  }, [rules]);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .adminMyIp()
      .then((res) => setMyIp(res.ip || ''))
      .catch(() => setMyIp(''));
  }, [isAdmin]);

  const listed = text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

  async function save(next: string) {
    setBusy(true);
    setError(null);
    try {
      const list = next
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.adminUpdateOrganization({ policies: { login_ip_allowlist: list } });
      await onSaved();
      onNotice(list.length ? t('ipAllowlist.saved', { count: list.length }) : t('ipAllowlist.cleared'));
    } catch (err: any) {
      setError(err?.message || t('security.policyUpdateError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-4 space-y-2" data-testid="admin-ip-allowlist">
      <div className="flex items-start gap-2">
        <Globe className="w-4 h-4 mt-0.5 text-[#0052FF] shrink-0" />
        <div>
          <div className="text-xs font-bold">{t('ipAllowlist.title')}</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {rules.length ? t('ipAllowlist.active', { count: rules.length }) : t('ipAllowlist.off')}
          </div>
        </div>
      </div>
      <textarea
        value={text}
        disabled={!isAdmin || busy}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder={'203.0.113.10\n198.51.100.0/24'}
        className="studio-input w-full rounded-lg px-2.5 py-2 text-xs font-mono"
      />
      {myIp && (
        <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <span>{t('ipAllowlist.currentIp', { ip: myIp })}</span>
          {isAdmin && !listed.includes(myIp) && (
            <button
              type="button"
              onClick={() => setText((prev) => (prev.trim() ? `${prev.trim()}\n${myIp}` : myIp))}
              data-testid="admin-ip-allowlist-add-mine"
              className="font-semibold text-[#0052FF] hover:underline cursor-pointer"
            >
              {t('ipAllowlist.addCurrent')}
            </button>
          )}
        </div>
      )}
      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
      {isAdmin && (
        <div className="flex justify-end gap-2">
          {rules.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => save('')}
              className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {t('ipAllowlist.turnOff')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => save(text)}
            data-testid="admin-ip-allowlist-save"
            className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t('ipAllowlist.save')}
          </button>
        </div>
      )}
    </div>
  );
};
