import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const rawServer = String(process.env.EKOFLOW_DEFAULT_SERVER || 'https://app.ekotech.io.vn').trim();
let parsed;
try {
  parsed = new URL(rawServer);
} catch {
  console.error(`Invalid EKOFLOW_DEFAULT_SERVER URL: "${rawServer}"`);
  process.exit(1);
}

if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
  console.error(`EKOFLOW_DEFAULT_SERVER must use http:// or https://, got "${parsed.protocol}"`);
  process.exit(1);
}

const defaultServerUrl = `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
const outPath = path.join(rootDir, 'desktop', 'default-server.json');

fs.writeFileSync(outPath, `${JSON.stringify({ defaultServerUrl }, null, 2)}\n`, 'utf8');
console.log(`[write-desktop-config] Wrote ${outPath} -> ${defaultServerUrl}`);
