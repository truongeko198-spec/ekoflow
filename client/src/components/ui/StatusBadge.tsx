import React from 'react';

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface StatusBadgeProps {
  tone?: StatusTone;
  label: string;
  icon?: React.ReactNode;
  dot?: boolean;
  tabular?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

const TONE_STYLES: Record<StatusTone, { bg: string; text: string; dot: string }> = {
  neutral: {
    bg: 'var(--bg-surface-2)',
    text: 'var(--text-secondary)',
    dot: 'var(--text-muted)',
  },
  accent: {
    bg: 'var(--accent-soft)',
    text: 'var(--accent)',
    dot: 'var(--accent)',
  },
  success: {
    bg: 'var(--status-success-bg)',
    text: 'var(--status-success-text)',
    dot: 'var(--success)',
  },
  warning: {
    bg: 'var(--status-warning-bg)',
    text: 'var(--status-warning-text)',
    dot: 'var(--warning)',
  },
  danger: {
    bg: 'var(--status-danger-bg)',
    text: 'var(--status-danger-text)',
    dot: 'var(--danger)',
  },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = 'neutral',
  label,
  icon,
  dot = false,
  tabular = false,
  size = 'sm',
  className = '',
}) => {
  const palette = TONE_STYLES[tone];
  const sizeClass = size === 'md' ? 'px-2.5 py-1 text-[11px]' : 'px-2 py-0.5 text-[10.5px]';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md font-semibold leading-tight shrink-0 ${sizeClass} ${
        tabular ? 'tabular-nums' : ''
      } ${className}`}
      style={{
        background: palette.bg,
        color: palette.text,
      }}
    >
      {dot && (
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ background: palette.dot }}
          aria-hidden="true"
        />
      )}
      {icon && <span className="shrink-0 flex items-center">{icon}</span>}
      <span>{label}</span>
    </span>
  );
};
