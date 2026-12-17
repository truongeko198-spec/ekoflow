import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  GitBranch,
  Layers,
  Network,
  Plus,
  Rocket,
} from 'lucide-react';
import { api } from '../../api';
import { MotionModal } from '../ui';
import type { NavTab } from '../../types';

interface PulseCommandHeroProps {
  onNavigateTab: (tab: NavTab) => void;
  onOpenChannel?: (channelId: string) => void;
  onRefreshBootstrap?: () => void;
}

const NODE_COLORS: Record<string, string> = {
  doc: '#0B1F5C',
  task: '#0052FF',
  approval: '#D97706',
  base_record: '#0F9D76',
  event: '#0284C7',
  sheet: '#10B981',
  file: '#475569',
};

export const PulseCommandHero: React.FC<PulseCommandHeroProps> = ({
  onNavigateTab,
  onOpenChannel,
  onRefreshBootstrap,
}) => {
  const { t } = useTranslation('home');
  const nodeLabels: Record<string, string> = useMemo(
    () => ({
      doc: t('pulse.nodeLabels.doc'),
      task: t('pulse.nodeLabels.task'),
      approval: t('pulse.nodeLabels.approval'),
      base_record: t('pulse.nodeLabels.base_record'),
      event: t('pulse.nodeLabels.event'),
      sheet: t('pulse.nodeLabels.sheet'),
      file: t('pulse.nodeLabels.file'),
    }),
    [t],
  );
  const [pulse, setPulse] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [nudging, setNudging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [bundleOpen, setBundleOpen] = useState(false);
  const [bundleName, setBundleName] = useState('');
  const [bundleDesc, setBundleDesc] = useState('');
  const [launching, setLaunching] = useState(false);

  async function loadPulse() {
    setLoading(true);
    try {
      const res = await api.getPulseCommandCenter();
      setPulse(res);
    } catch {
      setPulse(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPulse();
    const onOpenLauncher = () => setBundleOpen(true);
    window.addEventListener('ekoflow:open-bundle-launcher', onOpenLauncher);
    return () => window.removeEventListener('ekoflow:open-bundle-launcher', onOpenLauncher);
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  // Compute deterministic circular SVG layout for top 10 Knowledge Graph nodes
  const graphLayout = useMemo(() => {
    const nodes: any[] = (pulse?.graph?.nodes || []).slice(0, 10);
    const edges: any[] = pulse?.graph?.edges || [];
    const w = 360;
    const h = 156;
    const cx = w / 2;
    const cy = h / 2;
    const rx = 132;
    const ry = 54;
    const posMap = new Map<string, { x: number; y: number }>();

    nodes.forEach((n, idx) => {
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
      const x = nodes.length === 1 ? cx : Math.round(cx + rx * Math.cos(angle));
      const y = nodes.length === 1 ? cy : Math.round(cy + ry * Math.sin(angle));
      posMap.set(n.key, { x, y });
    });

    const visibleEdges = edges.filter((e) => posMap.has(e.source) && posMap.has(e.target));
    return { w, h, nodes, edges: visibleEdges, posMap };
  }, [pulse]);

  const overdueCount = pulse?.bottlenecks?.overdue_tasks?.length || 0;
  const pendingCount = pulse?.bottlenecks?.stalled_approvals?.length || 0;
  const reminderCount = pulse?.bottlenecks?.due_base_reminders?.length || 0;
  const totalBottlenecks = overdueCount + pendingCount + reminderCount;
  const healthScore = pulse?.metrics?.health_score ?? 100;

  return (
    <section
      data-testid="pulse-command-hero"
      className="rounded-2xl border overflow-hidden shadow-xs"
      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
    >
      {/* Top Crisp Navy Command Strip */}
      <div className="px-4 sm:px-5 py-3 bg-[#0B1F5C] text-white flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-white/12 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-[#60A5FA]" />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-extrabold tracking-tight flex items-center gap-2">
              <span>{t('pulse.title')}</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-400/20 text-emerald-200 text-[10.5px] font-bold tabular-nums">
                {t('pulse.healthScore', { score: healthScore })}
              </span>
            </div>
            <div className="text-[11px] text-white/75 truncate">
              {t('pulse.subtitle')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap min-w-0">
          <button
            type="button"
            data-testid="pulse-nudge-btn"
            disabled={nudging || loading}
            onClick={async () => {
              setNudging(true);
              try {
                const res = await api.nudgePulseBottlenecks();
                flash(
                  res.nudged_count > 0
                    ? t('pulse.nudgeSent', { count: res.nudged_count })
                    : t('pulse.nudgeRecent'),
                );
              } finally {
                setNudging(false);
              }
            }}
            className="px-3 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition whitespace-nowrap"
          >
            <BellRing className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span>{nudging ? t('pulse.nudging') : t('pulse.nudgeButton')}</span>
          </button>

          <button
            type="button"
            data-testid="pulse-launch-bundle-btn"
            onClick={() => setBundleOpen(true)}
            className="px-3.5 py-1.5 rounded-xl bg-[#0052FF] hover:bg-[#1D68FF] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition shadow-sm whitespace-nowrap"
          >
            <Rocket className="w-3.5 h-3.5 shrink-0" />
            <span>{t('pulse.launchBundleButton')}</span>
          </button>
        </div>
      </div>

      {toast && (
        <div className="px-4 py-1.5 bg-[#10B981]/12 text-[#0F9D76] text-xs font-semibold border-b border-[var(--border-hairline)]">
          {toast}
        </div>
      )}

      {/* Body Grid: Bottleneck Radar + Interactive Knowledge Graph */}
      <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Bottleneck SLA Radar */}
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              {totalBottlenecks > 0 ? (
                <AlertTriangle className="w-4 h-4 text-[#D97706]" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-[#0F9D76]" />
              )}
              <span>{t('pulse.bottlenecksTitle', { count: totalBottlenecks })}</span>
            </span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {t('pulse.activeCrossLinks', { count: pulse?.metrics?.total_entity_links || 0 })}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-xs">
            <button
              type="button"
              onClick={() => onNavigateTab('tasks')}
              className="rounded-xl border p-2.5 text-left hover:border-[#0052FF] transition cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('pulse.overdueTasks')}</div>
              <div className={`text-base font-extrabold tabular-nums mt-0.5 ${overdueCount > 0 ? 'text-[#DC2626]' : 'text-[#0F9D76]'}`}>
                {overdueCount}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('approvals')}
              className="rounded-xl border p-2.5 text-left hover:border-[#0052FF] transition cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('pulse.pendingApprovals')}</div>
              <div className={`text-base font-extrabold tabular-nums mt-0.5 ${pendingCount > 0 ? 'text-[#D97706]' : 'text-[#0F9D76]'}`}>
                {pendingCount}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('base')}
              className="rounded-xl border p-2.5 text-left hover:border-[#0052FF] transition cursor-pointer"
              style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
            >
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('pulse.baseReminders')}</div>
              <div className={`text-base font-extrabold tabular-nums mt-0.5 ${reminderCount > 0 ? 'text-[#0052FF]' : 'text-[#0F9D76]'}`}>
                {reminderCount}
              </div>
            </button>
          </div>

          {/* Actionable Top 3 Bottleneck Items */}
          <div className="space-y-1.5">
            {(pulse?.bottlenecks?.stalled_approvals || []).slice(0, 2).map((ap: any) => (
              <button
                key={ap.id}
                type="button"
                onClick={() => onNavigateTab('approvals')}
                className="w-full px-3 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-xs hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
              >
                <span className="truncate">
                  <b className="text-[#D97706]">{t('pulse.tagPendingApproval')}</b> {ap.title}
                </span>
                <span className="text-[10.5px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {t('pulse.waitingFor', { name: ap.waiting_for, hours: ap.age_hours })}
                </span>
              </button>
            ))}
            {(pulse?.bottlenecks?.overdue_tasks || []).slice(0, 2).map((task: any) => (
              <button
                key={task.id}
                type="button"
                onClick={() => onNavigateTab('tasks')}
                className="w-full px-3 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-xs hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
              >
                <span className="truncate">
                  <b className="text-[#DC2626]">{t('pulse.tagOverdue')}</b> {task.title}
                </span>
                <span className="text-[10.5px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {task.assignee_name} · {task.due_date}
                </span>
              </button>
            ))}
            {(pulse?.bottlenecks?.due_base_reminders || []).slice(0, 1).map((r: any) => (
              <button
                key={`${r.rule_id}-${r.record_id}`}
                type="button"
                onClick={() => onNavigateTab('base')}
                className="w-full px-3 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-xs hover:bg-[var(--bg-hover)] cursor-pointer text-left"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-1)' }}
              >
                <span className="truncate">
                  <b className="text-[#0052FF]">{t('pulse.tagBaseDue')}</b> {r.summary}
                </span>
                <span className="text-[10.5px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {r.table_name} · {r.due_date}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Right: Interactive Cross-Module Knowledge Graph */}
        <div
          data-testid="pulse-knowledge-graph"
          className="lg:col-span-6 rounded-xl border p-3 flex flex-col justify-between"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <div className="flex items-center justify-between gap-2 text-xs mb-2">
            <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
              <Network className="w-4 h-4 text-[#0052FF]" /> {t('pulse.graphTitle')}
            </span>
            <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              {t('pulse.graphHint')}
            </span>
          </div>

          {graphLayout.nodes.length === 0 ? (
            <div className="py-8 text-center text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
              <div>{t('pulse.graphEmpty')}</div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${graphLayout.w} ${graphLayout.h}`}
                  className="w-full h-[144px] rounded-lg bg-white/75 dark:bg-black/20 border"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {graphLayout.edges.map((e: any) => {
                    const p1 = graphLayout.posMap.get(e.source);
                    const p2 = graphLayout.posMap.get(e.target);
                    if (!p1 || !p2) return null;
                    return (
                      <line
                        key={e.id}
                        x1={p1.x}
                        y1={p1.y}
                        x2={p2.x}
                        y2={p2.y}
                        stroke="#93C5FD"
                        strokeWidth={1.6}
                        strokeDasharray="3 2"
                      />
                    );
                  })}
                  {graphLayout.nodes.map((n: any) => {
                    const pos = graphLayout.posMap.get(n.key);
                    if (!pos) return null;
                    const fill = NODE_COLORS[n.type] || '#0B1F5C';
                    return (
                      <g
                        key={n.key}
                        onClick={() => onNavigateTab(n.tab as NavTab)}
                        className="cursor-pointer"
                      >
                        <circle cx={pos.x} cy={pos.y} r={10} fill={fill} stroke="#FFFFFF" strokeWidth={2} />
                        <text
                          x={pos.x}
                          y={pos.y + 20}
                          textAnchor="middle"
                          fontSize="8.5"
                          fontWeight="700"
                          fill="currentColor"
                        >
                          {(() => {
                            const clean = String(n.title || '').replace(/^[^\w\p{L}]+/u, '').trim();
                            if (clean.length <= 13) return clean;
                            const cut = clean.slice(0, 12);
                            const lastSp = cut.lastIndexOf(' ');
                            return `${(lastSp >= 6 ? cut.slice(0, lastSp) : cut).trim()}…`;
                          })()}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {graphLayout.nodes.slice(0, 5).map((n: any) => (
                  <button
                    key={n.key}
                    type="button"
                    onClick={() => onNavigateTab(n.tab as NavTab)}
                    className="px-2 py-0.5 rounded-full border text-[10.5px] font-semibold flex items-center gap-1 bg-[var(--bg-surface-1)] hover:border-[#0052FF] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ background: NODE_COLORS[n.type] || '#0B1F5C' }}
                    />
                    <span className="truncate max-w-[115px]">{n.title}</span>
                    <span className="opacity-60">({nodeLabels[n.type] || n.type})</span>
                    <ArrowUpRight className="w-2.5 h-2.5 opacity-60" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal: 5-in-1 Connected Project Bundle Launcher */}
      <MotionModal
        open={bundleOpen}
        onClose={() => setBundleOpen(false)}
        title={t('pulse.bundleModal.title')}
        subtitle={t('pulse.bundleModal.subtitle')}
      >
        <form
          data-testid="pulse-bundle-modal"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!bundleName.trim()) return;
            setLaunching(true);
            try {
              const res = await api.launchProjectBundle({
                name: bundleName.trim(),
                description: bundleDesc.trim(),
              });
              setBundleName('');
              setBundleDesc('');
              setBundleOpen(false);
              await loadPulse();
              onRefreshBootstrap?.();
              flash(t('pulse.bundleModal.createdToast', { name: res.project?.name || '', count: res.links_created }));
              if (res?.channel?.id && onOpenChannel) {
                onOpenChannel(res.channel.id);
              }
            } finally {
              setLaunching(false);
            }
          }}
          className="space-y-3 text-xs"
        >
          <div className="p-3 rounded-xl border space-y-1 text-[11px]" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
            <div className="font-bold flex items-center gap-1.5 text-[#0052FF]">
              <Layers className="w-3.5 h-3.5" /> {t('pulse.bundleModal.autoCreateTitle')}
            </div>
            <div>{t('pulse.bundleModal.itemChannel')}</div>
            <div>{t('pulse.bundleModal.itemDoc')}</div>
            <div>{t('pulse.bundleModal.itemBase')}</div>
            <div>{t('pulse.bundleModal.itemTask')}</div>
          </div>

          <div>
            <label className="block font-bold mb-1">{t('pulse.bundleModal.nameLabel')}</label>
            <input
              required
              autoFocus
              data-testid="pulse-bundle-name-input"
              value={bundleName}
              onChange={(e) => setBundleName(e.target.value)}
              placeholder={t('pulse.bundleModal.namePlaceholder')}
              className="studio-input w-full rounded-xl px-3 py-2"
            />
          </div>

          <div>
            <label className="block font-bold mb-1">{t('pulse.bundleModal.descLabel')}</label>
            <textarea
              rows={2}
              value={bundleDesc}
              onChange={(e) => setBundleDesc(e.target.value)}
              placeholder={t('pulse.bundleModal.descPlaceholder')}
              className="studio-input w-full rounded-xl px-3 py-2"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setBundleOpen(false)}
              className="px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {t('pulse.bundleModal.cancel')}
            </button>
            <button
              type="submit"
              disabled={launching}
              data-testid="pulse-bundle-submit-btn"
              className="studio-btn-primary px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>{launching ? t('pulse.bundleModal.launching') : t('pulse.bundleModal.submit')}</span>
            </button>
          </div>
        </form>
      </MotionModal>
    </section>
  );
};
