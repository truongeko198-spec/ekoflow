import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shield, Trash2, Users, X } from 'lucide-react';
import { api } from '../api';
import type { Department, User } from '../types';
import i18n from '../i18n';
import viSheetShare from '../locales/vi/sheetShare.json';
import enSheetShare from '../locales/en/sheetShare.json';
import zhSheetShare from '../locales/zh/sheetShare.json';

const NS = 'sheetShare';
for (const [lng, bundle] of [
  ['vi', viSheetShare],
  ['en', enSheetShare],
  ['zh', zhSheetShare],
] as const) {
  if (!i18n.hasResourceBundle(lng, NS)) i18n.addResourceBundle(lng, NS, bundle, true, false);
}

type Visibility = 'org' | 'restricted' | 'private';
type Level = 'view' | 'edit';
interface Entry {
  subject_type: 'user' | 'department' | 'group';
  subject_id: string;
  access_level: Level;
  label?: string;
}

interface SheetShareDialogProps {
  sheetId: string;
  sheetTitle: string;
  users: User[];
  departments: Department[];
  onClose: () => void;
}

/** Who can open a spreadsheet: whole company, or only listed people / departments. */
export const SheetShareDialog: React.FC<SheetShareDialogProps> = ({ sheetId, sheetTitle, users, departments, onClose }) => {
  const { t } = useTranslation('sheetShare');
  const [visibility, setVisibility] = useState<Visibility>('org');
  const [orgAccess, setOrgAccess] = useState<Level>('view');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [addType, setAddType] = useState<'user' | 'department'>('user');
  const [addId, setAddId] = useState('');
  const [addLevel, setAddLevel] = useState<Level>('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .getSheetPermissions(sheetId)
      .then((res) => {
        if (!alive) return;
        setVisibility((res.visibility as Visibility) || 'org');
        setOrgAccess(res.org_access === 'edit' ? 'edit' : 'view');
        setEntries(Array.isArray(res.entries) ? res.entries : []);
        setCanManage(Boolean(res.can_manage));
        setOwnerName(res.owner_name || '');
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('loadFailed')));
    return () => {
      alive = false;
    };
  }, [sheetId, t]);

  const candidates =
    addType === 'user'
      ? users.filter((u) => u.id !== 'u-ekobot' && u.active !== false).map((u) => ({ id: u.id, name: u.name }))
      : departments.map((d) => ({ id: d.id, name: d.name }));

  function addEntry() {
    const id = addId || candidates[0]?.id;
    if (!id) return;
    const label = candidates.find((c) => c.id === id)?.name || id;
    setEntries((prev) => [
      ...prev.filter((e) => !(e.subject_type === addType && e.subject_id === id)),
      { subject_type: addType, subject_id: id, access_level: addLevel, label },
    ]);
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateSheetPermissions(sheetId, {
        visibility,
        org_access: orgAccess,
        entries: entries.map(({ subject_type, subject_id, access_level }) => ({ subject_type, subject_id, access_level })),
      });
      setEntries(Array.isArray(res.entries) ? res.entries : entries);
      setSaved(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-4" data-testid="sheet-share-dialog">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-[#0052FF] shrink-0" />
            <h3 className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
              {t('title', { name: sheetTitle })}
            </h3>
          </div>
          <button onClick={onClose} aria-label={t('close')} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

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
            <option value="private">{t('visibility.private')}</option>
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
              <option value="view">{t('orgAccess.view')}</option>
              <option value="edit">{t('orgAccess.edit')}</option>
            </select>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
            <Users className="w-3.5 h-3.5" />
            {t('people', { count: entries.length })}
          </div>
          {entries.length === 0 && (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('noPeople')}
            </div>
          )}
          {entries.map((e) => (
            <div key={`${e.subject_type}:${e.subject_id}`} className="flex items-center gap-2 text-[11px] p-2 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="flex-1 truncate">
                {e.label || e.subject_id}
                <span style={{ color: 'var(--text-muted)' }}> · {t(`subject.${e.subject_type}`)}</span>
              </span>
              <select
                value={e.access_level}
                disabled={!canManage}
                onChange={(ev) => {
                  const lvl = ev.target.value as Level;
                  setEntries((prev) => prev.map((x) => (x === e ? { ...x, access_level: lvl } : x)));
                  setSaved(false);
                }}
                className="studio-input rounded px-2 py-1 text-[11px]"
              >
                <option value="view">{t('level.view')}</option>
                <option value="edit">{t('level.edit')}</option>
              </select>
              {canManage && (
                <button
                  onClick={() => {
                    setEntries((prev) => prev.filter((x) => x !== e));
                    setSaved(false);
                  }}
                  aria-label={t('remove')}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: '#DC2626' }}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}

          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={addType}
                onChange={(e) => {
                  setAddType(e.target.value as 'user' | 'department');
                  setAddId('');
                }}
                className="studio-input rounded px-2 py-1 text-[11px]"
              >
                <option value="user">{t('subject.user')}</option>
                <option value="department">{t('subject.department')}</option>
              </select>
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
              <button onClick={addEntry} className="px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border-subtle)' }}>
                {t('add')}
              </button>
            </div>
          )}
        </div>

        {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
        {saved && <div className="text-[11px] text-[#0E9F6E]">{t('saved')}</div>}

        {canManage ? (
          <button onClick={save} disabled={busy} data-testid="sheet-share-save" className="studio-btn-primary w-full rounded-lg py-2 text-xs cursor-pointer disabled:opacity-50">
            {busy ? t('saving') : t('save')}
          </button>
        ) : (
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {t('onlyOwner')}
          </div>
        )}
      </div>
    </div>
  );
};

/** Header button that opens the dialog; keeps SheetView changes to one line. */
export const SheetAccessButton: React.FC<Omit<SheetShareDialogProps, 'onClose'> & { disabled?: boolean }> = ({ disabled, ...props }) => {
  const { t } = useTranslation('sheetShare');
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        data-testid="sheet-access-btn"
        className="px-2 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 hover:bg-[var(--bg-hover)]"
        style={{ borderColor: 'var(--border-subtle)' }}
        title={t('buttonTitle')}
      >
        <Shield className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">{t('button')}</span>
      </button>
      {open && <SheetShareDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
};
