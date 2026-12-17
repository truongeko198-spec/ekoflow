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

export interface MotionDrawerProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  side?: 'right' | 'left';
  width?: 'sm' | 'md' | 'lg' | 'xl';
  headerRight?: React.ReactNode;
  footer?: React.ReactNode;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  className?: string;
  bodyClassName?: string;
  dataTestId?: string;
  children: React.ReactNode;
}

const WIDTH_CLASSES: Record<NonNullable<MotionDrawerProps['width']>, string> = {
  sm: 'max-w-[360px]',
  md: 'max-w-[440px]',
  lg: 'max-w-[560px]',
  xl: 'max-w-[720px]',
};

export const MotionDrawer: React.FC<MotionDrawerProps> = ({
  open,
  onClose,
  title,
  subtitle,
  side = 'right',
  width = 'md',
  headerRight,
  footer,
  closeOnBackdrop = true,
  closeOnEsc = true,
  className = '',
  bodyClassName = '',
  dataTestId,
  children,
}) => {
  const { t } = useTranslation('modalsB');
  const titleId = useId();
  const drawerId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    pushModalStack(drawerId);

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
      if (!isTopModal(drawerId)) return;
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
      popModalStack(drawerId);
      const prev = previousFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open, closeOnEsc, drawerId]);

  const offset = side === 'right' ? 36 : -36;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="motion-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EKO_EASE }}
          className={`fixed inset-0 z-[65] flex ${side === 'right' ? 'justify-end' : 'justify-start'} bg-[#0B101D]/45 backdrop-blur-[1px]`}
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
            initial={{ opacity: 0, x: offset }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: offset }}
            transition={EKO_SPRING}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${WIDTH_CLASSES[width]} h-full flex flex-col bg-[var(--bg-surface-1)] text-[var(--text-primary)] ${
              side === 'right' ? 'border-l' : 'border-r'
            } border-[var(--border-hairline)] shadow-[var(--shadow-popover)] outline-none ${className}`}
          >
            <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3 shrink-0 sticky top-0 bg-[var(--bg-surface-1)] z-10">
              <div className="min-w-0">
                {title && (
                  <h3 id={titleId} className="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {title}
                  </h3>
                )}
                {subtitle && (
                  <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">{subtitle}</div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {headerRight}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t('ui.drawer.closeAria')}
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer transition eko-focus"
                >
                  <X className="w-4 h-4" strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <div className={`flex-1 min-h-0 overflow-y-auto p-5 ${bodyClassName}`}>{children}</div>

            {footer && (
              <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-1)] flex items-center justify-end gap-2 shrink-0 sticky bottom-0 z-10">
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
