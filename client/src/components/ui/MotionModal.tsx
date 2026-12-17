import React, { useEffect, useId, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  EKO_EASE,
  EKO_SPRING,
  getFocusableElements,
  isTopModal,
  popModalStack,
  pushModalStack,
} from './motionTokens';

export interface MotionModalProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'full';
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  showCloseButton?: boolean;
  footer?: React.ReactNode;
  headerRight?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  dataTestId?: string;
  children: React.ReactNode;
}

const SIZE_CLASSES: Record<NonNullable<MotionModalProps['size']>, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-2xl',
  '2xl': 'max-w-4xl',
  full: 'max-w-[calc(100vw-32px)] h-[calc(100vh-32px)]',
};

export const MotionModal: React.FC<MotionModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  icon,
  size = 'md',
  closeOnBackdrop = true,
  closeOnEsc = true,
  showCloseButton = true,
  footer,
  headerRight,
  className = '',
  bodyClassName = '',
  dataTestId,
  children,
}) => {
  const { t } = useTranslation('modalsB');
  const titleId = useId();
  const modalId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    pushModalStack(modalId);

    const rafId = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) {
        const focusables = getFocusableElements(panel);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          panel.focus();
        }
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTopModal(modalId)) return;
      if (e.key === 'Escape' && closeOnEsc) {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab') {
        const panel = panelRef.current;
        const focusables = getFocusableElements(panel);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !panel?.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !panel?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown);
      popModalStack(modalId);
      const prev = previousFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open, closeOnEsc, modalId]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="motion-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EKO_EASE }}
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-[#0B101D]/50 backdrop-blur-[1px]"
          onClick={() => {
            if (closeOnBackdrop) onClose();
          }}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            tabIndex={-1}
            data-testid={dataTestId}
            initial={{ opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 4 }}
            transition={EKO_SPRING}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${SIZE_CLASSES[size]} max-h-[90vh] flex flex-col rounded-2xl bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] text-[var(--text-primary)] shadow-[var(--shadow-popover)] overflow-hidden outline-none ${className}`}
          >
            {(title || showCloseButton || headerRight || icon) && (
              <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  {icon && (
                    <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                      {icon}
                    </div>
                  )}
                  <div className="min-w-0">
                    {title && (
                      <h3 id={titleId} className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {title}
                      </h3>
                    )}
                    {subtitle && (
                      <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">{subtitle}</div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {headerRight}
                  {showCloseButton && (
                    <button
                      type="button"
                      onClick={onClose}
                      aria-label={t('ui.modal.closeAria')}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer transition eko-focus"
                    >
                      <X className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className={`flex-1 min-h-0 overflow-y-auto ${bodyClassName}`}>{children}</div>

            {footer && (
              <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-1)] flex items-center justify-end gap-2 shrink-0">
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
