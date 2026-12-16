export type AppLocale = 'vi' | 'en' | 'zh';

export const LOCALE_STORAGE_KEY = 'ekoflow_locale';

export const SUPPORTED_LOCALES: Array<{
  code: AppLocale;
  shortLabel: string;
  label: string;
  intl: 'vi-VN' | 'en-US' | 'zh-CN';
  htmlLang: 'vi' | 'en' | 'zh-CN';
}> = [
  { code: 'vi', shortLabel: 'VI', label: 'Tiếng Việt', intl: 'vi-VN', htmlLang: 'vi' },
  { code: 'en', shortLabel: 'EN', label: 'English', intl: 'en-US', htmlLang: 'en' },
  { code: 'zh', shortLabel: '中文', label: '简体中文', intl: 'zh-CN', htmlLang: 'zh-CN' },
];

export function normalizeLocale(raw?: string | null): AppLocale | null {
  if (!raw || typeof raw !== 'string') return null;
  const low = raw.trim().toLowerCase();
  if (low === 'vi' || low.startsWith('vi-')) return 'vi';
  if (low === 'en' || low.startsWith('en-')) return 'en';
  if (low === 'zh' || low.startsWith('zh-')) return 'zh';
  return null;
}

export function detectInitialLocale(): AppLocale {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
      if (saved) return saved;
    }
  } catch {
    // localStorage may be unavailable in restricted contexts
  }
  try {
    if (typeof navigator !== 'undefined') {
      const candidates = [...(navigator.languages || []), navigator.language];
      for (const lang of candidates) {
        const norm = normalizeLocale(lang);
        if (norm) return norm;
      }
    }
  } catch {
    // navigator unavailable
  }
  return 'vi';
}

let activeLocale: AppLocale = detectInitialLocale();

export function getAppLocale(): AppLocale {
  return activeLocale;
}

export function setActiveLocaleMemory(locale: AppLocale): void {
  activeLocale = locale;
}

export function getHtmlLang(locale: AppLocale): 'vi' | 'en' | 'zh-CN' {
  if (locale === 'zh') return 'zh-CN';
  if (locale === 'en') return 'en';
  return 'vi';
}

export function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = getHtmlLang(locale);
  }
}

export function persistLocaleStorage(locale: AppLocale): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // ignore storage errors
  }
}
