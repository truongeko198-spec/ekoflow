import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileWarning, Loader2 } from 'lucide-react';
import { api } from '../../api';

interface UploadPolicyPanelProps {
  blockExecutables: boolean;
  blockedExtensions: string[];
  isAdmin: boolean;
  onSaved: () => Promise<void> | void;
  onNotice: (msg: string) => void;
}

export const UploadPolicyPanel: React.FC<UploadPolicyPanelProps> = ({
  blockExecutables,
  blockedExtensions,
  isAdmin,
  onSaved,
  onNotice,
}) => {
  const { t } = useTranslation('adminOrg');
  const [text, setText] = useState(blockedExtensions.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setText(blockedExtensions.join(', '));
  }, [blockedExtensions]);

  async function save(policies: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await api.adminUpdateOrganization({ policies });
      await onSaved();
      onNotice(t('uploadPolicy.saved'));
    } catch (err: any) {
      setError(err?.message || t('security.policyUpdateError'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-4 space-y-2" data-testid="admin-upload-policy">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <FileWarning className="w-4 h-4 mt-0.5 text-[#D97706] shrink-0" />
          <div>
            <div className="text-xs font-bold">{t('uploadPolicy.title')}</div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('uploadPolicy.executablesHint')}
            </div>
          </div>
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-semibold shrink-0 cursor-pointer">
          <input
            type="checkbox"
            checked={blockExecutables}
            disabled={!isAdmin || busy}
            data-testid="admin-upload-block-executables"
            onChange={(e) => save({ upload_block_executables: e.target.checked })}
          />
          {t('uploadPolicy.blockExecutables')}
        </label>
      </div>
      <div className="text-[11px] font-semibold">{t('uploadPolicy.extraTitle')}</div>
      <div className="flex gap-2">
        <input
          value={text}
          disabled={!isAdmin || busy}
          onChange={(e) => setText(e.target.value)}
          placeholder="zip, rar, iso"
          data-testid="admin-upload-extensions"
          className="studio-input flex-1 rounded-lg px-2.5 py-1.5 text-xs font-mono"
        />
        {isAdmin && (
          <button
            type="button"
            disabled={busy}
            onClick={() => save({ upload_blocked_extensions: text })}
            data-testid="admin-upload-extensions-save"
            className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer disabled:opacity-60"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {t('uploadPolicy.save')}
          </button>
        )}
      </div>
      {error && <div className="text-[11px] text-[#DC2626]">{error}</div>}
    </div>
  );
};
