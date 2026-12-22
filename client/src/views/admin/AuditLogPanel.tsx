import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { formatDateShort, formatTimeShort } from '../../api';
import { commsExtApi } from '../../api/commsExt';
import { csvRow } from '../../utils/csv';
import type { AuditLogItem, User } from '../../types';

const AUDIT_PAGE_SIZE = 100;

interface AuditLogPanelProps {
  initialLogs: AuditLogItem[];
  initialCursor: string | null;
  isAdmin: boolean;
  getUser: (id: string | null | undefined) => User | null;
}

function mergeLogs(prev: AuditLogItem[], next: AuditLogItem[]): AuditLogItem[] {
  const seen = new Set(prev.map((l) => l.id));
  return [...prev, ...next.filter((l) => !seen.has(l.id))];
}

function matchesQuery(l: AuditLogItem, q: string): boolean {
  return (
    l.action.toLowerCase().includes(q) ||
    String(l.target_type || '').toLowerCase().includes(q) ||
    JSON.stringify(l.detail).toLowerCase().includes(q)
  );
}

export function AuditLogPanel({ initialLogs, initialCursor, isAdmin, getUser }: AuditLogPanelProps) {
  const { t } = useTranslation('adminOrg');
  const [logs, setLogs] = useState<AuditLogItem[]>(initialLogs);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ q: string; items: AuditLogItem[]; cursor: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    setLogs(initialLogs);
    setCursor(initialCursor);
  }, [initialLogs, initialCursor]);

  const trimmed = query.trim().toLowerCase();
  const serverSearch = Boolean(trimmed) && Boolean(cursor);

  useEffect(() => {
    if (!serverSearch) {
      setSearch(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setLoadError(false);
      try {
        const page = await commsExtApi.getAdminAuditLogsPage({ q: trimmed, limit: AUDIT_PAGE_SIZE });
        if (!cancelled) setSearch({ q: trimmed, items: page.items || [], cursor: page.next_cursor || null });
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serverSearch, trimmed]);

  const visibleLogs = useMemo(() => {
    if (serverSearch) return search?.q === trimmed ? search.items : [];
    if (!trimmed) return logs;
    return logs.filter((l) => matchesQuery(l, trimmed));
  }, [serverSearch, search, trimmed, logs]);

  const activeCursor = serverSearch ? (search?.q === trimmed ? search.cursor : null) : trimmed ? null : cursor;

  async function loadMore() {
    if (!activeCursor || loading) return;
    setLoading(true);
    setLoadError(false);
    try {
      const page = await commsExtApi.getAdminAuditLogsPage({
        q: serverSearch ? trimmed : undefined,
        before: activeCursor,
        limit: AUDIT_PAGE_SIZE,
      });
      const items = page.items || [];
      const nextCursor = page.next_cursor || null;
      if (serverSearch) {
        setSearch((prev) => (prev && prev.q === trimmed ? { ...prev, items: mergeLogs(prev.items, items), cursor: nextCursor } : prev));
      } else {
        setLogs((prev) => mergeLogs(prev, items));
        setCursor(nextCursor);
      }
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }

  function exportAuditCsv() {
    const lines = [csvRow(['Time', 'Actor', 'Action', 'Target', 'Detail'])];
    for (const l of visibleLogs) {
      lines.push(csvRow([l.created_at, getUser(l.actor_id)?.name || l.actor_id, l.action, l.target_type, JSON.stringify(l.detail)]));
    }
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ekoflow-audit-logs.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
      <div className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
        <span className="text-xs font-bold">{t('security.audit.title', { count: visibleLogs.length })}</span>
        <div className="flex items-center gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('security.audit.filterPlaceholder')}
            className="studio-input rounded-lg px-2.5 py-1 text-xs w-44"
          />
          <button
            type="button"
            onClick={exportAuditCsv}
            className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Download className="w-3.5 h-3.5" /> {t('security.audit.exportCsvBtn')}
          </button>
          {isAdmin && (
            <a
              href={commsExtApi.downloadAdminAuditCsvUrl(query.trim())}
              download="ekoflow-audit-logs.csv"
              className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Download className="w-3.5 h-3.5" /> {t('security.audit.downloadAllBtn')}
            </a>
          )}
        </div>
      </div>
      <div className="overflow-x-auto max-h-72" data-testid="audit-log-list">
        <table className="w-full text-left border-collapse text-xs min-w-[600px]">
          <tbody>
            {visibleLogs.map((l) => (
              <tr key={l.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <td className="py-2 px-3.5 font-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {formatDateShort(l.created_at)} {formatTimeShort(l.created_at)}
                </td>
                <td className="py-2 px-3.5 font-semibold">{getUser(l.actor_id)?.name || l.actor_id}</td>
                <td className="py-2 px-3.5 font-mono text-[11px] text-[#0052FF]">{l.action}</td>
                <td className="py-2 px-3.5 font-mono text-[11px] truncate max-w-md" style={{ color: 'var(--text-secondary)' }}>
                  {JSON.stringify(l.detail)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {(activeCursor || loading || loadError) && (
          <div className="px-4 py-2 flex items-center justify-center gap-3 text-xs">
            {loadError && <span style={{ color: 'var(--text-danger, #DC2626)' }}>{t('security.audit.loadError')}</span>}
            {activeCursor && (
              <button
                type="button"
                data-testid="audit-log-load-more"
                disabled={loading}
                onClick={loadMore}
                className="px-3 py-1 rounded-lg border font-semibold hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-60 disabled:cursor-default"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {loading ? t('security.audit.loading') : t('security.audit.loadMore')}
              </button>
            )}
            {!activeCursor && loading && <span style={{ color: 'var(--text-muted)' }}>{t('security.audit.loading')}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
