import i18next from '../../i18n';
import type { BaseFieldType } from '../../types';

export interface BaseFieldTypeMeta {
  type: BaseFieldType;
  label: string;
  group: 'basic' | 'advanced';
  iconName:
    | 'Type'
    | 'CircleDot'
    | 'ListChecks'
    | 'User'
    | 'Calendar'
    | 'Paperclip'
    | 'Hash'
    | 'CheckSquare'
    | 'Link2'
    | 'Phone'
    | 'Mail'
    | 'MapPin'
    | 'Barcode'
    | 'PenTool'
    | 'Gauge'
    | 'DollarSign'
    | 'Star'
    | 'GitCompare'
    | 'SearchCheck'
    | 'Sigma'
    | 'Calculator'
    | 'ListOrdered'
    | 'UserPlus'
    | 'UserCheck'
    | 'CalendarPlus'
    | 'CalendarClock';
  description: string;
}

const fieldMetaEntry = (
  type: BaseFieldType,
  group: 'basic' | 'advanced',
  iconName: BaseFieldTypeMeta['iconName'],
): BaseFieldTypeMeta => ({
  type,
  group,
  iconName,
  get label() {
    return i18next.t(`baseExtra:fieldMeta.${type}.label`);
  },
  get description() {
    return i18next.t(`baseExtra:fieldMeta.${type}.description`);
  },
});

export const BASE_FIELD_TYPES: BaseFieldTypeMeta[] = [
  fieldMetaEntry('text', 'basic', 'Type'),
  fieldMetaEntry('single_select', 'basic', 'CircleDot'),
  fieldMetaEntry('multi_select', 'basic', 'ListChecks'),
  fieldMetaEntry('person', 'basic', 'User'),
  fieldMetaEntry('date', 'basic', 'Calendar'),
  fieldMetaEntry('attachment', 'basic', 'Paperclip'),
  fieldMetaEntry('number', 'basic', 'Hash'),
  fieldMetaEntry('checkbox', 'basic', 'CheckSquare'),
  fieldMetaEntry('url', 'basic', 'Link2'),
  fieldMetaEntry('phone', 'basic', 'Phone'),
  fieldMetaEntry('email', 'basic', 'Mail'),
  fieldMetaEntry('location', 'basic', 'MapPin'),
  fieldMetaEntry('barcode', 'basic', 'Barcode'),
  fieldMetaEntry('signature', 'basic', 'PenTool'),
  fieldMetaEntry('progress', 'basic', 'Gauge'),
  fieldMetaEntry('currency_vnd', 'basic', 'DollarSign'),
  fieldMetaEntry('rating', 'basic', 'Star'),
  fieldMetaEntry('link_record', 'advanced', 'GitCompare'),
  fieldMetaEntry('lookup', 'advanced', 'SearchCheck'),
  fieldMetaEntry('rollup', 'advanced', 'Sigma'),
  fieldMetaEntry('formula', 'advanced', 'Calculator'),
  fieldMetaEntry('auto_number', 'advanced', 'ListOrdered'),
  fieldMetaEntry('created_by', 'advanced', 'UserPlus'),
  fieldMetaEntry('updated_by', 'advanced', 'UserCheck'),
  fieldMetaEntry('created_at', 'advanced', 'CalendarPlus'),
  fieldMetaEntry('updated_at', 'advanced', 'CalendarClock'),
];

export const BASE_FIELD_META_MAP: Record<BaseFieldType, BaseFieldTypeMeta> = BASE_FIELD_TYPES.reduce(
  (acc, item) => {
    acc[item.type] = item;
    return acc;
  },
  {} as Record<BaseFieldType, BaseFieldTypeMeta>,
);

export const PASTEL_PILLS = [
  { bg: 'bg-blue-500/15', text: 'text-[#3B82F6]', border: 'border-blue-500/25' },
  { bg: 'bg-emerald-500/15', text: 'text-[#10B981]', border: 'border-emerald-500/25' },
  { bg: 'bg-purple-500/15', text: 'text-[#8B5CF6]', border: 'border-purple-500/25' },
  { bg: 'bg-amber-500/15', text: 'text-[#F59E0B]', border: 'border-amber-500/25' },
  { bg: 'bg-rose-500/15', text: 'text-[#F43F5E]', border: 'border-rose-500/25' },
  { bg: 'bg-cyan-500/15', text: 'text-[#06B6D4]', border: 'border-cyan-500/25' },
  { bg: 'bg-indigo-500/15', text: 'text-[#6366F1]', border: 'border-indigo-500/25' },
];

export function getPillStyle(option: string): { bg: string; text: string; border: string } {
  const normalized = option.toLowerCase();
  if (normalized.includes('done') || normalized.includes('hoàn thành') || normalized.includes('đã chi') || normalized.includes('live') || normalized.includes('duyệt') || normalized.includes('đang làm')) {
    return PASTEL_PILLS[1];
  }
  if (normalized.includes('chờ') || normalized.includes('review') || normalized.includes('brief') || normalized.includes('pending')) {
    return PASTEL_PILLS[3];
  }
  if (normalized.includes('hủy') || normalized.includes('lỗi') || normalized.includes('khẩn') || normalized.includes('quá hạn')) {
    return PASTEL_PILLS[4];
  }
  if (normalized.includes('eko') || normalized.includes('agency') || normalized.includes('sản xuất')) {
    return PASTEL_PILLS[2];
  }
  let hash = 0;
  for (let i = 0; i < option.length; i += 1) {
    hash = (hash * 31 + option.charCodeAt(i)) | 0;
  }
  return PASTEL_PILLS[Math.abs(hash) % PASTEL_PILLS.length];
}
