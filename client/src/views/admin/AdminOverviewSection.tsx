import React from 'react';
import {
  FileText,
  Mail,
  MessageSquare,
  CalendarDays,
  Table2,
  FileSpreadsheet,
  HardDrive,
  CheckSquare,
  ChevronRight,
  ShieldCheck,
  Bot,
  BarChart3,
} from 'lucide-react';
import { formatBytes } from '../../api';
import type { AdminConsolePayload } from '../../types';
import { useTranslation } from 'react-i18next';

interface AdminOverviewSectionProps {
  data: AdminConsolePayload;
  hasGeminiKey: boolean;
  onNavigateOrg: (section: string) => void;
  onNavigateEmail: (section: string) => void;
}

export const AdminOverviewSection: React.FC<AdminOverviewSectionProps> = ({
  data,
  hasGeminiKey,
  onNavigateOrg,
  onNavigateEmail,
}) => {
  const { t } = useTranslation('adminShell');
  const { organization, departments, userGroups, users, activeSessions, activitySeries, cloudStats } = data;
  const activeMembers = users.filter((u) => u.active && u.id !== 'u-ekobot');
  const superAdmins = users.filter((u) => u.role_key === 'admin' && u.active).length;
  const subAdmins = users.filter((u) => u.role_key === 'manager' && u.active).length;

  const storageQuota = organization?.storage_quota_bytes || 10 * 1024 * 1024 * 1024;
  const storagePct = Math.min(100, Math.round(((cloudStats?.physical_bytes || 0) / storageQuota) * 100));
  const apiQuota = organization?.api_quota_monthly || 10000;
  const apiUsage = organization?.api_usage_count || 0;
  const apiPct = Math.min(100, Math.round((apiUsage / apiQuota) * 100));

  const latestActive = activitySeries[activitySeries.length - 1] || { active_users: activeMembers.length, active_pct: 90 };
  const maxBar = Math.max(1, ...activitySeries.map((p) => p.active_users));

  // Build SVG sparkline points
  const sparkPts = activitySeries
    .map((p, idx) => {
      const x = activitySeries.length <= 1 ? 0 : (idx / (activitySeries.length - 1)) * 120;
      const y = 30 - ((p.active_pct - 60) / 40) * 24;
      return `${x.toFixed(1)},${Math.max(3, Math.min(28, y)).toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="space-y-4">
      {/* Row 1: Org Hero (9 cols) + Admin Tasks Checklist (3 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div
          className="xl:col-span-9 rounded-xl border p-5 flex flex-col justify-between gap-4"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <img src="/brand/ekotech-appicon-blue.svg" alt="Org" className="w-10 h-10 rounded-xl shrink-0" />
              <div>
                <h2 className="text-[16px] font-bold" style={{ color: 'var(--text-primary)' }}>
                  {organization?.name || t('overview.yourOrg')}
                </h2>
                <div className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                  {t('overview.orgId')} <span className="font-semibold">{organization?.org_code || '—'}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onNavigateOrg('members')}
              className="text-xs font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
            >
              {t('overview.manageMembers')} <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 4 Big-Corp Tabular KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-1">
            {[
              { label: t('overview.stats.members'), value: activeMembers.length },
              { label: t('overview.stats.departments'), value: departments.length },
              { label: t('overview.stats.superAdmins'), value: superAdmins },
              { label: t('overview.stats.subAdmins'), value: subAdmins },
            ].map((k) => (
              <div key={k.label}>
                <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>{k.label}</div>
                <div className="text-2xl font-bold font-num mt-0.5" style={{ color: 'var(--text-primary)' }}>
                  {k.value}
                </div>
              </div>
            ))}
          </div>

          {/* Plan Bar */}
          <div
            className="rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ background: 'var(--bg-subtle)' }}
          >
            <div className="flex items-center gap-2">
              <span
                className="px-2 py-0.5 rounded font-bold text-[11px]"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {organization?.plan || 'Standard F3'}
              </span>
              <span style={{ color: 'var(--text-secondary)' }}>
                {t('overview.sessions', { count: activeSessions.length })}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigateOrg('org-settings')}
              className="px-2.5 py-1 rounded-md bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer"
            >
              {t('overview.plan')}
            </button>
          </div>
        </div>

        {/* Right: Admin Tasks Card */}
        <div
          className="xl:col-span-3 rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h3 className="text-[13px] font-bold mb-2.5" style={{ color: 'var(--text-primary)' }}>
              {t('overview.tasks')}
            </h3>
            <div className="space-y-2 text-xs">
              <button
                type="button"
                onClick={() => onNavigateOrg('members')}
                className="w-full rounded-lg border px-3 py-2 flex items-center justify-between hover:border-[#0052FF] cursor-pointer text-left"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="font-medium">{t('overview.activeStaff', { count: activeMembers.length })}</span>
                <ChevronRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: 5 Enterprise Cards matching Image 7 */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
        {/* Card 1: Quotas */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-3">
            <div className="text-[13px] font-bold">{t('overview.quotaTitle')}</div>
            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span style={{ color: 'var(--text-muted)' }}>{t('overview.driveUsage')}</span>
                <span className="font-num font-semibold">{storagePct}%</span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-subtle)' }}>
                <div className="h-full bg-[#0052FF] rounded-full" style={{ width: `${Math.max(4, storagePct)}%` }} />
              </div>
              <div className="text-[10.5px] font-num mt-1" style={{ color: 'var(--text-muted)' }}>
                {formatBytes(cloudStats?.physical_bytes || 0)} / {formatBytes(storageQuota)}
              </div>
            </div>

            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span style={{ color: 'var(--text-muted)' }}>{t('overview.botUsage')}</span>
                <span className="font-num font-semibold">{apiPct}%</span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-subtle)' }}>
                <div className="h-full bg-[#10B981] rounded-full" style={{ width: `${Math.max(4, apiPct)}%` }} />
              </div>
              <div className="text-[10.5px] font-num mt-1" style={{ color: 'var(--text-muted)' }}>
                {t('overview.apiUsage', { used: apiUsage.toLocaleString(), quota: apiQuota.toLocaleString() })}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigateOrg('resources')}
            className="text-[11.5px] font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
          >
            {t('overview.manageStorage')} <ChevronRight className="w-3 h-3" />
          </button>
        </div>

        {/* Card 2: Policy Center */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-2.5">
            <div className="text-[13px] font-bold">{t('overview.policyTitle')}</div>
            <div className="rounded-lg p-2.5 flex items-center gap-2.5" style={{ background: 'var(--bg-subtle)' }}>
              <ShieldCheck className="w-5 h-5 text-[#0052FF] shrink-0" />
              <div className="text-[11.5px] leading-snug">
                <div className="font-semibold">{t('overview.hardening')}</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  {t('overview.passwordPolicy', { min: organization?.policies?.min_password_length || 6, days: organization?.policies?.session_ttl_days || 14 })}
                </div>
              </div>
            </div>
            <div className="text-[11px] space-y-1" style={{ color: 'var(--text-secondary)' }}>
              <div>• {t('overview.demoSwitch')} <b>{organization?.policies?.allow_demo_switch === false ? t('overview.off') : t('overview.on')}</b></div>
              <div>• {t('overview.watermark')} <b>{organization?.policies?.watermark_enabled ? t('overview.on') : t('overview.off')}</b></div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateOrg('security')}
            className="text-[11.5px] font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
          >
            {t('overview.policySettings')} <ChevronRight className="w-3 h-3" />
          </button>
        </div>

        {/* Card 3: User Groups */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-2">
            <div className="text-[13px] font-bold">{t('overview.groupsTitle')}</div>
            <div className="text-2xl font-bold font-num">{t('overview.groupCount', { count: userGroups.length })}</div>
            <div className="space-y-1">
              {userGroups.slice(0, 3).map((g) => (
                <div key={g.id} className="text-[11px] truncate flex items-center justify-between" style={{ color: 'var(--text-secondary)' }}>
                  <span className="truncate">{g.name}</span>
                  <span className="font-num ml-1" style={{ color: 'var(--text-muted)' }}>{g.member_ids.length}</span>
                </div>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateOrg('groups')}
            className="text-[11.5px] font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
          >
            {t('overview.manageGroups')} <ChevronRight className="w-3 h-3" />
          </button>
        </div>

        {/* Card 4: Apps & Bot */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-2.5">
            <div className="text-[13px] font-bold">{t('overview.aiTitle')}</div>
            <div className="rounded-lg border px-3 py-2 flex items-center gap-2 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
              <Bot className="w-4 h-4 text-[#0052FF] shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold">@EkoBot Enterprise</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  {hasGeminiKey ? 'Gemini AI + Workspace' : t('overview.workspaceMode')}
                </div>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateOrg('resources')}
            className="text-[11.5px] font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
          >
            {t('overview.botSettings')} <ChevronRight className="w-3 h-3" />
          </button>
        </div>

        {/* Card 5: Analytics */}
        <div
          className="rounded-xl border p-4 flex flex-col justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-bold">{t('overview.analytics')}</span>
              <BarChart3 className="w-3.5 h-3.5 text-[#0052FF]" />
            </div>

            <div className="flex items-end justify-between gap-2">
              <div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('overview.activeMembers')}</div>
                <div className="text-lg font-bold font-num">{latestActive.active_users}</div>
              </div>
              <div className="flex items-end gap-1 h-8">
                {activitySeries.map((pt) => (
                  <div
                    key={pt.date}
                    title={t('overview.activeOn', { date: pt.date, count: pt.active_users })}
                    className="w-2.5 rounded-t bg-[#0052FF]/80"
                    style={{ height: `${Math.max(25, Math.round((pt.active_users / maxBar) * 100))}%` }}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-end justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{t('overview.activeRate')}</div>
                <div className="text-base font-bold font-num">{latestActive.active_pct}%</div>
              </div>
              <svg width="96" height="28" viewBox="0 0 120 32" className="shrink-0">
                <polyline fill="none" stroke="#0052FF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={sparkPts} />
              </svg>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigateOrg('security')}
            className="text-[11.5px] font-medium text-[#0052FF] hover:underline flex items-center gap-0.5 cursor-pointer"
          >
            Xem Audit Log <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Row 3: Quick Product Settings Shortcuts (matching Image 7 bottom cards) */}
      <div>
        <div className="text-[12px] font-semibold mb-2.5" style={{ color: 'var(--text-muted)' }}>
          {t('overview.shortcuts')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Wiki & EkoDocs', desc: t('overview.sc.docs.desc'), icon: FileText, color: '#0052FF', act: () => onNavigateOrg('org-settings') },
            { label: t('overview.sc.mail.label'), desc: t('overview.sc.mail.desc'), icon: Mail, color: '#0E9F6E', act: () => onNavigateEmail('domains') },
            { label: 'EkoChat', desc: t('overview.sc.chat.desc'), icon: MessageSquare, color: '#0052FF', act: () => onNavigateOrg('security') },
            { label: 'EkoCalendar', desc: t('overview.sc.calendar.desc'), icon: CalendarDays, color: '#D97706', act: () => onNavigateOrg('org-settings') },
            { label: 'EkoBase', desc: t('overview.sc.base.desc'), icon: Table2, color: '#7C3AED', act: () => onNavigateOrg('org-settings') },
            { label: 'EkoSheet', desc: t('overview.sc.sheet.desc'), icon: FileSpreadsheet, color: '#10B981', act: () => onNavigateOrg('org-settings') },
            { label: t('overview.sc.drive.label'), desc: t('overview.sc.drive.desc'), icon: HardDrive, color: '#0284C7', act: () => onNavigateOrg('resources') },
            { label: t('overview.sc.rbac.label'), desc: t('overview.sc.rbac.desc'), icon: CheckSquare, color: '#475569', act: () => onNavigateOrg('rbac') },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                onClick={item.act}
                className="rounded-xl border p-3.5 flex items-center gap-3 text-left hover:border-[#0052FF] cursor-pointer transition"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                  style={{ background: `${item.color}16`, color: item.color }}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{item.label}</div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{item.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
