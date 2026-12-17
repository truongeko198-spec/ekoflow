import React, { useEffect, useState } from 'react';
import { Building2, Check, Info, KeyRound, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MotionModal, SegmentedTabs } from './ui';
import type { Organization, OrganizationSummary } from '../types';
import { MyOrgInvites } from './MyOrgInvites';

interface WorkspaceModalProps {
  open: boolean;
  onClose: () => void;
  currentOrg: Organization | null;
  organizations: OrganizationSummary[];
  initialTab?: 'list' | 'create' | 'join';
  onSwitchOrg: (orgId: string) => Promise<any>;
  onCreateOrg: (name: string, plan?: string) => Promise<any>;
  onJoinOrg: (orgCode: string) => Promise<any>;
  onAcceptInvite: (inviteId: string) => Promise<unknown>;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  open,
  onClose,
  currentOrg,
  organizations,
  initialTab = 'list',
  onSwitchOrg,
  onCreateOrg,
  onJoinOrg,
  onAcceptInvite,
}) => {
  const { t } = useTranslation(['modalsB', 'auth']);
  const [tab, setTab] = useState<'list' | 'create' | 'join'>(initialTab);
  const [companyName, setCompanyName] = useState('');
  const [plan, setPlan] = useState('Enterprise Mesh');
  const [inviteCode, setInviteCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setError(null);
      setNotice(null);
    }
  }, [open, initialTab]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!companyName.trim()) return;
    setError(null);
    setBusy(true);
    try {
      await onCreateOrg(companyName.trim(), plan);
      setCompanyName('');
      onClose();
    } catch (err: any) {
      setError(err?.message || t('workspace.errors.createFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await onJoinOrg(inviteCode.trim());
      setInviteCode('');
      if (res && res.pending) {
        setNotice(res.orgName ? t('orgInvites.pendingSent', { name: res.orgName }) : t('orgInvites.pendingSentNoName'));
        return;
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || t('workspace.errors.joinFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MotionModal
      open={open}
      onClose={onClose}
      size="md"
      dataTestId="workspace-modal"
      icon={<Building2 className="w-4 h-4" strokeWidth={1.75} />}
      title={t('workspace.title')}
      subtitle={
        <>
          {t('workspace.currentPrefix')} <b>{currentOrg?.name || 'Eko Tech Agency'}</b> ({currentOrg?.org_code || 'EKO-8842-VN'})
        </>
      }
      className="text-xs"
    >
      <div className="px-5 pt-3.5">
        <SegmentedTabs
          fullWidth
          value={tab}
          onChange={(next) => {
            setTab(next);
            setError(null);
          }}
          layoutId="workspace-modal-tabs"
          ariaLabel={t('workspace.tabsAria')}
          items={[
            { id: 'list', label: t('workspace.tabs.list', { count: organizations.length }) },
            { id: 'create', label: t('workspace.tabs.create'), dataTestId: 'workspace-tab-create' },
            { id: 'join', label: t('workspace.tabs.join') },
          ]}
        />
      </div>

      <div className="p-5 space-y-3">
        {error && (
          <div className="px-3 py-2 rounded-xl bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--danger)]/25 text-xs font-medium">
            {error}
          </div>
        )}

        {tab === 'list' && (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {organizations.map((org) => {
              const active = org.id === currentOrg?.id;
              return (
                <button
                  key={org.id}
                  type="button"
                  data-testid={`switch-org-${org.id}`}
                  disabled={busy}
                  onClick={async () => {
                    if (active) return;
                    setBusy(true);
                    try {
                      await onSwitchOrg(org.id);
                      onClose();
                    } catch (err: any) {
                      setError(err?.message || t('workspace.errors.switchFailed'));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-left transition cursor-pointer eko-focus ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[13px] truncate text-[var(--text-primary)]">{org.name}</div>
                    <div className="text-[11px] flex items-center gap-2 text-[var(--text-muted)] tabular-nums">
                      <span>{t('workspace.codeLabel', { code: org.org_code })}</span>
                      <span>·</span>
                      <span>{org.plan}</span>
                    </div>
                  </div>
                  {active && <Check className="w-4 h-4 text-[var(--accent)] shrink-0" strokeWidth={2} />}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setTab('create')}
              className="w-full py-2.5 rounded-xl border border-dashed border-[var(--accent)]/60 text-[var(--accent)] font-semibold hover:bg-[var(--accent-soft)] flex items-center justify-center gap-1.5 cursor-pointer transition eko-focus"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('workspace.createNewSpace')}
            </button>
          </div>
        )}

        {tab === 'create' && (
          <form onSubmit={handleCreate} className="space-y-3">
            <div>
              <label className="block text-[11px] font-semibold mb-1 text-[var(--text-secondary)]">
                {t('workspace.create.nameLabel')}
              </label>
              <input
                type="text"
                required
                autoFocus
                data-testid="create-org-name"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder={t('workspace.create.namePlaceholder')}
                className="studio-input w-full rounded-xl px-3 py-2 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1 text-[var(--text-secondary)]">
                {t('workspace.create.planLabel')}
              </label>
              <select
                value={plan}
                onChange={(e) => setPlan(e.target.value)}
                className="studio-input w-full rounded-xl px-3 py-2 text-xs"
              >
                <option value="Enterprise Mesh">{t('workspace.create.plans.enterprise')}</option>
                <option value="Standard F3">Standard F3</option>
                <option value="Startup Hybrid">{t('workspace.create.plans.startup')}</option>
              </select>
            </div>
            <div className="rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/20 p-3 text-[11px] text-[var(--text-secondary)] flex items-start gap-2">
              <Info className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" strokeWidth={1.75} />
              <span>
                {t('workspace.create.infoHint')}
              </span>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer transition"
              >
                {t('workspace.actions.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                data-testid="create-org-submit"
                className="studio-btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {busy ? t('workspace.create.submitting') : t('workspace.create.submit')}
              </button>
            </div>
          </form>
        )}

        {tab === 'join' && (
          <form onSubmit={handleJoin} className="space-y-3">
            <MyOrgInvites onAccept={onAcceptInvite} onAccepted={onClose} />
            {notice && (
              <div className="rounded-xl px-3 py-2 text-xs bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]">{notice}</div>
            )}
            <div>
              <label className="block text-[11px] font-semibold mb-1 text-[var(--text-secondary)]">
                {t('workspace.join.codeLabel')}
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder={t('workspace.join.codePlaceholder')}
                  className="studio-input w-full rounded-xl pl-3.5 pr-9 py-2 text-[13px] uppercase"
                />
                <KeyRound className="w-4 h-4 absolute right-3 top-2.5 text-[var(--text-muted)]" strokeWidth={1.75} />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer transition"
              >
                {t('workspace.actions.cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="studio-btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {busy ? t('workspace.join.submitting') : t('workspace.join.submit')}
              </button>
            </div>
          </form>
        )}
      </div>
    </MotionModal>
  );
};
