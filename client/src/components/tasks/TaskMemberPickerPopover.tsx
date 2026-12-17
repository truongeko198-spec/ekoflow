import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Search, Users } from 'lucide-react';
import type { User } from '../../types';

interface TaskMemberPickerPopoverProps {
  open: boolean;
  onClose: () => void;
  users: User[];
  currentUserId: string;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  title?: string;
  showCompletionMode?: boolean;
  completionMode?: 'any' | 'all';
  onCompletionModeChange?: (mode: 'any' | 'all') => void;
  align?: 'left' | 'right';
}

export const TaskMemberPickerPopover: React.FC<TaskMemberPickerPopoverProps> = ({
  open,
  onClose,
  users,
  currentUserId,
  selectedIds,
  onChange,
  title,
  showCompletionMode = false,
  completionMode = 'any',
  onCompletionModeChange,
  align = 'left',
}) => {
  const { t } = useTranslation('mailTasks');
  const resolvedTitle = title ?? t('memberPicker.defaultTitle');
  const [query, setQuery] = useState('');
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [open, onClose]);

  const humanUsers = useMemo(
    () => users.filter((u) => u.id !== 'u-ekobot' && u.active !== false),
    [users],
  );

  const suggestedUsers = useMemo(() => {
    const me = humanUsers.find((u) => u.id === currentUserId);
    const others = humanUsers.filter((u) => u.id !== currentUserId).slice(0, 2);
    return me ? [me, ...others] : humanUsers.slice(0, 3);
  }, [humanUsers, currentUserId]);

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return humanUsers;
    return humanUsers.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.role || '').toLowerCase().includes(q) ||
        (u.department || '').toLowerCase().includes(q),
    );
  }, [humanUsers, query]);

  if (!open) return null;

  const selectedSet = new Set(selectedIds);
  const toggleUser = (uid: string) => {
    if (selectedSet.has(uid)) {
      onChange(selectedIds.filter((id) => id !== uid));
    } else {
      onChange([...selectedIds, uid]);
    }
  };

  return (
    <div
      ref={boxRef}
      data-testid="task-member-picker-popover"
      onClick={(e) => e.stopPropagation()}
      className={`absolute top-full mt-1.5 ${align === 'right' ? 'right-0' : 'left-0'} z-[80] w-72 rounded-xl border shadow-2xl overflow-hidden text-xs`}
      style={{
        background: 'var(--bg-surface-1)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Search Header */}
      <div className="p-2.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        <div
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border focus-within:border-[#0052FF]"
          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={resolvedTitle}
            className="w-full bg-transparent outline-none text-xs"
            style={{ color: 'var(--text-primary)' }}
          />
        </div>
      </div>

      {/* Member Lists */}
      <div className="max-h-60 overflow-y-auto py-1.5">
        {!query.trim() && suggestedUsers.length > 0 && (
          <div className="mb-1.5">
            <div className="px-3 py-1 text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              {t('memberPicker.suggested')}
            </div>
            {suggestedUsers.map((u) => {
              const checked = selectedSet.has(u.id);
              return (
                <button
                  key={`sug-${u.id}`}
                  type="button"
                  onClick={() => toggleUser(u.id)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-left cursor-pointer transition"
                >
                  <span
                    className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                    style={{ background: u.avatar_color || '#0052FF' }}
                  >
                    {u.avatar_initials}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{u.name}</div>
                  </div>
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      checked ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-hairline)]'
                    }`}
                  >
                    {checked && <Check className="w-3 h-3" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div>
          <div className="px-3 py-1 text-[10.5px] font-semibold flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
            <span>{t('memberPicker.members')}</span>
            <span>{t('memberPicker.selectedCount', { count: selectedIds.length })}</span>
          </div>
          {filteredUsers.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('memberPicker.noResults')}
            </div>
          ) : (
            filteredUsers.map((u) => {
              const checked = selectedSet.has(u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  data-testid={`member-pick-${u.id}`}
                  onClick={() => toggleUser(u.id)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[var(--bg-hover)] text-left cursor-pointer transition"
                >
                  <span
                    className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                    style={{ background: u.avatar_color || '#0052FF' }}
                  >
                    {u.avatar_initials}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{u.name}</div>
                    {(u.role || u.department) && (
                      <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {[u.role, u.department].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      checked ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-hairline)]'
                    }`}
                  >
                    {checked && <Check className="w-3 h-3" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Completion Mode Footer */}
      {showCompletionMode && onCompletionModeChange && (
        <div
          className="px-2.5 py-2 border-t flex items-center gap-1.5"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface-2)' }}
        >
          <Users className="w-3.5 h-3.5 shrink-0 text-[#0052FF]" />
          <select
            data-testid="completion-mode-select"
            value={completionMode}
            onChange={(e) => onCompletionModeChange(e.target.value as 'any' | 'all')}
            className="w-full bg-transparent outline-none text-[11px] font-medium cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <option value="any" style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}>
              {t('memberPicker.completionAny')}
            </option>
            <option value="all" style={{ background: 'var(--bg-surface-1)', color: 'var(--text-primary)' }}>
              {t('memberPicker.completionAll')}
            </option>
          </select>
        </div>
      )}
    </div>
  );
};
