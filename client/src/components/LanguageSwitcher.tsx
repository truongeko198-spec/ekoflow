import React from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setAppLocale, SUPPORTED_LOCALES, type AppLocale } from '../i18n';

interface LanguageSwitcherProps {
  value?: AppLocale;
  onChange?: (next: AppLocale) => void | Promise<void>;
  variant?: 'compact' | 'pills' | 'select';
  disabled?: boolean;
  className?: string;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  value,
  onChange,
  variant = 'compact',
  disabled = false,
  className = '',
}) => {
  const { i18n, t } = useTranslation('common');
  const current = (value || (i18n.language as AppLocale) || 'vi') as AppLocale;

  const handleSelect = (next: AppLocale) => {
    if (disabled || next === current) return;
    if (onChange) {
      void onChange(next);
    } else {
      setAppLocale(next);
    }
  };

  if (variant === 'select') {
    return (
      <div className={`inline-flex items-center gap-1.5 ${className}`}>
        <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.75} />
        <select
          aria-label={t('language.select')}
          disabled={disabled}
          value={current}
          onChange={(e) => handleSelect(e.target.value as AppLocale)}
          className="studio-input px-2 py-1 text-xs font-medium rounded-lg cursor-pointer"
        >
          {SUPPORTED_LOCALES.map((loc) => (
            <option key={loc.code} value={loc.code}>
              {loc.shortLabel} · {loc.label}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={t('language.select')}
      className={`inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-0.5 gap-0.5 ${className}`}
    >
      {SUPPORTED_LOCALES.map((loc) => {
        const active = current === loc.code;
        return (
          <button
            key={loc.code}
            type="button"
            disabled={disabled}
            onClick={() => handleSelect(loc.code)}
            title={loc.label}
            data-testid={`lang-btn-${loc.code}`}
            className={`px-2 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer disabled:opacity-60 ${
              active
                ? 'bg-[#0052FF] text-white shadow-xs'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            {variant === 'pills' ? `${loc.shortLabel} · ${loc.label}` : loc.shortLabel}
          </button>
        );
      })}
    </div>
  );
};
