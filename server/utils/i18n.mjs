import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const I18N_DIR = path.resolve(__dirname, '..', 'i18n');

const DICTS = {
  vi: JSON.parse(fs.readFileSync(path.join(I18N_DIR, 'vi.json'), 'utf8')),
  en: JSON.parse(fs.readFileSync(path.join(I18N_DIR, 'en.json'), 'utf8')),
  zh: JSON.parse(fs.readFileSync(path.join(I18N_DIR, 'zh.json'), 'utf8')),
};

export function normalizeLocale(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase().replace(/_/g, '-');
  if (lower === 'vi' || lower.startsWith('vi-')) return 'vi';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh';
  return null;
}

export function parseAcceptLanguage(header) {
  if (!header || typeof header !== 'string') return null;
  const candidates = header
    .split(',')
    .map((part, idx) => {
      const [tagPart, ...rest] = part.trim().split(';');
      let q = 1;
      for (const param of rest) {
        const m = param.trim().match(/^q=([0-9.]+)$/i);
        if (m) q = Number.parseFloat(m[1]) || 0;
      }
      return { loc: normalizeLocale(tagPart), q, idx };
    })
    .filter((c) => c.loc !== null && c.q > 0)
    .sort((a, b) => b.q - a.q || a.idx - b.idx);
  return candidates[0]?.loc || null;
}

export function getUserLocale(db, userId) {
  if (!db || !userId) return 'vi';
  try {
    const row = db
      .prepare('SELECT locale, locale_explicit, active_org_id FROM users WHERE id = ?')
      .get(userId);
    if (!row) return 'vi';
    const explicit = Number(row.locale_explicit || 0) === 1;
    const userLoc = normalizeLocale(row.locale);
    if (explicit && userLoc) return userLoc;
    if (userLoc && !row.active_org_id) return userLoc;
    if (row.active_org_id) {
      const org = db
        .prepare('SELECT default_locale FROM organizations WHERE id = ?')
        .get(row.active_org_id);
      const orgLoc = normalizeLocale(org?.default_locale);
      if (userLoc && !explicit && row.locale) {
        // Users who do not explicitly override still inherit org default_locale if user.locale matched default/unset
        return userLoc;
      }
      if (orgLoc) return orgLoc;
    }
    return userLoc || 'vi';
  } catch {
    return 'vi';
  }
}

export function getRequestLocale(req, db = null) {
  if (req?.user?.id) {
    const userLoc = normalizeLocale(req.user.locale);
    if (userLoc) return userLoc;
    if (db) return getUserLocale(db, req.user.id);
  }
  const fromHeader = parseAcceptLanguage(req?.headers?.['accept-language']);
  if (fromHeader) return fromHeader;
  return 'vi';
}

function lookupKey(dict, dotKey) {
  const parts = String(dotKey || '').split('.');
  let cur = dict;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function interpolateParams(template, params = {}) {
  if (Array.isArray(template)) {
    return template.map((item) => interpolateParams(item, params));
  }
  if (typeof template !== 'string') return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key) => {
    const val = params && Object.prototype.hasOwnProperty.call(params, key) ? params[key] : undefined;
    return val === undefined || val === null ? '' : String(val);
  });
}

export function t(locale, key, params = {}) {
  const norm = normalizeLocale(locale) || 'vi';
  const raw = lookupKey(DICTS[norm], key) ?? lookupKey(DICTS.vi, key);
  if (raw === undefined) return key;
  return interpolateParams(raw, params);
}

const ERROR_PATTERNS = [
  { re: /Chưa đăng nhập|Vui lòng đăng nhập để tiếp tục/i, code: 'AUTH_REQUIRED' },
  { re: /Phiên đăng nhập hết hạn|không hợp lệ.*phiên|Invalid session/i, code: 'AUTH_INVALID_SESSION' },
  { re: /Tài khoản đã bị khóa|account disabled/i, code: 'AUTH_ACCOUNT_DISABLED' },
  { re: /Email hoặc mật khẩu không chính xác/i, code: 'AUTH_INVALID_CREDENTIALS' },
  { re: /bật bảo mật 2 lớp|nhập mã xác thực 2FA|requires_2fa/i, code: 'AUTH_2FA_REQUIRED' },
  { re: /Mã xác thực 2FA không chính xác|Mã xác thực 2FA không hợp lệ|Mã 2FA không chính xác/i, code: 'AUTH_2FA_INVALID' },
  {
    re: /Mật khẩu mới phải có ít nhất\s+(\d+)\s+ký tự/i,
    code: 'AUTH_PASSWORD_TOO_SHORT',
    extract: (m) => ({ minLen: Number(m[1]) || 6 }),
  },
  { re: /Mật khẩu hiện tại không đúng/i, code: 'AUTH_CURRENT_PASSWORD_INVALID' },
  { re: /Mã xác nhận đã hết hạn|không tồn tại.*OTP/i, code: 'AUTH_OTP_EXPIRED' },
  { re: /Mã xác nhận không chính xác|Mã OTP không đúng/i, code: 'AUTH_OTP_INVALID' },
  { re: /Email không hợp lệ|Địa chỉ email không hợp lệ/i, code: 'AUTH_EMAIL_INVALID' },
  { re: /Tổ chức đang tạm ngưng/i, code: 'ORG_SUSPENDED' },
  { re: /đổi mật khẩu tạm/i, code: 'MUST_CHANGE_PASSWORD' },
  { re: /Không tìm thấy mã QR/i, code: 'QR_NOT_FOUND' },
  { re: /Mã QR đã hết hạn/i, code: 'QR_EXPIRED' },
  { re: /quá nhanh|quá nhiều yêu cầu|Quá nhiều lần/i, code: 'AUTH_RATE_LIMITED' },
  { re: /chuyển nhanh sang tài khoản quản trị/i, code: 'AUTH_DEMO_ADMIN_FORBIDDEN' },
  { re: /Ngôn ngữ không hợp lệ/i, code: 'INVALID_LOCALE' },
  { re: /Tài khoản khách không có quyền|Khách không có quyền|khách không thể/i, code: 'GUEST_FORBIDDEN' },
  { re: /Chỉ quản trị viên|Chỉ Admin/i, code: 'ADMIN_REQUIRED' },
  { re: /không có quyền.*kênh|tự động đăng tin vào kênh/i, code: 'CHANNEL_ACCESS_DENIED' },
  { re: /không có quyền.*phê duyệt|duyệt bước này/i, code: 'APPROVAL_ACCESS_DENIED' },
  { re: /SUPPORT_ACCESS_REQUIRED|ủy quyền hỗ trợ/i, code: 'SUPPORT_ACCESS_REQUIRED' },
  { re: /không có quyền|Cần quyền Manager/i, code: 'PERMISSION_DENIED' },
  {
    re: /Độ chính xác GPS kém\s*\((\d+)m/i,
    code: 'ATTENDANCE_GPS_ACCURACY',
    extract: (m) => ({ accuracy: Number(m[1]) || 100 }),
  },
  { re: /không nằm trong phạm vi chấm công/i, code: 'ATTENDANCE_OUT_OF_RANGE' },
  { re: /Wi-Fi.*chấm công/i, code: 'ATTENDANCE_WIFI_MISMATCH' },
  { re: /đã check-in/i, code: 'ATTENDANCE_ALREADY_CHECKED_IN' },
  { re: /chưa check-in/i, code: 'ATTENDANCE_NOT_CHECKED_IN' },
  { re: /chụp ảnh xác thực khi chấm công/i, code: 'ATTENDANCE_PHOTO_REQUIRED' },
  { re: /hết dung lượng lưu trữ|STORAGE_QUOTA_EXCEEDED/i, code: 'STORAGE_QUOTA_EXCEEDED' },
  { re: /Không tìm thấy tệp/i, code: 'FILE_NOT_FOUND' },
  { re: /Không tìm thấy thư mục/i, code: 'FOLDER_NOT_FOUND' },
  {
    re: /đủ tối đa\s*(\d+)\s*người|CALL_ROOM_FULL/i,
    code: 'CALL_ROOM_FULL',
    extract: (m) => ({ limit: Number(m[1]) || 5 }),
  },
  {
    re: /đạt giới hạn tối đa\s*(\d+)\s*phút/i,
    code: 'CALL_QUOTA_EXCEEDED',
    extract: (m) => ({ maxMinutes: Number(m[1]) || 45 }),
  },
  {
    re: /hết thời lượng tối đa\s*(\d+)\s*phút/i,
    code: 'CALL_EXPIRED',
    extract: (m) => ({ maxMinutes: Number(m[1]) || 45 }),
  },
  { re: /Không tìm thấy cuộc họp/i, code: 'MEETING_NOT_FOUND' },
  { re: /Không tìm thấy đề xuất phê duyệt/i, code: 'APPROVAL_NOT_FOUND' },
  { re: /Không tìm thấy quy trình/i, code: 'WORKFLOW_NOT_FOUND' },
  { re: /đã có lịch trùng|trùng thời gian/i, code: 'CALENDAR_CONFLICT' },
  { re: /Chưa cấu hình gửi mail|MAIL_NOT_CONFIGURED/i, code: 'MAIL_NOT_CONFIGURED' },
  { re: /đạt giới hạn số lượng thành viên|ghế|SEAT_LIMIT/i, code: 'SEAT_LIMIT_REACHED' },
  { re: /vừa được đồng đội cập nhật|VERSION_CONFLICT/i, code: 'VERSION_CONFLICT' },
];

export function statusFallbackCode(statusCode) {
  switch (Number(statusCode)) {
    case 400:
      return 'ERR_BAD_REQUEST';
    case 401:
      return 'ERR_UNAUTHORIZED';
    case 403:
      return 'ERR_FORBIDDEN';
    case 404:
      return 'ERR_NOT_FOUND';
    case 409:
      return 'ERR_CONFLICT';
    case 413:
      return 'ERR_PAYLOAD_TOO_LARGE';
    case 429:
      return 'ERR_RATE_LIMITED';
    case 503:
      return 'ERR_SERVICE_UNAVAILABLE';
    default:
      return Number(statusCode) >= 500 ? 'ERR_INTERNAL' : 'ERR_BAD_REQUEST';
  }
}

export function inferErrorCodeAndParams(statusCode, payload = {}) {
  const existingCode = typeof payload?.code === 'string' && payload.code.trim() ? payload.code.trim() : null;
  const existingParams = payload?.params && typeof payload.params === 'object' ? { ...payload.params } : {};
  const errStr = String(payload?.error || '');

  for (const rule of ERROR_PATTERNS) {
    const m = errStr.match(rule.re);
    if (m) {
      const extracted = rule.extract ? rule.extract(m) : {};
      return {
        code: existingCode || rule.code,
        params: { ...extracted, ...existingParams },
        known: true,
      };
    }
  }

  if (existingCode) {
    const hasCustomDict = Boolean(lookupKey(DICTS.vi, `errors.${existingCode}`));
    return { code: existingCode, params: existingParams, known: hasCustomDict };
  }

  return {
    code: statusFallbackCode(statusCode),
    params: existingParams,
    known: true,
  };
}

export function createApiI18nMiddleware(db) {
  return function apiI18nMiddleware(req, res, next) {
    const origJson = res.json.bind(res);
    res.json = function localizedJson(body) {
      if (
        res.statusCode >= 400 &&
        body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        (Object.prototype.hasOwnProperty.call(body, 'error') || Object.prototype.hasOwnProperty.call(body, 'code'))
      ) {
        const locale = getRequestLocale(req, db);
        const { code, params, known } = inferErrorCodeAndParams(res.statusCode, body);
        const nextBody = { ...body, code };
        if (Object.keys(params).length > 0) {
          nextBody.params = params;
        }
        if (locale !== 'vi' || !nextBody.error) {
          const dictKey = known ? `errors.${code}` : `errors.${statusFallbackCode(res.statusCode)}`;
          const translated = t(locale, dictKey, params);
          if (translated && translated !== dictKey) {
            nextBody.error = translated;
          }
        }
        return origJson(nextBody);
      }
      return origJson(body);
    };
    next();
  };
}

function formatLegacyNotificationText(locale, text = '') {
  const s = String(text || '');
  if (!s || locale === 'vi') return s;

  const rules = [
    {
      re: /^Trễ hạn công việc:\s*(.+)$/,
      key: 'notifications.taskOverdueTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Cảnh báo việc ưu tiên bị trễ:\s*(.+)$/,
      key: 'notifications.taskOverdueMgrTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Hôm nay đến hạn:\s*(.+)$/,
      key: 'notifications.taskDueTodayTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Nhắc check-in OKR tuần này$/,
      key: 'notifications.okrReminderTitle',
      params: () => ({}),
    },
    {
      re: /^OKR "(.+)" cần cập nhật tiến độ định kỳ hàng tuần\.$/,
      key: 'notifications.okrReminderBody',
      params: (m) => ({ objective: m[1] }),
    },
    {
      re: /^Cuộc gọi nhỡ từ\s+(.+)$/,
      key: 'notifications.missedCallTitle',
      params: (m) => ({ caller: m[1] }),
    },
    {
      re: /^Cuộc gọi:\s*(.+)$/,
      key: 'notifications.missedCallBody',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Đề xuất cần duyệt:\s*(.+)$/,
      key: 'notifications.approvalPendingTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Đề xuất đã được duyệt:\s*(.+)$/,
      key: 'notifications.approvalApprovedTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Đề xuất bị từ chối:\s*(.+)$/,
      key: 'notifications.approvalRejectedTitle',
      params: (m) => ({ title: m[1] }),
    },
    {
      re: /^Quá hạn SLA phê duyệt:\s*(.+)$/,
      key: 'notifications.approvalSlaTitle',
      params: (m) => ({ title: m[1] }),
    },
  ];

  for (const r of rules) {
    const m = s.match(r.re);
    if (m) return t(locale, r.key, r.params(m));
  }
  return s;
}

export function translateNotificationFields(
  locale,
  { title, body = '', title_key = null, title_params = {}, body_key = null, body_params = {} } = {},
) {
  const norm = normalizeLocale(locale) || 'vi';
  const resolvedTitle = title_key
    ? t(norm, title_key, title_params)
    : formatLegacyNotificationText(norm, title);
  const resolvedBody = body_key
    ? t(norm, body_key, body_params)
    : formatLegacyNotificationText(norm, body);
  return {
    locale: norm,
    title: String(resolvedTitle || title || t(norm, 'notifications.fallbackTitle')),
    body: String(resolvedBody || ''),
  };
}
