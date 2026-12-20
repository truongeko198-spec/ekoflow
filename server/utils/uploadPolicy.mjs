export const EXECUTABLE_EXTENSIONS = [
  'exe', 'msi', 'msp', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'hta',
  'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ps1', 'psm1', 'reg', 'lnk',
  'jar', 'apk', 'appx', 'dmg', 'pkg', 'sh', 'command', 'run', 'deb', 'rpm',
];

const EXT_PATTERN = /^[a-z0-9]{1,10}$/;
export const MAX_BLOCKED_EXTENSIONS = 50;

export function normalizeBlockedExtensions(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/);
  const out = [];
  const invalid = [];
  for (const item of list) {
    const ext = String(item || '').trim().toLowerCase().replace(/^\*?\./, '');
    if (!ext) continue;
    if (!EXT_PATTERN.test(ext)) {
      invalid.push(String(item).slice(0, 20));
      continue;
    }
    if (!out.includes(ext)) out.push(ext);
  }
  return { extensions: out.slice(0, MAX_BLOCKED_EXTENSIONS), invalid };
}

export function readUploadPolicy(policies) {
  const p = policies && typeof policies === 'object' ? policies : {};
  return {
    block_executables: Boolean(p.upload_block_executables),
    blocked_extensions: normalizeBlockedExtensions(p.upload_blocked_extensions).extensions,
  };
}

export function fileExtension(name) {
  const clean = String(name || '').trim().replace(/[.\s]+$/, '');
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 && !clean.startsWith('.')) return '';
  return clean.slice(dot + 1).toLowerCase();
}

/** Returns the blocked extension for `name`, or null when the org allows it. */
export function blockedUploadExtension(name, policy) {
  const ext = fileExtension(name);
  if (!ext || !policy) return null;
  if (policy.block_executables && EXECUTABLE_EXTENSIONS.includes(ext)) return ext;
  if (policy.blocked_extensions.includes(ext)) return ext;
  return null;
}

export function uploadBlockedResponse(ext) {
  return {
    error: `Công ty không cho phép tải lên tệp .${ext}`,
    code: 'UPLOAD_TYPE_BLOCKED',
    extension: ext,
  };
}
