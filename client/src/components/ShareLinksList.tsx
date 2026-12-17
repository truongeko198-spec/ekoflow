import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, Lock, Trash2 } from 'lucide-react';
import { api, formatDateShort, type CloudShareLink } from '../api';
import i18n from '../i18n';
import viCloudShare from '../locales/vi/cloudShare.json';
import enCloudShare from '../locales/en/cloudShare.json';
import zhCloudShare from '../locales/zh/cloudShare.json';

const NS = 'cloudShare';
for (const [lng, bundle] of [
  ['vi', viCloudShare],
  ['en', enCloudShare],
  ['zh', zhCloudShare],
] as const) {
  if (!i18n.hasResourceBundle(lng, NS)) i18n.addResourceBundle(lng, NS, bundle, true, false);
}

interface ShareLinksListProps {
  fileId: string;
  /** Bump to reload, e.g. after a new link is created. */
  refreshKey?: number;
}

/** Active public links of one file, with a revoke button for each. */
export const ShareLinksList: React.FC<ShareLinksListProps> = ({ fileId, refreshKey = 0 }) => {
  const { t } = useTranslation(NS);
  const [links, setLinks] = useState<CloudShareLink[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyToken, setBusyToken] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .getFileShareLinks(fileId)
      .then((res) => setLinks(Array.isArray(res?.shares) ? res.shares : []))
      .catch(() => setError(t('loadFailed')));
  }, [fileId, t]);

  useEffect(() => {
    setError(null);
    load();
  }, [load, refreshKey]);

  async function revoke(token: string) {
    setBusyToken(token);
    setError(null);
    try {
      await api.revokeShareLink(token);
      setLinks((prev) => prev.filter((l) => l.token !== token));
    } catch {
      setError(t('revokeFailed'));
    } finally {
      setBusyToken(null);
    }
  }

  if (!links.length && !error) return null;

  return (
    <div className="space-y-2" data-testid="share-links-list">
      <div className="text-[11px] font-bold" style={{ color: 'var(--text-secondary)' }}>
        {t('title', { count: links.length })}
      </div>
      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
      {links.map((l) => (
        <div
          key={l.token}
          className="flex items-center gap-2 p-2 rounded-lg border text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', opacity: l.expired ? 0.6 : 1 }}
        >
          {l.has_password ? <Lock className="w-3.5 h-3.5 shrink-0" /> : <Link2 className="w-3.5 h-3.5 shrink-0" />}
          <div className="flex-1 min-w-0">
            <div className="truncate font-mono">…{l.token.slice(-6)}</div>
            <div style={{ color: 'var(--text-muted)' }}>
              {l.expired
                ? t('expired')
                : l.expires_at
                  ? t('expiresOn', { date: formatDateShort(l.expires_at) })
                  : t('noExpiry')}
              {' · '}
              {t('downloads', { count: l.download_count })}
              {l.created_by_name ? ` · ${l.created_by_name}` : ''}
            </div>
          </div>
          <button
            onClick={() => revoke(l.token)}
            disabled={busyToken === l.token}
            className="px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer hover:bg-[var(--bg-hover)]"
            style={{ color: '#DC2626' }}
          >
            <Trash2 className="w-3 h-3" />
            {busyToken === l.token ? t('revoking') : t('revoke')}
          </button>
        </div>
      ))}
    </div>
  );
};
