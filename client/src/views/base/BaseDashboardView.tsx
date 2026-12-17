import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3, RefreshCw } from 'lucide-react';
import { api, formatVnd } from '../../api';
import { formatNumber } from '../../utils/fmt';
import { SectionCard } from '../../components/ui';
import type { BaseField } from '../../types';

interface BaseDashboardViewProps {
  tableId: string;
  tableName: string;
  fields: BaseField[];
  recordsCount: number;
}

interface AnalyticsBucket {
  label: string;
  count: number;
  sum: number;
}

interface BaseAnalyticsResponse {
  table_id: string;
  total_records: number;
  group_field: { id: string; name: string } | null;
  metric_field: { id: string; name: string } | null;
  total_metric: number;
  avg_metric: number;
  series: AnalyticsBucket[];
}

const NUMERIC_TYPES = ['currency_vnd', 'number', 'progress'];

export const BaseDashboardView: React.FC<BaseDashboardViewProps> = ({
  tableId,
  tableName,
  fields,
  recordsCount,
}) => {
  const { t } = useTranslation('baseExtra');
  const [groupByFieldId, setGroupByFieldId] = useState<string>('');
  const [metricFieldId, setMetricFieldId] = useState<string>('');
  const [analytics, setAnalytics] = useState<BaseAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const numericFields = fields.filter((f) => NUMERIC_TYPES.includes(f.type));
  const selectedMetricField =
    fields.find((f) => f.id === (analytics?.metric_field?.id || metricFieldId)) || null;
  const isCurrencyMetric = selectedMetricField?.type === 'currency_vnd';

  const formatMetric = (val: number) => {
    if (isCurrencyMetric) return formatVnd(val);
    return formatNumber(val, { maximumFractionDigits: 2 });
  };

  async function loadAnalytics(g = groupByFieldId, m = metricFieldId) {
    if (!tableId) return;
    setLoading(true);
    try {
      const data = await api.getBaseAnalytics(tableId, g, m);
      setAnalytics(data);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setGroupByFieldId('');
    setMetricFieldId('');
    loadAnalytics('', '');
  }, [tableId, recordsCount]);

  useEffect(() => {
    loadAnalytics(groupByFieldId, metricFieldId);
  }, [groupByFieldId, metricFieldId]);

  const series = analytics?.series || [];
  const maxSum = Math.max(1, ...series.map((s) => Math.abs(s.sum) || s.count || 0));
  const totalCount = Math.max(1, series.reduce((acc, s) => acc + s.count, 0));

  return (
    <div
      data-testid="base-dashboard-view"
      className="p-4 sm:p-6 space-y-4 overflow-y-auto h-full"
      style={{ background: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      {/* Toolbar */}
      <div
        className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3"
        style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <BarChart3 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
              {t('dashboard.title', { tableName })}
            </h3>
            <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {t('dashboard.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5">
            <span style={{ color: 'var(--text-muted)' }}>{t('dashboard.groupByLabel')}</span>
            <select
              data-testid="base-dash-group-select"
              value={groupByFieldId || analytics?.group_field?.id || ''}
              onChange={(e) => setGroupByFieldId(e.target.value)}
              className="studio-input rounded-lg px-2.5 py-1.5 text-xs"
            >
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5">
            <span style={{ color: 'var(--text-muted)' }}>{t('dashboard.metricLabel')}</span>
            <select
              data-testid="base-dash-metric-select"
              value={metricFieldId || analytics?.metric_field?.id || ''}
              onChange={(e) => setMetricFieldId(e.target.value)}
              className="studio-input rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="">{t('dashboard.countRecordsOption')}</option>
              {numericFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => loadAnalytics()}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
            title={t('dashboard.refreshTitle')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('dashboard.refresh')}</span>
          </button>
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div
          className="rounded-xl border p-3.5 space-y-1"
          style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {t('dashboard.kpiTotalRecords')}
          </div>
          <div className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {analytics?.total_records ?? recordsCount}
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5 space-y-1"
          style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {selectedMetricField ? t('dashboard.kpiTotalMetric', { name: selectedMetricField.name }) : t('dashboard.kpiTotalEntries')}
          </div>
          <div className="text-xl font-bold tabular-nums" style={{ color: 'var(--accent)' }}>
            {formatMetric(analytics?.total_metric ?? 0)}
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5 space-y-1"
          style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {t('dashboard.kpiAvgPerRecord')}
          </div>
          <div className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {formatMetric(analytics?.avg_metric ?? 0)}
          </div>
        </div>

        <div
          className="rounded-xl border p-3.5 space-y-1"
          style={{ background: 'var(--bg-surface-1)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            {t('dashboard.kpiGroupCount')}
          </div>
          <div className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {series.length}
          </div>
        </div>
      </div>

      {/* Horizontal Bar Chart + Summary Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <div className="lg:col-span-3">
          <SectionCard
            title={t('dashboard.chartTitle', { name: analytics?.group_field?.name || t('dashboard.chartGroupFallback') })}
            subtitle={t('dashboard.chartSubtitle')}
          >
            {series.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('dashboard.emptyChart')}
              </div>
            ) : (
              <div className="space-y-3">
                {series.map((item) => {
                  const metricVal = selectedMetricField ? item.sum : item.count;
                  const widthPct = Math.max(4, Math.min(100, Math.round((Math.abs(metricVal) / maxSum) * 100)));
                  const sharePct = Math.round((item.count / totalCount) * 100);
                  return (
                    <div key={item.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {item.label}
                        </span>
                        <span className="tabular-nums font-semibold shrink-0" style={{ color: 'var(--text-secondary)' }}>
                          {formatMetric(metricVal)} ({t('dashboard.seriesCountShare', { count: item.count, pct: sharePct })})
                        </span>
                      </div>
                      <div
                        className="h-2.5 rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-surface-2)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${widthPct}%`, background: 'var(--accent)' }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </div>

        <div className="lg:col-span-2">
          <SectionCard
            title={t('dashboard.tableTitle')}
            subtitle={t('dashboard.tableSubtitle')}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr
                    className="border-b text-[11px]"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
                  >
                    <th className="py-2 pr-2 font-semibold">{t('dashboard.colGroup')}</th>
                    <th className="py-2 px-2 font-semibold text-right">{t('dashboard.colCount')}</th>
                    <th className="py-2 pl-2 font-semibold text-right">{t('dashboard.colSum')}</th>
                  </tr>
                </thead>
                <tbody>
                  {series.map((item) => (
                    <tr
                      key={item.label}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="py-2 pr-2 font-medium truncate max-w-[140px]" style={{ color: 'var(--text-primary)' }}>
                        {item.label}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {item.count}
                      </td>
                      <td className="py-2 pl-2 text-right tabular-nums font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {formatMetric(item.sum)}
                      </td>
                    </tr>
                  ))}
                  {series.length === 0 && (
                    <tr>
                      <td colSpan={3} className="py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                        {t('dashboard.emptyTable')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  );
};
