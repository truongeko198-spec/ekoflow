import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { getMonthNames, getWeekdayNames } from '../../utils/fmt';
import { vnTodayIso } from '../../utils/vnDate';
import type { BaseField, BaseRecord } from '../../types';

interface BaseCalendarViewProps {
  fields: BaseField[];
  records: BaseRecord[];
  onOpenRecord: (rec: BaseRecord) => void;
  onAddRecordWithDate?: (fieldId: string, dateIso: string) => void;
}

function addDaysIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

export const BaseCalendarView: React.FC<BaseCalendarViewProps> = ({
  fields,
  records,
  onOpenRecord,
  onAddRecordWithDate,
}) => {
  const { t, i18n } = useTranslation('baseExtra');
  const weekdays = useMemo(() => getWeekdayNames('short', true, i18n.language), [i18n.language]);
  const monthNames = useMemo(() => getMonthNames('long', i18n.language), [i18n.language]);
  const dateFields = useMemo(
    () => fields.filter((f) => f.type === 'date' || f.type === 'created_at' || f.type === 'updated_at'),
    [fields],
  );
  const [dateFieldId, setDateFieldId] = useState<string>(() => dateFields[0]?.id || fields[0]?.id || '');
  const todayIso = useMemo(() => vnTodayIso(0), []);
  const [month, setMonth] = useState(() => todayIso.slice(0, 7));

  const activeDateField = dateFields.find((f) => f.id === dateFieldId) || dateFields[0] || null;
  const titleField = fields[0];

  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = `${month}-01`;
    const firstDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const grid: { day: number; iso: string; inMonth: boolean }[] = [];
    for (let i = firstDow; i > 0; i -= 1) {
      const ds = addDaysIso(first, -i);
      grid.push({ day: Number(ds.slice(8)), iso: ds, inMonth: false });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      grid.push({ day: d, iso: `${month}-${String(d).padStart(2, '0')}`, inMonth: true });
    }
    while (grid.length % 7 !== 0) {
      const ds = addDaysIso(`${month}-${String(daysInMonth).padStart(2, '0')}`, grid.length - firstDow - daysInMonth + 1);
      grid.push({ day: Number(ds.slice(8)), iso: ds, inMonth: false });
    }
    return grid;
  }, [month]);

  const recordsByDate = useMemo(() => {
    const map = new Map<string, BaseRecord[]>();
    if (!activeDateField) return map;
    for (const r of records) {
      const raw = String(r.values[activeDateField.id] || '').trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue;
      if (!map.has(raw)) map.set(raw, []);
      map.get(raw)!.push(r);
    }
    return map;
  }, [records, activeDateField]);

  const stepMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    setMonth(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
  };

  if (!activeDateField) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        {t('calendar.noDateField')}
      </div>
    );
  }

  const monthIdx = Math.max(0, Math.min(11, Number(month.slice(5)) - 1));
  const monthLabel = t('calendar.monthYear', {
    month: monthNames[monthIdx] || month.slice(5),
    year: month.slice(0, 4),
  });

  return (
    <div className="p-4 space-y-3 h-full flex flex-col" data-testid="base-calendar-view">
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => stepMonth(-1)}
            className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-bold tabular-nums min-w-[110px] text-center">
            {monthLabel}
          </span>
          <button
            type="button"
            onClick={() => stepMonth(1)}
            className="p-1.5 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setMonth(todayIso.slice(0, 7))}
            className="px-2.5 py-1 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('calendar.today')}
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span style={{ color: 'var(--text-muted)' }}>{t('calendar.byField')}</span>
          <select
            value={activeDateField.id}
            onChange={(e) => setDateFieldId(e.target.value)}
            className="studio-input rounded-lg px-2.5 py-1 text-xs"
          >
            {dateFields.map((df) => (
              <option key={df.id} value={df.id}>
                {df.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto rounded-xl border" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="grid grid-cols-7 border-b text-[11px] font-bold text-center py-2 bg-[var(--bg-sidebar)]" style={{ borderColor: 'var(--border-subtle)' }}>
          {weekdays.map((w) => (
            <div key={w} style={{ color: 'var(--text-muted)' }}>{w}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 auto-rows-[minmax(96px,1fr)]">
          {cells.map((c) => {
            const list = recordsByDate.get(c.iso) || [];
            const isToday = c.iso === todayIso;
            return (
              <div
                key={c.iso}
                className={`group border-r border-b p-1.5 flex flex-col gap-1 ${
                  c.inMonth ? 'bg-[var(--bg-surface-1)]' : 'bg-[var(--bg-subtle)]/50 opacity-60'
                }`}
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-semibold flex items-center justify-center tabular-nums ${
                      isToday ? 'bg-[#0052FF] text-white' : ''
                    }`}
                  >
                    {c.day}
                  </span>
                  {onAddRecordWithDate && (
                    <button
                      type="button"
                      onClick={() => onAddRecordWithDate(activeDateField.id, c.iso)}
                      title={t('calendar.addRecordOnDateTitle')}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--accent-soft)] text-[#0052FF] cursor-pointer transition"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="space-y-1 overflow-y-auto max-h-24">
                  {list.map((rec) => {
                    const label = (titleField && rec.values[titleField.id]) || `#${rec.auto_number || rec.id.slice(0, 6)}`;
                    return (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => onOpenRecord(rec)}
                        className="w-full text-left px-1.5 py-0.5 rounded text-[11px] font-medium truncate bg-[#0052FF]/10 text-[#0052FF] hover:bg-[#0052FF]/20 cursor-pointer"
                      >
                        {String(label)}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
