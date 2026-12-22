import i18n from '../../i18n';
import type { BaseFieldType } from '../../types';

export interface BaseFieldTypeMeta {
  type: BaseFieldType;
  readonly label: string;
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
  readonly description: string;
}

export const BASE_FIELD_TYPES: BaseFieldTypeMeta[] = [
  { type: 'text', get label() { return i18n.t('base:fieldTypes.text.label') }, group: 'basic', iconName: 'Type', get description() { return i18n.t('base:fieldTypes.text.description') } },
  { type: 'single_select', get label() { return i18n.t('base:fieldTypes.single_select.label') }, group: 'basic', iconName: 'CircleDot', get description() { return i18n.t('base:fieldTypes.single_select.description') } },
  { type: 'multi_select', get label() { return i18n.t('base:fieldTypes.multi_select.label') }, group: 'basic', iconName: 'ListChecks', get description() { return i18n.t('base:fieldTypes.multi_select.description') } },
  { type: 'person', get label() { return i18n.t('base:fieldTypes.person.label') }, group: 'basic', iconName: 'User', get description() { return i18n.t('base:fieldTypes.person.description') } },
  { type: 'date', get label() { return i18n.t('base:fieldTypes.date.label') }, group: 'basic', iconName: 'Calendar', get description() { return i18n.t('base:fieldTypes.date.description') } },
  { type: 'attachment', get label() { return i18n.t('base:fieldTypes.attachment.label') }, group: 'basic', iconName: 'Paperclip', get description() { return i18n.t('base:fieldTypes.attachment.description') } },
  { type: 'number', get label() { return i18n.t('base:fieldTypes.number.label') }, group: 'basic', iconName: 'Hash', get description() { return i18n.t('base:fieldTypes.number.description') } },
  { type: 'checkbox', get label() { return i18n.t('base:fieldTypes.checkbox.label') }, group: 'basic', iconName: 'CheckSquare', get description() { return i18n.t('base:fieldTypes.checkbox.description') } },
  { type: 'url', get label() { return i18n.t('base:fieldTypes.url.label') }, group: 'basic', iconName: 'Link2', get description() { return i18n.t('base:fieldTypes.url.description') } },
  { type: 'phone', get label() { return i18n.t('base:fieldTypes.phone.label') }, group: 'basic', iconName: 'Phone', get description() { return i18n.t('base:fieldTypes.phone.description') } },
  { type: 'email', get label() { return i18n.t('base:fieldTypes.email.label') }, group: 'basic', iconName: 'Mail', get description() { return i18n.t('base:fieldTypes.email.description') } },
  { type: 'location', get label() { return i18n.t('base:fieldTypes.location.label') }, group: 'basic', iconName: 'MapPin', get description() { return i18n.t('base:fieldTypes.location.description') } },
  { type: 'barcode', get label() { return i18n.t('base:fieldTypes.barcode.label') }, group: 'basic', iconName: 'Barcode', get description() { return i18n.t('base:fieldTypes.barcode.description') } },
  { type: 'signature', get label() { return i18n.t('base:fieldTypes.signature.label') }, group: 'basic', iconName: 'PenTool', get description() { return i18n.t('base:fieldTypes.signature.description') } },
  { type: 'progress', get label() { return i18n.t('base:fieldTypes.progress.label') }, group: 'basic', iconName: 'Gauge', get description() { return i18n.t('base:fieldTypes.progress.description') } },
  { type: 'currency_vnd', get label() { return i18n.t('base:fieldTypes.currency_vnd.label') }, group: 'basic', iconName: 'DollarSign', get description() { return i18n.t('base:fieldTypes.currency_vnd.description') } },
  { type: 'rating', get label() { return i18n.t('base:fieldTypes.rating.label') }, group: 'basic', iconName: 'Star', get description() { return i18n.t('base:fieldTypes.rating.description') } },
  { type: 'link_record', get label() { return i18n.t('base:fieldTypes.link_record.label') }, group: 'advanced', iconName: 'GitCompare', get description() { return i18n.t('base:fieldTypes.link_record.description') } },
  { type: 'lookup', get label() { return i18n.t('base:fieldTypes.lookup.label') }, group: 'advanced', iconName: 'SearchCheck', get description() { return i18n.t('base:fieldTypes.lookup.description') } },
  { type: 'rollup', get label() { return i18n.t('base:fieldTypes.rollup.label') }, group: 'advanced', iconName: 'Sigma', get description() { return i18n.t('base:fieldTypes.rollup.description') } },
  { type: 'formula', get label() { return i18n.t('base:fieldTypes.formula.label') }, group: 'advanced', iconName: 'Calculator', get description() { return i18n.t('base:fieldTypes.formula.description') } },
  { type: 'auto_number', get label() { return i18n.t('base:fieldTypes.auto_number.label') }, group: 'advanced', iconName: 'ListOrdered', get description() { return i18n.t('base:fieldTypes.auto_number.description') } },
  { type: 'created_by', get label() { return i18n.t('base:fieldTypes.created_by.label') }, group: 'advanced', iconName: 'UserPlus', get description() { return i18n.t('base:fieldTypes.created_by.description') } },
  { type: 'updated_by', get label() { return i18n.t('base:fieldTypes.updated_by.label') }, group: 'advanced', iconName: 'UserCheck', get description() { return i18n.t('base:fieldTypes.updated_by.description') } },
  { type: 'created_at', get label() { return i18n.t('base:fieldTypes.created_at.label') }, group: 'advanced', iconName: 'CalendarPlus', get description() { return i18n.t('base:fieldTypes.created_at.description') } },
  { type: 'updated_at', get label() { return i18n.t('base:fieldTypes.updated_at.label') }, group: 'advanced', iconName: 'CalendarClock', get description() { return i18n.t('base:fieldTypes.updated_at.description') } },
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
