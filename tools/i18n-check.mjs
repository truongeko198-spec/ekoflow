#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'client', 'src', 'locales');
const SRC_DIR = path.join(ROOT, 'client', 'src');
const ALLOWLIST_PATH = path.join(ROOT, 'tools', 'i18n-allowlist.json');
const LOCALES = ['vi', 'en', 'zh'];
const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/;
const VI_CHAR_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]/;

const strictVi = process.argv.includes('--strict-vi');

function flattenJson(obj, prefix = '', out = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenJson(v, key, out);
    } else if (v !== undefined) {
      out[key] = String(v);
    }
  }
  return out;
}

function extractVars(str) {
  const vars = new Set();
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(String(str || '')))) {
    vars.add(m[1]);
  }
  return [...vars].sort();
}

function normalizePluralKey(key) {
  return key.replace(PLURAL_SUFFIX_RE, '');
}

// 1. Load all locale files & inspect (a) key parity + (c) interpolation parity
const dicts = {};
const nsSets = {};
for (const loc of LOCALES) {
  const dir = path.join(LOCALES_DIR, loc);
  dicts[loc] = {};
  nsSets[loc] = new Set();
  if (!fs.existsSync(dir)) {
    console.error(`Missing locale directory: ${dir}`);
    process.exit(1);
  }
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const ns = file.slice(0, -5);
    nsSets[loc].add(ns);
    const rawText = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(rawText);
    dicts[loc][ns] = flattenJson(parsed);
  }
}

const allNamespaces = new Set([...nsSets.vi, ...nsSets.en, ...nsSets.zh]);
const keyErrors = [];
const varErrors = [];

for (const ns of [...allNamespaces].sort()) {
  for (const loc of LOCALES) {
    if (!nsSets[loc].has(ns)) {
      keyErrors.push(`[${loc}] missing namespace file: ${ns}.json`);
    }
  }
  if (!nsSets.vi.has(ns) || !nsSets.en.has(ns) || !nsSets.zh.has(ns)) continue;

  // Group by normalized base key (handles CLDR plural suffixes like _one/_other in en vs base in vi/zh)
  const baseMap = {};
  for (const loc of LOCALES) {
    baseMap[loc] = new Map();
    for (const [k, val] of Object.entries(dicts[loc][ns])) {
      const base = normalizePluralKey(k);
      if (!baseMap[loc].has(base)) baseMap[loc].set(base, []);
      baseMap[loc].get(base).push({ fullKey: k, val });
    }
  }

  const allBases = new Set([...baseMap.vi.keys(), ...baseMap.en.keys(), ...baseMap.zh.keys()]);
  for (const base of [...allBases].sort()) {
    for (const loc of LOCALES) {
      if (!baseMap[loc].has(base)) {
        keyErrors.push(`[${loc}] missing key "${ns}:${base}"`);
      }
    }
    if (baseMap.vi.has(base) && baseMap.en.has(base) && baseMap.zh.has(base)) {
      // Compare interpolation variables across all plural forms of this base key
      const varsVi = new Set(baseMap.vi.get(base).flatMap((x) => extractVars(x.val)));
      for (const loc of ['en', 'zh']) {
        const varsLoc = new Set(baseMap[loc].get(base).flatMap((x) => extractVars(x.val)));
        const a = [...varsVi].sort().join(',');
        const b = [...varsLoc].sort().join(',');
        if (a !== b) {
          varErrors.push(`[${loc}] interpolation mismatch at "${ns}:${base}": vi=[${a}] vs ${loc}=[${b}]`);
        }
      }
      // If a plural key is used in en (_one), ensure _other exists
      const enKeys = baseMap.en.get(base).map((x) => x.fullKey);
      if (enKeys.some((k) => k.endsWith('_one')) && !enKeys.some((k) => k.endsWith('_other'))) {
        keyErrors.push(`[en] plural key "${ns}:${base}_one" missing "${ns}:${base}_other"`);
      }
    }
  }
}

// 2. Scan client/src/**/*.{ts,tsx} for (b) unknown t() keys and (d) remaining Vietnamese lines
let allowlistEntries = [];
if (fs.existsSync(ALLOWLIST_PATH)) {
  try {
    allowlistEntries = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8')).entries || [];
  } catch (err) {
    console.error('Failed to parse allowlist:', err);
    process.exit(1);
  }
}

function hasKeyInLocale(loc, ns, key) {
  const nsDict = dicts[loc]?.[ns];
  if (!nsDict) return false;
  if (Object.prototype.hasOwnProperty.call(nsDict, key)) return true;
  if (Object.prototype.hasOwnProperty.call(nsDict, `${key}_other`)) return true;
  if (Object.prototype.hasOwnProperty.call(nsDict, `${key}_one`)) return true;
  return false;
}

const missingCodeKeys = [];
const viFiles = [];

function walkSrc(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'locales') continue;
      walkSrc(full);
    } else if (/\.(ts|tsx)$/.test(ent.name) && !ent.name.endsWith('.test.ts')) {
      const rel = path.relative(SRC_DIR, full).replace(/\\/g, '/');
      const content = fs.readFileSync(full, 'utf8');

      // Detect file default namespaces via useTranslation(...)
      const fileNamespaces = [];
      const utRe = /useTranslation\(\s*(?:\[([^\]]+)\]|['"]([a-zA-Z0-9_-]+)['"])/g;
      let utMatch;
      while ((utMatch = utRe.exec(content))) {
        if (utMatch[2]) fileNamespaces.push(utMatch[2]);
        else if (utMatch[1]) {
          for (const part of utMatch[1].split(',')) {
            const cleaned = part.trim().replace(/^['"]|['"]$/g, '');
            if (cleaned) fileNamespaces.push(cleaned);
          }
        }
      }
      if (fileNamespaces.length === 0) fileNamespaces.push('common');

      // Find static t('key') / i18n.t('key') calls
      const tRe = /(?:^|[^a-zA-Z0-9_$])(?:i18next?\.t|t)\(\s*(['"`])([a-zA-Z0-9_.:-]+)\1/g;
      let tm;
      while ((tm = tRe.exec(content))) {
        const rawKey = tm[2];
        // Skip template literal expressions or non-key paths (e.g. URLs/tags)
        if (!rawKey || rawKey.startsWith('/') || rawKey.startsWith('http')) continue;
        // Skip single lowercase tags that are clearly MIME/token helpers unless dot/colon present
        if (!rawKey.includes('.') && !rawKey.includes(':')) continue;
        let ns = fileNamespaces[0];
        let key = rawKey;
        if (rawKey.includes(':')) {
          const idx = rawKey.indexOf(':');
          ns = rawKey.slice(0, idx);
          key = rawKey.slice(idx + 1);
        }
        const candidates = rawKey.includes(':') ? [ns] : [...new Set([...fileNamespaces, 'common'])];
        for (const loc of LOCALES) {
          const found = candidates.some((candNs) => hasKeyInLocale(loc, candNs, key));
          if (!found) {
            missingCodeKeys.push(`${rel}: missing key "${rawKey}" (searched [${candidates.join(', ')}]) in [${loc}]`);
          }
        }
      }

      // Check allowlist
      const allowEntry = allowlistEntries.find((a) => a.file === rel && !a.pattern);
      if (allowEntry) continue;
      const patternAllows = allowlistEntries
        .filter((a) => a.file === rel && a.pattern)
        .map((a) => new RegExp(a.pattern));

      const lines = content.split(/\r?\n/);
      let viCount = 0;
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('{/*')) {
          continue;
        }
        if (patternAllows.some((rx) => rx.test(line))) continue;
        const withoutInlineComments = line.replace(/\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\//g, '');
        if (VI_CHAR_RE.test(withoutInlineComments)) {
          viCount += 1;
        }
      }
      if (viCount > 0) {
        viFiles.push({ file: rel, count: viCount });
      }
    }
  }
}

walkSrc(SRC_DIR);
viFiles.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
const totalViLines = viFiles.reduce((s, f) => s + f.count, 0);

console.log('=== i18n-check Report ===');
console.log(`Namespaces checked: ${[...allNamespaces].sort().join(', ')}`);
console.log(`(a) Key parity errors: ${keyErrors.length}`);
keyErrors.slice(0, 40).forEach((e) => console.log('  ERROR:', e));
console.log(`(b) Missing code keys: ${missingCodeKeys.length}`);
missingCodeKeys.slice(0, 40).forEach((e) => console.log('  ERROR:', e));
console.log(`(c) Interpolation mismatches: ${varErrors.length}`);
varErrors.slice(0, 40).forEach((e) => console.log('  ERROR:', e));
console.log(`(d) Remaining Vietnamese UI lines: ${totalViLines} across ${viFiles.length} files`);
viFiles.slice(0, 35).forEach((f) => console.log(`  ${String(f.count).padStart(4)}  ${f.file}`));
console.log(`REMAINING_VI_FILES=${viFiles.length} REMAINING_VI_LINES=${totalViLines}`);

const failed =
  keyErrors.length > 0 ||
  missingCodeKeys.length > 0 ||
  varErrors.length > 0 ||
  (strictVi && totalViLines > 0);
if (failed) {
  process.exit(1);
}
