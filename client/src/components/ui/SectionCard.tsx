import React from 'react';

export interface SectionCardProps {
  id?: string;
  title: string;
  subtitle?: string;
  accentBar?: boolean;
  headerRight?: React.ReactNode;
  noPadding?: boolean;
  className?: string;
  bodyClassName?: string;
  dataTestId?: string;
  children: React.ReactNode;
}

export const SectionCard: React.FC<SectionCardProps> = ({
  id,
  title,
  subtitle,
  accentBar = true,
  headerRight,
  noPadding = false,
  className = '',
  bodyClassName = '',
  dataTestId,
  children,
}) => {
  return (
    <section
      id={id}
      data-testid={dataTestId}
      className={`bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl scroll-mt-5 ${
        noPadding ? '' : 'p-5 sm:p-6'
      } ${className}`}
    >
      <div
        className={`flex items-start justify-between gap-3 ${
          noPadding ? 'px-5 pt-4 pb-3 border-b border-[var(--border-hairline)]' : 'mb-4'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            {accentBar && (
              <span
                className="w-[3px] h-4 rounded-full bg-[var(--accent)] shrink-0"
                aria-hidden="true"
              />
            )}
            <h2 className="text-[15px] font-bold text-[var(--text-primary)] leading-snug truncate">
              {title}
            </h2>
          </div>
          {subtitle && (
            <p className={`text-xs text-[var(--text-muted)] mt-1 ${accentBar ? 'pl-[13px]' : ''}`}>
              {subtitle}
            </p>
          )}
        </div>
        {headerRight && <div className="shrink-0 flex items-center gap-2">{headerRight}</div>}
      </div>

      <div className={bodyClassName}>{children}</div>
    </section>
  );
};
