import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 4155;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r155-vault-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function waitForHealth(getErr) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server failed to start. stderr=${getErr()}`);
}

function client(token) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
  };
}

async function login(email, password = '123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth(() => serverErr);
    console.log('\n=== R155 Vault Key Rotation (LiveKit SFU, OIDC SSO, Legacy non-AAD) ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const orgId = 'org-ekotech';
    const LIVEKIT_SECRET = 'lk-super-secret-r155-xyz';
    const TURN_PASS = 'turn-pass-r155-abc';
    const LEGACY_GEMINI = 'AIzaSyLegacyNonAadR155';
    const SSO_SECRET = 'oidc-client-secret-r155-789';

    process.env.EKOFLOW_DB_PATH = TMP_DB;
    process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
    const { DatabaseSync } = await import('node:sqlite');
    const { decryptSecret, encryptSecret, secretAad } = await import('./cryptoVault.mjs');
    const { readClientSecret, sealClientSecret } = await import('./utils/orgSso.mjs');

    await step('1. Seed LiveKit SFU secret, TURN pass, legacy non-AAD Gemini key, and OIDC SSO secret', async () => {
      const rtcRes = await admin.http.put('/api/admin/rtc-config', {
        turn_url: 'turns:turn.example.com:5349',
        turn_user: 'ekouser',
        turn_pass: TURN_PASS,
        livekit_url: 'wss://livekit.example.com',
        livekit_api_key: 'APIKEYR155',
        livekit_api_secret: LIVEKIT_SECRET,
      });
      assert.equal(rtcRes.status, 200, JSON.stringify(rtcRes.data));

      const db = new DatabaseSync(TMP_DB);
      try {
        // Legacy secret encrypted without AAD (pre-AAD upgrade format: ekov1:1:<b64>)
        const legacyEnc = encryptSecret(LEGACY_GEMINI, { db, orgId, context: 'vault:secrets' });
        assert.ok(legacyEnc.startsWith('ekov1:1:') && !legacyEnc.includes(':aad:'));
        db.prepare(
          'INSERT INTO bot_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        ).run(`${orgId}:gemini_api_key`, legacyEnc, new Date().toISOString());

        const ssoEnc = sealClientSecret(db, orgId, SSO_SECRET);
        db.prepare(
          `INSERT INTO org_sso_configs (org_id, issuer, client_id, client_secret_enc, enabled, updated_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(org_id) DO UPDATE SET client_secret_enc = excluded.client_secret_enc, updated_at = excluded.updated_at`,
        ).run(orgId, 'https://idp.example.com', 'client-r155', ssoEnc, 0, new Date().toISOString());
      } finally {
        db.close();
      }
    });

    let ver1 = 0;
    await step('2. First key rotation re-encrypts LiveKit, TURN, legacy Gemini, and OIDC SSO with 0 failures', async () => {
      const rot = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rot.status, 200, JSON.stringify(rot.data));
      assert.equal(rot.data.failed_count || 0, 0, `Unexpected rotation failures: ${JSON.stringify(rot.data.failed_items)}`);
      assert.ok(rot.data.key_version >= 2, JSON.stringify(rot.data));
      assert.ok(rot.data.breakdown.bot_settings >= 3, JSON.stringify(rot.data.breakdown));
      assert.equal(rot.data.breakdown.org_sso_configs, 1, JSON.stringify(rot.data.breakdown));
      ver1 = rot.data.key_version;
    });

    await step('3. All rotated secrets carry new version + :aad: and decrypt to exact originals', async () => {
      const db = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const lkKey = `${orgId}:rtc_livekit_api_secret`;
        const turnKey = `${orgId}:rtc_turn_pass`;
        const gemKey = `${orgId}:gemini_api_key`;

        const lkRow = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(lkKey);
        const turnRow = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(turnKey);
        const gemRow = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(gemKey);
        const ssoRow = db.prepare('SELECT * FROM org_sso_configs WHERE org_id = ?').get(orgId);

        for (const [label, val] of [
          ['livekit', lkRow?.value],
          ['turn', turnRow?.value],
          ['gemini', gemRow?.value],
          ['sso', ssoRow?.client_secret_enc],
        ]) {
          assert.ok(
            String(val || '').startsWith(`ekov1:${ver1}:aad:`),
            `Expected ${label} to start with ekov1:${ver1}:aad:, got ${String(val).slice(0, 24)}`,
          );
        }

        assert.equal(
          decryptSecret(lkRow.value, { db, orgId, context: 'vault:rtc-livekit', aad: secretAad('bot_settings', 'value', lkKey) }),
          LIVEKIT_SECRET,
        );
        assert.equal(
          decryptSecret(turnRow.value, { db, orgId, context: 'vault:rtc-turn', aad: secretAad('bot_settings', 'value', turnKey) }),
          TURN_PASS,
        );
        assert.equal(
          decryptSecret(gemRow.value, { db, orgId, context: 'vault:secrets', aad: secretAad('bot_settings', 'value', gemKey) }),
          LEGACY_GEMINI,
        );
        assert.equal(readClientSecret(db, ssoRow), SSO_SECRET);
      } finally {
        db.close();
      }
    });

    await step('4. Second key rotation continues cleanly with 0 failures and intact decryption', async () => {
      const rot2 = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rot2.status, 200, JSON.stringify(rot2.data));
      assert.equal(rot2.data.failed_count || 0, 0, JSON.stringify(rot2.data.failed_items));
      assert.ok(rot2.data.key_version > ver1);
      const db = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const lkKey = `${orgId}:rtc_livekit_api_secret`;
        const lkRow = db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(lkKey);
        const ssoRow = db.prepare('SELECT * FROM org_sso_configs WHERE org_id = ?').get(orgId);
        assert.ok(String(lkRow.value).startsWith(`ekov1:${rot2.data.key_version}:aad:`));
        assert.equal(
          decryptSecret(lkRow.value, { db, orgId, context: 'vault:rtc-livekit', aad: secretAad('bot_settings', 'value', lkKey) }),
          LIVEKIT_SECRET,
        );
        assert.equal(readClientSecret(db, ssoRow), SSO_SECRET);
      } finally {
        db.close();
      }
    });

    console.log(`\nPASS: test-r155-vault-rotate-sso-livekit (${passed}/4 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
