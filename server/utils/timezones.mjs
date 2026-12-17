// Time zone helpers built on Intl, so no extra package is needed.
// EkoFlow started as Vietnam-only (UTC+7); Asia/Ho_Chi_Minh stays the default.

export const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const VN_OFFSET_MS = 7 * 3600_000;

// Outlook and Exchange write Windows zone names in TZID. These are the common ones.
const WINDOWS_ZONES = {
  'SE Asia Standard Time': 'Asia/Bangkok',
  'SE Asia': 'Asia/Bangkok',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Malay Peninsula Standard Time': 'Asia/Kuala_Lumpur',
  'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'India Standard Time': 'Asia/Kolkata',
  'Arabian Standard Time': 'Asia/Dubai',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'W. Australia Standard Time': 'Australia/Perth',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'Russian Standard Time': 'Europe/Moscow',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Canada Central Standard Time': 'America/Regina',
  'SA Pacific Standard Time': 'America/Bogota',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'UTC': 'UTC',
  'Coordinated Universal Time': 'UTC',
};

const validCache = new Map();
const dtfCache = new Map();

export function isValidTimeZone(tz) {
  const key = String(tz || '');
  if (!key) return false;
  if (validCache.has(key)) return validCache.get(key);
  let ok = false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: key });
    ok = true;
  } catch {
    ok = false;
  }
  validCache.set(key, ok);
  return ok;
}

/**
 * Turns an IANA name, a Windows name ("SE Asia Standard Time"), a quoted TZID or a
 * prefixed one ("/mozilla.org/20050126_1/America/New_York") into an IANA name.
 * Returns null when nothing usable is found.
 */
export function normalizeTimeZone(raw) {
  let s = String(raw ?? '').trim().replace(/^"+|"+$/g, '').trim();
  if (!s) return null;
  if (WINDOWS_ZONES[s]) return WINDOWS_ZONES[s];
  if (/^(Etc\/)?(UTC|GMT|Z)$/i.test(s)) return 'UTC';
  if (isValidTimeZone(s)) return canonicalCase(s);
  const m = s.match(/([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/);
  if (m && isValidTimeZone(m[1])) return canonicalCase(m[1]);
  return null;
}

// Intl may answer with an older alias (Asia/Saigon, Asia/Calcutta), so keep the name
// that was given and only fix its letter case.
function canonicalCase(name) {
  if (WINDOWS_ZONES[name]) return WINDOWS_ZONES[name];
  const resolved = new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  let out = name;
  if (resolved.toLowerCase() === name.toLowerCase()) out = resolved;
  else if (name === name.toLowerCase() || name === name.toUpperCase()) {
    const titled = name
      .split('/')
      .map((part) => part.split('_').map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join('_'))
      .join('/');
    if (isValidTimeZone(titled)) out = titled;
  }
  return WINDOWS_ZONES[out] || out;
}

function getDtf(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

function isVietnam(tz) {
  return !tz || tz === DEFAULT_TIME_ZONE || tz === 'Asia/Saigon';
}

/** Offset of `tz` from UTC at instant `ms`, in milliseconds (positive east of UTC). */
export function tzOffsetMs(tz, ms) {
  if (isVietnam(tz)) return VN_OFFSET_MS;
  if (tz === 'UTC') return 0;
  if (!isValidTimeZone(tz)) return VN_OFFSET_MS;
  const parts = {};
  for (const p of getDtf(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock time in `tz` to a UTC instant. Times inside a DST gap move forward. */
export function zonedWallToUtcMs(y, mo, d, hh, mi, ss, tz) {
  const local = Date.UTC(y, mo - 1, d, hh, mi, ss);
  if (isVietnam(tz)) return local - VN_OFFSET_MS;
  let guess = local - tzOffsetMs(tz, local);
  const off2 = tzOffsetMs(tz, guess);
  guess = local - off2;
  return guess;
}

export function resolveUserTimeZone(user) {
  return normalizeTimeZone(user?.timezone) || DEFAULT_TIME_ZONE;
}
