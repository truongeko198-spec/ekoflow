import React from 'react';

export interface EmptyStateProps {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
  className = '',
}) => {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center ${
        compact ? 'py-5 px-4' : 'py-9 px-6'
      } ${className}`}
    >
      <div className="w-10 h-10 rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] text-[var(--text-muted)] flex items-center justify-center mb-3 shrink-0">
        <Icon className="w-5 h-5" strokeWidth={1.5} />
      </div>
      <div className="text-[13px] font-semibold text-[var(--text-primary)]">{title}</div>
      {description && (
        <p className="text-xs text-[var(--text-muted)] mt-1 max-w-xs leading-relaxed">{description}</p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
};
