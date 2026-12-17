import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Building2,
  Hash,
  Mail,
  MessageSquare,
  Phone,
  Search,
  Shield,
  Users,
  Video,
} from 'lucide-react';
import { MotionDrawer } from '../components/ui';
import type { Channel, Department, NavTab, User } from '../types';

interface ContactsViewProps {
  users: User[];
  departments: Department[];
  channels: Channel[];
  currentUserId: string;
  onStartDm: (userId: string) => Promise<void> | void;
  onStartCallWithUser: (user: User) => Promise<void> | void;
  onNavigateTab: (tab: NavTab) => void;
}

const ROLE_LABEL_KEYS: Record<string, string> = {
  admin: 'contacts.roles.admin',
  manager: 'contacts.roles.manager',
  member: 'contacts.roles.member',
  guest: 'contacts.roles.guest',
};

export const ContactsView: React.FC<ContactsViewProps> = ({
  users,
  departments,
  channels,
  currentUserId,
  onStartDm,
  onStartCallWithUser,
  onNavigateTab,
}) => {
  const { t } = useTranslation('social');
  const getRoleLabel = (roleKey: string) => (ROLE_LABEL_KEYS[roleKey] ? t(ROLE_LABEL_KEYS[roleKey]) : roleKey);
  const [selectedDeptId, setSelectedDeptId] = useState<string>('all');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [mobileProfileOpen, setMobileProfileOpen] = useState(false);
  const [isMdDesktop, setIsMdDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsMdDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const showNotice = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  const humanUsers = useMemo(() => users.filter((u) => u.id !== 'u-ekobot'), [users]);

  const deptCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const u of humanUsers) {
      if (u.department_id) {
        map.set(u.department_id, (map.get(u.department_id) || 0) + 1);
      }
    }
    return map;
  }, [humanUsers]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return humanUsers.filter((u) => {
      if (selectedDeptId !== 'all' && u.department_id !== selectedDeptId && u.department !== selectedDeptId) {
        return false;
      }
      if (roleFilter !== 'all' && u.role_key !== roleFilter) return false;
      if (
        q &&
        !u.name.toLowerCase().includes(q) &&
        !u.email.toLowerCase().includes(q) &&
        !(u.role || '').toLowerCase().includes(q) &&
        !(u.department || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [humanUsers, selectedDeptId, roleFilter, query]);

  const selectedUser = useMemo(
    () => humanUsers.find((u) => u.id === selectedUserId) || filteredUsers[0] || null,
    [humanUsers, selectedUserId, filteredUsers],
  );

  const teamChannels = useMemo(() => channels.filter((c) => c.type !== 'dm'), [channels]);

  const renderProfileContent = (user: User) => (
    <div className="space-y-4">
      <div className="flex flex-col items-center text-center space-y-2 pt-1">
        <div
          className="w-16 h-16 rounded-full flex items-center justify-center text-white text-lg font-extrabold shadow"
          style={{ background: user.avatar_color || '#0052FF' }}
        >
          {user.avatar_initials}
        </div>
        <div>
          <h3 className="text-sm font-extrabold">{user.name}</h3>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {user.role} · {user.department}
          </div>
        </div>
        {user.vibe_text && (
          <span className="px-2.5 py-1 rounded-full bg-[var(--bg-surface-2)] text-[11px]">
            {user.vibe_emoji} {user.vibe_text}
          </span>
        )}
      </div>

      {/* 3 Real 1-Tap Actions */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          data-testid="contact-dm-btn"
          onClick={() => {
            setMobileProfileOpen(false);
            onStartDm(user.id);
          }}
          className="py-2 px-2 rounded-xl bg-[var(--accent)] text-white text-[11px] font-bold flex flex-col items-center gap-1 cursor-pointer hover:bg-[var(--accent-hover)] transition"
        >
          <MessageSquare className="w-4 h-4" />
          <span>{t('contacts.actions.message')}</span>
        </button>
        <button
          type="button"
          data-testid="contact-call-btn"
          onClick={() => {
            setMobileProfileOpen(false);
            onStartCallWithUser(user);
          }}
          className="py-2 px-2 rounded-xl bg-[#0B1F5C] text-white text-[11px] font-bold flex flex-col items-center gap-1 cursor-pointer hover:opacity-90 transition"
        >
          <Video className="w-4 h-4" />
          <span>{t('contacts.actions.callNow')}</span>
        </button>
        <button
          type="button"
          data-testid="contact-mail-btn"
          onClick={() => {
            if (user.email) {
              navigator.clipboard?.writeText(user.email).catch(() => { /* Trình duyệt từ chối clipboard */ });
              showNotice(t('contacts.notices.emailCopied', { email: user.email }));
            }
            setMobileProfileOpen(false);
            onNavigateTab('mail');
          }}
          className="py-2 px-2 rounded-xl border text-[11px] font-bold flex flex-col items-center gap-1 hover:bg-[var(--bg-hover)] cursor-pointer transition"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <Mail className="w-4 h-4 text-[#0052FF]" />
          <span>EkoMail</span>
        </button>
      </div>

      <div className="space-y-2.5 pt-2 border-t text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2">
          <Mail className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <span className="truncate">{user.email}</span>
        </div>
        <div className="flex items-center gap-2">
          <Phone className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <span className="font-num">{user.phone || t('contacts.profile.noPhone')}</span>
        </div>
        <div className="flex items-center gap-2">
          <Building2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <span>{user.department || t('contacts.profile.companyWide')}</span>
        </div>
        <div className="flex items-center gap-2">
          <Shield className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <span>{getRoleLabel(user.role_key)}</span>
        </div>
        {user.bio && (
          <div
            className="rounded-xl p-2.5 text-[11px] leading-relaxed"
            style={{ background: 'var(--bg-surface-2)', color: 'var(--text-secondary)' }}
          >
            {user.bio}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      data-testid="contacts-view"
      className="h-full flex flex-col md:flex-row overflow-hidden studio-canvas"
    >
      {toast && (
        <div className="fixed top-4 right-4 z-[85] studio-popover rounded-xl px-4 py-2 text-xs font-bold shadow-lg border border-[#0052FF]/30 text-[#0052FF]">
          {toast}
        </div>
      )}

      {/* Left Org Structure & Filter Sidebar (Desktop >= 1024px) */}
      <aside
        className="hidden lg:flex lg:w-[215px] shrink-0 flex-col border-r studio-sidebar p-3 overflow-y-auto space-y-4"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2 px-1">
          <Users className="w-4 h-4 text-[#0052FF]" />
          <h2 className="text-sm font-extrabold">{t('contacts.sidebar.title')}</h2>
        </div>

        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setSelectedDeptId('all')}
            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
              selectedDeptId === 'all' ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Building2 className="w-3.5 h-3.5" /> {t('contacts.sidebar.allMembers')}
            </span>
            <span className="text-[11px] font-num">{humanUsers.length}</span>
          </button>

          {departments.map((dept) => (
            <button
              key={dept.id}
              type="button"
              onClick={() => setSelectedDeptId(dept.id)}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition ${
                selectedDeptId === dept.id ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="truncate">{dept.name}</span>
              <span className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                {deptCounts.get(dept.id) ?? dept.member_count ?? 0}
              </span>
            </button>
          ))}
        </div>

        <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="px-1 text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {t('contacts.sidebar.rolesHeading')}
          </div>
          {[
            ['all', t('contacts.rolesFilter.all')],
            ['admin', t('contacts.rolesFilter.admin')],
            ['manager', t('contacts.rolesFilter.manager')],
            ['member', t('contacts.rolesFilter.member')],
            ['guest', t('contacts.rolesFilter.guest')],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRoleFilter(key)}
              className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition ${
                roleFilter === key ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="px-1 text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {t('contacts.sidebar.channelsHeading', { count: teamChannels.length })}
          </div>
          <div className="space-y-1">
            {teamChannels.slice(0, 6).map((ch) => (
              <div
                key={ch.id}
                onClick={() => onNavigateTab('chat')}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer truncate"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Hash className="w-3 h-3 shrink-0 text-[#0052FF]" />
                <span className="truncate">{ch.name}</span>
              </div>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Directory List */}
      <section className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <header
          className="px-3 sm:px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
        >
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#0052FF] lg:hidden" />
            <span className="text-xs font-bold">{t('contacts.header.showingCount', { count: filteredUsers.length })}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {/* Compact Mobile / Tablet Filters (< 1024px) */}
            <select
              value={selectedDeptId}
              onChange={(e) => setSelectedDeptId(e.target.value)}
              className="lg:hidden studio-input rounded-xl px-2.5 py-1.5 text-xs flex-1 sm:flex-initial"
              aria-label={t('contacts.filters.departmentAria')}
            >
              <option value="all">{t('contacts.filters.allDepartments')}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="lg:hidden studio-input rounded-xl px-2.5 py-1.5 text-xs"
              aria-label={t('contacts.filters.roleAria')}
            >
              <option value="all">{t('contacts.filters.allRoles')}</option>
              <option value="admin">{t('contacts.rolesFilter.admin')}</option>
              <option value="manager">{t('contacts.rolesFilter.manager')}</option>
              <option value="member">{t('contacts.rolesFilter.member')}</option>
              <option value="guest">{t('contacts.rolesFilter.guestShort')}</option>
            </select>

            <div className="relative flex-1 sm:flex-initial min-w-[180px]">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
              <input
                data-testid="contacts-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('contacts.filters.searchPlaceholder')}
                className="studio-input rounded-xl pl-8 pr-3 py-1.5 text-xs w-full sm:w-60"
              />
            </div>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 content-start">
          {filteredUsers.map((u) => {
            const active = selectedUser?.id === u.id;
            return (
              <div
                key={u.id}
                data-testid={`contact-card-${u.id}`}
                onClick={() => {
                  setSelectedUserId(u.id);
                  if (!isMdDesktop) setMobileProfileOpen(true);
                }}
                className={`studio-card rounded-2xl p-3.5 cursor-pointer transition space-y-2.5 ${
                  active ? 'ring-2 ring-[#0052FF] border-[#0052FF]' : 'hover:border-[#0052FF]'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="relative shrink-0">
                    <span
                      className="w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold"
                      style={{ background: u.avatar_color || '#0052FF' }}
                    >
                      {u.avatar_initials}
                    </span>
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[var(--bg-canvas)] ${
                        u.active ? 'bg-[#10B981]' : 'bg-slate-400'
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-extrabold truncate">
                      {u.name} {u.id === currentUserId && <span style={{ color: 'var(--text-muted)' }}>{t('contacts.card.you')}</span>}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                      {u.role || t('contacts.roles.member')}
                    </div>
                  </div>
                  {!isMdDesktop && (
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => onStartDm(u.id)}
                        className="p-2 rounded-xl bg-[var(--accent-soft)] text-[#0052FF] cursor-pointer"
                        title={t('contacts.actions.message')}
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onStartCallWithUser(u)}
                        className="p-2 rounded-xl bg-emerald-500/15 text-[#10B981] cursor-pointer"
                        title={t('contacts.actions.callNow')}
                      >
                        <Video className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] font-semibold truncate">
                    {u.department || t('contacts.profile.companyWide')}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[#0052FF] font-semibold shrink-0">
                    {getRoleLabel(u.role_key)}
                  </span>
                </div>
              </div>
            );
          })}
          {filteredUsers.length === 0 && (
            <div className="col-span-full py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('contacts.empty')}
            </div>
          )}
        </div>
      </section>

      {/* Right Selected Contact Profile Card (Desktop >= 768px) */}
      {isMdDesktop && selectedUser && (
        <aside
          className="w-[270px] xl:w-[295px] shrink-0 border-l studio-sidebar p-4 overflow-y-auto"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {renderProfileContent(selectedUser)}
        </aside>
      )}

      {/* Mobile Profile Drawer (< 768px) */}
      {!isMdDesktop && selectedUser && (
        <MotionDrawer
          open={mobileProfileOpen}
          onClose={() => setMobileProfileOpen(false)}
          title={t('contacts.drawer.title')}
          width="md"
        >
          {renderProfileContent(selectedUser)}
        </MotionDrawer>
      )}
    </div>
  );
};
