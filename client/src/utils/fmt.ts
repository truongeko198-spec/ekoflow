import { getAppLocale, normalizeLocale, type AppLocale } from '../i18n/localeState.ts';

export const DEFAULT_APP_TIME_ZONE = 'Asia/Ho_Chi_Minh';
let appTimeZone = DEFAULT_APP_TIME_ZONE;

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Sets the time zone used to show dates and times (the signed-in user's choice). */
export function setAppTimeZone(tz?: string | null): string {
  const next = tz && isValidTimeZone(tz) ? tz : DEFAULT_APP_TIME_ZONE;
  appTimeZone = next;
  return next;
}

export function getAppTimeZone(): string {
  return appTimeZone;
}

/** UTC ISO string for a wall-clock date and time ("YYYY-MM-DD", "HH:mm") in `tz`. */
export function zonedWallToIso(date: string, hhmm: string, tz: string = appTimeZone): string {
  const [y, mo, d] = String(date).split('-').map(Number);
  const [h, mi] = String(hhmm || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, (mo || 1) - 1, d || 1, h || 0, mi || 0);
  const offsetAt = (ms: number) => {
    const parts: Record<string, string> = {};
    for (const p of new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(ms))) parts[p.type] = p.value;
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
    return asUtc - Math.floor(ms / 60_000) * 60_000;
  };
  let ms = guess - offsetAt(guess);
  ms = guess - offsetAt(ms);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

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
      timeZone: appTimeZone,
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
      timeZone: appTimeZone,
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
      timeZone: appTimeZone,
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
  const fmt = new Intl.DateTimeFormat(getIntlLocale(locale), { weekday: style, timeZone: appTimeZone });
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
  const fmt = new Intl.DateTimeFormat(getIntlLocale(locale), { month: style, timeZone: appTimeZone });
  const out: string[] = [];
  for (let m = 0; m < 12; m++) {
    out.push(fmt.format(new Date(Date.UTC(2024, m, 15, 5, 0, 0))));
  }
  return out;
}
