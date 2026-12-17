import React, { useDeferredValue, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CalendarDays,
  CheckSquare,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  HardDrive,
  Link2,
  Plus,
  Search,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import type { NavTab } from '../types';

interface EntityLinksPanelProps {
  entityType: 'doc' | 'task' | 'approval' | 'event' | 'sheet' | 'file' | 'base_record';
  entityId: string;
  canWrite?: boolean;
  onNavigateTab?: (tab: NavTab) => void;
}

const TYPE_META: Record<string, { labelKey: string; Icon: React.ComponentType<any>; color: string }> = {
  task: { labelKey: 'entityLinks.types.task', Icon: CheckSquare, color: '#0052FF' },
  approval: { labelKey: 'entityLinks.types.approval', Icon: FileCheck2, color: '#D97706' },
  doc: { labelKey: 'entityLinks.types.doc', Icon: FileText, color: '#0B1F5C' },
  base_record: { labelKey: 'entityLinks.types.base_record', Icon: Table2, color: '#0F9D76' },
  event: { labelKey: 'entityLinks.types.event', Icon: CalendarDays, color: '#0284C7' },
  sheet: { labelKey: 'entityLinks.types.sheet', Icon: FileSpreadsheet, color: '#10B981' },
  file: { labelKey: 'entityLinks.types.file', Icon: HardDrive, color: '#475569' },
};

export const EntityLinksPanel: React.FC<EntityLinksPanelProps> = ({
  entityType,
  entityId,
  canWrite = true,
  onNavigateTab,
}) => {
  const { t } = useTranslation('modalsB');
  const [bundle, setBundle] = useState<{ links: any[]; backlinks: any[] }>({ links: [], backlinks: [] });
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const deferredQ = useDeferredValue(searchQ);
  const [targets, setTargets] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  async function loadLinks() {
    if (!entityId) return;
    setLoading(true);
    try {
      const res = await api.getEntityBacklinks(entityType, entityId);
      setBundle({ links: res?.links || [], backlinks: res?.backlinks || [] });
    } catch {
      setBundle({ links: [], backlinks: [] });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setPickerOpen(false);
    setSearchQ('');
    loadLinks();
  }, [entityType, entityId]);

  useEffect(() => {
    if (!pickerOpen) return;
    let cancelled = false;
    api
      .searchLinkTargets(deferredQ, entityType, entityId)
      .then((res) => {
        if (!cancelled) setTargets(res?.targets || []);
      })
      .catch(() => {
        if (!cancelled) setTargets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [pickerOpen, deferredQ, entityType, entityId]);

  function jumpToTab(tab: string) {
    if (onNavigateTab) {
      onNavigateTab(tab as NavTab);
    } else {
      window.dispatchEvent(new CustomEvent('ekoflow:navigate-tab', { detail: { tab } }));
    }
  }

  const allItems = [
    ...bundle.links.map((l) => ({ ...l, isBacklink: false })),
    ...bundle.backlinks.map((l) => ({ ...l, isBacklink: true })),
  ];

  return (
    <div
      data-testid={`entity-links-panel-${entityType}`}
      className="pt-2.5 border-t space-y-2.5 text-xs"
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="font-bold uppercase tracking-wider text-[11px] flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
          <Link2 className="w-3.5 h-3.5 text-[#0052FF]" /> {t('entityLinks.title', { count: allItems.length })}
        </div>
        {canWrite && (
          <button
            type="button"
            data-testid="entity-links-add-btn"
            onClick={() => setPickerOpen((v) => !v)}
            className="px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[#0052FF] text-[11px] font-bold flex items-center gap-1 cursor-pointer hover:opacity-90"
          >
            {pickerOpen ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
            <span>{pickerOpen ? t('entityLinks.closePicker') : t('entityLinks.addLink')}</span>
          </button>
        )}
      </div>

      {pickerOpen && (
        <div
          className="rounded-xl border p-2.5 space-y-2"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border bg-[var(--bg-surface-1)]" style={{ borderColor: 'var(--border-subtle)' }}>
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <input
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder={t('entityLinks.searchPlaceholder')}
              className="bg-transparent outline-none flex-1 text-xs"
              autoFocus
            />
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1">
            {targets.length === 0 ? (
              <div className="text-[11px] py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                {t('entityLinks.noResults')}
              </div>
            ) : (
              targets.slice(0, 12).map((tg) => {
                const m = TYPE_META[tg.type] || TYPE_META.doc;
                const typeLabel = t(m.labelKey);
                const Icon = m.Icon;
                return (
                  <button
                    key={`${tg.type}-${tg.id}`}
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.createEntityLink({
                          source_type: entityType,
                          source_id: entityId,
                          target_type: tg.type,
                          target_id: tg.id,
                          label: t('entityLinks.linkLabel', { type: typeLabel }),
                        });
                        setPickerOpen(false);
                        await loadLinks();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: m.color }} />
                      <span className="truncate font-medium">{tg.title}</span>
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 shrink-0">
                      {typeLabel}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('entityLinks.loading')}
        </div>
      ) : allItems.length === 0 ? (
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('entityLinks.empty')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {allItems.map((item) => {
            const m = TYPE_META[item.entity_type] || TYPE_META.doc;
            const typeLabel = t(m.labelKey);
            const Icon = m.Icon;
            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
              >
                <button
                  type="button"
                  onClick={() => jumpToTab(item.tab)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: m.color }} />
                  <div className="min-w-0">
                    <div className="font-semibold truncate group-hover:text-[#0052FF]">{item.title}</div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {typeLabel}
                      {item.label ? ` · ${item.label}` : ''}
                    </div>
                  </div>
                  <ArrowUpRight className="w-3 h-3 opacity-50 group-hover:opacity-100 shrink-0" />
                </button>
                {canWrite && !String(item.id).startsWith('mention-') && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteEntityLink(item.id);
                      await loadLinks();
                    }}
                    title={t('entityLinks.removeTitle')}
                    className="p-1 text-[var(--text-muted)] hover:text-[#DC2626] rounded cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
