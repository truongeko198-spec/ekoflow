import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown } from 'lucide-react';

export interface EkoDropdownOption {
  value: string;
  label: string;
  sublabel?: string;
  dotColor?: string;
}

interface EkoDropdownProps {
  options: EkoDropdownOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  displayLabel?: string;
  variant?: 'toolbar' | 'input';
  preserveFocus?: boolean;
  align?: 'left' | 'right';
  dataTestId?: string;
  menuWidthClass?: string;
  triggerClassName?: string;
  disabled?: boolean;
}

export const EkoDropdown: React.FC<EkoDropdownProps> = ({
  options,
  value,
  onChange,
  placeholder: placeholderProp,
  displayLabel,
  variant = 'input',
  preserveFocus = false,
  align = 'left',
  dataTestId,
  menuWidthClass = 'min-w-[180px]',
  triggerClassName = '',
  disabled = false,
}) => {
  const { t } = useTranslation('common');
  const placeholder = placeholderProp ?? t('ui.choose');
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDocDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDocDown);
    };
  }, [open]);

  const activeOpt = options.find((o) => o.value === value);
  const shownText = displayLabel ?? activeOpt?.label ?? placeholder;

  const baseTrigger =
    variant === 'toolbar'
      ? `px-2 py-1 rounded-[6px] flex items-center gap-1.5 text-xs font-medium cursor-pointer transition ${
          open ? 'bg-[var(--accent-soft)] text-[#0052FF]' : 'hover:bg-[var(--bg-hover)]'
        }`
      : `w-full px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium cursor-pointer transition ${
          open ? 'border-[#0052FF] ring-2 ring-[#0052FF]/15' : 'hover:border-[#0052FF]/60'
        }`;

  return (
    <div ref={wrapRef} className={`relative ${variant === 'input' ? 'w-full' : 'inline-block'}`}>
      <button
        type="button"
        disabled={disabled}
        data-testid={dataTestId}
        onMouseDown={preserveFocus ? (e) => e.preventDefault() : undefined}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={`${baseTrigger} ${disabled ? 'opacity-50 cursor-not-allowed' : ''} ${triggerClassName}`}
        style={
          variant === 'input'
            ? {
                borderColor: open ? '#0052FF' : 'var(--border-subtle)',
                background: 'var(--bg-surface-1)',
                color: activeOpt ? 'var(--text-primary)' : 'var(--text-muted)',
              }
            : { color: open ? '#0052FF' : 'var(--text-primary)' }
        }
      >
        <span className="flex items-center gap-2 min-w-0 truncate">
          {activeOpt?.dotColor && (
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: activeOpt.dotColor }} />
          )}
          <span className="truncate">{shownText}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${open ? 'rotate-180 text-[#0052FF]' : 'opacity-65'}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          data-testid={dataTestId ? `${dataTestId}-menu` : undefined}
          className={`studio-popover absolute ${align === 'right' ? 'right-0' : 'left-0'} top-full mt-1 ${menuWidthClass} max-h-64 overflow-y-auto rounded-[8px] border p-1 z-50 shadow-xl space-y-0.5`}
          style={{
            borderColor: 'var(--border-subtle)',
            background: 'var(--bg-surface-1)',
          }}
        >
          {options.length === 0 ? (
            <div className="px-2.5 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('ui.noOptions')}
            </div>
          ) : (
            options.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={preserveFocus ? (e) => e.preventDefault() : undefined}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 rounded-[6px] text-left flex items-center justify-between gap-2 text-xs cursor-pointer transition ${
                    selected
                      ? 'bg-[var(--accent-soft)] text-[#0052FF] font-semibold'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                  style={!selected ? { color: 'var(--text-primary)' } : undefined}
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    {opt.dotColor && (
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: opt.dotColor }} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{opt.label}</span>
                      {opt.sublabel && (
                        <span className="block truncate text-[10.5px] font-normal" style={{ color: 'var(--text-muted)' }}>
                          {opt.sublabel}
                        </span>
                      )}
                    </span>
                  </span>
                  {selected && <Check className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
