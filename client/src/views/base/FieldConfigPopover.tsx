import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Barcode,
  Calculator,
  Calendar,
  CalendarClock,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronRight,
  CircleDot,
  DollarSign,
  Gauge,
  GitCompare,
  Hash,
  Info,
  Link2,
  ListChecks,
  ListOrdered,
  Mail,
  MapPin,
  Paperclip,
  PenTool,
  Phone,
  Plus,
  Search,
  SearchCheck,
  Sigma,
  Star,
  Trash2,
  Type,
  User,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type { BaseField, BaseFieldType, BaseTable, User as OrgUser } from '../../types';
import { BASE_FIELD_META_MAP, BASE_FIELD_TYPES, getPillStyle } from './baseFieldMeta';

export function FieldTypeIcon({ type, className = 'w-3.5 h-3.5' }: { type: BaseFieldType; className?: string }) {
  const iconName = BASE_FIELD_META_MAP[type]?.iconName || 'Type';
  switch (iconName) {
    case 'Type':
      return <Type className={className} />;
    case 'CircleDot':
      return <CircleDot className={className} />;
    case 'ListChecks':
      return <ListChecks className={className} />;
    case 'User':
      return <User className={className} />;
    case 'Calendar':
      return <Calendar className={className} />;
    case 'Paperclip':
      return <Paperclip className={className} />;
    case 'Hash':
      return <Hash className={className} />;
    case 'CheckSquare':
      return <CheckSquare className={className} />;
    case 'Link2':
      return <Link2 className={className} />;
    case 'Phone':
      return <Phone className={className} />;
    case 'Mail':
      return <Mail className={className} />;
    case 'MapPin':
      return <MapPin className={className} />;
    case 'Barcode':
      return <Barcode className={className} />;
    case 'PenTool':
      return <PenTool className={className} />;
    case 'Gauge':
      return <Gauge className={className} />;
    case 'DollarSign':
      return <DollarSign className={className} />;
    case 'Star':
      return <Star className={className} />;
    case 'GitCompare':
      return <GitCompare className={className} />;
    case 'SearchCheck':
      return <SearchCheck className={className} />;
    case 'Sigma':
      return <Sigma className={className} />;
    case 'Calculator':
      return <Calculator className={className} />;
    case 'ListOrdered':
      return <ListOrdered className={className} />;
    case 'UserPlus':
      return <UserPlus className={className} />;
    case 'UserCheck':
      return <UserCheck className={className} />;
    case 'CalendarPlus':
      return <CalendarPlus className={className} />;
    case 'CalendarClock':
      return <CalendarClock className={className} />;
    default:
      return <Type className={className} />;
  }
}

export interface FieldConfigPopoverProps {
  mode: 'create' | 'edit';
  initialField?: BaseField;
  anchorRect?: { left: number; top: number; bottom: number; right: number } | null;
  focusDescription?: boolean;
  baseTables: BaseTable[];
  currentTableId: string;
  users: OrgUser[];
  onClose: () => void;
  onConfirm: (fieldData: Omit<BaseField, 'id'> & { id?: string }) => void;
}

interface PickerEntry {
  key: string;
  type: BaseFieldType;
  label: string;
  group: 'basic' | 'advanced';
  bidirectional?: boolean;
  testId: string;
}

export function FieldConfigPopover({
  mode,
  initialField,
  anchorRect,
  focusDescription,
  baseTables,
  currentTableId,
  users,
  onClose,
  onConfirm,
}: FieldConfigPopoverProps) {
  const { t, i18n } = useTranslation('baseExtra');
  const [name, setName] = useState(initialField?.name || (mode === 'create' ? t('fieldConfig.defaultFieldName') : ''));
  const [type, setType] = useState<BaseFieldType>(initialField?.type || 'text');
  const [description, setDescription] = useState(initialField?.description || '');
  const [showDesc, setShowDesc] = useState(Boolean(focusDescription || initialField?.description));
  const [showTypePicker, setShowTypePicker] = useState(
    mode === 'create' && (typeof window === 'undefined' || window.innerWidth >= 720),
  );
  const [showShortcutHint, setShowShortcutHint] = useState(false);
  const [typeSearch, setTypeSearch] = useState('');

  // Select options
  const [options, setOptions] = useState<string[]>(() =>
    initialField?.options && initialField.options.length > 0
      ? initialField.options
      : [
          t('fieldConfig.defaultOptions.new'),
          t('fieldConfig.defaultOptions.inProgress'),
          t('fieldConfig.defaultOptions.done'),
        ],
  );
  const [newOption, setNewOption] = useState('');

  // Link record
  const currentTable = useMemo(() => baseTables.find((t) => t.id === currentTableId) || null, [baseTables, currentTableId]);
  const linkRecordFields = useMemo(
    () => (currentTable?.fields || []).filter((f) => f.type === 'link_record'),
    [currentTable],
  );
  const otherTables = useMemo(() => baseTables.filter((t) => t.id !== currentTableId), [baseTables, currentTableId]);
  const [linkedTableId, setLinkedTableId] = useState(
    initialField?.linkedTableId || otherTables[0]?.id || baseTables[0]?.id || '',
  );
  const [bidirectional, setBidirectional] = useState(initialField?.bidirectional ?? true);

  // Lookup / Rollup / Formula / Auto-number config
  const [cfgLinkFieldId, setCfgLinkFieldId] = useState(
    initialField?.config?.link_field_id || linkRecordFields[0]?.id || '',
  );
  const matchedLinkField = linkRecordFields.find((f) => f.id === cfgLinkFieldId);
  const [cfgTargetTableId, setCfgTargetTableId] = useState(
    initialField?.config?.target_table_id || matchedLinkField?.linkedTableId || otherTables[0]?.id || baseTables[0]?.id || '',
  );
  const targetTableObj = useMemo(
    () => baseTables.find((t) => t.id === cfgTargetTableId) || null,
    [baseTables, cfgTargetTableId],
  );
  const [cfgTargetFieldId, setCfgTargetFieldId] = useState(
    initialField?.config?.target_field_id || targetTableObj?.fields?.[0]?.id || '',
  );
  const [cfgAgg, setCfgAgg] = useState<'sum' | 'avg' | 'count' | 'min' | 'max'>(
    initialField?.config?.agg || 'sum',
  );
  const [cfgFormulaExpr, setCfgFormulaExpr] = useState(initialField?.config?.expression || '');
  const [cfgAutoPrefix, setCfgAutoPrefix] = useState(initialField?.config?.prefix || '');

  // Default value
  const [defaultUrl, setDefaultUrl] = useState<string>(
    typeof initialField?.defaultValue === 'object' && initialField?.defaultValue?.url
      ? initialField.defaultValue.url
      : typeof initialField?.defaultValue === 'string' && initialField.type === 'url'
      ? initialField.defaultValue
      : '',
  );
  const [defaultUrlText, setDefaultUrlText] = useState<string>(
    typeof initialField?.defaultValue === 'object' && initialField?.defaultValue?.text
      ? initialField.defaultValue.text
      : '',
  );
  const [defaultScalar, setDefaultScalar] = useState<any>(
    initialField?.type === 'url' ? '' : initialField?.defaultValue ?? '',
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const pickerEntries = useMemo<PickerEntry[]>(() => {
    const entries: PickerEntry[] = [];
    for (const meta of BASE_FIELD_TYPES) {
      if (meta.type === 'link_record') {
        entries.push({
          key: 'link_record_bi',
          type: 'link_record',
          label: t('fieldConfig.linkBidirectional'),
          group: 'advanced',
          bidirectional: true,
          testId: 'field-type-opt-link_record-bi',
        });
        entries.push({
          key: 'link_record_uni',
          type: 'link_record',
          label: t('fieldConfig.linkUnidirectional'),
          group: 'advanced',
          bidirectional: false,
          testId: 'field-type-opt-link_record',
        });
      } else {
        entries.push({
          key: meta.type,
          type: meta.type,
          label: meta.label,
          group: meta.group,
          testId: `field-type-opt-${meta.type}`,
        });
      }
    }
    const q = typeSearch.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.label.toLowerCase().includes(q) || e.type.toLowerCase().includes(q));
  }, [typeSearch, t, i18n.language]);

  const basicEntries = pickerEntries.filter((e) => e.group === 'basic');
  const advancedEntries = pickerEntries.filter((e) => e.group === 'advanced');

  // Compute clamped viewport position
  const positionStyle = useMemo<React.CSSProperties>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    if (vw < 720) {
      return {
        position: 'fixed',
        left: '50%',
        top: 12,
        transform: 'translateX(-50%)',
        maxHeight: 'calc(100vh - 24px)',
        overflowY: 'auto',
        zIndex: 90,
      };
    }
    const totalExpectedWidth = showTypePicker ? 600 : 320;
    const rawLeft = anchorRect ? anchorRect.left : vw / 2 - 160;
    const rawTop = anchorRect ? anchorRect.bottom + 6 : 120;
    const left = Math.max(12, Math.min(rawLeft, vw - totalExpectedWidth - 16));
    const top = Math.max(12, Math.min(rawTop, vh - Math.min(460, vh - 24)));
    return {
      position: 'fixed',
      left,
      top,
      zIndex: 90,
    };
  }, [anchorRect, showTypePicker]);

  const activeTypeLabel =
    type === 'link_record'
      ? bidirectional
        ? t('fieldConfig.linkBidirectional')
        : t('fieldConfig.linkUnidirectional')
      : BASE_FIELD_META_MAP[type]?.label || t('fieldMeta.text.label');

  const handleAddOption = () => {
    const val = newOption.trim();
    if (!val || options.includes(val)) return;
    setOptions((prev) => [...prev, val]);
    setNewOption('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim() || activeTypeLabel;
    let resolvedDefault: any = undefined;
    if (type === 'url') {
      if (defaultUrl.trim() || defaultUrlText.trim()) {
        resolvedDefault = { url: defaultUrl.trim(), text: defaultUrlText.trim() };
      }
    } else if (type === 'number' || type === 'currency_vnd' || type === 'progress' || type === 'rating') {
      if (defaultScalar !== '' && defaultScalar !== null && defaultScalar !== undefined) {
        resolvedDefault = Number(defaultScalar);
      }
    } else if (type === 'checkbox') {
      resolvedDefault = Boolean(defaultScalar);
    } else if (defaultScalar !== '' && defaultScalar !== null && defaultScalar !== undefined) {
      resolvedDefault = defaultScalar;
    }

    let resolvedConfig: BaseField['config'] | undefined = undefined;
    if (type === 'lookup' || type === 'rollup') {
      const linkFld = linkRecordFields.find((f) => f.id === cfgLinkFieldId);
      const tTableId = cfgTargetTableId || linkFld?.linkedTableId || '';
      resolvedConfig = {
        link_field_id: cfgLinkFieldId || undefined,
        target_table_id: tTableId || undefined,
        target_field_id: cfgTargetFieldId || undefined,
        ...(type === 'rollup' ? { agg: cfgAgg } : {}),
      };
    } else if (type === 'formula') {
      resolvedConfig = { expression: cfgFormulaExpr.trim() };
    } else if (type === 'auto_number') {
      resolvedConfig = cfgAutoPrefix.trim() ? { prefix: cfgAutoPrefix.trim() } : {};
    }

    onConfirm({
      id: initialField?.id,
      name: cleanName,
      type,
      width: initialField?.width || (type === 'text' ? 220 : type === 'attachment' ? 180 : 160),
      description: description.trim() || undefined,
      options: type === 'single_select' || type === 'multi_select' ? options : undefined,
      linkedTableId: type === 'link_record' ? linkedTableId : undefined,
      bidirectional: type === 'link_record' ? bidirectional : undefined,
      config: resolvedConfig,
      defaultValue: resolvedDefault,
    });
  };

  return (
    <div ref={rootRef} style={positionStyle} className="flex flex-col sm:flex-row items-start gap-2 max-w-[calc(100vw-24px)]">
      {/* Left Config Pane */}
      <form
        onSubmit={handleSubmit}
        data-testid="field-config-popover"
        className="w-[calc(100vw-24px)] sm:w-[310px] max-h-[calc(100vh-28px)] flex flex-col overflow-hidden bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-2xl p-3.5 text-xs text-[var(--text-secondary)]"
      >
        <div className="flex items-center justify-between gap-2 pb-2.5 shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {mode === 'create' ? t('fieldConfig.createTitle') : t('fieldConfig.editTitle')}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            title={t('fieldConfig.close')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-3 pr-0.5">

        <input
          type="text"
          data-testid="field-config-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('fieldConfig.namePlaceholder')}
          autoFocus
          className="w-full px-2.5 py-2 rounded-lg border border-[#0052FF] bg-[var(--bg-surface-1)] text-[13px] font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[#0052FF]/20"
        />

        {/* Optional field description */}
        {showDesc ? (
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[var(--text-muted)]">{t('fieldConfig.descLabel')}</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('fieldConfig.descPlaceholder')}
              className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs focus:outline-none focus:border-[#0052FF] resize-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowDesc(true)}
            className="text-[11px] text-[var(--text-muted)] hover:text-[#0052FF] flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> {t('fieldConfig.addDesc')}
          </button>
        )}

        {/* Field Type Trigger */}
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-[var(--text-secondary)]">{t('fieldConfig.fieldTypeLabel')}</div>
          <div className="rounded-lg border border-[var(--border-hairline)] overflow-hidden divide-y divide-[var(--border-hairline)]">
            <button
              type="button"
              data-testid="field-type-trigger"
              onClick={() => setShowTypePicker((v) => !v)}
              className="w-full px-2.5 py-2 bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-2)] flex items-center justify-between text-left transition-colors"
            >
              <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                <FieldTypeIcon type={type} className="w-4 h-4 text-[var(--text-secondary)]" />
                <span>{activeTypeLabel}</span>
              </span>
              <ChevronRight className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${showTypePicker ? 'rotate-90 sm:rotate-0 text-[#0052FF]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowShortcutHint((v) => !v)}
              className="w-full px-2.5 py-2 bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-2)] flex items-center justify-between text-left text-[11px] text-[var(--text-muted)]"
            >
              <span className="flex items-center gap-1.5">
                <span>{t('fieldConfig.shortcutsToggle')}</span>
                <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
          {showShortcutHint && (
            <div className="px-2.5 py-2 rounded-lg bg-blue-50/70 border border-blue-100 text-[11px] text-blue-800 space-y-0.5">
              <div>{t('fieldConfig.shortcut1')}</div>
              <div>{t('fieldConfig.shortcut2')}</div>
              <div>{t('fieldConfig.shortcut3')}</div>
            </div>
          )}
        </div>

        {/* Dynamic Type-Specific Configuration & Default Value */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1 text-[12px] font-medium text-[var(--text-secondary)]">
            <span>{type === 'single_select' || type === 'multi_select' ? t('fieldConfig.selectOptionsTitle') : t('fieldConfig.defaultValueTitle')}</span>
            <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          </div>

          <div className="bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] rounded-lg p-2.5 space-y-2">
            {type === 'url' && (
              <>
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">{t('fieldConfig.urlLabel')}</label>
                  <input
                    type="text"
                    value={defaultUrl}
                    onChange={(e) => setDefaultUrl(e.target.value)}
                    placeholder={t('fieldConfig.urlPlaceholder')}
                    className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs focus:outline-none focus:border-[#0052FF]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">{t('fieldConfig.urlTextLabel')}</label>
                  <input
                    type="text"
                    value={defaultUrlText}
                    onChange={(e) => setDefaultUrlText(e.target.value)}
                    placeholder={t('fieldConfig.urlTextPlaceholder')}
                    className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs focus:outline-none focus:border-[#0052FF]"
                  />
                </div>
              </>
            )}

            {(type === 'single_select' || type === 'multi_select') && (
              <>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {options.map((opt) => {
                    const pill = getPillStyle(opt);
                    return (
                      <span
                        key={opt}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${pill.bg} ${pill.text} ${pill.border}`}
                      >
                        <span>{opt}</span>
                        <button
                          type="button"
                          onClick={() => setOptions((prev) => prev.filter((o) => o !== opt))}
                          className="hover:text-red-600"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    );
                  })}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newOption}
                    onChange={(e) => setNewOption(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddOption();
                      }
                    }}
                    placeholder={t('fieldConfig.addOptionPlaceholder')}
                    className="flex-1 px-2 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs focus:outline-none focus:border-[#0052FF]"
                  />
                  <button
                    type="button"
                    onClick={handleAddOption}
                    className="px-2 py-1 rounded bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-2)] text-[var(--text-secondary)] font-medium"
                  >
                    {t('fieldConfig.addOptionBtn')}
                  </button>
                </div>
              </>
            )}

            {type === 'link_record' && (
              <div className="space-y-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">{t('fieldConfig.linkedTableLabel')}</label>
                  <select
                    value={linkedTableId}
                    onChange={(e) => setLinkedTableId(e.target.value)}
                    className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
                  >
                    {baseTables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bidirectional}
                    onChange={(e) => setBidirectional(e.target.checked)}
                    className="rounded border-[var(--border-strong)] text-[#0052FF]"
                  />
                  <span>{t('fieldConfig.allowBidirectional')}</span>
                </label>
              </div>
            )}

            {(type === 'number' || type === 'currency_vnd' || type === 'progress') && (
              <div className="space-y-1">
                <label className="text-[11px] text-[var(--text-muted)]">
                  {type === 'currency_vnd'
                    ? t('fieldConfig.defaultCurrencyLabel')
                    : type === 'progress'
                    ? t('fieldConfig.defaultProgressLabel')
                    : t('fieldConfig.defaultNumberLabel')}
                </label>
                <input
                  type="number"
                  min={type === 'progress' ? 0 : undefined}
                  max={type === 'progress' ? 100 : undefined}
                  value={defaultScalar}
                  onChange={(e) => setDefaultScalar(e.target.value)}
                  placeholder={type === 'currency_vnd' ? t('fieldConfig.defaultCurrencyPlaceholder') : t('fieldConfig.defaultNumberPlaceholder')}
                  className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs tabular-nums focus:outline-none focus:border-[#0052FF]"
                />
              </div>
            )}

            {type === 'rating' && (
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setDefaultScalar(Number(defaultScalar) === star ? 0 : star)}
                    className="p-0.5"
                  >
                    <Star
                      className={`w-4 h-4 ${
                        star <= Number(defaultScalar || 0) ? 'fill-amber-400 text-amber-400' : 'text-slate-300'
                      }`}
                    />
                  </button>
                ))}
              </div>
            )}

            {type === 'checkbox' && (
              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(defaultScalar)}
                  onChange={(e) => setDefaultScalar(e.target.checked)}
                  className="rounded border-[var(--border-strong)] text-[#0052FF]"
                />
                <span>{t('fieldConfig.defaultCheckboxLabel')}</span>
              </label>
            )}

            {type === 'person' && (
              <select
                value={defaultScalar || ''}
                onChange={(e) => setDefaultScalar(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
              >
                <option value="">{t('fieldConfig.defaultPersonNone')}</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}

            {(type === 'text' || type === 'phone' || type === 'email' || type === 'location' || type === 'barcode' || type === 'date') && (
              <input
                type={type === 'date' ? 'date' : 'text'}
                value={defaultScalar || ''}
                onChange={(e) => setDefaultScalar(e.target.value)}
                placeholder={t('fieldConfig.defaultScalarPlaceholder')}
                className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs focus:outline-none focus:border-[#0052FF]"
              />
            )}

            {(type === 'lookup' || type === 'rollup') && (
              <div className="space-y-2">
                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">{t('fieldConfig.lookupLinkFieldLabel')}</label>
                  <select
                    value={cfgLinkFieldId}
                    onChange={(e) => {
                      const nextFid = e.target.value;
                      setCfgLinkFieldId(nextFid);
                      const lf = linkRecordFields.find((f) => f.id === nextFid);
                      if (lf?.linkedTableId) setCfgTargetTableId(lf.linkedTableId);
                    }}
                    className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
                  >
                    {linkRecordFields.length === 0 ? (
                      <option value="">{t('fieldConfig.lookupNoLinkField')}</option>
                    ) : (
                      linkRecordFields.map((lf) => (
                        <option key={lf.id} value={lf.id}>
                          {lf.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">{t('fieldConfig.lookupTargetTableLabel')}</label>
                  <select
                    value={cfgTargetTableId}
                    onChange={(e) => {
                      const tid = e.target.value;
                      setCfgTargetTableId(tid);
                      const tbl = baseTables.find((x) => x.id === tid);
                      setCfgTargetFieldId(tbl?.fields?.[0]?.id || '');
                    }}
                    className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
                  >
                    {baseTables.map((tb) => (
                      <option key={tb.id} value={tb.id}>
                        {tb.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">{t('fieldConfig.lookupTargetFieldLabel')}</label>
                  <select
                    value={cfgTargetFieldId}
                    onChange={(e) => setCfgTargetFieldId(e.target.value)}
                    className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
                  >
                    {(targetTableObj?.fields || []).map((tf) => (
                      <option key={tf.id} value={tf.id}>
                        {tf.name}
                      </option>
                    ))}
                  </select>
                </div>
                {type === 'rollup' && (
                  <div>
                    <label className="block text-[11px] text-[var(--text-muted)] mb-1">{t('fieldConfig.rollupAggLabel')}</label>
                    <select
                      value={cfgAgg}
                      onChange={(e) => setCfgAgg(e.target.value as 'sum' | 'avg' | 'count' | 'min' | 'max')}
                      className="w-full px-2 py-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs"
                    >
                      <option value="sum">{t('fieldConfig.rollupAgg.sum')}</option>
                      <option value="avg">{t('fieldConfig.rollupAgg.avg')}</option>
                      <option value="count">{t('fieldConfig.rollupAgg.count')}</option>
                      <option value="min">{t('fieldConfig.rollupAgg.min')}</option>
                      <option value="max">{t('fieldConfig.rollupAgg.max')}</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {type === 'formula' && (
              <div className="space-y-1.5">
                <label className="block text-[11px] text-[var(--text-muted)]">
                  {t('fieldConfig.formulaLabel')}
                </label>
                <textarea
                  rows={3}
                  value={cfgFormulaExpr}
                  onChange={(e) => setCfgFormulaExpr(e.target.value)}
                  placeholder={t('fieldConfig.formulaPlaceholder')}
                  className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs font-mono focus:outline-none focus:border-[#0052FF]"
                />
                {currentTable && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {(currentTable.fields || [])
                      .filter((cf) => cf.id !== initialField?.id)
                      .slice(0, 6)
                      .map((cf) => (
                        <button
                          key={cf.id}
                          type="button"
                          onClick={() => setCfgFormulaExpr((prev) => `${prev}{${cf.name}}`)}
                          className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] text-[10px] hover:border-[#0052FF] cursor-pointer"
                        >
                          +{cf.name}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}

            {type === 'auto_number' && (
              <div className="space-y-1">
                <label className="block text-[11px] text-[var(--text-muted)]">{t('fieldConfig.autoPrefixLabel')}</label>
                <input
                  value={cfgAutoPrefix}
                  onChange={(e) => setCfgAutoPrefix(e.target.value)}
                  placeholder={t('fieldConfig.autoPrefixPlaceholder')}
                  className="w-full px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] text-xs focus:outline-none focus:border-[#0052FF]"
                />
              </div>
            )}

            {(type === 'attachment' ||
              type === 'signature' ||
              type === 'created_by' ||
              type === 'updated_by' ||
              type === 'created_at' ||
              type === 'updated_at') && (
              <div className="text-[11px] text-[var(--text-muted)]">
                {BASE_FIELD_META_MAP[type]?.description || t('fieldConfig.autoManagedDesc')}
              </div>
            )}
          </div>
        </div>
        </div>

        {/* Pinned Footer Actions */}
        <div className="flex items-center justify-end gap-2 pt-2.5 mt-2 border-t border-[var(--border-hairline)] shrink-0 bg-[var(--bg-surface-1)]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-2)] text-xs font-medium text-[var(--text-secondary)]"
          >
            {t('fieldConfig.cancel')}
          </button>
          <button
            type="submit"
            data-testid="field-config-confirm"
            className="px-3.5 py-1.5 rounded-lg bg-[#0052FF] hover:bg-[#245ce0] text-white text-xs font-medium shadow-sm"
          >
            {t('fieldConfig.confirm')}
          </button>
        </div>
      </form>

      {/* Right Pop-Out Field Type Picker */}
      {showTypePicker && (
        <div
          data-testid="field-type-picker"
          className="w-[calc(100vw-24px)] sm:w-[270px] max-h-[calc(100vh-28px)] flex flex-col bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] rounded-xl shadow-2xl overflow-hidden text-xs"
        >
          <div className="p-2.5 border-b border-[var(--border-hairline)] flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <input
              type="text"
              data-testid="field-type-search"
              value={typeSearch}
              onChange={(e) => setTypeSearch(e.target.value)}
              placeholder={t('fieldConfig.searchPlaceholder')}
              className="w-full text-xs bg-transparent focus:outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            {typeSearch && (
              <button type="button" onClick={() => setTypeSearch('')} className="text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto max-h-[380px] p-1.5 space-y-1">
            {basicEntries.length > 0 && (
              <div>
                <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">{t('fieldConfig.groupBasic')}</div>
                {basicEntries.map((entry) => {
                  const selected = type === entry.type;
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      data-testid={entry.testId}
                      onClick={() => {
                        setType(entry.type);
                        if (mode === 'create' && (name === t('fieldConfig.defaultFieldName') || BASE_FIELD_TYPES.some((m) => m.label === name))) {
                          setName(entry.label);
                        }
                        if (typeof window !== 'undefined' && window.innerWidth < 720) {
                          setShowTypePicker(false);
                        }
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors ${
                        selected ? 'bg-blue-50 text-[#0052FF] font-medium' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <FieldTypeIcon type={entry.type} className={`w-4 h-4 shrink-0 ${selected ? 'text-[#0052FF]' : 'text-[var(--text-muted)]'}`} />
                        <span className="truncate">{entry.label}</span>
                      </span>
                      {selected && <Check className="w-3.5 h-3.5 shrink-0 text-[#0052FF]" />}
                    </button>
                  );
                })}
              </div>
            )}

            {advancedEntries.length > 0 && (
              <div className="pt-1">
                <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">{t('fieldConfig.groupAdvanced')}</div>
                {advancedEntries.map((entry) => {
                  const selected =
                    type === entry.type &&
                    (entry.type !== 'link_record' || bidirectional === Boolean(entry.bidirectional));
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      data-testid={entry.testId}
                      onClick={() => {
                        setType(entry.type);
                        if (entry.type === 'link_record') {
                          setBidirectional(Boolean(entry.bidirectional));
                        }
                        if (
                          mode === 'create' &&
                          (name === t('fieldConfig.defaultFieldName') ||
                            BASE_FIELD_TYPES.some((m) => m.label === name) ||
                            name === t('fieldConfig.linkBidirectional') ||
                            name === t('fieldConfig.linkUnidirectional'))
                        ) {
                          setName(entry.label);
                        }
                        if (typeof window !== 'undefined' && window.innerWidth < 720) {
                          setShowTypePicker(false);
                        }
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors ${
                        selected ? 'bg-blue-50 text-[#0052FF] font-medium' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <FieldTypeIcon type={entry.type} className={`w-4 h-4 shrink-0 ${selected ? 'text-[#0052FF]' : 'text-[var(--text-muted)]'}`} />
                        <span className="truncate">{entry.label}</span>
                      </span>
                      {selected && <Check className="w-3.5 h-3.5 shrink-0 text-[#0052FF]" />}
                    </button>
                  );
                })}
              </div>
            )}

            {basicEntries.length === 0 && advancedEntries.length === 0 && (
              <div className="px-3 py-6 text-center text-[var(--text-muted)]">{t('fieldConfig.noTypeMatch')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
