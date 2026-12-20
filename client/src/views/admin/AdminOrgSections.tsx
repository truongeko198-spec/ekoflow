import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRightLeft,
  Building2,
  ShieldCheck,
  Check,
  Copy,
  Download,
  HardDrive,
  KeyRound,
  Link2,
  Plus,
  Search,
  Trash2,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort } from '../../api';
import { commsExtApi } from '../../api/commsExt';
import { BillingUpgradeModal } from '../../components/BillingUpgradeModal';
import { AdminDataExportPanel } from './AdminDataExportPanel';
import { BulkInvitePanel } from './BulkInvitePanel';
import { csvRow } from '../../utils/csv';
import { IpAllowlistPanel } from './IpAllowlistPanel';
import { UploadPolicyPanel } from './UploadPolicyPanel';
import { MemberHandoverModal, type HandoverFollowUp } from './MemberHandoverModal';
import { SUPPORTED_LOCALES, type AppLocale } from '../../i18n';
import type { AdminConsolePayload, OrgInviteItem, OrgJoinRequestItem, RolePermissionItem, SupportTicketItem, User } from '../../types';

interface AdminOrgSectionsProps {
  section: string;
  data: AdminConsolePayload;
  isAdmin: boolean;
  hasGeminiKey: boolean;
  onChangeGeminiKeyState: (has: boolean) => void;
  getUser: (id: string | null | undefined) => User | null;
  onReload: () => Promise<void>;
  onRefreshBootstrap: () => void;
  onNotice: (msg: string) => void;
}

const ALL_PERMISSIONS: { key: string; labelKey: string }[] = [
  { key: 'chat:write', labelKey: 'rbac.permissions.chatWrite' },
  { key: 'channel:create', labelKey: 'rbac.permissions.channelCreate' },
  { key: 'cloud:read', labelKey: 'rbac.permissions.cloudRead' },
  { key: 'cloud:upload', labelKey: 'rbac.permissions.cloudUpload' },
  { key: 'cloud:edit', labelKey: 'rbac.permissions.cloudEdit' },
  { key: 'cloud:delete', labelKey: 'rbac.permissions.cloudDelete' },
  { key: 'cloud:share', labelKey: 'rbac.permissions.cloudShare' },
  { key: 'task:write', labelKey: 'rbac.permissions.taskWrite' },
  { key: 'task:delete', labelKey: 'rbac.permissions.taskDelete' },
  { key: 'attendance:view_all', labelKey: 'rbac.permissions.attendanceViewAll' },
  { key: 'approval:decide', labelKey: 'rbac.permissions.approvalDecide' },
  { key: 'notes:write', labelKey: 'rbac.permissions.notesWrite' },
  { key: 'audit:read', labelKey: 'rbac.permissions.auditRead' },
];

const DLP_ITEMS = [
  {
    key: 'watermark_enabled',
    titleKey: 'security.dlp.items.watermark_enabled.title',
  },
  {
    key: 'dlp_block_guest_download',
    titleKey: 'security.dlp.items.dlp_block_guest_download.title',
  },
  {
    key: 'dlp_require_share_password',
    titleKey: 'security.dlp.items.dlp_require_share_password.title',
  },
  {
    key: 'dlp_external_share_disabled',
    titleKey: 'security.dlp.items.dlp_external_share_disabled.title',
  },
] as const;

export const AdminOrgSections: React.FC<AdminOrgSectionsProps> = ({
  section,
  data,
  isAdmin,
  hasGeminiKey: _hasGeminiKey,
  onChangeGeminiKeyState: _onChangeGeminiKeyState,
  getUser,
  onReload,
  onRefreshBootstrap,
  onNotice,
}) => {
  const { t } = useTranslation('adminOrg');

  // Members & Departments
  const [selectedDeptId, setSelectedDeptId] = useState<string>('all');
  const [memberQuery, setMemberQuery] = useState('');
  const [newUserOpen, setNewUserOpen] = useState(false);
  const [handoverMember, setHandoverMember] = useState<User | null>(null);
  const [handoverFollowUp, setHandoverFollowUp] = useState<HandoverFollowUp | undefined>(undefined);
  const memberHoldsWork = async (userId: string) => {
    const res = await api.adminGetHandover(userId);
    return Number(res.counts.total) > 0;
  };
  const [billingModalOpen, setBillingModalOpen] = useState(false);
  const [billingReason, setBillingReason] = useState<string | null>(null);
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uRoleTitle, setURoleTitle] = useState(() => t('members.defaults.roleTitle'));
  const [uDept, setUDept] = useState(() => t('members.defaults.department'));
  const [uRoleKey, setURoleKey] = useState('member');
  const [newDeptName, setNewDeptName] = useState('');

  // Groups
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');

  // Security & Audit
  const [auditQuery, setAuditQuery] = useState('');

  // Custom RBAC role creation
  const [newRoleKey, setNewRoleKey] = useState('');
  const [newRoleLabel, setNewRoleLabel] = useState('');
  const [cloneFromRole, setCloneFromRole] = useState('member');

  // Org Settings
  const [orgNameDraft, setOrgNameDraft] = useState(() => data.organization?.name || t('orgSettings.defaultOrgName'));
  const [orgPlanDraft, setOrgPlanDraft] = useState(data.organization?.plan || 'Startup Free');
  const [orgDefaultLocaleDraft, setOrgDefaultLocaleDraft] = useState<AppLocale>(
    data.organization?.default_locale || 'vi',
  );
  const [orgAllowedDomainsDraft, setOrgAllowedDomainsDraft] = useState(
    () => (data.organization?.allowed_domains || []).join(', '),
  );
  const [orgDomainJoinModeDraft, setOrgDomainJoinModeDraft] = useState<'auto' | 'approval'>(
    () => (data.organization?.domain_join_mode === 'auto' ? 'auto' : 'approval'),
  );
  const [orgCodeJoinModeDraft, setOrgCodeJoinModeDraft] = useState<'approval' | 'invite_only' | 'open'>(
    () => data.organization?.code_join_mode || 'approval',
  );
  const [orgSaving, setOrgSaving] = useState(false);
  const [orgSaveError, setOrgSaveError] = useState<string | null>(null);

  // Org Invites & Join Requests
  const [invites, setInvites] = useState<OrgInviteItem[]>([]);
  const [joinRequests, setJoinRequests] = useState<OrgJoinRequestItem[]>([]);
  const [invRoleKey, setInvRoleKey] = useState<'member' | 'manager' | 'guest' | 'admin'>('member');
  const [invEmail, setInvEmail] = useState('');
  const [invMaxUses, setInvMaxUses] = useState(25);
  const [invExpiresHours, setInvExpiresHours] = useState(168);
  const [invBusy, setInvBusy] = useState(false);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const [reqRoleMap, setReqRoleMap] = useState<Record<string, 'member' | 'manager' | 'guest' | 'admin'>>({});
  const [reqBusyId, setReqBusyId] = useState<string | null>(null);
  const [joinSeatError, setJoinSeatError] = useState<string | null>(null);

  useEffect(() => {
    if (data.organization) {
      setOrgNameDraft(data.organization.name || t('orgSettings.defaultOrgName'));
      setOrgPlanDraft(data.organization.plan || 'Startup Free');
      setOrgDefaultLocaleDraft(data.organization.default_locale || 'vi');
      setOrgAllowedDomainsDraft((data.organization.allowed_domains || []).join(', '));
      setOrgDomainJoinModeDraft(data.organization.domain_join_mode === 'auto' ? 'auto' : 'approval');
      setOrgCodeJoinModeDraft(data.organization.code_join_mode || 'approval');
    }
  }, [data.organization, t]);

  useEffect(() => {
    if (section !== 'members' || !isAdmin) return;
    let alive = true;
    Promise.all([api.adminListInvites(), api.adminListJoinRequests()])
      .then(([invRes, reqRes]) => {
        if (!alive) return;
        setInvites(Array.isArray(invRes) ? invRes.filter((i) => !i.revoked_at) : []);
        setJoinRequests(Array.isArray(reqRes) ? reqRes : []);
      })
      .catch((err: any) => {
        if (!alive) return;
        onNotice(err?.message || t('invites.actionError'));
      });
    return () => {
      alive = false;
    };
  }, [section, isAdmin, data.organization?.id, onNotice, t]);

  // Startup Support & EkoTech 60-min Temporary Consent (hooks before early returns)
  const [supportTickets, setSupportTickets] = useState<SupportTicketItem[]>([]);
  const [supportAccessUntil, setSupportAccessUntil] = useState<string | null>(data.organization?.support_access_until || null);
  const [supportNoticeBanner, setSupportNoticeBanner] = useState<string>(data.organization?.support_notice || '');
  const [supCategory, setSupCategory] = useState('general');
  const [supTitle, setSupTitle] = useState('');
  const [supDesc, setSupDesc] = useState('');
  const [supGrantAccess, setSupGrantAccess] = useState(true);
  const [supBusy, setSupBusy] = useState(false);

  useEffect(() => {
    if (section === 'org-settings' && isAdmin) {
      let alive = true;
      api
        .getSupportTickets()
        .then((res) => {
          if (!alive) return;
          setSupportTickets(Array.isArray(res.tickets) ? res.tickets : []);
          setSupportAccessUntil(res.support_access_until || null);
          setSupportNoticeBanner(res.support_notice || '');
        })
        .catch((err: any) => {
          if (!alive) return;
          onNotice(err?.message || t('orgSettings.support.loadError'));
        });
      return () => {
        alive = false;
      };
    }
  }, [section, isAdmin, onNotice, t]);

  async function toggleRolePerm(role: RolePermissionItem, permKey: string) {
    if (!isAdmin || role.role_key === 'admin') return;
    const has = role.permissions.includes(permKey);
    const next = has ? role.permissions.filter((p) => p !== permKey) : [...role.permissions, permKey];
    try {
      await api.adminUpdateRolePermissions(role.role_key, next);
      await onReload();
      onRefreshBootstrap();
      onNotice(t('rbac.permissionUpdated', { perm: permKey, role: role.role_key }));
    } catch (err: any) {
      onNotice(err?.message || t('rbac.permissionUpdateError'));
    }
  }

  if (section === 'members') {
    const activeDept = data.departments.find((d) => d.id === selectedDeptId);
    const filteredUsers = data.users.filter((u) => {
      if (selectedDeptId !== 'all') {
        const matchId = u.department_id === selectedDeptId;
        const matchName = activeDept && u.department.toLowerCase().includes(activeDept.name.toLowerCase());
        if (!matchId && !matchName) return false;
      }
      if (memberQuery.trim()) {
        const q = memberQuery.toLowerCase();
        return u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q) || u.role.toLowerCase().includes(q);
      }
      return true;
    });

    const usedSeats = data.users.filter((u) => u.active && u.id !== 'u-ekobot').length;
    const maxSeats = data.organization?.max_users || 15;
    const remainingSeats = Math.max(0, maxSeats - usedSeats);

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">{t('members.title')}</h2>
          {isAdmin && (
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold font-num"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
                data-testid="admin-seat-counter"
              >
                {t('members.seatCounter', { used: usedSeats, max: maxSeats })}
              </span>
              <span
                className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold font-num inline-flex items-center gap-1"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
                data-testid="admin-2fa-counter"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
                {t('members.twoFactorCounter', {
                  on: data.users.filter((u) => u.active && u.id !== 'u-ekobot' && u.totp_enabled).length,
                  total: data.users.filter((u) => u.active && u.id !== 'u-ekobot').length,
                })}
              </span>
              <button
                type="button"
                onClick={() => {
                  setBillingReason(null);
                  setBillingModalOpen(true);
                }}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold text-[#0052FF] hover:bg-[#F0F5FF] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('members.upgradePlan')}
              </button>
              <button
                type="button"
                onClick={() => setNewUserOpen(true)}
                data-testid="admin-new-user-btn"
                className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> {t('members.addMember')}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Dept Tree */}
          <div
            className="lg:col-span-4 rounded-xl border p-3.5 space-y-3 self-start"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-[#0052FF]" /> {t('members.departmentsTitle', { count: data.departments.length })}
            </div>

            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedDeptId('all')}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                  selectedDeptId === 'all' ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span>{t('members.allMembers')}</span>
                <span className="font-num">{data.users.length}</span>
              </button>
              {data.departments.map((d) => (
                <div
                  key={d.id}
                  onClick={() => setSelectedDeptId(d.id)}
                  className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                    selectedDeptId === d.id ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="truncate">{d.parent_id ? `↳ ${d.name}` : d.name}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {d.member_count ?? 0}
                    </span>
                    {isAdmin && d.id !== 'dept-bod' && (
                      <button
                        type="button"
                        data-testid={`delete-dept-${d.id}`}
                        onClick={async (e) => {
                          e.stopPropagation();
                          try {
                            await api.adminDeleteDepartment(d.id);
                            if (selectedDeptId === d.id) setSelectedDeptId('all');
                            await onReload();
                            onNotice(t('members.departmentDeleted', { name: d.name }));
                          } catch (err: any) {
                            onNotice(err?.message || t('members.departmentDeleteError'));
                          }
                        }}
                        className="p-0.5 rounded text-[#DC2626] hover:bg-red-500/10 cursor-pointer"
                        title={t('members.deleteDepartmentTitle')}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {isAdmin && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newDeptName.trim()) return;
                  try {
                    await api.adminCreateDepartment({ name: newDeptName.trim(), parent_id: 'dept-bod' });
                    setNewDeptName('');
                    await onReload();
                    onNotice(t('members.departmentAdded'));
                  } catch (err: any) {
                    onNotice(err?.message || t('members.departmentAddError'));
                  }
                }}
                className="pt-2 border-t flex gap-1.5"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <input
                  value={newDeptName}
                  onChange={(e) => setNewDeptName(e.target.value)}
                  data-testid="new-dept-input"
                  placeholder={t('members.newDepartmentPlaceholder')}
                  className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  data-testid="add-dept-btn"
                  className="studio-btn-primary px-2.5 py-1.5 rounded-lg text-xs cursor-pointer shrink-0"
                >
                  {t('members.addDepartmentBtn')}
                </button>
              </form>
            )}
          </div>

          {/* Right Member Table */}
          <div
            className="lg:col-span-8 rounded-xl border overflow-hidden"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="p-3 border-b flex items-center gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              <input
                value={memberQuery}
                onChange={(e) => setMemberQuery(e.target.value)}
                placeholder={t('members.searchPlaceholder')}
                className="flex-1 bg-transparent outline-none text-xs"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[600px]">
                <thead>
                  <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                    <th className="py-2.5 px-3">{t('members.table.member')}</th>
                    <th className="py-2.5 px-3">{t('members.table.email')}</th>
                    <th className="py-2.5 px-3">{t('members.table.rbacRole')}</th>
                    <th className="py-2.5 px-3">{t('members.table.status')}</th>
                    <th className="py-2.5 px-3 text-right">{t('members.table.security')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => (
                    <tr key={u.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          <div
                            className="w-7 h-7 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                            style={{ background: u.avatar_color }}
                          >
                            {u.avatar_initials}
                          </div>
                          <div>
                            <div className="font-semibold flex items-center gap-1">
                              {u.name}
                              {u.totp_enabled && (
                                <span title={t('members.twoFactorOn')} data-testid={`member-2fa-${u.id}`}>
                                  <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{u.role} · {u.department}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-num text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>{u.email}</td>
                      <td className="py-2.5 px-3">
                        <select
                          disabled={!isAdmin}
                          value={u.role_key}
                          onChange={async (e) => {
                            const nextRole = e.target.value;
                            try {
                              await api.adminUpdateUserRole(u.id, { role_key: nextRole });
                              await onReload();
                              onRefreshBootstrap();
                              onNotice(t('members.roleUpdated', { name: u.name, role: nextRole }));
                            } catch (err: any) {
                              onNotice(err?.message || t('members.roleUpdateError'));
                            }
                          }}
                          className="studio-input rounded px-2 py-1 text-xs font-semibold uppercase"
                        >
                          <option value="admin">admin</option>
                          <option value="manager">manager</option>
                          <option value="member">member</option>
                          <option value="guest">guest</option>
                        </select>
                      </td>
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={async () => {
                            try {
                              if (u.active && (await memberHoldsWork(u.id))) {
                                setHandoverFollowUp('lock');
                                setHandoverMember(u);
                                return;
                              }
                              await api.adminUpdateUserRole(u.id, { active: !u.active });
                              await onReload();
                            } catch (err: any) {
                              onNotice(err?.message || t('members.statusUpdateError'));
                            }
                          }}
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                            u.active ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-red-500/12 text-[#DC2626]'
                          }`}
                        >
                          {u.active ? t('members.statusActive') : t('members.statusLocked')}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {isAdmin && u.id !== 'u-ekobot' && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const result = await api.adminResetUserPassword(u.id, { must_change_password: true });
                                const temp = String(result?.temporary_password || '');
                                if (temp) {
                                  try {
                                    await navigator.clipboard.writeText(temp);
                                  } catch {
                                    // clipboard may be blocked; the password is still shown in the notice
                                  }
                                }
                                onNotice(t('members.passwordReset', { name: u.name, password: temp }));
                              } catch (err: any) {
                                onNotice(err?.message || t('members.passwordResetError'));
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            title={t('members.resetPasswordTitle')}
                          >
                            <KeyRound className="w-3 h-3" /> {t('members.resetPasswordBtn')}
                          </button>
                        )}
                        {isAdmin && u.id !== 'u-ekobot' && (
                          <button
                            type="button"
                            onClick={() => setHandoverMember(u)}
                            data-testid={`member-handover-${u.id}`}
                            className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            title={t('handover.buttonTitle')}
                          >
                            <ArrowRightLeft className="w-3 h-3" /> {t('handover.button')}
                          </button>
                        )}
                        {isAdmin && u.id !== 'u-ekobot' && (
                          <button
                            type="button"
                            onClick={async () => {
                              if (await memberHoldsWork(u.id).catch(() => false)) {
                                setHandoverFollowUp('remove');
                                setHandoverMember(u);
                                return;
                              }
                              if (!window.confirm(t('members.removeFromOrgConfirm', { name: u.name }))) return;
                              try {
                                await api.adminRemoveUserFromOrg(u.id);
                                onNotice(t('members.removedFromOrg', { name: u.name }));
                                await onReload();
                              } catch (err: any) {
                                onNotice(err?.message || t('members.removeFromOrgError'));
                              }
                            }}
                            className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] text-[#DC2626] hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                            title={t('members.removeFromOrgTitle')}
                          >
                            <UserMinus className="w-3 h-3" /> {t('members.removeFromOrgBtn')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {handoverMember && (
          <MemberHandoverModal
            member={handoverMember}
            users={data.users}
            followUp={handoverFollowUp}
            onFollowUp={async (kind) => {
              if (kind === 'lock') {
                await api.adminUpdateUserRole(handoverMember.id, { active: false });
              } else {
                await api.adminRemoveUserFromOrg(handoverMember.id);
                onNotice(t('members.removedFromOrg', { name: handoverMember.name }));
              }
              await onReload();
            }}
            onClose={() => {
              setHandoverMember(null);
              setHandoverFollowUp(undefined);
            }}
            onDone={async (message) => {
              setHandoverMember(null);
              setHandoverFollowUp(undefined);
              onNotice(message);
              await onReload();
              onRefreshBootstrap();
            }}
          />
        )}

        {/* Create User Modal */}
        {newUserOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={() => setNewUserOpen(false)}>
            <form
              onClick={(e) => e.stopPropagation()}
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  const createdUser: any = await api.adminCreateUser({
                    name: uName,
                    email: uEmail,
                    role: uRoleTitle,
                    department: uDept,
                    role_key: uRoleKey,
                  });
                  setUName('');
                  setUEmail('');
                  setNewUserOpen(false);
                  await onReload();
                  onRefreshBootstrap();
                  const tempPw = String(createdUser?.temp_password || '');
                  if (tempPw) {
                    try {
                      await navigator.clipboard.writeText(tempPw);
                    } catch {
                      // clipboard may be blocked; the password is still shown in the notice
                    }
                  }
                  onNotice(t('members.createModal.createdNotice', { password: tempPw }));
                } catch (err: any) {
                  if (err?.status === 402 || err?.code === 'SEAT_LIMIT_EXCEEDED') {
                    setNewUserOpen(false);
                    setBillingReason(err?.message || t('members.createModal.seatLimitExceeded'));
                    setBillingModalOpen(true);
                  } else {
                    onNotice(err?.message || t('members.createModal.createError'));
                  }
                }
              }}
              className="studio-popover w-full max-w-md rounded-xl p-5 space-y-3"
            >
              <h3 className="text-sm font-bold">{t('members.createModal.title')}</h3>
              <input
                required
                value={uName}
                onChange={(e) => setUName(e.target.value)}
                placeholder={t('members.createModal.fullNamePlaceholder')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              />
              <input
                required
                type="email"
                value={uEmail}
                onChange={(e) => setUEmail(e.target.value)}
                placeholder={t('members.createModal.emailPlaceholder')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={uRoleTitle}
                  onChange={(e) => setURoleTitle(e.target.value)}
                  placeholder={t('members.createModal.roleTitlePlaceholder')}
                  className="studio-input rounded-lg px-3 py-2 text-xs"
                />
                <input
                  value={uDept}
                  onChange={(e) => setUDept(e.target.value)}
                  placeholder={t('members.createModal.departmentPlaceholder')}
                  className="studio-input rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <select value={uRoleKey} onChange={(e) => setURoleKey(e.target.value)} className="studio-input w-full rounded-lg px-3 py-2 text-xs">
                <option value="member">{t('members.createModal.roleOptions.member')}</option>
                <option value="manager">{t('members.createModal.roleOptions.manager')}</option>
                <option value="guest">{t('members.createModal.roleOptions.guest')}</option>
                <option value="admin">{t('members.createModal.roleOptions.admin')}</option>
              </select>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setNewUserOpen(false)} className="px-3 py-1.5 text-xs font-semibold cursor-pointer">
                  {t('members.createModal.cancel')}
                </button>
                <button type="submit" className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs cursor-pointer">
                  {t('members.createModal.submit')}
                </button>
              </div>
            </form>
          </div>
        )}

        {isAdmin && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2" data-testid="admin-invites-and-requests">
            {/* Invite Links */}
            <div
              className="rounded-xl border p-4 space-y-3 text-xs"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <h3 className="text-sm font-bold flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-[#0052FF]" />
                  <span>{t('invites.title')}</span>
                </h3>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setInvBusy(true);
                  try {
                    const created = await api.adminCreateInvite({
                      role_key: invRoleKey,
                      ...(invEmail.trim() && !invEmail.includes('@') ? { phone: invEmail.trim() } : { email: invEmail.trim() || null }),
                      max_uses: Number(invMaxUses) || 25,
                      expires_hours: Number(invExpiresHours) || 168,
                    });
                    setInvEmail('');
                    const list = await api.adminListInvites();
                    setInvites(Array.isArray(list) ? list.filter((i) => !i.revoked_at) : []);
                    onNotice(t('invites.createdNotice', { code: created?.code || '' }));
                  } catch (err: any) {
                    onNotice(err?.message || t('invites.actionError'));
                  } finally {
                    setInvBusy(false);
                  }
                }}
                className="grid grid-cols-2 gap-2"
              >
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.roleLabel')}
                  </label>
                  <select
                    value={invRoleKey}
                    onChange={(e) => setInvRoleKey(e.target.value as 'member' | 'manager' | 'guest' | 'admin')}
                    className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="member">{t('members.createModal.roleOptions.member')}</option>
                    <option value="manager">{t('members.createModal.roleOptions.manager')}</option>
                    <option value="guest">{t('members.createModal.roleOptions.guest')}</option>
                    <option value="admin">{t('members.createModal.roleOptions.admin')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.emailLabel')}
                  </label>
                  <input
                    type="text"
                    value={invEmail}
                    onChange={(e) => setInvEmail(e.target.value)}
                    placeholder={t('invites.emailPlaceholder')}
                    className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.maxUsesLabel')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={invMaxUses}
                    onChange={(e) => setInvMaxUses(Number(e.target.value))}
                    className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs font-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.expiresLabel')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8760}
                    value={invExpiresHours}
                    onChange={(e) => setInvExpiresHours(Number(e.target.value))}
                    className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs font-num"
                  />
                </div>
                <div className="col-span-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={invBusy}
                    data-testid="admin-create-invite-btn"
                    className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
                  >
                    {invBusy ? t('invites.creatingBtn') : t('invites.createBtn')}
                  </button>
                </div>
              </form>

              <BulkInvitePanel
                defaultRole={invRoleKey}
                expiresHours={Number(invExpiresHours) || 168}
                onDone={async (message) => {
                  const list = await api.adminListInvites();
                  setInvites(Array.isArray(list) ? list.filter((i) => !i.revoked_at) : []);
                  onNotice(message);
                }}
              />

              <div className="space-y-1.5 max-h-52 overflow-y-auto pt-1">
                {invites.length === 0 ? (
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.emptyInvites')}
                  </div>
                ) : (
                  invites.map((inv) => (
                    <div
                      key={inv.id}
                      className="rounded-lg border px-3 py-2 flex items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold truncate">
                          {inv.code} · <span className="text-[#0052FF] uppercase">{inv.role_key}</span>
                        </div>
                        <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {t('invites.usageCount', { used: inv.uses_count, max: inv.max_uses })}
                          {inv.email ? ` · ${inv.email}` : inv.phone ? ` · ${inv.phone}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            const link = `${window.location.origin}/?invite=${encodeURIComponent(inv.code)}`;
                            navigator.clipboard?.writeText?.(link).catch((err) => console.warn('Clipboard copy failed:', err));
                            setCopiedInviteId(inv.id);
                            setTimeout(() => setCopiedInviteId(null), 1800);
                          }}
                          className="px-2 py-1 rounded border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {copiedInviteId === inv.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedInviteId === inv.id ? t('invites.copiedLink') : t('invites.copyLink')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.adminRevokeInvite(inv.id);
                              setInvites((prev) => prev.filter((item) => item.id !== inv.id));
                              onNotice(t('invites.revokedNotice'));
                            } catch (err: any) {
                              onNotice(err?.message || t('invites.actionError'));
                            }
                          }}
                          className="px-2 py-1 rounded border border-red-200 text-red-600 text-[11px] font-semibold cursor-pointer hover:bg-red-50"
                        >
                          {t('invites.revokeBtn')}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Join Requests */}
            <div
              className="rounded-xl border p-4 space-y-3 text-xs"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <h3 className="text-sm font-bold">
                {t('invites.pendingRequestsTitle', { count: joinRequests.filter((r) => r.status === 'pending').length })}
              </h3>
              <div
                data-testid="admin-join-requests-seats"
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
                  remainingSeats === 0
                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300'
                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-800/40 dark:bg-emerald-950/20 dark:text-emerald-300'
                }`}
              >
                <span className="font-medium">
                  {remainingSeats > 0
                    ? t('invites.seatsRemaining', { remaining: remainingSeats, used: usedSeats, max: maxSeats })
                    : t('invites.seatsFull', { used: usedSeats, max: maxSeats })}
                </span>
                {remainingSeats === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setBillingReason(t('invites.seatLimitExceeded', { used: usedSeats, max: maxSeats }));
                      setBillingModalOpen(true);
                    }}
                    className="px-2 py-0.5 rounded bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer shrink-0"
                  >
                    {t('invites.upgradeSeatsBtn')}
                  </button>
                )}
              </div>
              {joinSeatError && (
                <div
                  data-testid="admin-join-requests-seat-error"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-700 dark:border-red-800/50 dark:bg-red-950/30 dark:text-red-300"
                >
                  <span className="font-medium">{joinSeatError}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setBillingReason(joinSeatError);
                        setBillingModalOpen(true);
                      }}
                      className="px-2 py-0.5 rounded bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer"
                    >
                      {t('invites.upgradeSeatsBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setJoinSeatError(null)}
                      aria-label={t('common:actions.close')}
                      className="px-1.5 py-0.5 rounded border border-red-200 text-red-600 hover:bg-red-100 cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                </div>
              )}
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {joinRequests.filter((r) => r.status === 'pending').length === 0 ? (
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('invites.emptyRequests')}
                  </div>
                ) : (
                  joinRequests
                    .filter((r) => r.status === 'pending')
                    .map((req) => {
                      const chosenRole = reqRoleMap[req.id] || 'member';
                      return (
                        <div
                          key={req.id}
                          className="rounded-lg border p-2.5 space-y-2"
                          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-bold truncate">{req.name || req.email}</div>
                              <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                                {req.email}
                              </div>
                              {req.message && <div className="text-[11px] mt-1">{req.message}</div>}
                            </div>
                            <select
                              value={chosenRole}
                              onChange={(e) =>
                                setReqRoleMap((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value as 'member' | 'manager' | 'guest' | 'admin',
                                }))
                              }
                              className="studio-input rounded-lg px-2 py-1 text-[11px]"
                            >
                              <option value="member">{t('members.createModal.roleOptions.member')}</option>
                              <option value="manager">{t('members.createModal.roleOptions.manager')}</option>
                              <option value="guest">{t('members.createModal.roleOptions.guest')}</option>
                              <option value="admin">{t('members.createModal.roleOptions.admin')}</option>
                            </select>
                          </div>
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={reqBusyId === req.id}
                              onClick={async () => {
                                setReqBusyId(req.id);
                                try {
                                  await api.adminDecideJoinRequest(req.id, 'rejected');
                                  setJoinRequests((prev) => prev.filter((item) => item.id !== req.id));
                                  onNotice(t('invites.rejectedNotice'));
                                } catch (err: any) {
                                  onNotice(err?.message || t('invites.actionError'));
                                } finally {
                                  setReqBusyId(null);
                                }
                              }}
                              className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer hover:bg-[var(--bg-hover)]"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              {t('invites.rejectBtn')}
                            </button>
                            <button
                              type="button"
                              disabled={reqBusyId === req.id}
                              onClick={async () => {
                                setReqBusyId(req.id);
                                setJoinSeatError(null);
                                try {
                                  await api.adminDecideJoinRequest(req.id, 'approved', chosenRole);
                                  setJoinRequests((prev) => prev.filter((item) => item.id !== req.id));
                                  await onReload();
                                  onRefreshBootstrap();
                                  onNotice(t('invites.approvedNotice'));
                                } catch (err: any) {
                                  if (err?.status === 402 || err?.code === 'SEAT_LIMIT_EXCEEDED') {
                                    const msg = err?.message || t('invites.seatLimitExceeded', { used: usedSeats, max: maxSeats });
                                    setJoinSeatError(msg);
                                    onNotice(msg);
                                    setBillingReason(msg);
                                    setBillingModalOpen(true);
                                  } else {
                                    onNotice(err?.message || t('invites.actionError'));
                                  }
                                } finally {
                                  setReqBusyId(null);
                                }
                              }}
                              className="studio-btn-primary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer"
                            >
                              {t('invites.approveBtn')}
                            </button>
                          </div>
                        </div>
                      );
                    })
                )}
              </div>
            </div>
          </div>
        )}

        <BillingUpgradeModal
          open={billingModalOpen}
          onClose={() => setBillingModalOpen(false)}
          reasonMessage={billingReason}
          onUpgraded={async () => {
            setJoinSeatError(null);
            await onReload();
            onRefreshBootstrap();
            onNotice(t('members.seatsUnlockedNotice'));
          }}
        />
      </div>
    );
  }

  if (section === 'groups') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">{t('groups.title')}</h2>
          {isAdmin && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newGroupName.trim()) return;
                try {
                  await api.adminCreateGroup({ name: newGroupName.trim(), description: newGroupDesc.trim(), member_ids: [] });
                  setNewGroupName('');
                  setNewGroupDesc('');
                  await onReload();
                  onNotice(t('groups.createdNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('groups.createError'));
                }
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={t('groups.newNamePlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5 text-xs w-44"
              />
              <input
                value={newGroupDesc}
                onChange={(e) => setNewGroupDesc(e.target.value)}
                placeholder={t('groups.newDescPlaceholder')}
                className="studio-input rounded-lg px-3 py-1.5 text-xs w-44"
              />
              <button type="submit" className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs cursor-pointer">
                {t('groups.createBtn')}
              </button>
            </form>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.userGroups.map((g) => (
            <div key={g.id} className="rounded-xl border p-4 space-y-3" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#0052FF]" /> {g.name}
                  </div>
                  {g.description && (
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {g.description}
                    </div>
                  )}
                </div>
                {isAdmin && g.id !== 'grp-all' && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.adminDeleteGroup(g.id);
                        await onReload();
                      } catch (err: any) {
                        onNotice(err?.message || t('groups.deleteError'));
                      }
                    }}
                    className="p-1 text-[#DC2626] hover:bg-red-500/10 rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {data.users.filter((u) => u.id !== 'u-ekobot').map((u) => {
                  const inGrp = g.member_ids.includes(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      disabled={!isAdmin}
                      onClick={async () => {
                        const next = inGrp ? g.member_ids.filter((id) => id !== u.id) : [...g.member_ids, u.id];
                        try {
                          await api.adminUpdateGroupMembers(g.id, next);
                          await onReload();
                        } catch (err: any) {
                          onNotice(err?.message || t('groups.membersUpdateError'));
                        }
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] border cursor-pointer ${
                        inGrp ? 'bg-[var(--accent-soft)] border-[#0052FF]/40 text-[#0052FF] font-semibold' : 'opacity-70 hover:opacity-100'
                      }`}
                      style={!inGrp ? { borderColor: 'var(--border-subtle)' } : undefined}
                    >
                      {u.name} {inGrp ? '✓' : '+'}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (section === 'rbac') {
    const systemRoles = ['admin', 'manager', 'member', 'guest'];
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">{t('rbac.title')}</h2>
        </div>

        {isAdmin && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newRoleKey.trim() || !newRoleLabel.trim()) return;
              try {
                await api.createAdminRole({
                  role_key: newRoleKey.trim().toLowerCase(),
                  label: newRoleLabel.trim(),
                  clone_from: cloneFromRole || null,
                });
                setNewRoleKey('');
                setNewRoleLabel('');
                await onReload();
                onRefreshBootstrap();
                onNotice(t('rbac.roleCreated'));
              } catch (err: any) {
                onNotice(err?.message || t('rbac.roleCreateError'));
              }
            }}
            className="rounded-xl border p-3.5 grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <input
              required
              data-testid="new-role-key-input"
              value={newRoleKey}
              onChange={(e) => setNewRoleKey(e.target.value)}
              placeholder={t('rbac.newRoleKeyPlaceholder')}
              className="studio-input rounded-lg px-2.5 py-1.5 font-mono"
            />
            <input
              required
              data-testid="new-role-label-input"
              value={newRoleLabel}
              onChange={(e) => setNewRoleLabel(e.target.value)}
              placeholder={t('rbac.newRoleLabelPlaceholder')}
              className="studio-input rounded-lg px-2.5 py-1.5"
            />
            <select
              value={cloneFromRole}
              onChange={(e) => setCloneFromRole(e.target.value)}
              className="studio-input rounded-lg px-2.5 py-1.5"
            >
              <option value="">{t('rbac.noCloneOption')}</option>
              {data.roles.map((r) => (
                <option key={r.role_key} value={r.role_key}>
                  {t('rbac.cloneFromOption', { role: r.role_key })}
                </option>
              ))}
            </select>
            <button type="submit" data-testid="create-role-btn" className="studio-btn-primary rounded-lg px-3 py-1.5 font-semibold cursor-pointer">
              {t('rbac.createRoleBtn')}
            </button>
          </form>
        )}

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left border-collapse min-w-[600px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)', background: 'var(--bg-subtle)' }}>
                <th className="py-2.5 px-3.5">{t('rbac.systemPermissionsHeader')}</th>
                {data.roles.map((r) => (
                  <th key={r.role_key} className="py-2.5 px-3 text-center uppercase">
                    <div className="inline-flex items-center gap-1">
                      <span>{r.role_key}</span>
                      {isAdmin && !systemRoles.includes(r.role_key) && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteAdminRole(r.role_key);
                              await onReload();
                              onNotice(t('rbac.roleDeleted', { role: r.role_key }));
                            } catch (err: any) {
                              onNotice(err?.message || t('rbac.roleDeleteError'));
                            }
                          }}
                          className="text-[#DC2626] hover:opacity-75 cursor-pointer"
                          title={t('rbac.deleteRoleTitle')}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ALL_PERMISSIONS.map((perm) => (
                <tr key={perm.key} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                  <td className="py-2.5 px-3.5">
                    <div className="text-xs font-semibold">{t(perm.labelKey)}</div>
                  </td>
                  {data.roles.map((r) => {
                    const granted = r.permissions.includes('*') || r.permissions.includes(perm.key);
                    const locked = !isAdmin || r.role_key === 'admin';
                    return (
                      <td key={r.role_key} className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => toggleRolePerm(r, perm.key)}
                          className={`w-7 h-7 rounded-md inline-flex items-center justify-center transition ${
                            granted ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                          } ${locked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:opacity-85'}`}
                        >
                          {granted ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'security') {
    const policies = data.organization?.policies || {};
    const filteredLogs = data.auditLogs.filter((l) => {
      if (!auditQuery.trim()) return true;
      const q = auditQuery.toLowerCase();
      return l.action.toLowerCase().includes(q) || JSON.stringify(l.detail).toLowerCase().includes(q);
    });

    function exportAuditCsv() {
      const lines = [csvRow(['Time', 'Actor', 'Action', 'Target', 'Detail'])];
      for (const l of filteredLogs) {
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
      <div className="space-y-5">
        <h2 className="text-base font-bold">{t('security.title')}</h2>

        {isAdmin && <AdminDataExportPanel onNotice={onNotice} />}

        {/* Security Policy Switches */}
        <div className="rounded-xl border divide-y" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">{t('security.demoSwitch.title')}</div>
            </div>
            <button
              type="button"
              disabled={!isAdmin}
              onClick={async () => {
                try {
                  await api.adminUpdateOrganization({ policies: { allow_demo_switch: policies.allow_demo_switch === false } });
                  await onReload();
                  onNotice(t('security.demoSwitch.updatedNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('security.policyUpdateError'));
                }
              }}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                policies.allow_demo_switch !== false ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
              }`}
            >
              {policies.allow_demo_switch !== false ? t('security.toggleOn') : t('security.toggleOff')}
            </button>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">{t('security.minPassword.title')}</div>
            </div>
            <select
              disabled={!isAdmin}
              value={policies.min_password_length || 6}
              onChange={async (e) => {
                try {
                  await api.adminUpdateOrganization({ policies: { min_password_length: Number(e.target.value) } });
                  await onReload();
                  onNotice(t('security.minPassword.updatedNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('security.policyUpdateError'));
                }
              }}
              className="studio-input rounded-lg px-2.5 py-1 text-xs font-num font-semibold"
            >
              <option value={6}>{t('security.minPassword.charsOption', { count: 6 })}</option>
              <option value={8}>{t('security.minPassword.charsOption', { count: 8 })}</option>
              <option value={10}>{t('security.minPassword.charsOption', { count: 10 })}</option>
            </select>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">{t('security.twoFactorPolicy.title')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('security.twoFactorPolicy.hint')}
              </div>
            </div>
            <select
              disabled={!isAdmin}
              value={policies.require_2fa || (policies.require_2fa_admin ? 'admins' : 'off')}
              data-testid="policy-require-2fa"
              onChange={async (e) => {
                try {
                  await api.adminUpdateOrganization({ policies: { require_2fa: e.target.value } });
                  await onReload();
                  onNotice(t('security.twoFactorPolicy.updatedNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('security.policyUpdateError'));
                }
              }}
              className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
            >
              <option value="off">{t('security.twoFactorPolicy.off')}</option>
              <option value="admins">{t('security.twoFactorPolicy.admins')}</option>
              <option value="all">{t('security.twoFactorPolicy.all')}</option>
            </select>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">{t('security.sessionTtl.title')}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('security.sessionTtl.hint')}
              </div>
            </div>
            <select
              disabled={!isAdmin}
              value={policies.session_ttl_days || 14}
              data-testid="policy-session-ttl"
              onChange={async (e) => {
                try {
                  await api.adminUpdateOrganization({ policies: { session_ttl_days: Number(e.target.value) } });
                  await onReload();
                  onNotice(t('security.sessionTtl.updatedNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('security.policyUpdateError'));
                }
              }}
              className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
            >
              {[1, 7, 14, 30, 90].map((d) => (
                <option key={d} value={d}>
                  {t('security.messageWindows.days', { count: d })}
                </option>
              ))}
            </select>
          </div>

          <IpAllowlistPanel
            rules={Array.isArray(policies.login_ip_allowlist) ? policies.login_ip_allowlist : []}
            isAdmin={isAdmin}
            onSaved={onReload}
            onNotice={onNotice}
          />

          <UploadPolicyPanel
            blockExecutables={Boolean(policies.upload_block_executables)}
            blockedExtensions={Array.isArray(policies.upload_blocked_extensions) ? policies.upload_blocked_extensions : []}
            isAdmin={isAdmin}
            onSaved={onReload}
            onNotice={onNotice}
          />

          {isAdmin && (
            <div className="p-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold">{t('security.signOutAll.title')}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('security.signOutAll.hint')}
                </div>
              </div>
              <button
                type="button"
                data-testid="admin-sign-out-all"
                onClick={async () => {
                  if (!window.confirm(t('security.signOutAll.confirm'))) return;
                  try {
                    const res = await api.adminRevokeAllSessions();
                    onNotice(t('security.signOutAll.done', { count: res.deleted }));
                    await onReload();
                  } catch (err: any) {
                    onNotice(err?.message || t('security.policyUpdateError'));
                  }
                }}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold text-[#DC2626] cursor-pointer hover:bg-[var(--bg-hover)] shrink-0"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {t('security.signOutAll.button')}
              </button>
            </div>
          )}

          {(
            [
              { key: 'chat_recall_window_minutes', label: 'security.messageWindows.recallTitle', fallback: 1440 },
              { key: 'chat_edit_window_minutes', label: 'security.messageWindows.editTitle', fallback: 0 },
            ] as const
          ).map((item) => {
            const current = policies[item.key] ?? item.fallback;
            const options = [0, 5, 15, 60, 1440, 10080];
            return (
              <div key={item.key} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold">{t(item.label)}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('security.messageWindows.hint')}
                  </div>
                </div>
                <select
                  disabled={!isAdmin}
                  value={current}
                  data-testid={`policy-${item.key}`}
                  onChange={async (e) => {
                    try {
                      await api.adminUpdateOrganization({ policies: { [item.key]: Number(e.target.value) } });
                      await onReload();
                      onRefreshBootstrap();
                      onNotice(t('security.messageWindows.updatedNotice'));
                    } catch (err: any) {
                      onNotice(err?.message || t('security.policyUpdateError'));
                    }
                  }}
                  className="studio-input rounded-lg px-2.5 py-1 text-xs font-semibold"
                >
                  {(options.includes(current) ? options : [...options, current].sort((a, b) => a - b)).map((m) => (
                    <option key={m} value={m}>
                      {m === 0
                        ? t('security.messageWindows.unlimited')
                        : m % 1440 === 0
                          ? t('security.messageWindows.days', { count: m / 1440 })
                          : m % 60 === 0
                            ? t('security.messageWindows.hours', { count: m / 60 })
                            : t('security.messageWindows.minutes', { count: m })}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>

        {/* DLP & Data Protection Toggles */}
        <div className="rounded-xl border divide-y" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }} data-testid="admin-dlp-section">
          <div className="px-4 py-2.5 text-xs font-bold" style={{ background: 'var(--bg-subtle)' }}>
            {t('security.dlp.header')}
          </div>
          {DLP_ITEMS.map((item) => {
            const enabled = Boolean((policies as any)[item.key]);
            const itemTitle = t(item.titleKey);
            return (
              <div key={item.key} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold">{itemTitle}</div>
                </div>
                <button
                  type="button"
                  data-testid={`dlp-toggle-${item.key}`}
                  disabled={!isAdmin}
                  onClick={async () => {
                    try {
                      await api.adminUpdateOrganization({ policies: { [item.key]: !enabled } });
                      await onReload();
                      onNotice(!enabled ? t('security.dlp.enabledNotice', { name: itemTitle }) : t('security.dlp.disabledNotice', { name: itemTitle }));
                    } catch (err: any) {
                      onNotice(err?.message || t('security.policyUpdateError'));
                    }
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer shrink-0 ${
                    enabled ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                  }`}
                >
                  {enabled ? t('security.toggleOn') : t('security.toggleOff')}
                </button>
              </div>
            );
          })}
        </div>

        {/* Active Company Sessions */}
        <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-2.5 border-b text-xs font-bold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            {t('security.sessions.title', { count: data.activeSessions.length })}
          </div>
          <div className="overflow-x-auto max-h-56">
            <table className="w-full text-left border-collapse text-xs min-w-[580px]">
              <tbody>
                {data.activeSessions.map((s) => (
                  <tr key={s.token_prefix} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3.5 font-semibold">{s.user_name}</td>
                    <td className="py-2 px-3.5 truncate max-w-[220px]" style={{ color: 'var(--text-secondary)' }} title={s.device_info}>{s.device_label || s.device_info}</td>
                    <td className="py-2 px-3.5 font-num text-[11px]" style={{ color: 'var(--text-muted)' }}>{s.ip_address}</td>
                    <td className="py-2 px-3.5 font-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(s.last_active_at)} {formatTimeShort(s.last_active_at)}
                    </td>
                    <td className="py-2 px-3.5 text-right">
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.adminRevokeSession(s.token_prefix);
                              await onReload();
                              onNotice(t('security.sessions.revokedNotice'));
                            } catch (err: any) {
                              onNotice(err?.message || t('security.sessions.revokeError'));
                            }
                          }}
                          className="text-[#DC2626] hover:underline text-[11px] font-semibold cursor-pointer"
                        >
                          {t('security.sessions.revokeBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Audit Log */}
        <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            <span className="text-xs font-bold">{t('security.audit.title', { count: filteredLogs.length })}</span>
            <div className="flex items-center gap-2">
              <input
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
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
                  href={`${commsExtApi.downloadAdminAuditCsvUrl()}&q=${encodeURIComponent(auditQuery)}`}
                  download="ekoflow-audit-logs.csv"
                  className="px-2.5 py-1 rounded-lg border text-xs font-semibold flex items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Download className="w-3.5 h-3.5" /> {t('security.audit.downloadAllBtn')}
                </a>
              )}
            </div>
          </div>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-left border-collapse text-xs min-w-[600px]">
              <tbody>
                {filteredLogs.map((l) => (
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
          </div>
        </div>
      </div>
    );
  }

  if (section === 'org-settings') {
    const orgQuotaBytes = Number(
      data.cloudStats?.quota_bytes || data.organization?.storage_quota_bytes || 5 * 1024 * 1024 * 1024,
    );
    const orgUsedBytes = Number(data.cloudStats?.total_used_bytes ?? data.cloudStats?.logical_bytes ?? 0);
    const orgUsedPct = Math.min(100, Math.round((orgUsedBytes / Math.max(1, orgQuotaBytes)) * 1000) / 10);

    return (
      <div className="space-y-4 max-w-xl">
        <h2 className="text-base font-bold">{t('orgSettings.title')}</h2>

        {/* Organization Storage Usage Bar */}
        <div
          data-testid="org-settings-storage-bar"
          className="rounded-xl border p-4 space-y-2 text-xs"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold">{t('orgSettings.storageCardTitle')}</span>
            <span className="font-num font-bold text-[#0052FF]">
              {t('orgSettings.storageCardUsage', {
                used: formatBytes(orgUsedBytes),
                quota: formatBytes(orgQuotaBytes),
                pct: orgUsedPct,
              })}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              className={`h-full transition-all ${orgUsedPct >= 90 ? 'bg-[#DC2626]' : 'bg-[#0052FF]'}`}
              style={{ width: `${Math.max(2, orgUsedPct)}%` }}
            />
          </div>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!isAdmin || orgSaving) return;
            setOrgSaving(true);
            setOrgSaveError(null);
            try {
              const domainsList = orgAllowedDomainsDraft
                .split(/[\s,;]+/)
                .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
                .filter(Boolean);
              await api.adminUpdateOrganization({
                name: orgNameDraft.trim(),
                default_locale: orgDefaultLocaleDraft,
                allowed_domains: domainsList,
                domain_join_mode: orgDomainJoinModeDraft,
                code_join_mode: orgCodeJoinModeDraft,
              });
              await onReload();
              onRefreshBootstrap();
              onNotice(t('orgSettings.savedNotice'));
            } catch (err: any) {
              const msg = err?.message || t('orgSettings.saveError');
              setOrgSaveError(msg);
              onNotice(msg);
            } finally {
              setOrgSaving(false);
            }
          }}
          className="rounded-xl border p-5 space-y-3 text-xs"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('orgSettings.orgNameLabel')}</label>
            <input
              value={orgNameDraft}
              onChange={(e) => setOrgNameDraft(e.target.value)}
              disabled={!isAdmin || orgSaving}
              className="studio-input w-full rounded-lg px-3 py-2"
              required
            />
          </div>
          <div>
            <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('orgSettings.orgPlanLabel')}</label>
            <input
              value={orgPlanDraft}
              readOnly
              disabled
              title={t('orgSettings.planManagedHint')}
              className="studio-input w-full rounded-lg px-3 py-2"
            />
            <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>{t('orgSettings.planManagedHint')}</p>
          </div>
          <div>
            <label
              htmlFor="org-default-locale-select"
              className="block font-semibold mb-1"
              style={{ color: 'var(--text-muted)' }}
            >
              {t('orgSettings.defaultLocaleLabel')}
            </label>
            <select
              id="org-default-locale-select"
              data-testid="org-default-locale-select"
              disabled={!isAdmin || orgSaving}
              value={orgDefaultLocaleDraft}
              onChange={(e) => setOrgDefaultLocaleDraft(e.target.value as AppLocale)}
              className="studio-input w-full rounded-lg px-3 py-2"
            >
              {SUPPORTED_LOCALES.map((loc) => (
                <option key={loc.code} value={loc.code}>
                  {loc.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
              {t('orgSettings.allowedDomainsLabel')}
            </label>
            <input
              data-testid="org-allowed-domains-input"
              value={orgAllowedDomainsDraft}
              onChange={(e) => setOrgAllowedDomainsDraft(e.target.value)}
              placeholder={t('orgSettings.allowedDomainsPlaceholder')}
              disabled={!isAdmin || orgSaving}
              className="studio-input w-full rounded-lg px-3 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
              {t('orgSettings.domainJoinModeLabel')}
            </label>
            <select
              value={orgDomainJoinModeDraft}
              onChange={(e) => setOrgDomainJoinModeDraft(e.target.value === 'auto' ? 'auto' : 'approval')}
              disabled={!isAdmin || orgSaving}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="approval">{t('orgSettings.domainJoinModeApproval')}</option>
              <option value="auto">{t('orgSettings.domainJoinModeAuto')}</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
              {t('orgSettings.codeJoinModeLabel')}
            </label>
            <select
              value={orgCodeJoinModeDraft}
              onChange={(e) =>
                setOrgCodeJoinModeDraft(
                  e.target.value === 'open' ? 'open' : e.target.value === 'invite_only' ? 'invite_only' : 'approval',
                )
              }
              disabled={!isAdmin || orgSaving}
              data-testid="org-code-join-mode"
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="approval">{t('orgSettings.codeJoinModeApproval')}</option>
              <option value="invite_only">{t('orgSettings.codeJoinModeInviteOnly')}</option>
              <option value="open">{t('orgSettings.codeJoinModeOpen')}</option>
            </select>
            <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
              {t('orgSettings.codeJoinModeDesc')}
            </p>
          </div>
          {orgSaveError && (
            <div
              role="alert"
              data-testid="org-settings-error"
              className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[11px] text-red-700"
            >
              {orgSaveError}
            </div>
          )}
          {isAdmin && (
            <button
              type="submit"
              disabled={orgSaving}
              data-testid="org-settings-save-btn"
              className="studio-btn-primary px-4 py-2 rounded-lg text-xs cursor-pointer disabled:opacity-60"
            >
              {orgSaving ? t('orgSettings.savingBtn') : t('orgSettings.saveBtn')}
            </button>
          )}
        </form>

        {isAdmin && (
          <div
            data-testid="startup-support-card"
            className="rounded-xl border p-5 space-y-3 text-xs"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            {supportNoticeBanner && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                <b>{t('orgSettings.support.noticePrefix')}</b> {supportNoticeBanner}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold">{t('orgSettings.support.title')}</h3>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('orgSettings.support.desc')}
                </p>
              </div>
              {(() => {
                const active = Boolean(supportAccessUntil && new Date(supportAccessUntil).getTime() > Date.now());
                return (
                  <button
                    type="button"
                    disabled={supBusy}
                    data-testid="startup-support-access-toggle"
                    onClick={async () => {
                      setSupBusy(true);
                      try {
                        const res = await api.setSupportAccess(!active, 120);
                        setSupportAccessUntil(res.support_access_until || null);
                        onNotice(res.support_access_until ? t('orgSettings.support.accessGrantedNotice') : t('orgSettings.support.accessRevokedNotice'));
                      } catch (err: any) {
                        onNotice(err?.message || t('orgSettings.support.accessError'));
                      } finally {
                        setSupBusy(false);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer ${
                      active ? 'bg-emerald-600 text-white' : 'border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {active ? t('orgSettings.support.accessActiveBtn') : t('orgSettings.support.accessGrantBtn')}
                  </button>
                );
              })()}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (supTitle.trim().length < 3) return;
                setSupBusy(true);
                try {
                  const res = await api.createSupportTicket({
                    category: supCategory,
                    title: supTitle.trim(),
                    description: supDesc.trim(),
                    grant_support_access: supGrantAccess,
                  });
                  setSupportTickets((prev) => [res.ticket, ...prev]);
                  if (res.support_access_until) setSupportAccessUntil(res.support_access_until);
                  setSupTitle('');
                  setSupDesc('');
                  onNotice(t('orgSettings.support.ticketSubmittedNotice'));
                } catch (err: any) {
                  onNotice(err?.message || t('orgSettings.support.ticketSubmitError'));
                } finally {
                  setSupBusy(false);
                }
              }}
              className="space-y-2.5 pt-1"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={supCategory}
                  onChange={(e) => setSupCategory(e.target.value)}
                  className="studio-input rounded-lg px-2.5 py-2 text-xs"
                >
                  <option value="general">{t('orgSettings.support.categories.general')}</option>
                  <option value="mail">{t('orgSettings.support.categories.mail')}</option>
                  <option value="attendance">{t('orgSettings.support.categories.attendance')}</option>
                  <option value="mesh">{t('orgSettings.support.categories.mesh')}</option>
                  <option value="account">{t('orgSettings.support.categories.account')}</option>
                </select>
                <input
                  value={supTitle}
                  onChange={(e) => setSupTitle(e.target.value)}
                  placeholder={t('orgSettings.support.titlePlaceholder')}
                  required
                  minLength={3}
                  className="studio-input sm:col-span-2 rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <textarea
                value={supDesc}
                onChange={(e) => setSupDesc(e.target.value)}
                rows={2}
                placeholder={t('orgSettings.support.descPlaceholder')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={supGrantAccess}
                    onChange={(e) => setSupGrantAccess(e.target.checked)}
                    className="rounded"
                  />
                  <span>{t('orgSettings.support.autoGrantLabel')}</span>
                </label>
                <button
                  type="submit"
                  disabled={supBusy}
                  data-testid="startup-support-submit-btn"
                  className="studio-btn-primary px-3.5 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
                >
                  {supBusy ? t('orgSettings.support.submittingBtn') : t('orgSettings.support.submitBtn')}
                </button>
              </div>
            </form>

            {supportTickets.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-bold text-[11px]">{t('orgSettings.support.historyTitle', { count: supportTickets.length })}</div>
                {supportTickets.slice(0, 5).map((ticket) => (
                  <div
                    key={ticket.id}
                    className="rounded-lg border px-3 py-2 flex items-start justify-between gap-2 text-[11px]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{ticket.title}</div>
                      {ticket.resolution_note && (
                        <div className="text-[10.5px] text-emerald-700 mt-0.5">
                          {t('orgSettings.support.resolutionNote', { note: ticket.resolution_note })}
                        </div>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-[4px] text-[10px] font-bold shrink-0 ${
                        ticket.status === 'resolved'
                          ? 'bg-emerald-500/15 text-emerald-700'
                          : 'bg-amber-500/15 text-amber-700'
                      }`}
                    >
                      {ticket.status === 'resolved'
                        ? t('orgSettings.support.status.resolved')
                        : ticket.status === 'in_progress'
                          ? t('orgSettings.support.status.inProgress')
                          : t('orgSettings.support.status.pending')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const quotaBytes = Number(
    data.cloudStats?.quota_bytes || data.organization?.storage_quota_bytes || 5 * 1024 * 1024 * 1024,
  );
  const usedBytes = Number(data.cloudStats?.total_used_bytes ?? data.cloudStats?.logical_bytes ?? 0);
  const usedPct = Math.min(100, Math.round((usedBytes / Math.max(1, quotaBytes)) * 1000) / 10);
  const quotaLabel = formatBytes(quotaBytes);

  return (
    <div className="space-y-4 max-w-3xl text-xs" data-testid="enduser-storage-quota">
      <h2 className="text-base font-bold">{t('storage.title', { quota: quotaLabel })}</h2>

      <div
        className="rounded-xl border p-5 space-y-4"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[#0B1F5C] text-white flex items-center justify-center shrink-0">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <div className="font-bold text-sm" style={{ color: 'var(--text-primary)' }}>
                {t('storage.quotaTitle', { quota: quotaLabel })}
              </div>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-[#F0F5FF] text-[#0052FF] font-num font-bold">
            {formatBytes(usedBytes)} / {quotaLabel} ({usedPct}%)
          </span>
        </div>

        <div className="w-full h-2.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
          <div
            className={`h-full transition-all ${usedPct >= 90 ? 'bg-[#DC2626]' : 'bg-[#0052FF]'}`}
            style={{ width: `${Math.max(2, usedPct)}%` }}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="rounded-xl border p-3.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('storage.totalFilesLabel')}</div>
            <div className="text-base font-extrabold font-num mt-0.5">{t('storage.fileCount', { count: data.cloudStats?.file_count || 0 })}</div>
          </div>
          <div className="rounded-xl border p-3.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('storage.usedSpaceLabel')}</div>
            <div className="text-base font-extrabold font-num mt-0.5 text-[#0052FF]">{formatBytes(usedBytes)}</div>
          </div>
          <div className="rounded-xl border p-3.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('storage.freeSpaceLabel')}</div>
            <div className="text-base font-extrabold font-num mt-0.5 text-[#0F9D76]">
              {formatBytes(Math.max(0, quotaBytes - usedBytes))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
