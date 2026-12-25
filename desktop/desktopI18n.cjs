const DESKTOP_STRINGS = {
  vi: {
    tray: {
      tooltip: 'EkoFlow — EkoTech Workspace OS',
      openApp: 'Mở EkoFlow',
      muteOneHour: 'Tắt thông báo 1 giờ',
      unmuteWithTime: 'Bật lại thông báo (đang tắt đến {{time}})',
      attendance: 'Chấm công',
      meetings: 'Cuộc họp Video',
      quit: 'Thoát EkoFlow',
    },
    notifications: {
      defaultTitle: 'EkoFlow',
      defaultBody: 'Bạn có thông báo mới.',
    },
    updates: {
      noFeed: 'EkoFlow Desktop v{{currentVersion}} đang chạy ổn định (chưa cấu hình URL update server).',
      httpError: 'Không thể kiểm tra cập nhật (HTTP {{status}}).',
      available: 'Có bản cập nhật mới v{{latestVersion}} (hiện tại v{{currentVersion}}).',
      upToDate: 'Bạn đang dùng phiên bản mới nhất v{{currentVersion}}.',
      connectError: 'Không kết nối được máy chủ kiểm tra phiên bản.',
    },
  },
  en: {
    tray: {
      tooltip: 'EkoFlow — EkoTech Workspace OS',
      openApp: 'Open EkoFlow',
      muteOneHour: 'Mute notifications for 1 hour',
      unmuteWithTime: 'Unmute notifications (muted until {{time}})',
      attendance: 'Attendance',
      meetings: 'Video Meetings',
      quit: 'Quit EkoFlow',
    },
    notifications: {
      defaultTitle: 'EkoFlow',
      defaultBody: 'You have a new notification.',
    },
    updates: {
      noFeed: 'EkoFlow Desktop v{{currentVersion}} is running normally (no update feed configured).',
      httpError: 'Unable to check for updates (HTTP {{status}}).',
      available: 'Update v{{latestVersion}} is available (current v{{currentVersion}}).',
      upToDate: 'You are using the latest version v{{currentVersion}}.',
      connectError: 'Could not reach the update server.',
    },
  },
  zh: {
    tray: {
      tooltip: 'EkoFlow — EkoTech Workspace OS',
      openApp: '打开 EkoFlow',
      muteOneHour: '静音通知 1 小时',
      unmuteWithTime: '恢复通知（已静音至 {{time}}）',
      attendance: '考勤打卡',
      meetings: '视频会议',
      quit: '退出 EkoFlow',
    },
    notifications: {
      defaultTitle: 'EkoFlow',
      defaultBody: '您有一条新通知。',
    },
    updates: {
      noFeed: 'EkoFlow 桌面端 v{{currentVersion}} 运行正常（尚未配置更新服务器）。',
      httpError: '无法检查更新（HTTP {{status}}）。',
      available: '发现新版本 v{{latestVersion}}（当前版本 v{{currentVersion}}）。',
      upToDate: '当前已是最新版本 v{{currentVersion}}。',
      connectError: '无法连接到版本更新服务器。',
    },
  },
};

function normalizeDesktopLocale(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (s === 'en' || s.startsWith('en-')) return 'en';
  if (s === 'zh' || s.startsWith('zh-')) return 'zh';
  return 'vi';
}

function lookup(dict, dotKey) {
  const parts = String(dotKey || '').split('.');
  let cur = dict;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function tDesktop(locale, key, params = {}) {
  const loc = normalizeDesktopLocale(locale);
  const raw = lookup(DESKTOP_STRINGS[loc], key) ?? lookup(DESKTOP_STRINGS.vi, key);
  if (typeof raw !== 'string') return key;
  return raw.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, k) => {
    const val = params && Object.prototype.hasOwnProperty.call(params, k) ? params[k] : undefined;
    return val === undefined || val === null ? '' : String(val);
  });
}

module.exports = {
  DESKTOP_STRINGS,
  normalizeDesktopLocale,
  tDesktop,
};
