const BROWSERS = [
  [/EkoFlow|Electron/i, 'EkoFlow Desktop'],
  [/Edg\//i, 'Edge'],
  [/OPR\/|Opera/i, 'Opera'],
  [/CriOS|Chrome\//i, 'Chrome'],
  [/FxiOS|Firefox\//i, 'Firefox'],
  [/Safari\/|Version\/\d/i, 'Safari'],
];

const SYSTEMS = [
  [/iPhone|iPad|iPod/i, 'iOS'],
  [/Android/i, 'Android'],
  [/Windows/i, 'Windows'],
  [/Mac OS X|Macintosh/i, 'macOS'],
  [/CrOS/i, 'ChromeOS'],
  [/Linux/i, 'Linux'],
];

function pick(list, ua) {
  for (const [re, name] of list) if (re.test(ua)) return name;
  return '';
}

export function describeDevice(userAgent) {
  const ua = String(userAgent || '');
  const browser = pick(BROWSERS, ua);
  const system = pick(SYSTEMS, ua);
  const label = browser && system ? `${browser} trên ${system}` : browser || system || ua.slice(0, 60) || 'Thiết bị không rõ';
  return { key: `${browser || '?'}|${system || '?'}`.toLowerCase(), label };
}
