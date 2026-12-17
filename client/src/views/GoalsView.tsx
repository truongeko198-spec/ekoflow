import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  BellRing,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  Edit3,
  GitBranch,
  Link2,
  ListTree,
  MessageSquarePlus,
  Plus,
  Send,
  Target,
  Trash2,
  TrendingUp,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api, formatDateShort, formatVnd } from '../api';
import { formatNumber } from '../utils/fmt';
import { workExtApi } from '../api/workExt';
import { MotionDrawer, MotionModal, StatusBadge } from '../components/ui';
import { getCurrentVnQuarter, getVnCycleOptions, vnTodayIso } from '../utils/vnDate';
import type { DealItem, TaskItem, User } from '../types';

interface GoalsViewProps {
  tasks: TaskItem[];
  deals: DealItem[];
  users: User[];
  currentUserId?: string;
  hasPerm?: (perm: string) => boolean;
  getUser: (id: string | null | undefined) => User | null;
  onRefresh: () => void;
}

type KrUnit = 'percent' | 'number' | 'currency' | 'boolean';
type OkrStatus = 'on_track' | 'at_risk' | 'off_track' | 'done';

interface KrDraft {
  id?: string;
  title: string;
  unit: KrUnit;
  start: string;
  target: string;
  current: string;
  weight: string;
  auto_from_tasks: boolean;
  progress: number;
}

const FULL_YEAR_CYCLE_RE = /^C\u1ea3 n\u0103m\s+(\d{4})$/i;

function computeDraftKrProgress(kr: Pick<KrDraft, 'unit' | 'start' | 'target' | 'current' | 'progress'>): number {
  if (kr.unit === 'boolean') {
    if (kr.current === '1' || kr.current === 'true') return 100;
    if (kr.current === '0' || kr.current === 'false') return 0;
    return Math.max(0, Math.min(100, Math.round(Number(kr.progress || 0))));
  }
  const hasCur = kr.current !== '' && Number.isFinite(Number(kr.current));
  const hasTarget = kr.target !== '' && Number.isFinite(Number(kr.target));
  if (hasCur && hasTarget) {
    const s = kr.start !== '' && Number.isFinite(Number(kr.start)) ? Number(kr.start) : 0;
    const t = Number(kr.target);
    const c = Number(kr.current);
    if (t === s) return c >= t ? 100 : 0;
    return Math.max(0, Math.min(100, Math.round(((c - s) / (t - s)) * 100)));
  }
  return Math.max(0, Math.min(100, Math.round(Number(kr.progress || 0))));
}

function formatKrMetric(val: any, unit: string, achievedLabel: string, notAchievedLabel: string): string {
  if (val === null || val === undefined || val === '') return '—';
  if (unit === 'boolean') return Number(val) >= 1 ? achievedLabel : notAchievedLabel;
  if (unit === 'currency') return formatVnd(Number(val) || 0);
  if (unit === 'percent') return `${Number(val)}%`;
  if (Number.isFinite(Number(val))) return formatNumber(Number(val));
  return String(val);
}

function emptyKrDraft(): KrDraft {
  return {
    title: '',
    unit: 'percent',
    start: '0',
    target: '100',
    current: '0',
    weight: '1',
    auto_from_tasks: false,
    progress: 0,
  };
}

export const GoalsView: React.FC<GoalsViewProps> = ({
  tasks,
  deals,
  users,
  currentUserId = '',
  hasPerm,
  getUser,
  onRefresh,
}) => {
  const { t } = useTranslation('okr');

  const dealStages = useMemo<{ id: DealItem['stage']; label: string; color: string; weightPct: number }[]>(
    () => [
      { id: 'lead', label: t('dealStages.lead'), color: 'var(--text-muted)', weightPct: 15 },
      { id: 'proposal', label: t('dealStages.proposal'), color: 'var(--accent)', weightPct: 40 },
      { id: 'negotiation', label: t('dealStages.negotiation'), color: 'var(--warning)', weightPct: 70 },
      { id: 'won', label: t('dealStages.won'), color: 'var(--success)', weightPct: 100 },
    ],
    [t],
  );

  const okrStatusMeta = useMemo<Record<OkrStatus, { label: string; tone: 'success' | 'warning' | 'danger' | 'accent' }>>(
    () => ({
      on_track: { label: t('status.onTrack'), tone: 'success' },
      at_risk: { label: t('status.atRisk'), tone: 'warning' },
      off_track: { label: t('status.offTrack'), tone: 'danger' },
      done: { label: t('status.done'), tone: 'accent' },
    }),
    [t],
  );

  const krUnitLabels = useMemo<Record<KrUnit, string>>(
    () => ({
      percent: t('units.percentSymbol'),
      number: t('units.number'),
      currency: t('units.currency'),
      boolean: t('units.boolean'),
    }),
    [t],
  );

  const confidenceMeta = useMemo<Record<'high' | 'medium' | 'low', { label: string; tone: 'success' | 'warning' | 'danger' }>>(
    () => ({
      high: { label: t('confidence.high'), tone: 'success' },
      medium: { label: t('confidence.medium'), tone: 'warning' },
      low: { label: t('confidence.low'), tone: 'danger' },
    }),
    [t],
  );

  const formatKrVal = (val: any, unit: string) =>
    formatKrMetric(val, unit, t('units.achieved'), t('units.notAchieved'));

  const formatCycleLabel = (cycle: string | null | undefined) => {
    const raw = String(cycle || '');
    const m = raw.match(FULL_YEAR_CYCLE_RE);
    return m ? t('cycles.fullYear', { year: m[1] }) : raw;
  };

  const [activeTab, setActiveTab] = useState<'okrs' | 'deals' | 'activity'>('okrs');
  const [okrViewMode, setOkrViewMode] = useState<'list' | 'tree'>('list');
  const [cycleFilter, setCycleFilter] = useState<string>('all');
  const [cyclesData, setCyclesData] = useState<{ current: string; cycles: string[] }>({
    current: getCurrentVnQuarter(),
    cycles: getVnCycleOptions(),
  });

  const [okrs, setOkrs] = useState<any[]>([]);
  const [summary, setSummary] = useState<any | null>(null);
  const [forecast, setForecast] = useState<any | null>(null);
  const [feed, setFeed] = useState<any[]>([]);

  // Create / Edit OKR Modal
  const [okrModalOpen, setOkrModalOpen] = useState(false);
  const [editingOkrId, setEditingOkrId] = useState<string | null>(null);
  const [objective, setObjective] = useState('');
  const [ownerId, setOwnerId] = useState(currentUserId || '');
  const [ownerDept, setOwnerDept] = useState(() => t('defaults.executiveDept'));
  const [quarter, setQuarter] = useState(() => getCurrentVnQuarter());
  const [okrStatus, setOkrStatus] = useState<OkrStatus>('on_track');
  const [progressMode, setProgressMode] = useState<'manual' | 'auto_tasks' | 'auto_points' | 'auto_hours'>('manual');
  const [okrWeight, setOkrWeight] = useState('1');
  const [parentOkrId, setParentOkrId] = useState('');
  const [krDrafts, setKrDrafts] = useState<KrDraft[]>([emptyKrDraft()]);
  const [savingOkr, setSavingOkr] = useState(false);

  // Delete confirm & per-card link KR choice
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [linkKrByOkr, setLinkKrByOkr] = useState<Record<string, string>>({});

  // Check-in Drawer
  const [checkinOkr, setCheckinOkr] = useState<any | null>(null);
  const [checkins, setCheckins] = useState<any[]>([]);
  const [checkinKrId, setCheckinKrId] = useState<string>('');
  const [checkinCurrent, setCheckinCurrent] = useState<string>('');
  const [checkinProgress, setCheckinProgress] = useState('75');
  const [checkinConf, setCheckinConf] = useState<'high' | 'medium' | 'low'>('high');
  const [checkinNote, setCheckinNote] = useState('');

  // CRM Deal Modal & Drawer
  const [createDealOpen, setCreateDealOpen] = useState(false);
  const [brandName, setBrandName] = useState('');
  const [campaignTitle, setCampaignTitle] = useState('');
  const [dealValue, setDealValue] = useState('150000000');

  const [selectedDeal, setSelectedDeal] = useState<DealItem | null>(null);
  const [dealActivities, setDealActivities] = useState<any[]>([]);
  const [actType, setActType] = useState('note');
  const [actContent, setActContent] = useState('');
  const [actNextDate, setActNextDate] = useState('');

  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);

  const notify = (msg: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ msg, tone });
    window.setTimeout(() => setToast(null), tone === 'err' ? 4000 : 2600);
  };

  const canManageReminders = Boolean(hasPerm?.('*') || hasPerm?.('approval:decide'));

  async function loadAll(targetQuarter = cycleFilter) {
    try {
      const [okrRows, sumData, fcData, feedRows, cycleInfo] = await Promise.all([
        api.getOkrs(targetQuarter),
        api.getExecutiveSummary(),
        workExtApi.getDealsForecast(),
        api.getActivityFeed(25),
        api.getOkrCycles(),
      ]);
      setOkrs(okrRows || []);
      setSummary(sumData || null);
      setForecast(fcData || null);
      setFeed(feedRows || []);
      if (cycleInfo?.cycles?.length) {
        setCyclesData({
          current: cycleInfo.current || getCurrentVnQuarter(),
          cycles: getVnCycleOptions(cycleInfo.cycles),
        });
      }
    } catch (err: any) {
      notify(err?.message || t('errors.loadFailed'), 'err');
    }
  }

  useEffect(() => {
    loadAll(cycleFilter);
  }, [tasks.length, deals.length, cycleFilter]);

  function openCreateOkrModal() {
    setEditingOkrId(null);
    setObjective('');
    setOwnerId(currentUserId || users[0]?.id || '');
    setOwnerDept(users.find((u) => u.id === currentUserId)?.department || t('defaults.executiveDept'));
    setQuarter(cyclesData.current || getCurrentVnQuarter());
    setOkrStatus('on_track');
    setProgressMode('manual');
    setOkrWeight('1');
    setParentOkrId('');
    setKrDrafts([emptyKrDraft()]);
    setOkrModalOpen(true);
  }

  function openEditOkrModal(okr: any) {
    setEditingOkrId(okr.id);
    setObjective(okr.objective || '');
    setOwnerId(okr.owner_id || '');
    setOwnerDept(okr.owner_dept || t('defaults.generalDept'));
    setQuarter(okr.quarter || cyclesData.current || getCurrentVnQuarter());
    setOkrStatus((okr.status as OkrStatus) || 'on_track');
    setProgressMode(
      okr.progress_mode === 'auto_tasks' || okr.progress_mode === 'auto_points' || okr.progress_mode === 'auto_hours'
        ? okr.progress_mode
        : 'manual',
    );
    setOkrWeight(String(okr.weight ?? 1));
    setParentOkrId(okr.parent_okr_id || '');
    const krs = (okr.key_results || []).map((kr: any) => ({
      id: kr.id,
      title: kr.title || '',
      unit: (['percent', 'number', 'currency', 'boolean'].includes(kr.unit) ? kr.unit : 'percent') as KrUnit,
      start: kr.start !== undefined && kr.start !== null ? String(kr.start) : '0',
      target: kr.target !== undefined && kr.target !== null ? String(kr.target) : '100',
      current: kr.current !== undefined && kr.current !== null ? String(kr.current) : '',
      weight: String(kr.weight ?? 1),
      auto_from_tasks: Boolean(kr.auto_from_tasks),
      progress: Number(kr.progress || 0),
    }));
    setKrDrafts(krs.length ? krs : [emptyKrDraft()]);
    setOkrModalOpen(true);
  }

  async function openCheckinDrawer(okr: any) {
    setCheckinOkr(okr);
    const firstKr = okr.key_results?.[0] || null;
    setCheckinKrId(firstKr?.id || '');
    setCheckinCurrent(firstKr?.current !== null && firstKr?.current !== undefined ? String(firstKr.current) : '');
    setCheckinProgress(String(firstKr?.progress ?? okr.progress ?? 0));
    try {
      const list = await workExtApi.getOkrCheckins(okr.id);
      setCheckins(list || []);
    } catch (err: any) {
      setCheckins([]);
      notify(err?.message || t('errors.loadCheckinsFailed'), 'err');
    }
  }

  async function openDealDrawer(deal: DealItem) {
    setSelectedDeal(deal);
    try {
      const list = await workExtApi.getDealActivities(deal.id);
      setDealActivities(list || []);
    } catch (err: any) {
      setDealActivities([]);
      notify(err?.message || t('errors.loadDealActivitiesFailed'), 'err');
    }
  }

  async function handleSaveOkr(e: React.FormEvent) {
    e.preventDefault();
    if (!objective.trim()) return;
    setSavingOkr(true);
    try {
      const cleanedKrs = krDrafts
        .filter((kr) => kr.title.trim())
        .map((kr) => ({
          ...(kr.id ? { id: kr.id } : {}),
          title: kr.title.trim(),
          unit: kr.unit,
          start: kr.start !== '' && Number.isFinite(Number(kr.start)) ? Number(kr.start) : 0,
          target: kr.target !== '' ? (Number.isFinite(Number(kr.target)) ? Number(kr.target) : kr.target.trim()) : kr.unit === 'boolean' ? 1 : 100,
          current: kr.current !== '' && Number.isFinite(Number(kr.current)) ? Number(kr.current) : null,
          weight: Number(kr.weight) > 0 ? Number(kr.weight) : 1,
          auto_from_tasks: kr.auto_from_tasks,
          progress: computeDraftKrProgress(kr),
        }));

      const payload = {
        objective: objective.trim(),
        owner_id: ownerId || null,
        owner_dept: ownerDept.trim() || t('defaults.generalDept'),
        quarter: quarter.trim() || cyclesData.current || getCurrentVnQuarter(),
        status: okrStatus,
        progress_mode: progressMode,
        weight: Number(okrWeight) > 0 ? Number(okrWeight) : 1,
        parent_okr_id: parentOkrId || null,
        key_results: cleanedKrs,
      };

      if (editingOkrId) {
        await api.patchOkrDetails(editingOkrId, payload);
        notify(t('toast.okrUpdated'));
      } else {
        await api.createOkr(payload);
        notify(t('toast.okrCreated'));
      }
      setOkrModalOpen(false);
      await loadAll();
      onRefresh();
    } catch (err: any) {
      notify(err?.message || t('errors.saveOkrFailed'), 'err');
    } finally {
      setSavingOkr(false);
    }
  }

  async function handleDeleteOkr(okrId: string) {
    try {
      await api.deleteOkr(okrId);
      setConfirmDeleteId(null);
      await loadAll();
      onRefresh();
      notify(t('toast.okrDeleted'));
    } catch (err: any) {
      notify(err?.message || t('errors.deleteOkrForbidden'), 'err');
    }
  }

  async function handleLinkTask(okrId: string, taskId: string) {
    if (!taskId) return;
    try {
      const targetKrId = linkKrByOkr[okrId] || null;
      await api.linkOkrTask(okrId, taskId, false, targetKrId);
      await loadAll();
      onRefresh();
      notify(t('toast.taskLinked'));
    } catch (err: any) {
      notify(err?.message || t('errors.linkTaskFailed'), 'err');
    }
  }

  async function handleUnlinkTask(okrId: string, taskId: string) {
    try {
      await api.linkOkrTask(okrId, taskId, true);
      await loadAll();
      onRefresh();
      notify(t('toast.taskUnlinked'));
    } catch (err: any) {
      notify(err?.message || t('errors.unlinkTaskFailed'), 'err');
    }
  }

  async function handleRunWeeklyReminders() {
    try {
      const res = await api.runOkrReminders(7);
      notify(t('toast.remindersSent', { count: res.reminded_count }));
      await loadAll();
    } catch (err: any) {
      notify(err?.message || t('errors.remindersFailed'), 'err');
    }
  }

  async function handleCreateDeal(e: React.FormEvent) {
    e.preventDefault();
    if (!brandName.trim() || !campaignTitle.trim()) return;
    try {
      await api.createDeal({
        brand_name: brandName.trim(),
        campaign_title: campaignTitle.trim(),
        value_vnd: Number(dealValue) || 0,
        stage: 'proposal',
        koc_count: 20,
        deadline: vnTodayIso(30),
      });
      setBrandName('');
      setCampaignTitle('');
      setCreateDealOpen(false);
      await loadAll();
      onRefresh();
      notify(t('toast.dealCreated'));
    } catch (err: any) {
      notify(err?.message || t('errors.createDealFailed'), 'err');
    }
  }

  async function handleMoveDealStage(dealId: string, stage: DealItem['stage']) {
    try {
      await api.patchDeal(dealId, { stage });
      await loadAll();
      onRefresh();
      notify(t('toast.dealStageUpdated'));
    } catch (err: any) {
      notify(err?.message || t('errors.updateDealStageFailed'), 'err');
    }
  }

  const allCycleOptions = useMemo(
    () => getVnCycleOptions([...cyclesData.cycles, ...okrs.map((o) => o.quarter).filter(Boolean), quarter]),
    [cyclesData.cycles, okrs, quarter],
  );

  const okrById = useMemo(() => new Map(okrs.map((o) => [o.id, o])), [okrs]);
  const childOkrsMap = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const o of okrs) {
      const pid = o.parent_okr_id && okrById.has(o.parent_okr_id) ? o.parent_okr_id : '__root__';
      const arr = map.get(pid) || [];
      arr.push(o);
      map.set(pid, arr);
    }
    return map;
  }, [okrs, okrById]);

  const selectedCheckinKr = useMemo(
    () => (checkinOkr?.key_results || []).find((kr: any) => kr.id === checkinKrId) || null,
    [checkinOkr, checkinKrId],
  );

  function renderAlignmentNode(node: any, depth = 0): React.ReactNode {
    const children = childOkrsMap.get(node.id) || [];
    const statusMeta = okrStatusMeta[(node.status as OkrStatus) || 'on_track'] || okrStatusMeta.on_track;
    return (
      <div key={node.id} className="space-y-2" style={{ marginLeft: depth * 22 }}>
        <div className="bento-tile p-3.5 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-[var(--accent)]">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge tone="accent" label={formatCycleLabel(node.quarter)} />
              <StatusBadge tone={statusMeta.tone} label={statusMeta.label} dot />
              {node.rollup_from_children && (
                <StatusBadge tone="accent" label={t('labels.rolledUpFrom', { count: node.child_count })} />
              )}
              {Number(node.weight || 1) !== 1 && (
                <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-[var(--bg-surface-2)] text-[var(--text-secondary)]">
                  {t('labels.weightMultiplier', { weight: node.weight })}
                </span>
              )}
            </div>
            <div className="font-bold text-xs mt-1.5 text-[var(--text-primary)]">{node.objective}</div>
            <div className="text-[11px] text-[var(--text-muted)] mt-0.5 flex items-center gap-3">
              <span>{node.owner_name || getUser(node.owner_id)?.name || t('labels.unassigned')} · {node.owner_dept}</span>
              <span>{t('labels.krCount', { count: (node.key_results || []).length })}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right mr-1">
              <div className="text-sm font-extrabold tabular-nums text-[var(--accent)]">{node.progress ?? 0}%</div>
              <div className="w-20 h-1.5 rounded-full bg-[var(--bg-surface-2)] overflow-hidden mt-0.5">
                <div className="h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, node.progress || 0)}%` }} />
              </div>
            </div>
            <button
              type="button"
              onClick={() => openCheckinDrawer(node)}
              className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] font-semibold hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              {t('actions.checkin')}
            </button>
            <button
              type="button"
              onClick={() => openEditOkrModal(node)}
              className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] font-semibold hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              title={t('actions.editOkr')}
            >
              <Edit3 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        {children.length > 0 && (
          <div className="space-y-2 border-l border-dashed border-[var(--border-hairline)] pl-3">
            {children.map((ch) => renderAlignmentNode(ch, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-5 sm:p-7" style={{ background: 'var(--bg-canvas)' }}>
      {toast && (
        <div
          className={`fixed bottom-20 md:bottom-6 right-6 z-50 px-3.5 py-2 rounded-lg text-xs font-semibold shadow-lg ${
            toast.tone === 'err'
              ? 'bg-[var(--danger)] text-white'
              : 'bg-[var(--ink-cta)] text-[var(--ink-cta-text)]'
          }`}
        >
          {toast.msg}
        </div>
      )}

      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-hairline)]">
          <div>
            <h1 className="text-lg font-extrabold flex items-center gap-2 text-[var(--text-primary)]">
              <Target className="w-5 h-5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>{t('header.title')}</span>
            </h1>
            <p className="text-xs mt-0.5 text-[var(--text-muted)]">
              {t('header.subtitle')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="goals-new-deal-btn"
              onClick={() => setCreateDealOpen(true)}
              className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Briefcase className="w-3.5 h-3.5 text-[var(--success)]" strokeWidth={1.75} /> {t('actions.newDeal')}
            </button>
            <button
              type="button"
              data-testid="goals-new-okr-btn"
              onClick={openCreateOkrModal}
              className="studio-btn-primary rounded-xl px-4 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> {t('actions.newOkr')}
            </button>
          </div>
        </header>

        {/* KPI Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bento-tile p-4">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">{t('kpi.avgProgress')}</div>
            <div className="text-xl font-extrabold tabular-nums text-[var(--accent)] mt-1">
              {summary?.okrs?.avg_progress ?? 0}%
            </div>
            <div className="text-[11px] mt-0.5 text-[var(--text-secondary)]">
              {t('kpi.showingObjectivesLabel', { count: okrs.length })} <b>{formatCycleLabel(cyclesData.current)}</b>
            </div>
          </div>
          <div className="bento-tile p-4">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">{t('kpi.closedRevenue')}</div>
            <div className="text-xl font-extrabold tabular-nums text-[var(--success)] mt-1">
              {formatVnd(summary?.pipeline?.won_value_vnd || 0)}
            </div>
            <div className="text-[11px] mt-0.5 text-[var(--text-secondary)] tabular-nums">
              {t('kpi.weightedForecast', { amount: formatVnd(forecast?.total_weighted_vnd || 0) })}
            </div>
          </div>
          <div className="bento-tile p-4">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">{t('kpi.completedTasks')}</div>
            <div className="text-xl font-extrabold tabular-nums mt-1 text-[var(--text-primary)]">
              {summary?.tasks?.done ?? 0}/{summary?.tasks?.total ?? tasks.length}
            </div>
            <div className="text-[11px] mt-0.5 text-[var(--status-warning-text)]">
              {t('kpi.urgentOpenTasks', { count: summary?.tasks?.urgent_open ?? 0 })}
            </div>
          </div>
          <div className="bento-tile p-4">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">{t('kpi.pendingApprovals')}</div>
            <div className="text-xl font-extrabold tabular-nums text-[var(--danger)] mt-1">
              {summary?.approvals?.pending ?? 0}
            </div>
            <div className="text-[11px] mt-0.5 text-[var(--text-secondary)] tabular-nums">
              {t('kpi.totalAmount', { amount: formatVnd(summary?.approvals?.pending_amount_vnd || 0) })}
            </div>
          </div>
        </section>

        {/* Sub-navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2">
          <div className="flex items-center gap-2">
            {[
              { id: 'okrs', label: t('tabs.okrs', { count: okrs.length }), icon: Target },
              { id: 'deals', label: t('tabs.deals', { count: deals.length }), icon: TrendingUp },
              { id: 'activity', label: t('tabs.activity', { count: feed.length }), icon: Activity },
            ].map((tb) => {
              const Icon = tb.icon;
              return (
                <button
                  key={tb.id}
                  type="button"
                  data-testid={`goals-tab-${tb.id}`}
                  onClick={() => setActiveTab(tb.id as any)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                    activeTab === tb.id
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{tb.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === 'okrs' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <CalendarDays className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <select
                  data-testid="okr-cycle-filter"
                  value={cycleFilter}
                  onChange={(e) => setCycleFilter(e.target.value)}
                  className="studio-input rounded-lg px-2.5 py-1 text-xs"
                >
                  <option value="all">{t('filters.allCycles')}</option>
                  {allCycleOptions.map((c) => (
                    <option key={c} value={c}>
                      {c === cyclesData.current
                        ? t('filters.currentCycle', { cycle: formatCycleLabel(c) })
                        : formatCycleLabel(c)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] p-0.5">
                <button
                  type="button"
                  onClick={() => setOkrViewMode('list')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                    okrViewMode === 'list' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {t('views.list')}
                </button>
                <button
                  type="button"
                  data-testid="okr-tree-view-btn"
                  onClick={() => setOkrViewMode('tree')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                    okrViewMode === 'tree' ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <ListTree className="w-3 h-3" /> {t('views.tree')}
                </button>
              </div>
              {canManageReminders && (
                <button
                  type="button"
                  onClick={handleRunWeeklyReminders}
                  className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  title={t('reminders.tooltip')}
                >
                  <BellRing className="w-3.5 h-3.5 text-[var(--warning)]" /> {t('reminders.button')}
                </button>
              )}
            </div>
          )}
        </div>

        {activeTab === 'okrs' && okrViewMode === 'tree' && (
          <div className="space-y-3" data-testid="okr-alignment-tree">
            {okrs.length === 0 ? (
              <div className="bento-tile p-8 text-center text-xs text-[var(--text-muted)]">
                {t('empty.okrsInCycle')}
              </div>
            ) : (
              (childOkrsMap.get('__root__') || []).map((root) => renderAlignmentNode(root, 0))
            )}
          </div>
        )}

        {activeTab === 'okrs' && okrViewMode === 'list' && (
          <div className="space-y-4">
            {okrs.length === 0 && (
              <div className="bento-tile p-8 text-center text-xs text-[var(--text-muted)]">
                {t('empty.okrsInCycle')}
              </div>
            )}
            {okrs.map((okr) => {
              const parent = okr.parent_okr_id ? okrs.find((o) => o.id === okr.parent_okr_id) : null;
              const statusMeta = okrStatusMeta[(okr.status as OkrStatus) || 'on_track'] || okrStatusMeta.on_track;
              const canDelete = okr.owner_id === currentUserId || Boolean(hasPerm?.('*'));
              const ownerDisplay = okr.owner_name || getUser(okr.owner_id)?.name || t('labels.unassigned');
              return (
                <div key={okr.id} data-testid={`okr-card-${okr.id}`} className="bento-tile p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge tone="accent" label={formatCycleLabel(okr.quarter)} />
                        <StatusBadge tone="neutral" label={okr.owner_dept} />
                        <StatusBadge tone="neutral" icon={<UserIcon className="w-3 h-3" />} label={ownerDisplay} />
                        <StatusBadge tone={statusMeta.tone} label={statusMeta.label} dot />
                        {okr.rollup_from_children && (
                          <StatusBadge
                            tone="accent"
                            icon={<ListTree className="w-3 h-3" />}
                            label={t('labels.rolledUpFrom', { count: okr.child_count })}
                          />
                        )}
                        {okr.needs_weekly_checkin && (
                          <StatusBadge
                            tone="warning"
                            icon={<AlertTriangle className="w-3 h-3" />}
                            label={t('labels.needsWeeklyCheckin')}
                          />
                        )}
                        {parent && (
                          <StatusBadge
                            tone="accent"
                            icon={<GitBranch className="w-3 h-3" />}
                            label={t('labels.belongsToParent', {
                              title: `${parent.objective.slice(0, 32)}${parent.objective.length > 32 ? '...' : ''}`,
                            })}
                          />
                        )}
                      </div>
                      <h3 className="text-sm font-bold mt-2 text-[var(--text-primary)]">{okr.objective}</h3>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid={`okr-checkin-btn-${okr.id}`}
                        onClick={() => openCheckinDrawer(okr)}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer"
                      >
                        {t('actions.checkinCount', { count: okr.checkin_count || 0 })}
                      </button>
                      <button
                        type="button"
                        data-testid={`okr-edit-btn-${okr.id}`}
                        onClick={() => openEditOkrModal(okr)}
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" /> {t('actions.edit')}
                      </button>
                      {canDelete &&
                        (confirmDeleteId === okr.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              data-testid={`okr-delete-confirm-${okr.id}`}
                              onClick={() => handleDeleteOkr(okr.id)}
                              className="px-2.5 py-1.5 rounded-lg bg-[var(--danger)] text-white text-xs font-semibold cursor-pointer"
                            >
                              {t('actions.confirmDelete')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer"
                            >
                              {t('actions.cancel')}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            data-testid={`okr-delete-btn-${okr.id}`}
                            onClick={() => setConfirmDeleteId(okr.id)}
                            className="px-2 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:border-[var(--danger)] text-[var(--danger)] text-xs cursor-pointer"
                            title={t('actions.deleteOkr')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ))}
                      <div className="text-right pl-1">
                        <div className="text-lg font-extrabold tabular-nums text-[var(--accent)]">{okr.progress ?? 0}%</div>
                        <div className="w-24 h-1.5 rounded-full bg-[var(--bg-surface-2)] overflow-hidden mt-1">
                          <div className="h-full bg-[var(--accent)]" style={{ width: `${Math.min(100, okr.progress || 0)}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Key results */}
                  {(okr.key_results || []).length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                      {okr.key_results.map((kr: any) => {
                        const unit = kr.unit || 'percent';
                        const hasMetrics = kr.target !== undefined && kr.target !== '' && (kr.current !== null && kr.current !== undefined);
                        return (
                          <div
                            key={kr.id}
                            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] px-3 py-2 text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="font-semibold truncate">{kr.title}</div>
                              <span className="tabular-nums font-bold text-[var(--accent)] shrink-0">{kr.progress}%</span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                              <span className="tabular-nums">
                                {hasMetrics
                                  ? `${formatKrVal(kr.start ?? 0, unit)} → ${formatKrVal(kr.current, unit)} / ${formatKrVal(kr.target, unit)}`
                                  : kr.target
                                    ? t('labels.krTarget', { target: formatKrVal(kr.target, unit) })
                                    : krUnitLabels[(unit as KrUnit) || 'percent'] || unit}
                              </span>
                              <div className="flex items-center gap-2">
                                {Number(kr.weight || 1) !== 1 && <span>{t('labels.weightMultiplier', { weight: kr.weight })}</span>}
                                {(kr.linked_task_count > 0 || kr.auto_from_tasks) && (
                                  <span className="text-[var(--accent)] font-semibold">
                                    {t('labels.krTasks', { done: kr.done_task_count || 0, total: kr.linked_task_count || 0 })}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Linked tasks & Parent alignment */}
                  <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold flex items-center gap-1 text-[var(--text-muted)]">
                        <Link2 className="w-3.5 h-3.5" /> {t('labels.linkedTasks', { count: (okr.linked_tasks || []).length })}
                      </span>
                      {(okr.linked_tasks || []).map((lt: any) => {
                        const krName = lt.okr_kr_id
                          ? (okr.key_results || []).find((k: any) => k.id === lt.okr_kr_id)?.title
                          : null;
                        return (
                          <span
                            key={lt.id}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                              lt.status === 'done'
                                ? 'bg-[var(--status-success-bg)] text-[var(--success)] border-[var(--success)]/30'
                                : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] border-[var(--border-hairline)]'
                            }`}
                          >
                            <span>
                              {lt.status === 'done' ? '✓ ' : ''}
                              {lt.title}
                              {krName ? ` [${krName.slice(0, 18)}]` : ''}
                            </span>
                            <button
                              type="button"
                              data-testid={`unlink-task-${okr.id}-${lt.id}`}
                              onClick={() => handleUnlinkTask(okr.id, lt.id)}
                              className="hover:text-[var(--danger)] cursor-pointer"
                              title={t('actions.unlinkTask')}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={okr.parent_okr_id || ''}
                        onChange={async (e) => {
                          try {
                            await workExtApi.setOkrParent(okr.id, e.target.value || null);
                            await loadAll();
                            notify(t('toast.parentUpdated'));
                          } catch (err: any) {
                            notify(err?.message || t('errors.linkParentFailed'), 'err');
                          }
                        }}
                        className="studio-input rounded-lg px-2 py-1 text-[11px]"
                      >
                        <option value="">{t('labels.linkParentPlaceholder')}</option>
                        {okrs
                          .filter((o) => o.id !== okr.id)
                          .map((o) => (
                            <option key={o.id} value={o.id}>
                              {t('labels.parentOption', { title: o.objective.slice(0, 36) })}
                            </option>
                          ))}
                      </select>
                      {(okr.key_results || []).length > 0 && (
                        <select
                          value={linkKrByOkr[okr.id] || ''}
                          onChange={(e) => setLinkKrByOkr((prev) => ({ ...prev, [okr.id]: e.target.value }))}
                          className="studio-input rounded-lg px-2 py-1 text-[11px] max-w-[150px]"
                        >
                          <option value="">{t('labels.attachWholeOkr')}</option>
                          {okr.key_results.map((kr: any) => (
                            <option key={kr.id} value={kr.id}>
                              {t('labels.krOption', { title: kr.title.slice(0, 24) })}
                            </option>
                          ))}
                        </select>
                      )}
                      <select
                        defaultValue=""
                        onChange={(e) => {
                          handleLinkTask(okr.id, e.target.value);
                          e.target.value = '';
                        }}
                        className="studio-input rounded-lg px-2 py-1 text-[11px]"
                      >
                        <option value="">{t('labels.linkTaskPlaceholder')}</option>
                        {tasks.map((task) => (
                          <option key={task.id} value={task.id}>
                            {task.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {activeTab === 'deals' && (
          <div className="space-y-4">
            {forecast && (
              <div className="bento-tile p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    {t('deals.forecastHeading')}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-4 mt-1">
                    <span className="text-base font-extrabold tabular-nums text-[var(--accent)]">
                      {t('deals.forecastWeighted', { amount: formatVnd(forecast.total_weighted_vnd) })}
                    </span>
                    <span className="text-xs text-[var(--text-secondary)] tabular-nums">
                      {t('deals.forecastRaw', { amount: formatVnd(forecast.total_raw_vnd) })}
                    </span>
                    <span className="text-xs text-[var(--success)] font-bold tabular-nums">
                      {t('deals.forecastWon', { amount: formatVnd(forecast.won_vnd) })}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(forecast.by_stage || []).map((st: any) => (
                    <span key={st.stage} className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] tabular-nums text-[11px]">
                      {dealStages.find((d) => d.id === st.stage)?.label || st.stage} ({st.weight_pct}%): <b>{formatVnd(st.weighted_vnd)}</b>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {dealStages.map((st) => {
                const stageDeals = deals.filter((d) => d.stage === st.id);
                const stageSum = stageDeals.reduce((s, d) => s + Number(d.value_vnd || 0), 0);
                return (
                  <div key={st.id} className="bento-tile p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ background: st.color }} />
                        <span className="text-xs font-bold">{st.label}</span>
                      </div>
                      <span className="text-[11px] tabular-nums font-semibold text-[var(--text-muted)]">
                        {stageDeals.length} · {st.weightPct}%
                      </span>
                    </div>
                    <div className="text-[11px] tabular-nums font-bold" style={{ color: st.color }}>
                      {formatVnd(stageSum)}
                    </div>
                    <div className="space-y-2">
                      {stageDeals.map((d) => (
                        <div
                          key={d.id}
                          data-testid={`deal-card-${d.id}`}
                          onClick={() => openDealDrawer(d)}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:border-[var(--accent)] p-3 space-y-1.5 text-xs cursor-pointer transition"
                        >
                          <div className="font-bold text-[var(--accent)]">{d.brand_name}</div>
                          <div className="font-medium">{d.campaign_title}</div>
                          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                            <span className="tabular-nums font-bold text-[var(--success)]">{formatVnd(d.value_vnd)}</span>
                            <span className="tabular-nums">{t('deals.kocCount', { count: d.koc_count })}</span>
                          </div>
                          <div className="flex items-center justify-between pt-1" onClick={(e) => e.stopPropagation()}>
                            <span className="text-[10.5px] text-[var(--text-muted)]">
                              {getUser(d.owner_id)?.name || t('deals.ownerFallback')}
                            </span>
                            <select
                              value={d.stage}
                              onChange={(e) => handleMoveDealStage(d.id, e.target.value as DealItem['stage'])}
                              className="studio-input rounded px-1.5 py-0.5 text-[10.5px]"
                            >
                              {dealStages.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'activity' && (
          <div className="bento-tile divide-y divide-[var(--border-hairline)]">
            {feed.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                {t('empty.activity')}
              </div>
            ) : (
              feed.map((item) => (
                <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={1.75} />
                    <div className="truncate">
                      <b>{item.actor_name}</b> {item.verb}{' '}
                      {item.target_title && <span className="font-semibold text-[var(--accent)]">“{item.target_title}”</span>}
                    </div>
                  </div>
                  <span className="text-[11px] shrink-0 text-[var(--text-muted)] tabular-nums">
                    {formatDateShort(item.created_at)}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* OKR Check-in Drawer */}
      <MotionDrawer
        open={Boolean(checkinOkr)}
        onClose={() => setCheckinOkr(null)}
        title={t('checkin.drawerTitle')}
        subtitle={checkinOkr?.objective}
        dataTestId="okr-checkin-drawer"
      >
        {checkinOkr && (
          <div className="p-5 space-y-5 text-xs">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  const useCurrent =
                    selectedCheckinKr &&
                    selectedCheckinKr.target !== undefined &&
                    selectedCheckinKr.target !== '' &&
                    Number.isFinite(Number(selectedCheckinKr.target)) &&
                    checkinCurrent !== '';
                  await workExtApi.createOkrCheckin(checkinOkr.id, {
                    kr_id: checkinKrId || null,
                    ...(useCurrent ? { current: Number(checkinCurrent) } : {}),
                    progress: Number(checkinProgress) || 0,
                    confidence: checkinConf,
                    note: checkinNote.trim(),
                  });
                  setCheckinNote('');
                  await loadAll();
                  const list = await workExtApi.getOkrCheckins(checkinOkr.id);
                  setCheckins(list || []);
                  notify(t('toast.checkinSaved'));
                } catch (err: any) {
                  notify(err?.message || t('errors.saveCheckinFailed'), 'err');
                }
              }}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 space-y-3"
            >
              <div className="font-bold">{t('checkin.newUpdateHeading')}</div>
              {(checkinOkr.key_results || []).length > 0 && (
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{t('checkin.keyResultLabel')}</label>
                  <select
                    value={checkinKrId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setCheckinKrId(nextId);
                      const matched = (checkinOkr.key_results || []).find((k: any) => k.id === nextId);
                      if (matched) {
                        setCheckinCurrent(matched.current !== null && matched.current !== undefined ? String(matched.current) : '');
                        setCheckinProgress(String(matched.progress ?? 0));
                      }
                    }}
                    className="studio-input w-full rounded-xl px-3 py-2"
                  >
                    {checkinOkr.key_results.map((kr: any) => (
                      <option key={kr.id} value={kr.id}>{kr.title}</option>
                    ))}
                  </select>
                </div>
              )}

              {selectedCheckinKr && Number.isFinite(Number(selectedCheckinKr.target)) && (
                <div>
                  <label className="block text-[11px] font-semibold mb-1">
                    {t('checkin.currentValueLabel', {
                      unit: krUnitLabels[(selectedCheckinKr.unit as KrUnit) || 'percent'] || selectedCheckinKr.unit,
                      start: selectedCheckinKr.start ?? 0,
                      target: selectedCheckinKr.target,
                    })}
                  </label>
                  {selectedCheckinKr.unit === 'boolean' ? (
                    <select
                      value={checkinCurrent || '0'}
                      onChange={(e) => {
                        setCheckinCurrent(e.target.value);
                        setCheckinProgress(Number(e.target.value) >= 1 ? '100' : '0');
                      }}
                      className="studio-input w-full rounded-xl px-3 py-2"
                    >
                      <option value="0">{t('checkin.booleanNotAchieved')}</option>
                      <option value="1">{t('checkin.booleanAchieved')}</option>
                    </select>
                  ) : (
                    <input
                      type="number"
                      step="any"
                      value={checkinCurrent}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCheckinCurrent(val);
                        const preview = computeDraftKrProgress({
                          unit: selectedCheckinKr.unit || 'number',
                          start: String(selectedCheckinKr.start ?? 0),
                          target: String(selectedCheckinKr.target ?? 100),
                          current: val,
                          progress: Number(checkinProgress) || 0,
                        });
                        setCheckinProgress(String(preview));
                      }}
                      placeholder={t('checkin.currentValuePlaceholder')}
                      className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
                    />
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{t('checkin.newProgressLabel')}</label>
                  <input type="number" min={0} max={100} value={checkinProgress} onChange={(e) => setCheckinProgress(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2 tabular-nums" />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{t('checkin.confidenceLabel')}</label>
                  <select value={checkinConf} onChange={(e) => setCheckinConf(e.target.value as any)} className="studio-input w-full rounded-xl px-3 py-2">
                    <option value="high">{t('confidence.high')}</option>
                    <option value="medium">{t('confidence.medium')}</option>
                    <option value="low">{t('confidence.low')}</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">{t('checkin.noteLabel')}</label>
                <textarea rows={2} value={checkinNote} onChange={(e) => setCheckinNote(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2 resize-none" />
              </div>
              <button type="submit" className="studio-btn-primary w-full py-2 rounded-xl font-semibold cursor-pointer">
                {t('checkin.submit')}
              </button>
            </form>

            <div className="space-y-2">
              <div className="font-bold text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                {t('checkin.historyHeading', { count: checkins.length })}
              </div>
              {checkins.map((ck) => {
                const cMeta = confidenceMeta[(ck.confidence as 'high' | 'medium' | 'low') || 'medium'] || confidenceMeta.medium;
                return (
                  <div key={ck.id} className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <b>{ck.user_name}</b>
                      <div className="flex items-center gap-1.5">
                        <StatusBadge tone={cMeta.tone} label={cMeta.label} />
                        <StatusBadge tone="accent" label={`${ck.progress}%`} tabular />
                      </div>
                    </div>
                    {ck.current_value !== null && ck.current_value !== undefined && (
                      <div className="text-[11px] text-[var(--accent)] tabular-nums">
                        {t('checkin.recordedValue', { value: ck.current_value })}
                      </div>
                    )}
                    {ck.note && <div className="text-[var(--text-secondary)]">{ck.note}</div>}
                    <div className="text-[10.5px] text-[var(--text-muted)] tabular-nums">{formatDateShort(ck.created_at)}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </MotionDrawer>

      {/* Deal Detail & Activity Drawer */}
      <MotionDrawer
        open={Boolean(selectedDeal)}
        onClose={() => setSelectedDeal(null)}
        title={selectedDeal?.brand_name || t('deals.drawerTitleFallback')}
        subtitle={selectedDeal?.campaign_title}
        dataTestId="deal-detail-drawer"
      >
        {selectedDeal && (
          <div className="p-5 space-y-5 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5">
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">{t('deals.dealValue')}</div>
                <div className="text-sm font-extrabold text-[var(--success)] tabular-nums">{formatVnd(selectedDeal.value_vnd)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">{t('deals.deadlineAndKoc')}</div>
                <div className="text-sm font-bold tabular-nums">
                  {t('deals.deadlineValue', {
                    deadline: selectedDeal.deadline || t('deals.noDeadline'),
                    count: selectedDeal.koc_count,
                  })}
                </div>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!actContent.trim()) return;
                try {
                  await workExtApi.addDealActivity(selectedDeal.id, {
                    activity_type: actType,
                    content: actContent.trim(),
                    next_action_date: actNextDate || undefined,
                  });
                  setActContent('');
                  setActNextDate('');
                  const list = await workExtApi.getDealActivities(selectedDeal.id);
                  setDealActivities(list || []);
                  notify(t('toast.dealActivityAdded'));
                } catch (err: any) {
                  notify(err?.message || t('errors.saveDealActivityFailed'), 'err');
                }
              }}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 space-y-2.5"
            >
              <div className="font-bold flex items-center gap-1.5">
                <MessageSquarePlus className="w-3.5 h-3.5 text-[var(--accent)]" /> {t('deals.logActivityHeading')}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select value={actType} onChange={(e) => setActType(e.target.value)} className="studio-input rounded-lg px-2.5 py-1.5">
                  <option value="note">{t('deals.activityTypes.note')}</option>
                  <option value="call">{t('deals.activityTypes.call')}</option>
                  <option value="meeting">{t('deals.activityTypes.meeting')}</option>
                  <option value="email">{t('deals.activityTypes.email')}</option>
                </select>
                <input type="date" value={actNextDate} onChange={(e) => setActNextDate(e.target.value)} className="studio-input rounded-lg px-2.5 py-1.5 tabular-nums" />
              </div>
              <textarea
                rows={2}
                required
                value={actContent}
                onChange={(e) => setActContent(e.target.value)}
                placeholder={t('deals.activityPlaceholder')}
                className="studio-input w-full rounded-xl px-3 py-2 resize-none"
              />
              <button type="submit" className="studio-btn-primary px-3.5 py-1.5 rounded-lg font-semibold flex items-center gap-1 cursor-pointer">
                <Send className="w-3 h-3" /> {t('deals.saveActivity')}
              </button>
            </form>

            <div className="space-y-2">
              <div className="font-bold text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                {t('deals.activityHistory', { count: dealActivities.length })}
              </div>
              {dealActivities.map((a) => (
                <div key={a.id} className="rounded-xl border border-[var(--border-hairline)] p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold">{a.user_name}</span>
                    <StatusBadge tone="neutral" label={a.activity_type} />
                  </div>
                  <div className="text-[var(--text-secondary)]">{a.content}</div>
                  {a.next_action_date && (
                    <div className="text-[11px] text-[var(--accent)] tabular-nums">
                      {t('deals.nextActionDate', { date: a.next_action_date })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </MotionDrawer>

      {/* Create / Edit OKR Modal */}
      <MotionModal
        open={okrModalOpen}
        onClose={() => setOkrModalOpen(false)}
        title={editingOkrId ? t('modal.editTitle') : t('modal.createTitle')}
        size="lg"
      >
        <form onSubmit={handleSaveOkr} className="p-5 space-y-3.5 text-xs max-h-[82vh] overflow-y-auto">
          <div>
            <label className="block text-[11px] font-semibold mb-1">{t('modal.objectiveLabel')}</label>
            <input
              type="text"
              required
              data-testid="okr-objective-input"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder={t('modal.objectivePlaceholder')}
              className="studio-input w-full rounded-xl px-3 py-2"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.ownerLabel')}</label>
              <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2">
                <option value="">{t('modal.ownerPlaceholder')}</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.deptLabel')}</label>
              <input type="text" value={ownerDept} onChange={(e) => setOwnerDept(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.cycleLabel')}</label>
              <select value={quarter} onChange={(e) => setQuarter(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2">
                {allCycleOptions.map((c) => (
                  <option key={c} value={c}>{formatCycleLabel(c)}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.statusLabel')}</label>
              <select value={okrStatus} onChange={(e) => setOkrStatus(e.target.value as OkrStatus)} className="studio-input w-full rounded-xl px-3 py-2">
                <option value="on_track">{t('status.onTrack')}</option>
                <option value="at_risk">{t('status.atRisk')}</option>
                <option value="off_track">{t('status.offTrack')}</option>
                <option value="done">{t('status.done')}</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.progressModeLabel')}</label>
              <select value={progressMode} onChange={(e) => setProgressMode(e.target.value as any)} className="studio-input w-full rounded-xl px-3 py-2">
                <option value="manual">{t('modal.progressModeManual')}</option>
                <option value="auto_tasks">{t('modal.progressModeAutoTasks')}</option>
                <option value="auto_points">{t('modal.progressModeAutoPoints')}</option>
                <option value="auto_hours">{t('modal.progressModeAutoHours')}</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.weightLabel')}</label>
              <input type="number" min="0.1" step="0.1" value={okrWeight} onChange={(e) => setOkrWeight(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2 tabular-nums" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('modal.parentOkrLabel')}</label>
              <select value={parentOkrId} onChange={(e) => setParentOkrId(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2">
                <option value="">{t('modal.noParent')}</option>
                {okrs
                  .filter((o) => o.id !== editingOkrId)
                  .map((o) => (
                    <option key={o.id} value={o.id}>{o.objective.slice(0, 32)}</option>
                  ))}
              </select>
            </div>
          </div>

          {/* Dynamic Key Results editor */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t('modal.keyResultsHeading', { count: krDrafts.length })}
              </span>
              {krDrafts.length < 10 && (
                <button
                  type="button"
                  data-testid="add-kr-btn"
                  onClick={() => setKrDrafts((prev) => [...prev, emptyKrDraft()])}
                  className="px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> {t('modal.addKr')}
                </button>
              )}
            </div>

            <div className="space-y-2">
              {krDrafts.map((kr, idx) => {
                const previewPct = computeDraftKrProgress(kr);
                return (
                  <div key={kr.id || `draft-${idx}`} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-bold text-[var(--accent)] shrink-0">
                        {t('modal.krIndex', { index: idx + 1 })}
                      </span>
                      <input
                        type="text"
                        value={kr.title}
                        onChange={(e) =>
                          setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, title: e.target.value } : it)))
                        }
                        placeholder={t('modal.krTitlePlaceholder')}
                        className="studio-input flex-1 rounded-lg px-2.5 py-1.5"
                      />
                      <span className="text-[11px] font-bold tabular-nums text-[var(--accent)] shrink-0">{previewPct}%</span>
                      {krDrafts.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setKrDrafts((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                          title={t('modal.removeKr')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)] mb-0.5">{t('modal.krUnitLabel')}</label>
                        <select
                          value={kr.unit}
                          onChange={(e) => {
                            const nextUnit = e.target.value as KrUnit;
                            setKrDrafts((prev) =>
                              prev.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      unit: nextUnit,
                                      ...(nextUnit === 'boolean' ? { start: '0', target: '1', current: it.current === '1' ? '1' : '0' } : {}),
                                    }
                                  : it,
                              ),
                            );
                          }}
                          className="studio-input w-full rounded-lg px-2 py-1 text-[11px]"
                        >
                          <option value="percent">{t('krUnits.percent')}</option>
                          <option value="number">{t('krUnits.number')}</option>
                          <option value="currency">{t('krUnits.currency')}</option>
                          <option value="boolean">{t('krUnits.boolean')}</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)] mb-0.5">{t('modal.krStartLabel')}</label>
                        <input
                          type="number"
                          step="any"
                          disabled={kr.unit === 'boolean'}
                          value={kr.start}
                          onChange={(e) =>
                            setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, start: e.target.value } : it)))
                          }
                          className="studio-input w-full rounded-lg px-2 py-1 text-[11px] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)] mb-0.5">{t('modal.krTargetLabel')}</label>
                        <input
                          type="text"
                          disabled={kr.unit === 'boolean'}
                          value={kr.target}
                          onChange={(e) =>
                            setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, target: e.target.value } : it)))
                          }
                          className="studio-input w-full rounded-lg px-2 py-1 text-[11px] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)] mb-0.5">{t('modal.krCurrentLabel')}</label>
                        {kr.unit === 'boolean' ? (
                          <select
                            value={kr.current === '1' ? '1' : '0'}
                            onChange={(e) =>
                              setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, current: e.target.value } : it)))
                            }
                            className="studio-input w-full rounded-lg px-2 py-1 text-[11px]"
                          >
                            <option value="0">{t('units.notAchieved')}</option>
                            <option value="1">{t('units.achieved')}</option>
                          </select>
                        ) : (
                          <input
                            type="number"
                            step="any"
                            value={kr.current}
                            onChange={(e) =>
                              setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, current: e.target.value } : it)))
                            }
                            className="studio-input w-full rounded-lg px-2 py-1 text-[11px] tabular-nums"
                          />
                        )}
                      </div>
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)] mb-0.5">{t('modal.krWeightLabel')}</label>
                        <input
                          type="number"
                          min="0.1"
                          step="0.1"
                          value={kr.weight}
                          onChange={(e) =>
                            setKrDrafts((prev) => prev.map((it, i) => (i === idx ? { ...it, weight: e.target.value } : it)))
                          }
                          className="studio-input w-full rounded-lg px-2 py-1 text-[11px] tabular-nums"
                        />
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={kr.auto_from_tasks}
                        onChange={(e) =>
                          setKrDrafts((prev) =>
                            prev.map((it, i) => (i === idx ? { ...it, auto_from_tasks: e.target.checked } : it)),
                          )
                        }
                      />
                      {t('modal.krAutoFromTasks')}
                    </label>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setOkrModalOpen(false)} className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] font-semibold cursor-pointer">
              {t('actions.cancel')}
            </button>
            <button type="submit" disabled={savingOkr} data-testid="okr-submit-btn" className="studio-btn-primary px-4 py-2 rounded-xl font-semibold cursor-pointer">
              {savingOkr ? t('actions.saving') : editingOkrId ? t('actions.updateOkr') : t('actions.saveOkr')}
            </button>
          </div>
        </form>
      </MotionModal>

      {/* Create Deal Modal */}
      <MotionModal open={createDealOpen} onClose={() => setCreateDealOpen(false)} title={t('dealModal.title')} size="md">
        <form onSubmit={handleCreateDeal} className="p-5 space-y-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold mb-1">{t('dealModal.brandLabel')}</label>
            <input type="text" required value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder={t('dealModal.brandPlaceholder')} className="studio-input w-full rounded-xl px-3 py-2" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold mb-1">{t('dealModal.campaignLabel')}</label>
            <input type="text" required value={campaignTitle} onChange={(e) => setCampaignTitle(e.target.value)} placeholder={t('dealModal.campaignPlaceholder')} className="studio-input w-full rounded-xl px-3 py-2" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold mb-1">{t('dealModal.valueLabel')}</label>
            <input type="number" value={dealValue} onChange={(e) => setDealValue(e.target.value)} className="studio-input w-full rounded-xl px-3 py-2 tabular-nums" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateDealOpen(false)} className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] font-semibold cursor-pointer">
              {t('actions.cancel')}
            </button>
            <button type="submit" className="studio-btn-primary px-4 py-2 rounded-xl font-semibold cursor-pointer">
              {t('actions.newDeal')}
            </button>
          </div>
        </form>
      </MotionModal>
    </div>
  );
};
