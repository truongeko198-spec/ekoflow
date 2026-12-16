import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  SlidersHorizontal,
  Building2,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  Clock,
  CreditCard,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Globe,
  HardDrive,
  LayoutDashboard,
  Lock,
  Mail,
  Menu,
  MessageSquare,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Table2,
  Users,
  X,
  Webhook,
  Activity,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { AdminOverviewSection } from './admin/AdminOverviewSection';
import { AdminEmailSection } from './admin/AdminEmailSection';
import { AdminOrgSections } from './admin/AdminOrgSections';
import { AdminAttendanceSection } from './admin/AdminAttendanceSection';
import { AdminWorkflowsSection } from './admin/AdminWorkflowsSection';
import { AdminWebhooksSection } from './admin/AdminWebhooksSection';
import { AdminBillingSection } from './admin/AdminBillingSection';
import { AdminDiagnosticsSection } from './admin/AdminDiagnosticsSection';
import { AdminOrgConfigSection } from './admin/AdminOrgConfigSection';
import type { AdminConsolePayload, User } from '../types';

interface AdminViewProps {
  hasPerm: (perm: string) => boolean;
  getUser: (id: string | null | undefined) => User | null;
  onRefreshBootstrap: () => void;
  onExitAdmin?: () => void;
}

const ORG_NAV = [
  { id: 'overview', label: 'Tổng quan tổ chức', icon: LayoutDashboard },
  { id: 'members', label: 'Thành viên và Bộ phận', icon: Users },
  { id: 'groups', label: 'Nhóm người dùng', icon: Building2 },
  { id: 'attendance-groups', label: 'Nhóm chấm công & Ca làm', icon: Clock },
  { id: 'workflows', label: 'Quy trình Phê duyệt', icon: GitBranch },
  { id: 'rbac', label: 'Ma trận Phân quyền', icon: Shield },
  { id: 'webhooks', label: 'Webhook & Tích hợp', icon: Webhook },
  { id: 'resources', label: 'Bộ nhớ nội bộ (50 GB)', icon: HardDrive },
  { id: 'billing', label: 'Gói cước & Thanh toán', icon: CreditCard },
  { id: 'security', label: 'Bảo mật & tuân thủ', icon: ShieldCheck },
  { id: 'org-settings', label: 'Cài đặt tổ chức', icon: Settings },
  { id: 'company-config', label: 'Cấu hình công ty', labelNs: 'adminConfig', labelKey: 'nav', icon: SlidersHorizontal },
  { id: 'diagnostics', label: 'Chẩn đoán hệ thống', labelKey: 'nav', icon: Activity },
] as const;

const EMAIL_NAV = [
  { id: 'domains', label: 'Quản lý tên miền', icon: Globe },
  { id: 'gateway', label: 'Cổng gửi/nhận (SMTP/IMAP)', icon: Mail },
  { id: 'addresses', label: 'Quản lý địa chỉ', icon: Users },
  { id: 'security', label: 'Bảo mật và chống thư rác', icon: ShieldCheck },
  { id: 'compliance', label: 'Tuân thủ dữ liệu', icon: Lock },
] as const;

export const AdminView: React.FC<AdminViewProps> = ({
  hasPerm,
  getUser,
  onRefreshBootstrap,
  onExitAdmin,
}) => {
  const [mode, setMode] = useState<'org' | 'email'>('org');
  const [orgSection, setOrgSection] = useState<string>('overview');
  const [emailSection, setEmailSection] = useState<string>('domains');
  const [data, setData] = useState<AdminConsolePayload | null>(null);
  const [hasGeminiKey, setHasGeminiKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ kind: 'forbidden' | 'network'; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [productMenuOpen, setProductMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [adminQuery, setAdminQuery] = useState('');

  const isAdmin = hasPerm('*');
  const { t: tDiag } = useTranslation('adminDiagnostics');
  const { t: tCfg } = useTranslation('adminConfig');
  const navLabel = (item: { label: string; labelKey?: string; labelNs?: string }) =>
    item.labelKey ? (item.labelNs === 'adminConfig' ? tCfg(item.labelKey) : tDiag(item.labelKey)) : item.label;

  async function loadConsole() {
    setLoading(true);
    setLoadError(null);
    try {
      const consoleData = await api.adminConsole();
      setData(consoleData);
    } catch (err: any) {
      if (err?.status === 403) {
        setLoadError({
          kind: 'forbidden',
          message: err?.message || 'Bảng điều khiển Admin Console chỉ dành cho vai trò Admin hoặc Manager.',
        });
      } else {
        setLoadError({
          kind: 'network',
          message: err?.message || 'Không thể kết nối tới máy chủ quản trị. Vui lòng kiểm tra server và thử lại.',
        });
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadConsole();
  }, []);

  function flash(msg: string) {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2600);
  }

  const quickJumpResults = useMemo(() => {
    const q = adminQuery.trim().toLowerCase();
    if (!q) return [];
    const items = [
      ...ORG_NAV.map((n) => ({ label: `Tổ chức · ${n.label}`, act: () => { setMode('org'); setOrgSection(n.id); } })),
      ...EMAIL_NAV.map((n) => ({ label: `Email · ${n.label}`, act: () => { setMode('email'); setEmailSection(n.id); } })),
    ];
    return items.filter((i) => i.label.toLowerCase().includes(q)).slice(0, 6);
  }, [adminQuery]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-xs" style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
        Đang tải Admin Console...
      </div>
    );
  }

  if (loadError || !data) {
    const isDenied = loadError?.kind === 'forbidden';
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center gap-3" style={{ background: 'var(--bg-subtle)' }}>
        <div
          className={`w-12 h-12 rounded-xl flex items-center justify-center ${
            isDenied ? 'bg-red-500/10 text-[#DC2626]' : 'bg-[#0052FF]/10 text-[#0052FF]'
          }`}
        >
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
          {isDenied ? 'Truy cập bị hạn chế (403 Forbidden)' : 'Không thể kết nối máy chủ Admin Console'}
        </h2>
        <p className="text-xs max-w-md" style={{ color: 'var(--text-muted)' }}>
          {loadError?.message || 'Bảng điều khiển Admin Console chỉ dành cho vai trò Admin hoặc Manager.'}
        </p>
        <div className="flex items-center gap-2">
          {!isDenied && (
            <button
              type="button"
              onClick={loadConsole}
              className="studio-btn-primary px-4 py-2 rounded-lg text-xs cursor-pointer"
            >
              Thử tải lại
            </button>
          )}
          {onExitAdmin && (
            <button
              type="button"
              onClick={onExitAdmin}
              className={`${isDenied ? 'studio-btn-primary' : 'px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-[var(--bg-hover)]'} px-4 py-2 rounded-lg text-xs cursor-pointer`}
              style={!isDenied ? { borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' } : undefined}
            >
              Quay lại Workspace
            </button>
          )}
        </div>
      </div>
    );
  }

  const sideItems = mode === 'org' ? ORG_NAV.filter((n) => (n.id !== 'diagnostics' && n.id !== 'company-config') || isAdmin) : EMAIL_NAV;
  const activeSide = mode === 'org' ? orgSection : emailSection;

  const sidebarList = (
    <nav className="p-2.5 space-y-0.5">
      <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
        {mode === 'org' ? 'Tổ chức & Phân quyền' : 'EkoMail · Quản lý Dịch vụ'}
      </div>
      {sideItems.map((item) => {
        const Icon = item.icon;
        const active = activeSide === item.id;
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`admin-nav-${mode}-${item.id}`}
            onClick={() => {
              if (mode === 'org') setOrgSection(item.id);
              else setEmailSection(item.id);
              setMobileNavOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] cursor-pointer text-left transition ${
              active ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={!active ? { color: 'var(--text-secondary)' } : undefined}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="truncate">{navLabel(item)}</span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}>
      {/* Top Enterprise Header Bar (54px matching Images 7 & 8) */}
      <header
        className="h-[54px] shrink-0 px-3 sm:px-5 border-b flex items-center justify-between gap-3 z-30"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="lg:hidden p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            aria-label="Menu quản trị"
          >
            <Menu className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <img src="/brand/ekotech-appicon-blue.svg" alt="Admin" className="w-7 h-7 rounded-lg" />
            <span className="text-[14px] font-bold tracking-tight hidden sm:inline">Admin Console</span>
          </div>

          <div className="h-4 w-px bg-[var(--border-subtle)] hidden sm:block" />

          <button
            type="button"
            data-testid="admin-mode-org"
            onClick={() => {
              setMode('org');
              setProductMenuOpen(false);
            }}
            className={`px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
              mode === 'org' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Building2 className="w-3.5 h-3.5 hidden sm:block" />
            <span className="sm:hidden">Tổ chức</span>
            <span className="hidden sm:inline">Quản lý tổ chức</span>
          </button>

          {/* Cài đặt sản phẩm 2-Column Popover (Image 8) */}
          <div className="relative">
            <button
              type="button"
              data-testid="admin-product-switcher"
              onClick={() => setProductMenuOpen((v) => !v)}
              className={`px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer shrink-0 ${
                mode === 'email' || productMenuOpen ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="sm:hidden">{mode === 'email' ? 'Email' : 'Sản phẩm'}</span>
              <span className="hidden sm:inline">{mode === 'email' ? 'Email' : 'Cài đặt sản phẩm'}</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {productMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setProductMenuOpen(false)} />
                <div
                  data-testid="admin-product-popover"
                  className="studio-popover fixed sm:absolute left-3 right-3 sm:right-auto sm:left-0 top-14 sm:top-10 sm:w-[440px] rounded-2xl p-4 z-50 grid grid-cols-1 sm:grid-cols-2 gap-4"
                >
                  <div>
                    <div className="text-[11px] font-semibold pb-2 mb-2 border-b" style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}>
                      Eko Office
                    </div>
                    <div className="space-y-0.5 text-xs">
                      {[
                        { label: 'Wiki & EkoDocs', icon: FileText, color: '#0052FF', act: () => { setMode('org'); setOrgSection('org-settings'); } },
                        { label: 'Email', icon: Mail, color: '#0E9F6E', testId: 'product-opt-email', act: () => { setMode('email'); setEmailSection('domains'); } },
                        { label: 'EkoChat', icon: MessageSquare, color: '#0052FF', act: () => { setMode('org'); setOrgSection('security'); } },
                        { label: 'Lịch EkoCalendar', icon: CalendarDays, color: '#0B1F5C', act: () => { setMode('org'); setOrgSection('org-settings'); } },
                        { label: 'EkoBase', icon: Table2, color: '#0052FF', act: () => { setMode('org'); setOrgSection('org-settings'); } },
                        { label: 'EkoSheet', icon: FileSpreadsheet, color: '#10B981', act: () => { setMode('org'); setOrgSection('org-settings'); } },
                        { label: 'EkoDrive & Lưu trữ', icon: HardDrive, color: '#0284C7', act: () => { setMode('org'); setOrgSection('resources'); } },
                      ].map((p) => {
                        const Icon = p.icon;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            data-testid={p.testId}
                            onClick={() => {
                              p.act();
                              setProductMenuOpen(false);
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                          >
                            <Icon className="w-4 h-4 shrink-0" style={{ color: p.color }} />
                            <span>{p.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold pb-2 mb-2 border-b" style={{ color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' }}>
                      Công cụ dành cho doanh nghiệp
                    </div>
                    <div className="space-y-0.5 text-xs">
                      {[
                        { label: 'Ma trận Phân quyền RBAC', icon: Shield, color: '#0052FF', act: () => { setMode('org'); setOrgSection('rbac'); } },
                        { label: 'Nhóm chấm công & Ca làm', icon: Clock, color: '#0EA5E9', act: () => { setMode('org'); setOrgSection('attendance-groups'); } },
                        { label: 'Phê duyệt & Quy trình', icon: CheckSquare, color: '#0E9F6E', act: () => { setMode('org'); setOrgSection('workflows'); } },
                        { label: 'Bộ nhớ nội bộ (50 GB)', icon: HardDrive, color: '#0B1F5C', act: () => { setMode('org'); setOrgSection('resources'); } },
                      ].map((p) => {
                        const Icon = p.icon;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                              p.act();
                              setProductMenuOpen(false);
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left font-medium cursor-pointer"
                          >
                            <Icon className="w-4 h-4 shrink-0" style={{ color: p.color }} />
                            <span>{p.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Quick Admin Search (Desktop >= xl) */}
          <div className="relative hidden xl:block shrink-0">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs w-44" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                value={adminQuery}
                onChange={(e) => setAdminQuery(e.target.value)}
                placeholder="Tìm điều hướng, tính năng..."
                className="flex-1 bg-transparent outline-none min-w-0 text-xs"
              />
            </div>
            {quickJumpResults.length > 0 && (
              <div className="studio-popover absolute right-0 top-9 w-64 max-w-[calc(100vw-24px)] rounded-xl p-1.5 z-50 space-y-0.5 text-xs">
                {quickJumpResults.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    onClick={() => {
                      r.act();
                      setAdminQuery('');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer font-medium"
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {notice && (
            <span className="hidden xl:inline-block text-[11px] font-semibold px-2.5 py-1 rounded-md bg-[#10B981]/12 text-[#10B981]">
              {notice}
            </span>
          )}

          {onExitAdmin && (
            <button
              type="button"
              data-testid="admin-back-workspace"
              onClick={onExitAdmin}
              className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Quay lại Workspace</span>
              <span className="sm:hidden">Workspace</span>
            </button>
          )}
        </div>
      </header>

      {/* Notice toast for mobile / tablet */}
      {notice && (
        <div className="xl:hidden px-4 py-1.5 bg-[#10B981]/12 text-[#10B981] text-xs font-semibold text-center shrink-0">
          {notice}
        </div>
      )}

      {/* Main 2-Pane Admin Console Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* Desktop Left Sidebar */}
        <aside
          className="hidden lg:block w-[224px] shrink-0 border-r overflow-y-auto"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          {sidebarList}
        </aside>

        {/* Mobile Drawer Sidebar */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex bg-[#0B101D]/45" onClick={() => setMobileNavOpen(false)}>
            <aside
              onClick={(e) => e.stopPropagation()}
              className="w-64 h-full overflow-y-auto border-r"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="h-[54px] px-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="text-sm font-bold">Admin Console</span>
                <button type="button" onClick={() => setMobileNavOpen(false)} className="p-1 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              {sidebarList}
            </aside>
          </div>
        )}

        {/* Right Scrollable Stage */}
        <main className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-7xl mx-auto">
            {mode === 'org' ? (
              orgSection === 'overview' ? (
                <AdminOverviewSection
                  data={data}
                  hasGeminiKey={hasGeminiKey}
                  onNavigateOrg={(sec) => setOrgSection(sec)}
                  onNavigateEmail={(sec) => {
                    setMode('email');
                    setEmailSection(sec);
                  }}
                />
              ) : orgSection === 'attendance-groups' ? (
                <AdminAttendanceSection
                  users={data.users}
                  departments={data.departments}
                  flash={flash}
                />
              ) : orgSection === 'workflows' ? (
                <AdminWorkflowsSection
                  users={data.users}
                  flash={flash}
                />
              ) : orgSection === 'webhooks' ? (
                <AdminWebhooksSection
                  isAdmin={isAdmin}
                  onNotice={flash}
                />
              ) : orgSection === 'diagnostics' ? (
                <AdminDiagnosticsSection onNotice={flash} />
              ) : orgSection === 'company-config' ? (
                <AdminOrgConfigSection
                  onNotice={flash}
                  onGeminiKeyChange={setHasGeminiKey}
                  onOpenMailGateway={() => {
                    setMode('email');
                    setEmailSection('gateway');
                  }}
                />
              ) : orgSection === 'billing' ? (
                <AdminBillingSection
                  onRefreshBootstrap={() => {
                    loadConsole();
                    onRefreshBootstrap();
                  }}
                  onNotice={flash}
                />
              ) : (
                <AdminOrgSections
                  section={orgSection}
                  data={data}
                  isAdmin={isAdmin}
                  hasGeminiKey={hasGeminiKey}
                  onChangeGeminiKeyState={setHasGeminiKey}
                  getUser={getUser}
                  onReload={loadConsole}
                  onRefreshBootstrap={onRefreshBootstrap}
                  onNotice={flash}
                />
              )
            ) : (
              <AdminEmailSection
                section={emailSection}
                data={data}
                isAdmin={isAdmin}
                onReload={loadConsole}
                onNotice={flash}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
};
