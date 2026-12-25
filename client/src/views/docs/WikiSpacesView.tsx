import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Home, Lock, MoreHorizontal, Plus, Settings, Users, X } from 'lucide-react';
import { api } from '../../api';
import type { Department, DocItem, User, WikiPageNode, WikiSpace, WikiSpaceMember, WikiSpaceRole } from '../../types';

interface WikiSpacesViewProps {
  docs: DocItem[];
  users: User[];
  departments: Department[];
  canWrite: boolean;
  onOpenDoc: (id: string) => void;
  onNotice: (msg: string, tone?: 'ok' | 'err') => void;
}

type SpaceForm = { name: string; icon: string; description: string; visibility: 'org' | 'private'; default_access: 'view' | 'edit' };

const EMPTY_FORM: SpaceForm = { name: '', icon: '📚', description: '', visibility: 'org', default_access: 'view' };

function errorText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F5C]/35" onClick={onClose}>
    <div
      role="dialog"
      aria-label={title}
      className="w-full max-w-md rounded-2xl border shadow-xl p-4 space-y-3"
      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <div className="text-sm font-bold">{title}</div>
        <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>
      {children}
    </div>
  </div>
);

export const WikiSpacesView: React.FC<WikiSpacesViewProps> = ({ docs, users, departments, canWrite, onOpenDoc, onNotice }) => {
  const { t } = useTranslation('docs');
  const [spaces, setSpaces] = useState<WikiSpace[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [pages, setPages] = useState<WikiPageNode[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [form, setForm] = useState<SpaceForm>(EMPTY_FORM);
  const [membersOpen, setMembersOpen] = useState(false);
  const [members, setMembers] = useState<WikiSpaceMember[]>([]);
  const [newMember, setNewMember] = useState<{ type: 'user' | 'department'; id: string; role: WikiSpaceRole }>({ type: 'user', id: '', role: 'view' });
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const active = spaces.find((s) => s.id === activeId) || null;
  const canEditSpace = active?.my_role === 'edit' || active?.my_role === 'admin';
  const isSpaceAdmin = active?.my_role === 'admin';

  const loadSpaces = useCallback(async () => {
    try {
      const res = await api.getWikiSpaces();
      setSpaces(res.spaces);
      setActiveId((prev) => (res.spaces.some((s) => s.id === prev) ? prev : res.spaces[0]?.id || ''));
    } catch (err) {
      onNotice(errorText(err, t('wiki.loadFailed')), 'err');
    } finally {
      setLoading(false);
    }
  }, [onNotice, t]);

  const loadPages = useCallback(
    async (spaceId: string) => {
      if (!spaceId) {
        setPages([]);
        return;
      }
      try {
        const res = await api.getWikiPages(spaceId);
        setPages(res.pages);
        setSpaces((prev) => prev.map((s) => (s.id === spaceId ? res.space : s)));
      } catch (err) {
        onNotice(errorText(err, t('wiki.loadFailed')), 'err');
      }
    },
    [onNotice, t],
  );

  useEffect(() => {
    void loadSpaces();
  }, [loadSpaces]);

  // Titles and new pages arrive through the docs list; refresh the tree when it changes.
  const docsSignature = useMemo(
    () =>
      docs
        .filter((d) => d.wiki_space_id && d.wiki_space_id === activeId)
        .map((d) => `${d.id}:${d.title}:${d.parent_id || ''}:${d.emoji}`)
        .join('|'),
    [docs, activeId],
  );
  useEffect(() => {
    void loadPages(activeId);
  }, [activeId, docsSignature, loadPages]);

  const childrenOf = useMemo(() => {
    const map: Record<string, WikiPageNode[]> = {};
    for (const p of pages) (map[p.parent_id || ''] ||= []).push(p);
    return map;
  }, [pages]);

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      if (formMode === 'create') {
        const created = await api.createWikiSpace(form);
        setSpaces((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
        setActiveId(created.id);
        onNotice(t('wiki.created', { name: created.name }));
      } else if (active) {
        const updated = await api.updateWikiSpace(active.id, form);
        setSpaces((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        onNotice(t('wiki.saved'));
      }
      setFormMode(null);
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteSpace() {
    if (!active || !window.confirm(t('wiki.deleteConfirm', { name: active.name }))) return;
    setBusy(true);
    try {
      await api.deleteWikiSpace(active.id);
      setFormMode(null);
      await loadSpaces();
      onNotice(t('wiki.deleted'));
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    } finally {
      setBusy(false);
    }
  }

  async function addPage(parentId: string | null) {
    if (!active) return;
    try {
      const created = await api.createWikiPage(active.id, { title: t('wiki.untitled'), parent_id: parentId });
      if (parentId) setExpanded((prev) => ({ ...prev, [parentId]: true }));
      await loadPages(active.id);
      onOpenDoc(created.id);
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    }
  }

  async function moveToRoot(pageId: string) {
    try {
      await api.moveWikiPage(pageId, { parent_id: null });
      await loadPages(activeId);
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    }
  }

  async function setHome(pageId: string) {
    if (!active) return;
    try {
      const updated = await api.updateWikiSpace(active.id, { home_page_id: pageId });
      setSpaces((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    }
  }

  async function openMembers() {
    if (!active) return;
    setMembersOpen(true);
    try {
      setMembers((await api.getWikiMembers(active.id)).members);
    } catch (err) {
      onNotice(errorText(err, t('wiki.loadFailed')), 'err');
    }
  }

  async function saveMember(type: 'user' | 'department' | 'group', subjectId: string, role: WikiSpaceRole) {
    if (!active || !subjectId) return;
    try {
      await api.setWikiMember(active.id, { subject_type: type, subject_id: subjectId, role });
      setMembers((await api.getWikiMembers(active.id)).members);
      setNewMember((prev) => ({ ...prev, id: '' }));
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    }
  }

  async function removeMember(m: WikiSpaceMember) {
    if (!active) return;
    try {
      await api.removeWikiMember(active.id, m.subject_type, m.subject_id);
      setMembers((prev) => prev.filter((x) => !(x.subject_type === m.subject_type && x.subject_id === m.subject_id)));
    } catch (err) {
      onNotice(errorText(err, t('wiki.saveFailed')), 'err');
    }
  }

  function renderPages(parentId: string, depth: number): React.ReactNode {
    const list = childrenOf[parentId] || [];
    return list.map((p) => {
      const kids = childrenOf[p.id] || [];
      const open = expanded[p.id] ?? depth === 0;
      const canAdd = canEditSpace && (p.my_access === 'edit' || p.my_access === 'owner');
      return (
        <React.Fragment key={p.id}>
          <div
            className="group flex items-center gap-1 pr-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[13px]"
            style={{ paddingLeft: 8 + depth * 18 }}
            data-testid="wiki-page-row"
          >
            <button
              type="button"
              onClick={() => setExpanded((prev) => ({ ...prev, [p.id]: !open }))}
              className={`p-0.5 rounded cursor-pointer ${kids.length ? '' : 'invisible'}`}
              aria-label={open ? t('wiki.collapse') : t('wiki.expand')}
            >
              {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            <button type="button" onClick={() => onOpenDoc(p.id)} className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer">
              <span className="shrink-0">{p.emoji || '📄'}</span>
              <span className="truncate">{p.title || t('wiki.untitled')}</span>
              {active?.home_page_id === p.id && <Home className="w-3 h-3 shrink-0 text-[#0052FF]" aria-label={t('wiki.homePage')} />}
              {(p.visibility === 'private' || p.visibility === 'restricted') && <Lock className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />}
            </button>
            {canAdd && (
              <button
                type="button"
                onClick={() => void addPage(p.id)}
                title={t('wiki.addSubpage')}
                className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
            {(isSpaceAdmin || (canAdd && p.parent_id)) && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setRowMenu(rowMenu === p.id ? null : p.id)}
                  className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle)] cursor-pointer"
                  aria-label={t('wiki.more')}
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
                {rowMenu === p.id && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setRowMenu(null)} />
                    <div
                      className="absolute right-0 top-7 z-20 w-48 rounded-lg border shadow-lg py-1 text-[12.5px]"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      {isSpaceAdmin && active?.home_page_id !== p.id && (
                        <button type="button" onClick={() => { setRowMenu(null); void setHome(p.id); }} className="w-full text-left px-3 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer">
                          {t('wiki.setHome')}
                        </button>
                      )}
                      {canAdd && p.parent_id && (
                        <button type="button" onClick={() => { setRowMenu(null); void moveToRoot(p.id); }} className="w-full text-left px-3 py-1.5 hover:bg-[var(--bg-hover)] cursor-pointer">
                          {t('wiki.moveToRoot')}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {open && renderPages(p.id, depth + 1)}
        </React.Fragment>
      );
    });
  }

  const memberCandidates = newMember.type === 'user' ? users.filter((u) => u.active !== false).map((u) => ({ id: u.id, name: u.name })) : departments.map((d) => ({ id: d.id, name: d.name }));
  const roleLabel = (role: WikiSpaceRole) => t(`wiki.roles.${role}`);

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4" data-testid="wiki-spaces-view">
      <aside className="md:w-60 shrink-0 space-y-1">
        <div className="flex items-center justify-between px-1 pb-1">
          <span className="text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            {t('wiki.spaces')}
          </span>
          {canWrite && (
            <button
              type="button"
              onClick={() => { setForm(EMPTY_FORM); setFormMode('create'); }}
              title={t('wiki.newSpace')}
              data-testid="wiki-new-space"
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>
        {spaces.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setActiveId(s.id)}
            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[13px] cursor-pointer ${
              s.id === activeId ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold' : 'hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span>{s.icon}</span>
            <span className="truncate flex-1">{s.name}</span>
            {s.visibility === 'private' && <Lock className="w-3 h-3 shrink-0" />}
          </button>
        ))}
        {!loading && spaces.length === 0 && (
          <div className="px-2.5 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            {t('wiki.noSpaces')}
          </div>
        )}
      </aside>

      <section className="flex-1 min-w-0 rounded-2xl border p-4 space-y-3" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}>
        {active ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-lg font-bold">
                  <span>{active.icon}</span>
                  <span className="truncate">{active.name}</span>
                </div>
                {active.description && (
                  <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {active.description}
                  </div>
                )}
                <div className="text-[11.5px] mt-1" style={{ color: 'var(--text-muted)' }}>
                  {active.visibility === 'private' ? t('wiki.privateSpace') : t('wiki.orgSpace', { access: roleLabel(active.default_access) })}
                  {' · '}
                  {t('wiki.yourRole', { role: roleLabel(active.my_role) })}
                  {' · '}
                  {t('wiki.pageCount', { count: active.page_count })}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void openMembers()}
                  className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  data-testid="wiki-members-btn"
                >
                  <Users className="w-3.5 h-3.5" /> {t('wiki.members')}
                </button>
                {isSpaceAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setForm({ name: active.name, icon: active.icon, description: active.description, visibility: active.visibility, default_access: active.default_access });
                      setFormMode('edit');
                    }}
                    className="p-2 rounded-lg border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title={t('wiki.settings')}
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                )}
                {canEditSpace && (
                  <button
                    type="button"
                    onClick={() => void addPage(null)}
                    className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    data-testid="wiki-new-page"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t('wiki.newPage')}
                  </button>
                )}
              </div>
            </div>
            <div className="border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
              {pages.length ? (
                renderPages('', 0)
              ) : (
                <div className="py-8 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {canEditSpace ? t('wiki.emptyEditable') : t('wiki.empty')}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="py-12 text-center space-y-3">
            <div className="text-sm font-semibold">{t('wiki.introTitle')}</div>
            <div className="text-[12.5px] max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
              {t('wiki.introBody')}
            </div>
            {canWrite && (
              <button
                type="button"
                onClick={() => { setForm(EMPTY_FORM); setFormMode('create'); }}
                className="studio-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                {t('wiki.newSpace')}
              </button>
            )}
          </div>
        )}
      </section>

      {formMode && (
        <Modal title={formMode === 'create' ? t('wiki.newSpace') : t('wiki.settings')} onClose={() => setFormMode(null)}>
          <form onSubmit={submitForm} className="space-y-2.5 text-[12.5px]">
            <div className="flex gap-2">
              <input
                value={form.icon}
                onChange={(e) => setForm({ ...form, icon: e.target.value })}
                aria-label={t('wiki.icon')}
                className="studio-input w-12 rounded-lg px-2 py-1.5 text-center"
              />
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={t('wiki.namePlaceholder')}
                required
                autoFocus
                className="studio-input flex-1 rounded-lg px-2.5 py-1.5"
                data-testid="wiki-space-name"
              />
            </div>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder={t('wiki.descriptionPlaceholder')}
              rows={2}
              className="studio-input w-full rounded-lg px-2.5 py-1.5"
            />
            <div className="space-y-1">
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="radio" checked={form.visibility === 'org'} onChange={() => setForm({ ...form, visibility: 'org' })} className="mt-0.5" />
                <span>{t('wiki.visibilityOrg')}</span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="radio" checked={form.visibility === 'private'} onChange={() => setForm({ ...form, visibility: 'private' })} className="mt-0.5" />
                <span>{t('wiki.visibilityPrivate')}</span>
              </label>
            </div>
            {form.visibility === 'org' && (
              <label className="flex items-center justify-between gap-2">
                <span>{t('wiki.defaultAccess')}</span>
                <select
                  value={form.default_access}
                  onChange={(e) => setForm({ ...form, default_access: e.target.value as 'view' | 'edit' })}
                  className="studio-input rounded-lg px-2 py-1"
                >
                  <option value="view">{roleLabel('view')}</option>
                  <option value="edit">{roleLabel('edit')}</option>
                </select>
              </label>
            )}
            <div className="flex justify-between gap-2 pt-1">
              {formMode === 'edit' ? (
                <button type="button" disabled={busy} onClick={() => void deleteSpace()} className="px-3 py-1.5 rounded-lg text-xs text-[#DC2626] hover:bg-red-500/10 cursor-pointer disabled:opacity-50">
                  {t('wiki.delete')}
                </button>
              ) : (
                <span />
              )}
              <button type="submit" disabled={busy || !form.name.trim()} className="studio-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-60" data-testid="wiki-space-save">
                {formMode === 'create' ? t('wiki.create') : t('wiki.save')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {membersOpen && active && (
        <Modal title={t('wiki.membersTitle', { name: active.name })} onClose={() => setMembersOpen(false)}>
          <div className="space-y-1 max-h-64 overflow-y-auto text-[12.5px]">
            {members.map((m) => (
              <div key={`${m.subject_type}:${m.subject_id}`} className="flex items-center gap-2 py-1">
                <span className="flex-1 truncate">
                  {m.label || m.subject_id}
                  {m.subject_type !== 'user' && (
                    <span className="ml-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t(`wiki.subject.${m.subject_type}`)}
                    </span>
                  )}
                </span>
                {isSpaceAdmin ? (
                  <>
                    <select
                      value={m.role}
                      onChange={(e) => void saveMember(m.subject_type, m.subject_id, e.target.value as WikiSpaceRole)}
                      className="studio-input rounded-lg px-2 py-1 text-xs"
                    >
                      {(['view', 'edit', 'admin'] as WikiSpaceRole[]).map((r) => (
                        <option key={r} value={r}>
                          {roleLabel(r)}
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => void removeMember(m)} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer" title={t('wiki.removeMember')}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {roleLabel(m.role)}
                  </span>
                )}
              </div>
            ))}
          </div>
          {isSpaceAdmin && (
            <div className="border-t pt-2.5 space-y-2 text-[12.5px]" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold">{t('wiki.addMember')}</div>
              <div className="flex gap-2">
                <select
                  value={newMember.type}
                  onChange={(e) => setNewMember({ ...newMember, type: e.target.value as 'user' | 'department', id: '' })}
                  className="studio-input rounded-lg px-2 py-1 text-xs"
                >
                  <option value="user">{t('wiki.subject.user')}</option>
                  <option value="department">{t('wiki.subject.department')}</option>
                </select>
                <select
                  value={newMember.id}
                  onChange={(e) => setNewMember({ ...newMember, id: e.target.value })}
                  className="studio-input flex-1 min-w-0 rounded-lg px-2 py-1 text-xs"
                  data-testid="wiki-member-select"
                >
                  <option value="">{t('wiki.choose')}</option>
                  {memberCandidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2">
                <select
                  value={newMember.role}
                  onChange={(e) => setNewMember({ ...newMember, role: e.target.value as WikiSpaceRole })}
                  className="studio-input flex-1 rounded-lg px-2 py-1 text-xs"
                >
                  {(['view', 'edit', 'admin'] as WikiSpaceRole[]).map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!newMember.id}
                  onClick={() => void saveMember(newMember.type, newMember.id, newMember.role)}
                  className="studio-btn-primary px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {t('wiki.add')}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
};
