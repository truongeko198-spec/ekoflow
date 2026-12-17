import React, { useId, useRef } from 'react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { EKO_SPRING } from './motionTokens';

export interface SegmentedTabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  disabled?: boolean;
  dataTestId?: string;
}

export interface SegmentedTabsProps<T extends string = string> {
  items: SegmentedTabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  layoutId?: string;
  className?: string;
  ariaLabel?: string;
}

export function SegmentedTabs<T extends string = string>({
  items,
  value,
  onChange,
  size = 'sm',
  fullWidth = false,
  layoutId,
  className = '',
  ariaLabel,
}: SegmentedTabsProps<T>) {
  const { t } = useTranslation('modalsB');
  const resolvedAriaLabel = ariaLabel ?? t('ui.segmentedTabs.defaultAria');
  const autoId = useId();
  const resolvedLayoutId = layoutId || `eko-seg-${autoId}`;
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function moveFocus(currentIdx: number, delta: number) {
    const enabled = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => !item.disabled);
    if (enabled.length === 0) return;
    const pos = enabled.findIndex((entry) => entry.idx === currentIdx);
    const nextPos = pos === -1 ? 0 : (pos + delta + enabled.length) % enabled.length;
    const nextItem = enabled[nextPos].item;
    onChange(nextItem.id);
    btnRefs.current[nextItem.id]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={resolvedAriaLabel}
      className={`inline-flex items-center p-1 rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] gap-0.5 max-w-full ${
        fullWidth ? 'w-full' : 'overflow-x-auto no-scrollbar'
      } ${className}`}
    >
      {items.map((item, idx) => {
        const active = item.id === value;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            ref={(el) => {
              btnRefs.current[item.id] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            data-testid={item.dataTestId}
            onClick={() => !item.disabled && onChange(item.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                moveFocus(idx, 1);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                moveFocus(idx, -1);
              }
            }}
            className={`relative z-0 flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-colors eko-focus ${
              fullWidth ? 'flex-1 min-w-0' : 'shrink-0'
            } ${size === 'md' ? 'px-3 py-1.5 text-xs' : 'px-2.5 py-1 text-[11.5px]'} ${
              item.disabled
                ? 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'
                : active
                ? 'text-[var(--text-primary)] cursor-pointer'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer'
            }`}
          >
            {active && (
              <motion.span
                layoutId={resolvedLayoutId}
                transition={EKO_SPRING}
                aria-hidden="true"
                className="absolute inset-0 -z-10 rounded-lg bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] shadow-xs"
              />
            )}
            {Icon && (
              <Icon
                className={`w-3.5 h-3.5 shrink-0 hidden sm:inline-block ${active ? 'text-[var(--accent)]' : ''}`}
                strokeWidth={1.75}
              />
            )}
            <span className="truncate whitespace-nowrap">{item.label}</span>
            {item.count !== undefined && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--bg-surface-hover)] text-[var(--text-muted)]'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
