import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../utils/fmt';
import { vnTodayIso } from '../../utils/vnDate';
import type { BaseField, BaseRecord } from '../../types';

interface BaseGanttViewProps {
  fields: BaseField[];
  records: BaseRecord[];
  onOpenRecord: (rec: BaseRecord) => void;
}

function dayDiff(aIso: string, bIso: string): number {
  const a = Date.parse(`${aIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${bIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function addDays(iso: string, delta: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

export const BaseGanttView: React.FC<BaseGanttViewProps> = ({ fields, records, onOpenRecord }) => {
  const { t, i18n } = useTranslation('baseExtra');
  const dateFields = useMemo(
    () => fields.filter((f) => f.type === 'date' || f.type === 'created_at' || f.type === 'updated_at'),
    [fields],
  );
  const [startFieldId, setStartFieldId] = useState<string>(() => dateFields[0]?.id || '');
  const [endFieldId, setEndFieldId] = useState<string>(() => dateFields[1]?.id || dateFields[0]?.id || '');
  const titleField = fields[0];
  const todayIso = useMemo(() => vnTodayIso(0), []);

  const activeStart = dateFields.find((f) => f.id === startFieldId) || dateFields[0] || null;
  const activeEnd = dateFields.find((f) => f.id === endFieldId) || activeStart;

  const { rangeStart, totalDays, items } = useMemo(() => {
    const rows = records.map((rec) => {
      const sRaw = activeStart ? String(rec.values[activeStart.id] || '').slice(0, 10) : '';
      const eRaw = activeEnd ? String(rec.values[activeEnd.id] || '').slice(0, 10) : '';
      const validS = /^\d{4}-\d{2}-\d{2}$/.test(sRaw) ? sRaw : /^\d{4}-\d{2}-\d{2}$/.test(eRaw) ? eRaw : todayIso;
      const validE = /^\d{4}-\d{2}-\d{2}$/.test(eRaw) && eRaw >= validS ? eRaw : validS;
      return { rec, start: validS, end: validE };
    });

    const minDate = rows.reduce((min, it) => (it.start < min ? it.start : min), addDays(todayIso, -5));
    const maxDate = rows.reduce((max, it) => (it.end > max ? it.end : max), addDays(todayIso, 20));
    const span = Math.max(14, Math.min(90, dayDiff(minDate, maxDate) + 3));
    return { rangeStart: minDate, totalDays: span, items: rows };
  }, [records, activeStart, activeEnd, todayIso]);

  const dayHeaders = useMemo(
    () => Array.from({ length: totalDays }, (_, idx) => addDays(rangeStart, idx)),
    [rangeStart, totalDays],
  );

  if (!activeStart) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('gantt.noDateField')}
      </div>
    );
  }

  return (
    <div className="p-4 space-y-3 h-full flex flex-col" data-testid="base-gantt-view">
      <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
        <label className="flex items-center gap-1.5">
          <span style={{ color: 'var(--text-muted)' }}>{t('gantt.startLabel')}</span>
          <select
            value={activeStart.id}
            onChange={(e) => setStartFieldId(e.target.value)}
            className="studio-input rounded-lg px-2 py-1 text-xs"
          >
            {dateFields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span style={{ color: 'var(--text-muted)' }}>{t('gantt.endLabel')}</span>
          <select
            value={activeEnd?.id || ''}
            onChange={(e) => setEndFieldId(e.target.value)}
            className="studio-input rounded-lg px-2 py-1 text-xs"
          >
            {dateFields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex-1 min-h-0 overflow-auto rounded-xl border bg-[var(--bg-surface-1)]" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="min-w-[780px]">
          <div className="flex border-b bg-[var(--bg-sidebar)] sticky top-0 z-10 text-[10.5px] font-semibold" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="w-52 shrink-0 px-3 py-2 border-r" style={{ borderColor: 'var(--border-subtle)' }}>
              {t('gantt.recordCol')}
            </div>
            <div className="flex-1 grid" style={{ gridTemplateColumns: `repeat(${totalDays}, minmax(26px, 1fr))` }}>
              {dayHeaders.map((d) => (
                <div
                  key={d}
                  className={`py-2 text-center border-r tabular-nums ${
                    d === todayIso ? 'bg-[#0052FF]/12 text-[#0052FF] font-bold' : ''
                  }`}
                  style={{ borderColor: 'var(--border-hairline)', color: d === todayIso ? '#0052FF' : 'var(--text-muted)' }}
                >
                  {formatDate(`${d}T00:00:00+07:00`, { day: '2-digit', month: '2-digit' }, i18n.language)}
                </div>
              ))}
            </div>
          </div>

          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {items.map(({ rec, start, end }) => {
              const title = (titleField && rec.values[titleField.id]) || `#${rec.auto_number || rec.id.slice(0, 6)}`;
              const leftDays = Math.max(0, dayDiff(rangeStart, start));
              const durDays = Math.max(1, dayDiff(start, end) + 1);
              const leftPct = (leftDays / totalDays) * 100;
              const widthPct = Math.min(100 - leftPct, (durDays / totalDays) * 100);
              return (
                <div
                  key={rec.id}
                  onClick={() => onOpenRecord(rec)}
                  className="flex items-center hover:bg-[var(--bg-hover)] cursor-pointer text-xs"
                >
                  <div className="w-52 shrink-0 px-3 py-2.5 border-r truncate font-medium" style={{ borderColor: 'var(--border-subtle)' }}>
                    {String(title)}
                  </div>
                  <div className="flex-1 relative h-9">
                    <div
                      title={`${title} (${start} → ${end})`}
                      style={{ left: `${leftPct}%`, width: `${Math.max(widthPct, 2.5)}%` }}
                      className="absolute top-1.5 h-6 rounded-md bg-[#0052FF]/85 hover:bg-[#0052FF] text-white text-[10.5px] font-semibold px-2 flex items-center truncate shadow-sm"
                    >
                      {String(title)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
