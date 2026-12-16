import { getAppLocale, normalizeLocale, type AppLocale } from '../i18n/localeState.ts';

const VN_TZ = 'Asia/Ho_Chi_Minh';

export function getIntlLocale(locale?: AppLocale | string | null): 'vi-VN' | 'en-US' | 'zh-CN' {
  const resolved = normalizeLocale(locale) || getAppLocale();
  if (resolved === 'en') return 'en-US';
  if (resolved === 'zh') return 'zh-CN';
  return 'vi-VN';
}

export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale?: AppLocale | string | null,
): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value ?? '');
  return new Intl.NumberFormat(getIntlLocale(locale), options).format(num);
}

export function formatCurrencyVnd(
  amount: number,
  opts?: { symbol?: 'VND' | 'đ' | '₫' },
  locale?: AppLocale | string | null,
): string {
  const num = Number(amount) || 0;
  const formatted = new Intl.NumberFormat(getIntlLocale(locale)).format(num);
  const sym = opts?.symbol ?? 'VND';
  return sym === '₫' ? `${formatted}₫` : `${formatted} ${sym}`;
}

export function formatTime(
  isoOrDate: string | Date,
  options?: Intl.DateTimeFormatOptions,
  locale?: AppLocale | string | null,
): string {
  try {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString(getIntlLocale(locale), {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: VN_TZ,
      ...options,
    });
  } catch {
    return '';
  }
}

export function formatDate(
  isoOrDate: string | Date,
  options?: Intl.DateTimeFormatOptions,
  locale?: AppLocale | string | null,
): string {
  try {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(getIntlLocale(locale), {
      day: '2-digit',
      month: '2-digit',
      timeZone: VN_TZ,
      ...options,
    });
  } catch {
    return '';
  }
}

export function formatDateTime(
  isoOrDate: string | Date,
  options?: Intl.DateTimeFormatOptions,
  locale?: AppLocale | string | null,
): string {
  try {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(getIntlLocale(locale), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: VN_TZ,
      ...options,
    });
  } catch {
    return '';
  }
}

export function getWeekdayNames(
  style: 'short' | 'narrow' | 'long' = 'short',
  weekStartsOnMonday = true,
  locale?: AppLocale | string | null,
): string[] {
  const fmt = new Intl.DateTimeFormat(getIntlLocale(locale), { weekday: style, timeZone: VN_TZ });
  // 2024-01-01 is a Monday; 2023-12-31 is a Sunday
  const startDay = weekStartsOnMonday ? 1 : 0;
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.UTC(2023, 11, 31 + startDay + i, 5, 0, 0));
    out.push(fmt.format(d));
  }
  return out;
}

export function getMonthNames(
  style: 'long' | 'short' = 'long',
  locale?: AppLocale | string | null,
): string[] {
  const fmt = new Intl.DateTimeFormat(getIntlLocale(locale), { month: style, timeZone: VN_TZ });
  const out: string[] = [];
  for (let m = 0; m < 12; m++) {
    out.push(fmt.format(new Date(Date.UTC(2024, m, 15, 5, 0, 0))));
  }
  return out;
}
