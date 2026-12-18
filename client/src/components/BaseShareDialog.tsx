import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Shield, Trash2, Users, X } from 'lucide-react';
import { api } from '../api';
import type { User } from '../types';
import i18n from '../i18n';
import viBaseShare from '../locales/vi/baseShare.json';
import enBaseShare from '../locales/en/baseShare.json';
import zhBaseShare from '../locales/zh/baseShare.json';

const NS = 'baseShare';
for (const [lng, bundle] of [
  ['vi', viBaseShare],
  ['en', enBaseShare],
  ['zh', zhBaseShare],
] as const) {
  if (!i18n.hasResourceBundle(lng, NS)) i18n.addResourceBundle(lng, NS, bundle, true, false);
}

type Visibility = 'org' | 'restricted';
type Level = 'view' | 'edit';
interface Member {
  user_id: string;
  access_level: Level;
  name?: string;
  role_key?: string;
}

interface BaseShareDialogProps {
  tableId: string;
  tableName: string;
  users: User[];
  onClose: () => void;
  onSaved?: () => void;
}

/** Who can open an EkoBase table: the whole company (view or edit), or only listed people. */
export const BaseShareDialog: React.FC<BaseShareDialogProps> = ({ tableId, tableName, users, onClose, onSaved }) => {
  const { t } = useTranslation('baseShare');
  const [visibility, setVisibility] = useState<Visibility>('org');
  const [orgAccess, setOrgAccess] = useState<Level>('edit');
  const [members, setMembers] = useState<Member[]>([]);
  const [ownerId, setOwnerId] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [addId, setAddId] = useState('');
  const [addLevel, setAddLevel] = useState<Level>('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .getBaseSharing(tableId)
      .then((res) => {
        if (!alive) return;
        setVisibility(res.visibility === 'restricted' ? 'restricted' : 'org');
        setOrgAccess(res.org_access === 'view' ? 'view' : 'edit');
        setMembers(Array.isArray(res.members) ? res.members : []);
        setOwnerId(res.owner?.id || '');
        setOwnerName(res.owner?.name || '');
        setCanManage(true);
      })
      .catch((err: any) => {
        if (!alive) return;
        if (err?.status === 403) setCanManage(false);
        else setError(err instanceof Error ? err.message : t('loadFailed'));
      });
    return () => {
      alive = false;
    };
  }, [tableId, t]);

  const candidates = users.filter(
    (u) => u.id !== 'u-ekobot' && u.active !== false && u.id !== ownerId && !members.some((m) => m.user_id === u.id),
  );

  function addMember() {
    const id = addId || candidates[0]?.id;
    if (!id) return;
    const u = users.find((x) => x.id === id);
    setMembers((prev) => [...prev, { user_id: id, access_level: addLevel, name: u?.name, role_key: (u as any)?.role_key }]);
    setAddId('');
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateBaseSharing(tableId, {
        visibility,
        org_access: orgAccess,
        members: members.map(({ user_id, access_level }) => ({ user_id, access_level })),
      });
      setMembers(Array.isArray(res.members) ? res.members : members);
      setSaved(true);
      onSaved?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-4" data-testid="base-share-dialog">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-[#0052FF] shrink-0" />
            <h3 className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
              {t('title', { name: tableName })}
            </h3>
          </div>
          <button onClick={onClose} aria-label={t('close')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!canManage && !error ? (
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('onlyOwner')}
          </div>
        ) : (
          <>
            {ownerName && (
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t('owner', { name: ownerName })}
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                {t('whoCanOpen')}
              </label>
              <select
                value={visibility}
                disabled={!canManage}
                onChange={(e) => {
                  setVisibility(e.target.value as Visibility);
                  setSaved(false);
                }}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="org">{t('visibility.org')}</option>
                <option value="restricted">{t('visibility.restricted')}</option>
              </select>
              {visibility === 'org' && (
                <select
                  value={orgAccess}
                  disabled={!canManage}
                  onChange={(e) => {
                    setOrgAccess(e.target.value as Level);
                    setSaved(false);
                  }}
                  className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="edit">{t('orgAccess.edit')}</option>
                  <option value="view">{t('orgAccess.view')}</option>
                </select>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                <Users className="w-3.5 h-3.5" />
                {t('people', { count: members.length })}
              </div>
              {members.length === 0 && (
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t('noPeople')}
                </div>
              )}
              {members.map((m) => (
                <div key={m.user_id} className="flex items-center gap-2 text-[11px] p-2 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
                  <span className="flex-1 truncate">{m.name || users.find((u) => u.id === m.user_id)?.name || m.user_id}</span>
                  <select
                    value={m.access_level}
                    disabled={!canManage}
                    onChange={(ev) => {
                      const lvl = ev.target.value as Level;
                      setMembers((prev) => prev.map((x) => (x.user_id === m.user_id ? { ...x, access_level: lvl } : x)));
                      setSaved(false);
                    }}
                    className="studio-input rounded px-2 py-1 text-[11px]"
                  >
                    <option value="view">{t('level.view')}</option>
                    <option value="edit">{t('level.edit')}</option>
                  </select>
                  <button
                    onClick={() => {
                      setMembers((prev) => prev.filter((x) => x.user_id !== m.user_id));
                      setSaved(false);
                    }}
                    aria-label={t('remove')}
                    className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: '#DC2626' }}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}

              {candidates.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <select value={addId} onChange={(e) => setAddId(e.target.value)} className="studio-input flex-1 min-w-0 rounded px-2 py-1 text-[11px]">
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select value={addLevel} onChange={(e) => setAddLevel(e.target.value as Level)} className="studio-input rounded px-2 py-1 text-[11px]">
                    <option value="view">{t('level.view')}</option>
                    <option value="edit">{t('level.edit')}</option>
                  </select>
                  <button
                    onClick={addMember}
                    className="px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {t('add')}
                  </button>
                </div>
              )}
              <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {t('guestNote')}
              </div>
            </div>

            {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
            {saved && <div className="text-[11px] text-[#0E9F6E]">{t('saved')}</div>}

            <button
              onClick={save}
              disabled={busy || !canManage}
              data-testid="base-share-save"
              className="studio-btn-primary w-full rounded-lg py-2 text-xs cursor-pointer disabled:opacity-50"
            >
              {busy ? t('saving') : t('save')}
            </button>
          </>
        )}
      </div>
    </div>
  );
};

/** Header controls: a view-only badge, and the button that opens the sharing dialog. */
export const BaseAccessButton: React.FC<Omit<BaseShareDialogProps, 'onClose'> & { myAccess?: string }> = ({ myAccess, ...props }) => {
  const { t } = useTranslation('baseShare');
  const [open, setOpen] = useState(false);
  return (
    <>
      {myAccess === 'view' && (
        <span
          className="px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1"
          style={{ background: 'var(--bg-hover)', color: 'var(--text-secondary)' }}
          title={t('readOnlyTitle')}
          data-testid="base-readonly-badge"
        >
          <Eye className="w-3 h-3" />
          <span className="hidden sm:inline">{t('readOnly')}</span>
        </span>
      )}
      {myAccess !== 'view' && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          data-testid="base-access-btn"
          className="px-2 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer hover:bg-[var(--bg-hover)]"
          style={{ borderColor: 'var(--border-subtle)' }}
          title={t('buttonTitle')}
        >
          <Shield className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{t('button')}</span>
        </button>
      )}
      {open && <BaseShareDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
};
