import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUpZA,
  BellRing,
  Check,
  ChevronDown,
  Copy,
  Edit3,
  ExternalLink,
  EyeOff,
  FileText,
  Filter,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List,
  Maximize2,
  PaintBucket,
  PanelLeft,
  PenTool,
  Plus,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BaseColorRule,
  BaseField,
  BaseRecord,
  BaseViewConfig,
  CloudFile,
  User,
} from '../../types';
import { formatDateShort, formatVnd, uploadToCloudChunked, withAuthUrl } from '../../api';
import { formatNumber } from '../../utils/fmt';
import type { CollabPeer } from '../../hooks/useCollabRoom';
import { getPillStyle } from './baseFieldMeta';
import { evaluateBaseFormulaClient } from './baseFormulaEval';
import { FieldTypeIcon } from './FieldConfigPopover';

export interface BaseGridTableProps {
  fields: BaseField[];
  visibleFields: BaseField[];
  records: BaseRecord[];
  groupedRecords: { groupKey: string; items: BaseRecord[] }[];
  viewConfig: BaseViewConfig;
  users: User[];
  selectedIds: string[];
  rowBgClass: (rec: BaseRecord) => string;
  getUser: (id: string) => User | undefined;
  linkedRecordsByTable?: Record<string, { id: string; title: string }[]>;
  remotePeers?: CollabPeer[];
  onFocusRecord?: (rec: BaseRecord) => void;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onCellChange: (recordId: string, fieldId: string, val: any) => void;
  onDeleteRecord: (recordId: string) => void;
  onOpenRecordDrawer: (record: BaseRecord) => void;
  onAddRecordInline: () => void;
  onOpenAddField: (anchorRect: DOMRect, insertIndex?: number) => void;
  onEditField: (field: BaseField, anchorRect: DOMRect, focusDescription?: boolean) => void;
  onDuplicateField: (field: BaseField) => void;
  onHideField: (fieldId: string) => void;
  onDeleteField: (fieldId: string) => void;
  onFreezeToField: (visibleIndex: number) => void;
  onSortField: (fieldId: string, dir: 'asc' | 'desc') => void;
  onGroupByField: (fieldId: string) => void;
  onFilterByField: (fieldId: string) => void;
  onOpenColorRuleForField: (fieldId: string) => void;
  onQuickRemindFieldChange: (field: BaseField) => void;
  onResizeField: (fieldId: string, newWidth: number) => void;
  colorRules?: BaseColorRule[];
}

interface ActiveEditor {
  recordId: string;
  fieldId: string;
  rect: { left: number; top: number; bottom: number; width: number };
}

interface ColMenuState {
  field: BaseField;
  visibleIndex: number;
  left: number;
  top: number;
}

export function BaseGridTable({
  fields,
  visibleFields,
  records,
  groupedRecords,
  viewConfig,
  users,
  selectedIds,
  rowBgClass,
  getUser,
  linkedRecordsByTable = {},
  remotePeers = [],
  onFocusRecord,
  onToggleSelect,
  onToggleSelectAll,
  onCellChange,
  onDeleteRecord,
  onOpenRecordDrawer,
  onAddRecordInline,
  onOpenAddField,
  onEditField,
  onDuplicateField,
  onHideField,
  onDeleteField,
  onFreezeToField,
  onSortField,
  onGroupByField,
  onFilterByField,
  onOpenColorRuleForField,
  onQuickRemindFieldChange,
  onResizeField,
}: BaseGridTableProps) {
  const { t, i18n } = useTranslation('baseExtra');
  const [activeEditor, setActiveEditor] = useState<ActiveEditor | null>(null);
  const [colMenu, setColMenu] = useState<ColMenuState | null>(null);
  const [signatureTarget, setSignatureTarget] = useState<{ recordId: string; fieldId: string; current?: string } | null>(null);
  const [uploadingCellKey, setUploadingCellKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingUploadRef = useRef<{ recordId: string; fieldId: string; current: any[] } | null>(null);
  const cancelEditRef = useRef<boolean>(false);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  // Close menus on outside click / Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cancelEditRef.current = true;
        setColMenu(null);
        setActiveEditor(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const rowHeightClass =
    viewConfig.rowHeight === 'tall'
      ? 'h-14'
      : viewConfig.rowHeight === 'medium'
      ? 'h-11'
      : 'h-9';

  const frozenCount = Math.max(0, Math.min(viewConfig.frozenCount || 0, visibleFields.length));

  // Sticky left offsets for frozen columns
  const stickyLeftOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = 72; // 36px checkbox + 36px row #
    for (let i = 0; i < visibleFields.length; i += 1) {
      offsets.push(acc);
      acc += visibleFields[i].width || 160;
    }
    return offsets;
  }, [visibleFields]);

  const handleOpenColMenu = (e: React.MouseEvent, field: BaseField, visibleIndex: number) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(8, Math.min(rect.left, vw - 260));
    const top = Math.max(8, Math.min(rect.bottom + 4, vh - 460));
    setActiveEditor(null);
    setColMenu({ field, visibleIndex, left, top });
  };

  const handleStartResize = (e: React.MouseEvent, field: BaseField) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = field.width || 160;

    const onMove = (moveEvent: MouseEvent) => {
      const nextWidth = Math.max(96, Math.min(520, startWidth + (moveEvent.clientX - startX)));
      onResizeField(field.id, nextWidth);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const triggerAttachmentUpload = (recordId: string, fieldId: string, currentVal: any) => {
    pendingUploadRef.current = {
      recordId,
      fieldId,
      current: Array.isArray(currentVal) ? currentVal : [],
    };
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleAttachmentFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = pendingUploadRef.current;
    if (!file || !target) return;
    const key = `${target.recordId}:${target.fieldId}`;
    setUploadingCellKey(key);
    try {
      const uploaded: { file?: CloudFile } & Partial<CloudFile> = await uploadToCloudChunked(
        file,
        { folder_id: 'fld-root', change_note: 'EkoBase cell attachment' },
        () => {},
      );
      const cf = uploaded.file || (uploaded as CloudFile);
      const entry = {
        id: cf.id,
        name: cf.name || file.name,
        mime_type: cf.mime_type || file.type,
        size_bytes: cf.size_bytes || file.size,
      };
      onCellChange(target.recordId, target.fieldId, [...target.current, entry]);
    } catch (err) {
      console.error('Base attachment upload failed', err);
    } finally {
      setUploadingCellKey(null);
      pendingUploadRef.current = null;
    }
  };

  const activeEditorRecord = activeEditor
    ? records.find((r) => r.id === activeEditor.recordId) || null
    : null;
  const activeEditorField = activeEditor
    ? visibleFields.find((f) => f.id === activeEditor.fieldId) || null
    : null;

  const openCellEditor = (e: React.MouseEvent, recordId: string, fieldId: string) => {
    e.stopPropagation();
    cancelEditRef.current = false;
    setColMenu(null);
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setActiveEditor({
      recordId,
      fieldId,
      rect: {
        left: rect.left,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
      },
    });
  };

  const inlineJumpableTypes = useMemo(
    () => new Set(['text', 'number', 'currency_vnd', 'date', 'email', 'phone', 'location', 'barcode']),
    [],
  );

  const flatGroupedRecords = useMemo(() => groupedRecords.flatMap((g) => g.items), [groupedRecords]);
  const isVirtualGrid = groupedRecords.length === 1 && !groupedRecords[0]?.groupKey && flatGroupedRecords.length > 50;
  const rowEstimatePx = viewConfig.rowHeight === 'tall' ? 56 : viewConfig.rowHeight === 'medium' ? 44 : 36;
  const rowVirtualizer = useVirtualizer({
    count: isVirtualGrid ? flatGroupedRecords.length : 0,
    getScrollElement: () => gridScrollRef.current,
    estimateSize: () => rowEstimatePx,
    overscan: 12,
  });

  const moveEditor = (recordId: string, fieldId: string, dir: 'nextCol' | 'prevCol' | 'nextRow') => {
    const rowIdx = flatGroupedRecords.findIndex((r) => r.id === recordId);
    const jumpFields = visibleFields.filter((f) => inlineJumpableTypes.has(f.type));
    const colIdx = jumpFields.findIndex((f) => f.id === fieldId);
    if (rowIdx < 0 || colIdx < 0) {
      setActiveEditor(null);
      return;
    }

    let nextRowIdx = rowIdx;
    let nextColIdx = colIdx;

    if (dir === 'nextRow') {
      nextRowIdx = rowIdx + 1;
    } else if (dir === 'nextCol') {
      nextColIdx = colIdx + 1;
      if (nextColIdx >= jumpFields.length) {
        nextColIdx = 0;
        nextRowIdx = rowIdx + 1;
      }
    } else if (dir === 'prevCol') {
      nextColIdx = colIdx - 1;
      if (nextColIdx < 0) {
        nextColIdx = jumpFields.length - 1;
        nextRowIdx = rowIdx - 1;
      }
    }

    if (nextRowIdx < 0 || nextRowIdx >= flatGroupedRecords.length) {
      setActiveEditor(null);
      return;
    }

    const targetRec = flatGroupedRecords[nextRowIdx];
    const targetField = jumpFields[nextColIdx];
    cancelEditRef.current = false;
    requestAnimationFrame(() => {
      const td = document.querySelector(`[data-base-cell="${targetRec.id}:${targetField.id}"]`) as HTMLElement | null;
      const r = td ? td.getBoundingClientRect() : { left: 0, top: 0, bottom: 0, width: targetField.width || 160 };
      setActiveEditor({
        recordId: targetRec.id,
        fieldId: targetField.id,
        rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width },
      });
    });
  };

  const summaryByField = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of visibleFields) {
      if (f.type === 'currency_vnd') {
        const sum = records.reduce((acc, r) => acc + (Number(r.values[f.id]) || 0), 0);
        map[f.id] = sum > 0 ? t('grid.summarySum', { value: formatVnd(sum) }) : '';
      } else if (f.type === 'number') {
        const sum = records.reduce((acc, r) => acc + (Number(r.values[f.id]) || 0), 0);
        map[f.id] = sum > 0 ? t('grid.summarySum', { value: formatNumber(sum) }) : '';
      } else if (f.type === 'progress') {
        const vals = records.map((r) => Number(r.values[f.id])).filter((n) => !Number.isNaN(n));
        if (vals.length > 0) {
          const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
          map[f.id] = t('grid.summaryAvg', { value: avg });
        }
      }
    }
    return map;
  }, [visibleFields, records, t, i18n.language]);

  const renderCellContent = (rec: BaseRecord, field: BaseField) => {
    const val = rec.values[field.id];
    const isEditing = activeEditor?.recordId === rec.id && activeEditor?.fieldId === field.id;

    switch (field.type) {
      case 'single_select': {
        if (!val) {
          return <span className="text-slate-300 opacity-0 group-hover/cell:opacity-100 text-[11px]">{t('grid.selectPlaceholder')}</span>;
        }
        const pill = getPillStyle(String(val));
        return (
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-medium border truncate max-w-full ${pill.bg} ${pill.text} ${pill.border}`}>
            {String(val)}
          </span>
        );
      }

      case 'multi_select': {
        const list = Array.isArray(val) ? val : val ? [String(val)] : [];
        if (list.length === 0) {
          return <span className="text-slate-300 opacity-0 group-hover/cell:opacity-100 text-[11px]">{t('grid.addTagPlaceholder')}</span>;
        }
        return (
          <div className="flex items-center gap-1 overflow-hidden">
            {list.slice(0, 2).map((item: string) => {
              const pill = getPillStyle(item);
              return (
                <span key={item} className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border truncate ${pill.bg} ${pill.text} ${pill.border}`}>
                  {item}
                </span>
              );
            })}
            {list.length > 2 && (
              <span className="text-[10.5px] text-[var(--text-muted)] font-medium shrink-0">+{list.length - 2}</span>
            )}
          </div>
        );
      }

      case 'person': {
        const u = val ? getUser(String(val)) : undefined;
        if (!u) {
          return <span className="text-slate-300 opacity-0 group-hover/cell:opacity-100 text-[11px]">{t('grid.selectPersonPlaceholder')}</span>;
        }
        return (
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--bg-surface-2)]/90 text-[var(--text-primary)] text-[12px] max-w-full">
            <span
              className="w-4 h-4 rounded-full text-white text-[9px] font-bold flex items-center justify-center shrink-0"
              style={{ backgroundColor: u.avatar_color || '#0052FF' }}
            >
              {u.avatar_initials || u.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="truncate">{u.name}</span>
          </div>
        );
      }

      case 'created_by':
      case 'updated_by': {
        const uid = String(val || (field.type === 'created_by' ? rec.created_by : rec.updated_by || rec.created_by) || '');
        const u = uid ? getUser(uid) : undefined;
        if (uid === 'public_form') {
          return <span className="text-[12px] text-[var(--text-secondary)] truncate">{t('grid.publicFormAuthor')}</span>;
        }
        return u ? (
          <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] truncate">
            <span className="w-4 h-4 rounded-full bg-slate-200 text-[var(--text-secondary)] text-[9px] font-semibold flex items-center justify-center shrink-0">
              {u.avatar_initials || u.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="truncate">{u.name}</span>
          </div>
        ) : (
          <span className="text-[var(--text-muted)] text-[11px]">{uid || '—'}</span>
        );
      }

      case 'created_at':
      case 'updated_at': {
        const iso = field.type === 'created_at' ? val || rec.created_at : val || rec.updated_at || rec.created_at;
        return <span className="text-[12px] text-[var(--text-muted)] tabular-nums">{iso ? formatDateShort(iso) : '—'}</span>;
      }

      case 'currency_vnd': {
        if (isEditing) {
          const origNum = val === '' || val === null || val === undefined ? 0 : Number(val);
          const commitNum = (rawStr: string) => {
            const nextNum = rawStr === '' ? 0 : Number(rawStr);
            if (nextNum !== origNum) onCellChange(rec.id, field.id, nextNum);
          };
          return (
            <input
              type="number"
              autoFocus
              defaultValue={val ?? ''}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (cancelEditRef.current) {
                  cancelEditRef.current = false;
                  return;
                }
                commitNum(e.target.value);
                setActiveEditor(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  setActiveEditor(null);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitNum(e.currentTarget.value);
                  moveEditor(rec.id, field.id, 'nextRow');
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitNum(e.currentTarget.value);
                  moveEditor(rec.id, field.id, e.shiftKey ? 'prevCol' : 'nextCol');
                }
              }}
              className="w-full px-1.5 py-0.5 text-right text-[12.5px] tabular-nums bg-[var(--bg-surface-1)] border border-[#0052FF] rounded focus:outline-none"
            />
          );
        }
        return (
          <div className="w-full text-right text-[12.5px] font-medium text-[var(--text-primary)] tabular-nums truncate">
            {val !== undefined && val !== null && val !== '' ? formatVnd(Number(val)) : ''}
          </div>
        );
      }

      case 'number': {
        if (isEditing) {
          const origNum = val === '' || val === null || val === undefined ? null : Number(val);
          const commitNum = (rawStr: string) => {
            const nextNum = rawStr === '' ? null : Number(rawStr);
            if (nextNum !== origNum) onCellChange(rec.id, field.id, nextNum);
          };
          return (
            <input
              type="number"
              autoFocus
              defaultValue={val ?? ''}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (cancelEditRef.current) {
                  cancelEditRef.current = false;
                  return;
                }
                commitNum(e.target.value);
                setActiveEditor(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  setActiveEditor(null);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitNum(e.currentTarget.value);
                  moveEditor(rec.id, field.id, 'nextRow');
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitNum(e.currentTarget.value);
                  moveEditor(rec.id, field.id, e.shiftKey ? 'prevCol' : 'nextCol');
                }
              }}
              className="w-full px-1.5 py-0.5 text-right text-[12.5px] tabular-nums bg-[var(--bg-surface-1)] border border-[#0052FF] rounded focus:outline-none"
            />
          );
        }
        return (
          <div className="w-full text-right text-[12.5px] text-[var(--text-secondary)] tabular-nums truncate">
            {val !== undefined && val !== null && val !== '' ? formatNumber(Number(val)) : ''}
          </div>
        );
      }

      case 'date': {
        if (isEditing) {
          const origDate = typeof val === 'string' ? val.slice(0, 10) : '';
          return (
            <input
              type="date"
              autoFocus
              defaultValue={origDate}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                if (e.target.value !== origDate) onCellChange(rec.id, field.id, e.target.value);
                setActiveEditor(null);
              }}
              onBlur={() => {
                cancelEditRef.current = false;
                setActiveEditor(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  setActiveEditor(null);
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  if (e.currentTarget.value !== origDate) onCellChange(rec.id, field.id, e.currentTarget.value);
                  moveEditor(rec.id, field.id, e.shiftKey ? 'prevCol' : 'nextCol');
                }
              }}
              className="w-full px-1 py-0.5 text-[12px] bg-[var(--bg-surface-1)] border border-[#0052FF] rounded focus:outline-none"
            />
          );
        }
        return (
          <span className="text-[12.5px] text-[var(--text-secondary)] tabular-nums truncate">
            {val ? formatDateShort(String(val)) : ''}
          </span>
        );
      }

      case 'checkbox': {
        return (
          <div className="w-full flex justify-center">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCellChange(rec.id, field.id, !Boolean(val));
              }}
              className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                val ? 'bg-[#0052FF] border-[#0052FF] text-white' : 'border-[var(--border-strong)] bg-[var(--bg-surface-1)] hover:border-[#0052FF]'
              }`}
            >
              {val && <Check className="w-3 h-3" strokeWidth={3} />}
            </button>
          </div>
        );
      }

      case 'rating': {
        const count = Number(val) || 0;
        return (
          <div className="flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCellChange(rec.id, field.id, count === star ? 0 : star);
                }}
                className="p-0.5"
              >
                <Star className={`w-3.5 h-3.5 ${star <= count ? 'fill-amber-400 text-amber-400' : 'text-slate-200 hover:text-amber-300'}`} />
              </button>
            ))}
          </div>
        );
      }

      case 'progress': {
        const pct = Math.max(0, Math.min(100, Number(val) || 0));
        if (isEditing) {
          return (
            <div className="flex items-center gap-1.5 w-full" onClick={(e) => e.stopPropagation()}>
              <input
                type="range"
                min={0}
                max={100}
                defaultValue={pct}
                onChange={(e) => onCellChange(rec.id, field.id, Number(e.target.value))}
                onMouseUp={() => setActiveEditor(null)}
                className="w-full accent-[#0052FF]"
              />
              <span className="text-[11px] tabular-nums w-8 text-right">{pct}%</span>
            </div>
          );
        }
        return (
          <div className="flex items-center gap-2 w-full">
            <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-surface-2)] overflow-hidden">
              <div
                className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-[#0052FF]'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-[11px] text-[var(--text-secondary)] tabular-nums shrink-0">{pct}%</span>
          </div>
        );
      }

      case 'url': {
        const urlStr = typeof val === 'object' && val ? val.url : typeof val === 'string' ? val : '';
        const textStr = typeof val === 'object' && val ? val.text || val.url : typeof val === 'string' ? val : '';
        if (!urlStr && !textStr) {
          return <span className="text-slate-300 opacity-0 group-hover/cell:opacity-100 text-[11px]">{t('grid.enterLinkPlaceholder')}</span>;
        }
        return (
          <div className="flex items-center justify-between gap-1 w-full min-w-0">
            <a
              href={urlStr.startsWith('http') ? urlStr : `https://${urlStr}`}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-[12.5px] text-[#0052FF] hover:underline truncate flex items-center gap-1"
            >
              <span className="truncate">{textStr || urlStr}</span>
              <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
            </a>
          </div>
        );
      }

      case 'attachment': {
        const files: any[] = Array.isArray(val) ? val : [];
        const isUploading = uploadingCellKey === `${rec.id}:${field.id}`;
        return (
          <div className="flex items-center gap-1.5 w-full min-w-0 overflow-hidden">
            {files.slice(0, 2).map((f) => {
              const isImg = (f.mime_type || '').startsWith('image/');
              return (
                <a
                  key={f.id}
                  href={withAuthUrl(`/api/cloud/files/${f.id}/content`)}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] hover:bg-slate-200 text-[11px] text-[var(--text-secondary)] max-w-[90px] truncate"
                  title={f.name}
                >
                  {isImg ? <ImageIcon className="w-3 h-3 text-blue-500 shrink-0" /> : <FileText className="w-3 h-3 text-[var(--text-muted)] shrink-0" />}
                  <span className="truncate">{f.name}</span>
                </a>
              );
            })}
            {files.length > 2 && <span className="text-[10.5px] text-[var(--text-muted)]">+{files.length - 2}</span>}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triggerAttachmentUpload(rec.id, field.id, files);
              }}
              className="ml-auto p-1 rounded hover:bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:text-[#0052FF] opacity-80 group-hover/cell:opacity-100 shrink-0"
              title={t('grid.uploadLocalFile')}
            >
              {isUploading ? <span className="text-[10px]">...</span> : <Upload className="w-3 h-3" />}
            </button>
          </div>
        );
      }

      case 'signature': {
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSignatureTarget({ recordId: rec.id, fieldId: field.id, current: typeof val === 'string' ? val : undefined });
            }}
            className="w-full h-full flex items-center gap-1.5 text-left"
          >
            {typeof val === 'string' && val.startsWith('data:image') ? (
              <img src={val} alt={t('grid.signatureAlt')} className="h-6 max-w-[110px] object-contain" />
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[#0052FF]">
                <PenTool className="w-3 h-3" /> {t('grid.sign')}
              </span>
            )}
          </button>
        );
      }

      case 'link_record': {
        const ids: string[] = Array.isArray(val) ? val : [];
        const candidates = field.linkedTableId ? linkedRecordsByTable[field.linkedTableId] || [] : [];
        if (ids.length === 0) {
          return <span className="text-slate-300 opacity-0 group-hover/cell:opacity-100 text-[11px]">{t('grid.addLinkPlaceholder')}</span>;
        }
        return (
          <div className="flex items-center gap-1 overflow-hidden">
            {ids.slice(0, 2).map((id) => {
              const found = candidates.find((c) => c.id === id);
              return (
                <span key={id} className="inline-flex items-center px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] truncate max-w-[110px]">
                  {found?.title || id}
                </span>
              );
            })}
            {ids.length > 2 && <span className="text-[10.5px] text-[var(--text-muted)]">+{ids.length - 2}</span>}
          </div>
        );
      }

      case 'lookup':
      case 'rollup':
      case 'formula':
      case 'auto_number': {
        const displayVal =
          field.type === 'formula' && (val === undefined || val === null) && field.config?.expression
            ? evaluateBaseFormulaClient(field.config.expression, rec.values, fields)
            : field.type === 'auto_number' && (val === undefined || val === null)
              ? rec.auto_number ?? ''
              : val;
        const formatted =
          typeof displayVal === 'number' && field.type !== 'auto_number'
            ? formatNumber(displayVal)
            : String(displayVal ?? '');
        const isErr = typeof displayVal === 'string' && displayVal.startsWith('#');
        return (
          <span
            className={`text-[12px] font-medium tabular-nums truncate ${
              isErr
                ? 'text-rose-600 dark:text-rose-400 font-bold'
                : field.type === 'auto_number'
                  ? 'font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--text-secondary)]'
                  : 'text-[#0052FF]'
            }`}
          >
            {formatted}
          </span>
        );
      }

      case 'barcode':
      case 'phone':
      case 'email':
      case 'location':
      case 'text':
      default: {
        if (isEditing) {
          const origStr = val !== undefined && val !== null ? String(val) : '';
          const commitStr = (nextStr: string) => {
            if (nextStr !== origStr) onCellChange(rec.id, field.id, nextStr);
          };
          return (
            <input
              type={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text'}
              autoFocus
              defaultValue={origStr}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (cancelEditRef.current) {
                  cancelEditRef.current = false;
                  return;
                }
                commitStr(e.target.value);
                setActiveEditor(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  setActiveEditor(null);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitStr(e.currentTarget.value);
                  moveEditor(rec.id, field.id, 'nextRow');
                } else if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditRef.current = true;
                  commitStr(e.currentTarget.value);
                  moveEditor(rec.id, field.id, e.shiftKey ? 'prevCol' : 'nextCol');
                }
              }}
              className="w-full px-1.5 py-0.5 text-[12.5px] bg-[var(--bg-surface-1)] border border-[#0052FF] rounded focus:outline-none"
            />
          );
        }
        return (
          <span
            className={`text-[12.5px] truncate ${
              field.type === 'barcode'
                ? 'font-mono text-[11.5px] bg-[var(--bg-surface-2)] px-1.5 py-0.5 rounded text-[var(--text-secondary)]'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {val !== undefined && val !== null ? String(val) : ''}
          </span>
        );
      }
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[var(--bg-surface-1)] relative">
      {/* Hidden OS file picker for attachment cells */}
      <input
        ref={fileInputRef}
        type="file"
        onChange={handleAttachmentFilePicked}
        className="hidden"
      />

      <div
        ref={gridScrollRef}
        className="flex-1 overflow-auto relative"
        onClick={() => {
          setColMenu(null);
          setActiveEditor(null);
        }}
      >
        <table className="border-separate border-spacing-0 table-fixed w-max text-[13px]">
          <colgroup>
            <col style={{ width: 36 }} />
            <col style={{ width: 36 }} />
            {visibleFields.map((f) => (
              <col key={f.id} style={{ width: f.width || 160 }} />
            ))}
            <col style={{ width: 44 }} />
            <col style={{ width: 38 }} />
          </colgroup>
          <thead className="sticky top-0 z-20 bg-[var(--bg-surface-2)] select-none">
            <tr className="h-9">
              {/* Checkbox Column */}
              <th
                style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                className="sticky left-0 z-30 bg-[var(--bg-surface-2)] border-r border-b border-[var(--border-hairline)] text-center"
              >
                <input
                  type="checkbox"
                  checked={records.length > 0 && selectedIds.length === records.length}
                  onChange={onToggleSelectAll}
                  className="rounded border-[var(--border-strong)] text-[#0052FF] cursor-pointer"
                />
              </th>
              {/* Row Index / Expand Column */}
              <th
                style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                className="sticky left-[36px] z-30 bg-[var(--bg-surface-2)] border-r border-b border-[var(--border-hairline)] text-center text-[11px] font-medium text-[var(--text-muted)]"
              >
                #
              </th>

              {visibleFields.map((field, idx) => {
                const isFrozen = idx < frozenCount;
                const isLastFrozen = isFrozen && idx === frozenCount - 1;
                const width = field.width || 160;
                return (
                  <th
                    key={field.id}
                    data-testid={`col-header-${field.id}`}
                    style={{
                      width,
                      minWidth: width,
                      maxWidth: width,
                      ...(isFrozen ? { left: stickyLeftOffsets[idx] } : {}),
                    }}
                    onClick={(e) => handleOpenColMenu(e, field, idx)}
                    onContextMenu={(e) => handleOpenColMenu(e, field, idx)}
                    className={`relative group/th px-2.5 text-left font-medium text-[var(--text-secondary)] border-b ${
                      isLastFrozen
                        ? 'border-r-2 border-r-[var(--border-strong)] border-b-slate-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]'
                        : 'border-r border-[var(--border-hairline)]'
                    } ${isFrozen ? 'sticky z-30 bg-[var(--bg-surface-2)]' : 'bg-[var(--bg-surface-2)]'} hover:bg-[var(--bg-surface-2)] cursor-pointer transition-colors`}
                    title={field.description || field.name}
                  >
                    <div className="flex items-center justify-between gap-1.5 min-w-0">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <FieldTypeIcon type={field.type} className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate text-[12.5px] font-medium text-[var(--text-secondary)]">{field.name}</span>
                      </span>
                      <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] opacity-0 group-hover/th:opacity-100 shrink-0" />
                    </div>

                    {/* Resize Handle */}
                    <div
                      onMouseDown={(e) => handleStartResize(e, field)}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize hover:bg-[#0052FF]/70 transition-colors"
                      title={t('grid.resizeColumnTitle')}
                    />
                  </th>
                );
              })}

              {/* Sticky Right Add Field (+) Column */}
              <th
                style={{ width: 44, minWidth: 44, maxWidth: 44 }}
                className="sticky right-0 z-30 bg-[var(--bg-surface-2)] border-l border-r border-b border-[var(--border-hairline)] text-center shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.06)]"
              >
                <button
                  type="button"
                  data-testid="grid-add-field-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setColMenu(null);
                    setActiveEditor(null);
                    onOpenAddField((e.currentTarget as HTMLElement).getBoundingClientRect());
                  }}
                  className="w-7 h-7 mx-auto rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[#0052FF] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                  title={t('grid.addFieldTitle')}
                >
                  <Plus className="w-4 h-4" />
                </button>
              </th>
              <th
                style={{ width: 38, minWidth: 38, maxWidth: 38 }}
                className="bg-[var(--bg-surface-2)] border-b border-[var(--border-hairline)]"
              />
            </tr>
          </thead>

          <tbody>
            {(() => {
              const renderGridRow = (rec: BaseRecord, rowIdx: number) => {
                const bg = rowBgClass(rec);
                const activePeer = remotePeers.find((p) => p.activeId === rec.id);
                const stickyCellBg = bg ? bg.replace('/75', '') : 'bg-[var(--bg-surface-1)] group-hover/row:bg-[var(--bg-surface-2)]';
                return (
                  <tr
                    key={rec.id}
                    onMouseDown={() => onFocusRecord?.(rec)}
                    style={activePeer ? { boxShadow: `inset 3px 0 0 ${activePeer.color}` } : undefined}
                    title={activePeer ? t('grid.peerActiveTitle', { name: activePeer.name }) : undefined}
                    className={`group/row ${rowHeightClass} ${bg || 'bg-[var(--bg-surface-1)] hover:bg-[var(--accent-soft)]/30'} transition-colors`}
                  >
                      <td
                        style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                        className={`sticky left-0 z-10 border-r border-b border-[var(--border-hairline)] text-center ${stickyCellBg}`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(rec.id)}
                          onChange={() => onToggleSelect(rec.id)}
                          className="rounded border-[var(--border-strong)] text-[#0052FF] cursor-pointer"
                        />
                      </td>

                      <td
                        style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                        className={`sticky left-[36px] z-10 border-r border-b border-[var(--border-hairline)] text-center text-[11px] text-[var(--text-muted)] tabular-nums ${stickyCellBg}`}
                      >
                        <button
                          type="button"
                          data-testid={`row-expand-${rec.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenRecordDrawer(rec);
                          }}
                          className="w-full h-full flex items-center justify-center hover:text-[#0052FF] cursor-pointer"
                          title={t('grid.expandRecordTitle')}
                        >
                          <span className="group-hover/row:hidden">{rowIdx + 1}</span>
                          <Maximize2 className="w-3 h-3 hidden group-hover/row:inline" />
                        </button>
                      </td>

                      {visibleFields.map((field, idx) => {
                        const isFrozen = idx < frozenCount;
                        const isLastFrozen = isFrozen && idx === frozenCount - 1;
                        const width = field.width || 160;
                        const isReadOnly =
                          field.type === 'lookup' ||
                          field.type === 'rollup' ||
                          field.type === 'formula' ||
                          field.type === 'auto_number' ||
                          field.type === 'created_by' ||
                          field.type === 'updated_by' ||
                          field.type === 'created_at' ||
                          field.type === 'updated_at';
                        return (
                          <td
                            key={field.id}
                            data-base-cell={`${rec.id}:${field.id}`}
                            data-testid={`base-cell-${rowIdx}-${idx}`}
                            style={{
                              width,
                              minWidth: width,
                              maxWidth: width,
                              ...(isFrozen ? { left: stickyLeftOffsets[idx] } : {}),
                            }}
                            onClick={(e) => {
                              if (isReadOnly || field.type === 'checkbox' || field.type === 'rating' || field.type === 'signature' || field.type === 'attachment') {
                                return;
                              }
                              openCellEditor(e, rec.id, field.id);
                            }}
                            className={`group/cell px-2.5 border-b overflow-hidden ${
                              isLastFrozen ? 'border-r-2 border-r-[var(--border-strong)] border-b-slate-200/80' : 'border-r border-[var(--border-hairline)]'
                            } ${isFrozen ? `sticky z-10 ${stickyCellBg}` : ''} ${
                              !isReadOnly ? 'cursor-pointer' : ''
                            }`}
                          >
                            {renderCellContent(rec, field)}
                          </td>
                        );
                      })}

                      <td className="border-r border-b border-[var(--border-hairline)]" />
                      <td className="border-b border-[var(--border-hairline)] text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteRecord(rec.id);
                          }}
                          className="p-1 rounded text-slate-300 hover:text-red-500 opacity-0 group-hover/row:opacity-100 transition-opacity cursor-pointer"
                          title={t('grid.deleteRecordTitle')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
              };

              if (isVirtualGrid) {
                const vItems = rowVirtualizer.getVirtualItems();
                const topPad = vItems.length > 0 ? vItems[0].start : 0;
                const bottomPad =
                  vItems.length > 0
                    ? Math.max(0, rowVirtualizer.getTotalSize() - vItems[vItems.length - 1].end)
                    : 0;
                return (
                  <>
                    {topPad > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={visibleFields.length + 4} style={{ height: topPad, padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {vItems.map((vi) => renderGridRow(flatGroupedRecords[vi.index], vi.index))}
                    {bottomPad > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={visibleFields.length + 4} style={{ height: bottomPad, padding: 0, border: 0 }} />
                      </tr>
                    )}
                  </>
                );
              }

              return groupedRecords.map((grp) => (
                <React.Fragment key={grp.groupKey || '__all__'}>
                  {grp.groupKey && (
                    <tr className="bg-[var(--bg-surface-2)]">
                      <td colSpan={visibleFields.length + 4} className="px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] border-t border-b border-[var(--border-hairline)] bg-[var(--bg-surface-2)]">
                        {grp.groupKey} <span className="text-[var(--text-muted)] font-normal ml-1">({grp.items.length})</span>
                      </td>
                    </tr>
                  )}
                  {grp.items.map((rec, rowIdx) => renderGridRow(rec, rowIdx))}
                </React.Fragment>
              ));
            })()}

            {/* Inline Quick-Add Record Row */}
            <tr className="h-9 bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-2)]">
              <td
                style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                className="sticky left-0 z-10 bg-[var(--bg-surface-1)] border-r border-b border-[var(--border-hairline)]"
              />
              <td
                style={{ width: 36, minWidth: 36, maxWidth: 36 }}
                onClick={onAddRecordInline}
                className="sticky left-[36px] z-10 bg-[var(--bg-surface-1)] border-r border-b border-[var(--border-hairline)] text-center text-[var(--text-muted)] hover:text-[#0052FF] cursor-pointer"
                title={t('grid.addRecord')}
              >
                <Plus className="w-3.5 h-3.5 mx-auto" />
              </td>
              <td colSpan={visibleFields.length + 2} className="px-2.5 border-b border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={onAddRecordInline}
                  className="text-xs text-[var(--text-muted)] hover:text-[#0052FF] font-medium flex items-center gap-1 cursor-pointer"
                >
                  <span>{t('grid.addRecord')}</span>
                </button>
              </td>
            </tr>
          </tbody>

          {/* Bottom Summary Footer */}
          <tfoot className="sticky bottom-0 z-20 bg-[var(--bg-surface-2)] text-[12px] text-[var(--text-secondary)]">
            <tr className="h-8">
              <td
                colSpan={2}
                style={{ width: 72, minWidth: 72, maxWidth: 72 }}
                className="sticky left-0 z-30 bg-[var(--bg-surface-2)] border-t border-r border-b border-[var(--border-hairline)] px-2 text-center font-medium text-[var(--text-muted)]"
              >
                Σ
              </td>
              {visibleFields.map((field, idx) => {
                const isFrozen = idx < frozenCount;
                const countLabel = t('grid.recordCount', { count: records.length });
                const summaryText = idx === 0 && !summaryByField[field.id] ? countLabel : summaryByField[field.id] || '';
                return (
                  <td
                    key={field.id}
                    style={isFrozen ? { left: stickyLeftOffsets[idx] } : undefined}
                    className={`px-2.5 border-t border-r border-b border-[var(--border-hairline)] truncate tabular-nums bg-[var(--bg-surface-2)] ${
                      isFrozen ? 'sticky z-30' : ''
                    } ${field.type === 'currency_vnd' || field.type === 'number' || field.type === 'progress' ? 'text-right font-medium text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`}
                  >
                    {idx === 0 && summaryByField[field.id] ? `${countLabel} · ${summaryText}` : summaryText}
                  </td>
                );
              })}
              <td colSpan={2} className="border-t border-b border-[var(--border-hairline)] bg-[var(--bg-surface-2)]" />
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Custom Floating Cell Editor Popover (for Single/Multi Select, Person, URL, Link Record) */}
      {activeEditor && activeEditorRecord && activeEditorField && (
        <FloatingCellEditor
          editor={activeEditor}
          record={activeEditorRecord}
          field={activeEditorField}
          users={users}
          linkedCandidates={activeEditorField.linkedTableId ? linkedRecordsByTable[activeEditorField.linkedTableId] || [] : []}
          onChange={(nextVal) => onCellChange(activeEditorRecord.id, activeEditorField.id, nextVal)}
          onClose={() => setActiveEditor(null)}
        />
      )}

      {/* 14-Item Enterprise Column Header Context Menu */}
      {colMenu && (
        <div
          data-testid="col-context-menu"
          style={{ left: colMenu.left, top: colMenu.top }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-[250px] max-h-[82vh] overflow-y-auto bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-2xl py-1.5 text-[12.5px] text-[var(--text-secondary)] select-none"
        >
          <button
            type="button"
            data-testid="col-menu-edit"
            onClick={() => {
              const target = document.querySelector(`[data-testid="col-header-${colMenu.field.id}"]`);
              const rect = target ? target.getBoundingClientRect() : new DOMRect(colMenu.left, colMenu.top, 160, 36);
              setColMenu(null);
              onEditField(colMenu.field, rect, false);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <Edit3 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.editField')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = document.querySelector(`[data-testid="col-header-${colMenu.field.id}"]`);
              const rect = target ? target.getBoundingClientRect() : new DOMRect(colMenu.left, colMenu.top, 160, 36);
              setColMenu(null);
              onEditField(colMenu.field, rect, true);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.editDesc')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onOpenColorRuleForField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <PaintBucket className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.colorRule')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const f = colMenu.field;
              setColMenu(null);
              onDuplicateField(f);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.duplicateField')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onHideField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <EyeOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.hideField')}</span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            onClick={() => {
              const f = colMenu.field;
              setColMenu(null);
              onQuickRemindFieldChange(f);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center justify-between gap-2 text-left"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <BellRing className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span className="truncate">{t('grid.colMenu.remindOnChange', { name: colMenu.field.name })}</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-semibold shrink-0">
              {t('grid.colMenu.newBadge')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onGroupByField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.groupField')}</span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            onClick={() => {
              const target = document.querySelector(`[data-testid="col-header-${colMenu.field.id}"]`);
              const rect = target ? target.getBoundingClientRect() : new DOMRect(colMenu.left, colMenu.top, 160, 36);
              const fullIdx = fields.findIndex((f) => f.id === colMenu.field.id);
              setColMenu(null);
              onOpenAddField(rect, Math.max(0, fullIdx));
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.insertLeft')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = document.querySelector(`[data-testid="col-header-${colMenu.field.id}"]`);
              const rect = target ? target.getBoundingClientRect() : new DOMRect(colMenu.left, colMenu.top, 160, 36);
              const fullIdx = fields.findIndex((f) => f.id === colMenu.field.id);
              setColMenu(null);
              onOpenAddField(rect, fullIdx >= 0 ? fullIdx + 1 : undefined);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <ArrowRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.insertRight')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const idx = colMenu.visibleIndex;
              setColMenu(null);
              onFreezeToField(idx + 1);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <PanelLeft className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>
              {frozenCount === colMenu.visibleIndex + 1 ? t('grid.colMenu.unfreeze') : t('grid.colMenu.freezeTo')}
            </span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onSortField(fid, 'asc');
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <ArrowDownAZ className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.sortAsc')}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onSortField(fid, 'desc');
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <ArrowUpZA className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>{t('grid.colMenu.sortDesc')}</span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onGroupByField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <List className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="truncate">{t('grid.colMenu.groupBy', { name: colMenu.field.name })}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onFilterByField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-[var(--bg-surface-2)] flex items-center gap-2.5 text-left"
          >
            <Filter className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="truncate">{t('grid.colMenu.filterBy', { name: colMenu.field.name })}</span>
          </button>

          <div className="my-1 border-t border-[var(--border-hairline)]" />

          <button
            type="button"
            data-testid="col-menu-delete"
            disabled={fields.length <= 1}
            onClick={() => {
              const fid = colMenu.field.id;
              setColMenu(null);
              onDeleteField(fid);
            }}
            className="w-full px-3 py-1.5 hover:bg-red-50 text-red-600 disabled:opacity-40 flex items-center gap-2.5 text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('grid.colMenu.deleteField')}</span>
          </button>
        </div>
      )}

      {/* Signature Canvas Modal */}
      {signatureTarget && (
        <SignatureModal
          initialDataUrl={signatureTarget.current}
          onClose={() => setSignatureTarget(null)}
          onSave={(dataUrl) => {
            onCellChange(signatureTarget.recordId, signatureTarget.fieldId, dataUrl);
            setSignatureTarget(null);
          }}
        />
      )}
    </div>
  );
}

function FloatingCellEditor({
  editor,
  record,
  field,
  users,
  linkedCandidates,
  onChange,
  onClose,
}: {
  editor: ActiveEditor;
  record: BaseRecord;
  field: BaseField;
  users: User[];
  linkedCandidates: { id: string; title: string }[];
  onChange: (val: any) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('baseExtra');
  const val = record.values[field.id];
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const left = Math.max(8, Math.min(editor.rect.left, vw - 260));
  const top = Math.max(8, Math.min(editor.rect.bottom + 2, vh - 260));

  const [urlInput, setUrlInput] = useState<string>(
    typeof val === 'object' && val ? val.url || '' : typeof val === 'string' ? val : '',
  );
  const [textInput, setTextInput] = useState<string>(
    typeof val === 'object' && val ? val.text || '' : '',
  );

  if (field.type === 'single_select') {
    const opts = field.options || [];
    return (
      <div
        data-testid="cell-select-popover"
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-50 w-52 max-h-64 overflow-y-auto bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-xl p-1.5 space-y-1 text-xs"
      >
        {opts.map((opt) => {
          const pill = getPillStyle(opt);
          return (
            <button
              key={opt}
              type="button"
              onClick={() => {
                onChange(opt);
                onClose();
              }}
              className="w-full px-2 py-1 rounded-lg hover:bg-[var(--bg-surface-2)] flex items-center justify-between text-left"
            >
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${pill.bg} ${pill.text} ${pill.border}`}>
                {opt}
              </span>
              {val === opt && <Check className="w-3.5 h-3.5 text-[#0052FF]" />}
            </button>
          );
        })}
        {val && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              onClose();
            }}
            className="w-full px-2 py-1 rounded-lg hover:bg-[var(--bg-surface-2)] text-[var(--text-muted)] text-left"
          >
            {t('grid.editor.clearSelection')}
          </button>
        )}
      </div>
    );
  }

  if (field.type === 'multi_select') {
    const current: string[] = Array.isArray(val) ? val : [];
    const opts = field.options || [];
    return (
      <div
        data-testid="cell-multiselect-popover"
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-50 w-56 max-h-64 overflow-y-auto bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-xl p-1.5 space-y-1 text-xs"
      >
        {opts.map((opt) => {
          const checked = current.includes(opt);
          const pill = getPillStyle(opt);
          return (
            <button
              key={opt}
              type="button"
              onClick={() => {
                const next = checked ? current.filter((x) => x !== opt) : [...current, opt];
                onChange(next);
              }}
              className="w-full px-2 py-1 rounded-lg hover:bg-[var(--bg-surface-2)] flex items-center justify-between text-left"
            >
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${pill.bg} ${pill.text} ${pill.border}`}>
                {opt}
              </span>
              {checked && <Check className="w-3.5 h-3.5 text-[#0052FF]" />}
            </button>
          );
        })}
      </div>
    );
  }

  if (field.type === 'person') {
    return (
      <div
        data-testid="cell-person-popover"
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-50 w-56 max-h-64 overflow-y-auto bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-xl p-1.5 space-y-1 text-xs"
      >
        {users.map((u) => (
          <button
            key={u.id}
            type="button"
            onClick={() => {
              onChange(u.id);
              onClose();
            }}
            className="w-full px-2 py-1.5 rounded-lg hover:bg-[var(--bg-surface-2)] flex items-center justify-between gap-2 text-left"
          >
            <span className="flex items-center gap-2 min-w-0">
              <span
                className="w-5 h-5 rounded-full text-white text-[10px] font-bold flex items-center justify-center shrink-0"
                style={{ backgroundColor: u.avatar_color || '#0052FF' }}
              >
                {u.avatar_initials || u.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate text-[var(--text-primary)]">{u.name}</span>
            </span>
            {val === u.id && <Check className="w-3.5 h-3.5 text-[#0052FF]" />}
          </button>
        ))}
        {val && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              onClose();
            }}
            className="w-full px-2 py-1 rounded-lg hover:bg-[var(--bg-surface-2)] text-[var(--text-muted)] text-left"
          >
            {t('grid.editor.clearPerson')}
          </button>
        )}
      </div>
    );
  }

  if (field.type === 'url') {
    return (
      <div
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-50 w-64 bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-xl p-3 space-y-2 text-xs"
      >
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-[var(--text-muted)]">{t('grid.editor.urlLabel')}</label>
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://..."
            autoFocus
            className="w-full px-2.5 py-1.5 border border-[var(--border-hairline)] rounded-lg focus:outline-none focus:border-[#0052FF]"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-[var(--text-muted)]">{t('grid.editor.urlTextLabel')}</label>
          <input
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={t('grid.editor.urlTextPlaceholder')}
            className="w-full px-2.5 py-1.5 border border-[var(--border-hairline)] rounded-lg focus:outline-none focus:border-[#0052FF]"
          />
        </div>
        <div className="flex justify-end gap-1.5 pt-1">
          <button type="button" onClick={onClose} className="px-2.5 py-1 rounded border border-[var(--border-hairline)] text-[var(--text-secondary)]">
            {t('grid.editor.cancel')}
          </button>
          <button
            type="button"
            onClick={() => {
              onChange(urlInput.trim() || textInput.trim() ? { url: urlInput.trim(), text: textInput.trim() } : null);
              onClose();
            }}
            className="px-2.5 py-1 rounded bg-[#0052FF] text-white font-medium"
          >
            {t('grid.editor.save')}
          </button>
        </div>
      </div>
    );
  }

  if (field.type === 'link_record') {
    const selected: string[] = Array.isArray(val) ? val : [];
    return (
      <div
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        className="fixed z-50 w-64 max-h-64 overflow-y-auto bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-xl p-2 space-y-1 text-xs"
      >
        <div className="px-1.5 py-1 text-[11px] font-semibold text-[var(--text-muted)]">{t('grid.editor.linkTitle')}</div>
        {linkedCandidates.length === 0 ? (
          <div className="px-2 py-3 text-[var(--text-muted)] text-center">{t('grid.editor.linkEmpty')}</div>
        ) : (
          linkedCandidates.map((cand) => {
            const checked = selected.includes(cand.id);
            return (
              <button
                key={cand.id}
                type="button"
                onClick={() => {
                  const next = checked ? selected.filter((x) => x !== cand.id) : [...selected, cand.id];
                  onChange(next);
                }}
                className="w-full px-2 py-1.5 rounded-lg hover:bg-[var(--bg-surface-2)] flex items-center justify-between gap-2 text-left"
              >
                <span className="truncate text-[var(--text-primary)]">{cand.title}</span>
                {checked && <Check className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />}
              </button>
            );
          })
        )}
      </div>
    );
  }

  return null;
}

function SignatureModal({
  initialDataUrl,
  onClose,
  onSave,
}: {
  initialDataUrl?: string;
  onClose: () => void;
  onSave: (dataUrl: string) => void;
}) {
  const { t } = useTranslation('baseExtra');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (initialDataUrl && initialDataUrl.startsWith('data:image')) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0);
      img.src = initialDataUrl;
    }
  }, [initialDataUrl]);

  const getPos = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md bg-[var(--bg-surface-1)] rounded-2xl border border-[var(--border-hairline)] shadow-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{t('grid.signatureModal.title')}</h3>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-surface-2)] text-[var(--text-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>
        <canvas
          ref={canvasRef}
          width={400}
          height={160}
          onMouseDown={(e) => {
            const ctx = canvasRef.current?.getContext('2d');
            if (!ctx) return;
            drawingRef.current = true;
            const { x, y } = getPos(e);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 2.2;
            ctx.lineCap = 'round';
          }}
          onMouseMove={(e) => {
            if (!drawingRef.current) return;
            const ctx = canvasRef.current?.getContext('2d');
            if (!ctx) return;
            const { x, y } = getPos(e);
            ctx.lineTo(x, y);
            ctx.stroke();
          }}
          onMouseUp={() => {
            drawingRef.current = false;
          }}
          onMouseLeave={() => {
            drawingRef.current = false;
          }}
          className="w-full h-40 border border-[var(--border-hairline)] rounded-xl bg-[var(--bg-surface-1)] cursor-crosshair touch-none"
        />
        <div className="flex items-center justify-between">
          <button type="button" onClick={clearCanvas} className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]">
            {t('grid.signatureModal.clear')}
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--text-secondary)]">
              {t('grid.signatureModal.cancel')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (canvasRef.current) {
                  onSave(canvasRef.current.toDataURL('image/png'));
                }
              }}
              className="px-3.5 py-1.5 rounded-lg bg-[#0052FF] text-white text-xs font-medium"
            >
              {t('grid.signatureModal.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
