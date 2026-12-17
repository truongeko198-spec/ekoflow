import React, { useId, useRef } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EKO_SPRING } from './motionTokens';

export interface StepperStep {
  id: string;
  label: string;
  description?: string;
  completed?: boolean;
  hasError?: boolean;
  disabled?: boolean;
  badge?: string | number;
}

export interface StepperRailProps {
  steps: StepperStep[];
  activeId: string;
  onSelect: (id: string) => void;
  layoutId?: string;
  className?: string;
  ariaLabel?: string;
}

export const StepperRail: React.FC<StepperRailProps> = ({
  steps,
  activeId,
  onSelect,
  layoutId,
  className = '',
  ariaLabel,
}) => {
  const { t } = useTranslation('modalsB');
  const resolvedAriaLabel = ariaLabel ?? t('ui.stepperRail.defaultAria');
  const autoId = useId();
  const resolvedLayoutId = layoutId || `eko-stepper-${autoId}`;
  const desktopRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const mobileRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function moveFocus(currentIdx: number, delta: number, isMobile = false) {
    const enabled = steps
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => !s.disabled);
    if (enabled.length === 0) return;
    const pos = enabled.findIndex((item) => item.idx === currentIdx);
    const nextPos = pos === -1 ? 0 : (pos + delta + enabled.length) % enabled.length;
    const nextStep = enabled[nextPos].s;
    onSelect(nextStep.id);
    if (isMobile) {
      mobileRefs.current[nextStep.id]?.focus();
    } else {
      desktopRefs.current[nextStep.id]?.focus();
    }
  }

  return (
    <nav aria-label={resolvedAriaLabel} className={`shrink-0 ${className}`}>
      {/* Desktop Left-Anchored Sticky Vertical Rail */}
      <div className="hidden md:flex flex-col w-[224px] sticky top-5 self-start border-l border-[var(--border-hairline)]">
        {steps.map((step, idx) => {
          const active = step.id === activeId;
          return (
            <button
              key={step.id}
              ref={(el) => {
                desktopRefs.current[step.id] = el;
              }}
              type="button"
              disabled={step.disabled}
              aria-current={active ? 'step' : undefined}
              onClick={() => !step.disabled && onSelect(step.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  moveFocus(idx, 1);
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  moveFocus(idx, -1);
                }
              }}
              className={`relative w-full text-left pl-4 pr-2.5 py-2.5 flex items-start justify-between gap-2 text-[13px] transition eko-focus ${
                step.disabled
                  ? 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'
                  : active
                  ? 'text-[var(--accent)] font-semibold cursor-pointer'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]/60 font-medium cursor-pointer rounded-r-lg'
              }`}
            >
              {active && (
                <motion.span
                  layoutId={resolvedLayoutId}
                  transition={EKO_SPRING}
                  aria-hidden="true"
                  className="absolute -left-[1px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[var(--accent)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="leading-snug">{step.label}</div>
                {step.description && (
                  <div className="text-[11px] font-normal text-[var(--text-muted)] truncate mt-0.5">
                    {step.description}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0 pt-0.5">
                {step.badge !== undefined && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold tabular-nums bg-[var(--bg-surface-2)] text-[var(--text-secondary)]">
                    {step.badge}
                  </span>
                )}
                {step.hasError ? (
                  <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)]" strokeWidth={1.75} />
                ) : step.completed ? (
                  <Check className="w-3.5 h-3.5 text-[var(--success)]" strokeWidth={2} />
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      {/* Mobile Horizontal Pill Rail */}
      <div className="flex md:hidden overflow-x-auto no-scrollbar gap-1.5 pb-1">
        {steps.map((step, idx) => {
          const active = step.id === activeId;
          return (
            <button
              key={step.id}
              ref={(el) => {
                mobileRefs.current[step.id] = el;
              }}
              type="button"
              disabled={step.disabled}
              aria-current={active ? 'step' : undefined}
              onClick={() => !step.disabled && onSelect(step.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  moveFocus(idx, 1, true);
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  moveFocus(idx, -1, true);
                }
              }}
              className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border transition flex items-center gap-1.5 eko-focus ${
                step.disabled
                  ? 'opacity-45 cursor-not-allowed border-[var(--border-hairline)] text-[var(--text-muted)]'
                  : active
                  ? 'bg-[var(--accent-soft)] border-[var(--accent)]/35 text-[var(--accent)] cursor-pointer'
                  : 'bg-[var(--bg-surface-1)] border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer'
              }`}
            >
              <span>{step.label}</span>
              {step.hasError ? (
                <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)]" strokeWidth={1.75} />
              ) : step.completed ? (
                <Check className="w-3.5 h-3.5 text-[var(--success)]" strokeWidth={2} />
              ) : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
};
