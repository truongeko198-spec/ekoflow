import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { MotionModal } from './MotionModal';

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  dataTestId?: string;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'primary',
  busy = false,
  dataTestId,
}) => {
  const { t } = useTranslation('shell');
  const resolvedConfirmLabel = confirmLabel ?? t('confirm.confirmLabel');
  const resolvedCancelLabel = cancelLabel ?? t('confirm.cancelLabel');
  const [confirmError, setConfirmError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setConfirmError(null);
  }, [open]);

  async function handleConfirmClick() {
    setConfirmError(null);
    try {
      await onConfirm();
    } catch (err: any) {
      setConfirmError(err?.message || t('confirm.errorFallback'));
    }
  }

  return (
    <MotionModal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      closeOnEsc={!busy}
      closeOnBackdrop={!busy}
      size="sm"
      title={title}
      icon={
        tone === 'danger' ? (
          <AlertTriangle className="w-4 h-4 text-[var(--danger)]" strokeWidth={1.75} />
        ) : undefined
      }
      dataTestId={dataTestId}
      bodyClassName="px-5 py-4"
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold text-[var(--text-primary)] cursor-pointer transition disabled:opacity-50 eko-focus"
          >
            {resolvedCancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleConfirmClick}
            className={`px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer transition disabled:opacity-50 eko-focus ${
              tone === 'danger'
                ? 'bg-[var(--danger)] hover:opacity-90'
                : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {busy ? t('confirm.processing') : resolvedConfirmLabel}
          </button>
        </>
      }
    >
      {description ? (
        <div className="text-xs text-[var(--text-secondary)] leading-relaxed">{description}</div>
      ) : (
        <div className="text-xs text-[var(--text-secondary)]">{t('confirm.defaultDescription')}</div>
      )}
      {confirmError && (
        <div className="mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs bg-[var(--status-danger-bg)] text-[var(--status-danger-text)]">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
          <span>{confirmError}</span>
        </div>
      )}
    </MotionModal>
  );
};
