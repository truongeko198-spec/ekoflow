import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(__dirname, '..');

const cachedByPath = new Map();

export function resolveOtpSecretFilePath() {
  const dataRoot = String(process.env.EKOFLOW_DATA_ROOT || '').trim();
  if (dataRoot) {
    return path.join(path.resolve(dataRoot), 'otp-hmac.key');
  }
  const dbPath = String(process.env.EKOFLOW_DB_PATH || '').trim();
  if (dbPath && dbPath !== ':memory:') {
    return path.join(path.dirname(path.resolve(dbPath)), 'otp-hmac.key');
  }
  return path.join(SERVER_DIR, 'data', 'otp-hmac.key');
}

/**
 * Resolve HMAC secret for email OTPs.
 * Uses EKOFLOW_OTP_SECRET if configured; otherwise generates & persists a 32-byte random hex key (mode 0600).
 */
export function getOtpHmacSecret() {
  const envSecret = String(process.env.EKOFLOW_OTP_SECRET || '').trim();
  if (envSecret) {
    return envSecret;
  }

  const keyPath = resolveOtpSecretFilePath();
  if (cachedByPath.has(keyPath)) {
    return cachedByPath.get(keyPath);
  }

  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[a-f0-9]{64,}$/i.test(existing)) {
        cachedByPath.set(keyPath, existing);
        return existing;
      }
    }
  } catch {}

  const generated = crypto.randomBytes(32).toString('hex');
  const dir = path.dirname(keyPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${keyPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, `${generated}\n`, { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpPath, keyPath);
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {}

  cachedByPath.set(keyPath, generated);
  return generated;
}

export function hashOtpCode(email, code) {
  return crypto
    .createHmac('sha256', getOtpHmacSecret())
    .update(`${String(email || '').trim().toLowerCase()}:${String(code || '').trim()}`)
    .digest('hex');
}
