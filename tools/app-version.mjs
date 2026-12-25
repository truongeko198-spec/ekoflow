import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Version for packaged apps: the git tag (v1.2.3) when building a release, otherwise the
// version in package.json. Prints "<android versionCode> <versionName>"; --write also sets
// package.json so electron-builder names the installers after it.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const ref = String(process.env.GITHUB_REF || '');
const tagMatch = ref.match(/^refs\/tags\/v(\d+\.\d+\.\d+)$/);
const versionName = tagMatch ? tagMatch[1] : String(pkg.version || '0.0.0');
const parts = versionName.split('.').map((n) => Number.parseInt(n, 10));
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 999)) {
  console.error(`Unsupported version "${versionName}"; expected MAJOR.MINOR.PATCH`);
  process.exit(1);
}
const versionCode = parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2];

if (process.argv.includes('--write') && pkg.version !== versionName) {
  pkg.version = versionName;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}
console.log(`${versionCode} ${versionName}`);
