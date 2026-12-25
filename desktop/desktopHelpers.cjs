'use strict';

const VALID_NAV_TABS = new Set([
  'home',
  'chat',
  'tasks',
  'notes',
  'approvals',
  'calendar',
  'mail',
  'cloud',
  'base',
  'attendance',
  'meetings',
  'goals',
  'moments',
  'lingo',
  'contacts',
  'sheets',
  'workplace',
  'admin',
]);

const DEFAULT_REMOTE_SERVER_URL = 'https://app.ekotech.io.vn';

function normalizeServerUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const cleanPath = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `${u.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

/**
 * Check whether an external URL uses an allowed safe protocol (`https:` or `mailto:`).
 */
function isAllowedExternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === 'https:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Check whether a URL shares the exact origin configured for the current EkoFlow app session.
 */
function isAllowedAppOrigin(rawUrl, allowedOrigin) {
  if (!rawUrl || typeof rawUrl !== 'string' || !allowedOrigin || typeof allowedOrigin !== 'string') {
    return false;
  }
  try {
    const target = new URL(rawUrl.trim());
    const allowed = new URL(allowedOrigin.trim());
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
    if (allowed.protocol !== 'http:' && allowed.protocol !== 'https:') return false;
    return target.origin === allowed.origin;
  } catch {
    return false;
  }
}

/**
 * Resolve Desktop startup mode (`remote` by default vs explicit `local` server mode).
 */
function resolveDesktopLaunchConfig({
  argv = [],
  env = {},
  savedConfig = null,
  defaultServerUrl = DEFAULT_REMOTE_SERVER_URL,
} = {}) {
  const args = Array.isArray(argv) ? argv : [];
  const hasLocalFlag = args.some((a) => typeof a === 'string' && a.trim() === '--local-server');
  const envLocalFlag =
    String(env?.EKOFLOW_LOCAL_SERVER || '').trim() === '1' ||
    String(env?.EKOFLOW_LOCAL_SERVER || '').trim().toLowerCase() === 'true';

  let cliServerUrl = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = typeof args[i] === 'string' ? args[i].trim() : '';
    if (arg.startsWith('--server=')) {
      cliServerUrl = normalizeServerUrl(arg.slice('--server='.length));
    } else if (arg === '--server' && typeof args[i + 1] === 'string') {
      cliServerUrl = normalizeServerUrl(args[i + 1]);
    }
  }

  const envServerUrl = normalizeServerUrl(env?.EKOFLOW_SERVER_URL || env?.EKOFLOW_DEFAULT_SERVER || '');
  const fallbackRemote = normalizeServerUrl(defaultServerUrl) || DEFAULT_REMOTE_SERVER_URL;
  const savedRemote = normalizeServerUrl(savedConfig?.serverUrl || '');

  if (hasLocalFlag || envLocalFlag) {
    return { mode: 'local', serverUrl: savedRemote || fallbackRemote, source: hasLocalFlag ? 'cli_flag' : 'env_flag' };
  }

  if (cliServerUrl) {
    return { mode: 'remote', serverUrl: cliServerUrl, source: 'cli_server' };
  }

  if (envServerUrl) {
    return { mode: 'remote', serverUrl: envServerUrl, source: 'env_server' };
  }

  if (savedConfig && savedConfig.mode === 'local') {
    return { mode: 'local', serverUrl: savedRemote || fallbackRemote, source: 'saved_local' };
  }

  return {
    mode: 'remote',
    serverUrl: savedRemote || fallbackRemote,
    source: savedRemote ? 'saved_remote' : 'default_remote',
  };
}

/**
 * Check whether a navigation target belongs strictly to the local embedded EkoFlow server.
 */
function isLocalAppUrl(rawUrl, port) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
    return String(u.port || '') === String(port || '');
  } catch {
    return false;
  }
}

/**
 * Extract the first `ekoflow://` deep link argument from a CLI argv array.
 */
function extractDeepLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg === 'string' && /^ekoflow:\/\//i.test(arg.trim())) {
      return arg.trim();
    }
  }
  return null;
}

/**
 * Parse an `ekoflow://` URL into a normalized app navigation target payload.
 */
function parseDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^ekoflow:\/\//i.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = String(parsed.hostname || '').toLowerCase();
  const pathSegments = parsed.pathname
    .split('/')
    .map((s) => decodeURIComponent(s).trim())
    .filter(Boolean);
  const hashPart = parsed.hash ? decodeURIComponent(parsed.hash.replace(/^#/, '')).trim() : '';
  const seg0 = pathSegments[0] || '';
  const seg1 = pathSegments[1] || '';

  if (host === 'auth') {
    const authCode = parsed.searchParams.get('code') || seg0 || '';
    const oauthError = parsed.searchParams.get('error') || '';
    const serverUrl = parsed.searchParams.get('server') || '';
    return {
      target_tab: 'home',
      target_type: 'auth_code',
      target_id: authCode || null,
      auth_code: authCode || null,
      error: oauthError || null,
      server_url: serverUrl || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'chat' || host === 'channel' || host === 'dm') {
    const channelId = seg0 || parsed.searchParams.get('channel') || '';
    const messageId = seg1 || hashPart || parsed.searchParams.get('message') || '';
    if (!channelId) {
      return { target_tab: 'chat', target_type: null, target_id: null, rawUrl: trimmed };
    }
    return {
      target_tab: 'chat',
      target_type: 'message',
      target_id: channelId,
      channel_id: channelId,
      meta: messageId ? { channel_id: channelId, message_id: messageId } : { channel_id: channelId },
      rawUrl: trimmed,
    };
  }

  if (host === 'task' || host === 'tasks') {
    return {
      target_tab: 'tasks',
      target_type: 'task',
      target_id: seg0 || parsed.searchParams.get('id') || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'doc' || host === 'docs' || host === 'note' || host === 'notes') {
    const docId = seg0 || parsed.searchParams.get('id') || '';
    const blockId = seg1 || hashPart || parsed.searchParams.get('block') || '';
    return {
      target_tab: 'notes',
      target_type: 'doc',
      target_id: docId ? (blockId ? `${docId}#${blockId}` : docId) : null,
      rawUrl: trimmed,
    };
  }

  if (host === 'approval' || host === 'approvals') {
    return {
      target_tab: 'approvals',
      target_type: 'approval',
      target_id: seg0 || parsed.searchParams.get('id') || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'calendar' || host === 'event' || host === 'events') {
    return {
      target_tab: 'calendar',
      target_type: 'event',
      target_id: seg0 || parsed.searchParams.get('id') || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'mail' || host === 'email') {
    return {
      target_tab: 'mail',
      target_type: 'email',
      target_id: seg0 || parsed.searchParams.get('id') || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'cloud' || host === 'drive' || host === 'file') {
    return {
      target_tab: 'cloud',
      target_type: 'file',
      target_id: seg0 || parsed.searchParams.get('id') || null,
      rawUrl: trimmed,
    };
  }

  if (host === 'base') {
    return {
      target_tab: 'base',
      target_type: 'base_record',
      target_id: seg1 || seg0 || parsed.searchParams.get('record') || null,
      rawUrl: trimmed,
    };
  }

  if (VALID_NAV_TABS.has(host)) {
    return {
      target_tab: host,
      target_type: null,
      target_id: seg0 || null,
      rawUrl: trimmed,
    };
  }

  return {
    target_tab: 'home',
    target_type: null,
    target_id: null,
    rawUrl: trimmed,
  };
}

// Minimal 3x5 pixel glyphs for crisp 16x16 taskbar overlay badges
const GLYPHS_3X5 = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000'],
};

/**
 * Create a 16x16 BGRA bitmap Buffer representing a red unread badge for Windows taskbar overlay.
 */
function createBadgeBitmapData(rawCount) {
  const count = Math.max(0, Math.floor(Number(rawCount) || 0));
  const width = 16;
  const height = 16;
  const buffer = Buffer.alloc(width * height * 4);
  if (count <= 0) {
    return { buffer, width, height, label: '' };
  }

  const label = count > 99 ? '99+' : String(count);
  const cx = 7.5;
  const cy = 7.5;
  const radius = 7.5;

  // Draw solid red circle (#EF4444 -> BGRA: 0x44, 0x44, 0xEF, 0xFF)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        const idx = (y * width + x) * 4;
        buffer[idx] = 0x44; // B
        buffer[idx + 1] = 0x44; // G
        buffer[idx + 2] = 0xef; // R
        buffer[idx + 3] = 0xff; // A
      }
    }
  }

  const chars = label.split('');
  const charW = 3;
  const gap = 1;
  const totalW = chars.length * charW + Math.max(0, chars.length - 1) * gap;
  const startX = Math.max(1, Math.floor((width - totalW) / 2));
  const startY = 5;

  chars.forEach((ch, ci) => {
    const glyph = GLYPHS_3X5[ch];
    if (!glyph) return;
    const ox = startX + ci * (charW + gap);
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < 3; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        const px = ox + gx;
        const py = startY + gy;
        if (px >= 0 && px < width && py >= 0 && py < height) {
          const idx = (py * width + px) * 4;
          buffer[idx] = 0xff; // B
          buffer[idx + 1] = 0xff; // G
          buffer[idx + 2] = 0xff; // R
          buffer[idx + 3] = 0xff; // A
        }
      }
    }
  });

  return { buffer, width, height, label: `${count} thông báo chưa đọc` };
}

function mapElectronPermissionKey(permission, details = {}) {
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    if (types.includes('video') && !types.includes('audio')) return 'camera';
    if (types.includes('audio') && !types.includes('video')) return 'microphone';
    return 'media_both';
  }
  if (permission === 'videoCapture') return 'camera';
  if (permission === 'audioCapture') return 'microphone';
  if (permission === 'display-capture') return 'screen';
  if (permission === 'geolocation') return 'geolocation';
  if (permission === 'notifications') return 'notifications';
  return null;
}

/**
 * Validate media/notification permission requests strictly against the active EkoFlow server origin.
 */
function isMediaPermissionAllowed({ permission, requestingOrigin, allowedOrigin, appPermissions = {}, details = {} } = {}) {
  if (!isAllowedAppOrigin(requestingOrigin, allowedOrigin)) return false;
  const key = mapElectronPermissionKey(permission, details);
  if (!key) return true;
  if (key === 'media_both') {
    return appPermissions.camera !== 'denied' || appPermissions.microphone !== 'denied';
  }
  return appPermissions[key] !== 'denied';
}

/**
 * Validate Electron display-capture requests strictly against the configured server origin and screen permission.
 */
function isDisplayCaptureAllowed({ requestingOrigin, allowedOrigin, screenPermission = 'granted' } = {}) {
  if (!isAllowedAppOrigin(requestingOrigin, allowedOrigin)) return false;
  return screenPermission !== 'denied';
}

module.exports = {
  DEFAULT_REMOTE_SERVER_URL,
  VALID_NAV_TABS,
  normalizeServerUrl,
  isAllowedExternalUrl,
  isAllowedAppOrigin,
  isLocalAppUrl,
  resolveDesktopLaunchConfig,
  extractDeepLinkFromArgv,
  parseDeepLink,
  createBadgeBitmapData,
  isMediaPermissionAllowed,
  isDisplayCaptureAllowed,
};
