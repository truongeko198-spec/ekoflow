/**
 * Chat translation helpers. Real translation goes through Gemini; the phrase dictionary is an
 * opt-in, clearly labelled fallback that only swaps known business phrases (vi <-> en).
 */
import { generateGeminiText } from './gemini.mjs';

export const TRANSLATE_LANGS = {
  vi: 'Vietnamese',
  en: 'English',
  zh: 'Simplified Chinese',
};

export const TRANSLATE_MAX_CHARS = 4000;

export function normalizeTranslateLang(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v.startsWith('zh')) return 'zh';
  if (v.startsWith('en')) return 'en';
  if (v.startsWith('vi')) return 'vi';
  return null;
}

export const VI_EN_PHRASES = [
  ['xin chào', 'Hello'],
  ['chào mọi người', 'Hello everyone'],
  ['chào bạn', 'Hi there'],
  ['cảm ơn bạn', 'Thank you'],
  ['cảm ơn anh', 'Thank you'],
  ['cảm ơn chị', 'Thank you'],
  ['cảm ơn', 'Thank you'],
  ['cuộc họp', 'meeting'],
  ['họp nhanh', 'quick meeting'],
  ['giao việc', 'assign task'],
  ['công việc', 'task'],
  ['báo cáo', 'report'],
  ['tiến độ', 'progress'],
  ['hoàn thành', 'completed'],
  ['khách hàng', 'client'],
  ['hợp đồng', 'contract'],
  ['hóa đơn', 'invoice'],
  ['ngân sách', 'budget'],
  ['tài liệu', 'document'],
  ['gửi giúp tôi', 'please send me'],
  ['vui lòng kiểm tra', 'please check'],
  ['kiểm tra giúp', 'please review'],
  ['xác nhận', 'confirm'],
  ['phê duyệt', 'approve'],
  ['đã duyệt', 'approved'],
  ['hôm nay', 'today'],
  ['ngày mai', 'tomorrow'],
  ['tuần này', 'this week'],
  ['bảng công', 'timesheet'],
  ['chấm công', 'attendance'],
  ['tăng ca', 'overtime'],
  ['nghỉ phép', 'leave request'],
  ['triển khai', 'deploy'],
  ['gấp', 'urgent'],
];

export const EN_VI_PHRASES = VI_EN_PHRASES.map(([vi, en]) => [en.toLowerCase(), vi]);

export function buildTranslatePrompt(text, targetLang) {
  const langName = TRANSLATE_LANGS[targetLang] || 'English';
  return [
    `Translate the following business chat message into ${langName}.`,
    'Keep names, numbers, links, @mentions and emoji unchanged. Keep it concise and natural.',
    'If it is already in the target language, return it unchanged.',
    'Reply with ONLY the translation, no quotes or notes.',
    '',
    String(text),
  ].join('\n');
}

/**
 * Dictionary mode: swap known phrases only. Returns null when nothing matched,
 * so callers never present the untouched text as a translation.
 */
export function translateWithDictionary(text, targetLang) {
  let dict = null;
  if (targetLang === 'en') dict = VI_EN_PHRASES;
  else if (targetLang === 'vi') dict = EN_VI_PHRASES;
  if (!dict) return null;
  let result = String(text);
  for (const [src, dst] of dict) {
    const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'gi'), dst);
  }
  return result === text ? null : result;
}

export async function translateWithGemini({ apiKey, text, targetLang, fetchImpl }) {
  return generateGeminiText({ apiKey, prompt: buildTranslatePrompt(text, targetLang), fetchImpl });
}
