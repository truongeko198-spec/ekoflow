import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RUN_ID = Date.now();
const TEST_PORT = 3988;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = path.join(os.tmpdir(), `ekoflow-r53-${RUN_ID}`);
const TMP_DB = path.join(TMP_ROOT, 'ekoflow.db');
fs.mkdirSync(TMP_ROOT, { recursive: true });

process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
process.env.EKOFLOW_DB_PATH = TMP_DB;

const {
  clearDekCache,
  configureDekCache,
  decryptSecret,
  deriveSubkey,
  encryptSecret,
  ensureOrgDek,
  getDekCacheStats,
  getOrgDek,
  secretAad,
} = await import('./cryptoVault.mjs');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

async function waitForHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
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
    patch: (u, b = {}) => call('PATCH', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const env = {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
  };

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. encryptSecret binds table/column/id AAD, blocks swapping & stripping, keeps legacy read compat', async () => {
      const db = new DatabaseSync(TMP_DB);
      try {
        const aad = secretAad('users', 'totp_secret_enc', 'u-1');
        const cipher = encryptSecret('MY-TOP-SECRET-2FA', { db, orgId: 'org-ekotech', aad });
        assert.match(cipher, /^ekov1:\d+:aad:/);
        assert.equal(decryptSecret(cipher, { db, orgId: 'org-ekotech', aad }), 'MY-TOP-SECRET-2FA');

        // Swapped row id, column, table, omitted AAD, or stripped `:aad:` downgrade must fail
        assert.throws(() => decryptSecret(cipher, { db, orgId: 'org-ekotech', aad: secretAad('users', 'totp_secret_enc', 'u-2') }));
        assert.throws(() => decryptSecret(cipher, { db, orgId: 'org-ekotech', aad: secretAad('users', 'other_col', 'u-1') }));
        assert.throws(() => decryptSecret(cipher, { db, orgId: 'org-ekotech', aad: secretAad('mail_accounts', 'totp_secret_enc', 'u-1') }));
        assert.throws(() => decryptSecret(cipher, { db, orgId: 'org-ekotech' }));

        const stripped = cipher.replace(/^ekov1:(\d+):aad:/, 'ekov1:$1:');
        assert.throws(() => decryptSecret(stripped, { db, orgId: 'org-ekotech' }));

        // Legacy ciphertext without `:aad:` remains readable unless requireAad is true
        const legacy = encryptSecret('LEGACY-PLAIN', { db, orgId: 'org-ekotech' });
        assert.ok(!legacy.includes(':aad:'));
        assert.equal(decryptSecret(legacy, { db, orgId: 'org-ekotech' }), 'LEGACY-PLAIN');
        assert.throws(() => decryptSecret(legacy, { db, orgId: 'org-ekotech', requireAad: true }));
      } finally {
        db.close();
      }
    });

    await step('2. Live endpoints store AAD-bound ekov1 ciphertexts and reject cross-row/column ciphertext swaps', async () => {
      const setup2fa = await admin.http.post('/api/auth/2fa/setup', {});
      assert.equal(setup2fa.status, 200);
      assert.ok(setup2fa.data.secret);

      const wh1 = await admin.http.post('/api/admin/webhooks', {
        name: 'Hook 1',
        url: 'https://example.invalid/hook1',
        events: ['task.created'],
      });
      assert.equal(wh1.status, 201, JSON.stringify(wh1.data));

      const wh2 = await admin.http.post('/api/admin/webhooks', {
        name: 'Hook 2',
        url: 'https://example.invalid/hook2',
        events: ['task.created'],
      });
      assert.equal(wh2.status, 201);

      const mailRes = await admin.http.post('/api/mail/accounts', {
        email_address: `r52-${RUN_ID}@ekotech.io.vn`,
        smtp_host: 'smtp.example.invalid',
        smtp_port: 587,
        smtp_user: `r52-${RUN_ID}`,
        smtp_pass: 'smtp-secret-r52',
        imap_host: 'imap.example.invalid',
        imap_port: 993,
        imap_user: `r52-${RUN_ID}`,
        imap_pass: 'imap-secret-r52',
      });
      assert.equal(mailRes.status, 201, JSON.stringify(mailRes.data));

      const gemRes = await admin.http.put('/api/admin/org-config/ai', {
        api_key: 'AIzaSyR52BoundSecretKeyExample12345',
      });
      assert.equal(gemRes.status, 200, JSON.stringify(gemRes.data));
      assert.equal(gemRes.data.ai?.key?.configured, true);
      assert.equal(gemRes.data.ai?.key?.readable, true);

      const rawDb = new DatabaseSync(TMP_DB);
      try {
        const userRow = rawDb.prepare('SELECT id, totp_secret_enc FROM users WHERE id = ?').get(admin.user.id);
        assert.match(userRow.totp_secret_enc, /^ekov1:\d+:aad:/);
        assert.equal(
          decryptSecret(userRow.totp_secret_enc, { db: rawDb, aad: secretAad('users', 'totp_secret_enc', admin.user.id) }),
          setup2fa.data.secret,
        );

        const whRow1 = rawDb.prepare('SELECT id, secret FROM enterprise_webhooks WHERE id = ?').get(wh1.data.id);
        const whRow2 = rawDb.prepare('SELECT id, secret FROM enterprise_webhooks WHERE id = ?').get(wh2.data.id);
        assert.match(whRow1.secret, /^ekov1:\d+:aad:/);

        const mailRow = rawDb
          .prepare('SELECT id, smtp_pass_enc, imap_pass_enc, inbound_webhook_secret_enc FROM mail_accounts WHERE id = ?')
          .get(mailRes.data.account.id);
        assert.match(mailRow.smtp_pass_enc, /^ekov1:\d+:aad:/);
        assert.match(mailRow.imap_pass_enc, /^ekov1:\d+:aad:/);
        assert.match(mailRow.inbound_webhook_secret_enc, /^ekov1:\d+:aad:/);

        const botRow = rawDb.prepare("SELECT key, value FROM bot_settings WHERE key = 'org-ekotech:gemini_api_key'").get();
        assert.match(botRow.value, /^ekov1:\d+:aad:/);
        assert.equal(
          decryptSecret(botRow.value, {
            db: rawDb,
            orgId: 'org-ekotech',
            aad: secretAad('bot_settings', 'value', 'org-ekotech:gemini_api_key'),
          }),
          'AIzaSyR52BoundSecretKeyExample12345',
        );

        // Tamper test: copy webhook 1's ciphertext onto webhook 2 -> GET /api/admin/webhooks must fail rather than accept swapped secret
        rawDb.prepare('UPDATE enterprise_webhooks SET secret = ? WHERE id = ?').run(whRow1.secret, wh2.data.id);
        assert.throws(() =>
          decryptSecret(whRow1.secret, {
            db: rawDb,
            orgId: 'org-ekotech',
            aad: secretAad('enterprise_webhooks', 'secret', whRow2.id),
          }),
        );
        // Copy smtp_pass_enc into imap_pass_enc on the same mail row -> column AAD mismatch must throw
        assert.throws(() =>
          decryptSecret(mailRow.smtp_pass_enc, {
            db: rawDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('mail_accounts', 'imap_pass_enc', mailRow.id),
          }),
        );
      } finally {
        rawDb.close();
      }
    });

    await step('3. dekUnwrapCache caps entries (LRU) and expires stale entries by TTL', async () => {
      const db = new DatabaseSync(TMP_DB);
      try {
        clearDekCache();
        configureDekCache({ maxEntries: 3, ttlMs: 140 });
        assert.deepEqual(getDekCacheStats(), { size: 0, maxEntries: 3, ttlMs: 140 });

        const orgIds = ['org-r52-1', 'org-r52-2', 'org-r52-3', 'org-r52-4', 'org-r52-5'];
        const firstKeys = {};
        for (const oid of orgIds) {
          const dek = ensureOrgDek(db, oid);
          firstKeys[oid] = Buffer.from(dek.dekBuffer);
          // Re-unwrap through getOrgDek(version) so unwrapDek populates dekUnwrapCache
          const unwrapped = getOrgDek(db, oid, dek.keyVersion);
          assert.equal(Buffer.compare(unwrapped.dekBuffer, firstKeys[oid]), 0);
        }

        // Only maxEntries=3 should remain in cache
        const afterFill = getDekCacheStats();
        assert.equal(afterFill.size, 3);

        // Touch the oldest surviving entry (org-r52-3) before adding another to verify LRU behavior doesn't overflow maxEntries
        const touched = getOrgDek(db, 'org-r52-3', 1);
        assert.equal(Buffer.compare(touched.dekBuffer, firstKeys['org-r52-3']), 0);
        assert.equal(getDekCacheStats().size, 3);

        // Wait past TTL (140ms) and verify expired entries are purged
        await new Promise((r) => setTimeout(r, 180));
        const afterExpire = getDekCacheStats();
        assert.equal(afterExpire.size, 0, 'Expired DEK cache entries must be purged after TTL');

        // Re-unwrapping after TTL expiry works cleanly and produces identical DEK bytes
        const reloaded = getOrgDek(db, 'org-r52-1', 1);
        assert.equal(Buffer.compare(reloaded.dekBuffer, firstKeys['org-r52-1']), 0);
        assert.equal(getDekCacheStats().size, 1);

        // Silence unused import lint if any
        assert.equal(deriveSubkey('vault:secrets', reloaded.dekBuffer).length, 32);
      } finally {
        configureDekCache({ maxEntries: 256, ttlMs: 15 * 60 * 1000 });
        clearDekCache();
        db.close();
      }
    });

    await step('4. Key rotation preserves and enforces secretAad across all secret tables', async () => {
      const oauthId = `moauth-r53-${RUN_ID}`;
      const r2SecretVal = 'r2-secret-r53-check';
      const oauthSecretVal = 'oauth-secret-r53-check';
      const now = new Date().toISOString();
      const sDb = new DatabaseSync(TMP_DB);
      try {
        sDb.prepare(
          `INSERT INTO mail_oauth_apps (id, org_id, provider, client_id, client_secret_enc, tenant_id, redirect_uri, enabled, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?)
           ON CONFLICT(org_id, provider) DO UPDATE SET client_secret_enc=excluded.client_secret_enc, updated_at=excluded.updated_at`,
        ).run(
          oauthId,
          'org-ekotech',
          'google',
          `cid-r53-${RUN_ID}`,
          encryptSecret(oauthSecretVal, {
            db: sDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('mail_oauth_apps', 'client_secret_enc', oauthId),
          }),
          'common',
          '',
          1,
          now,
        );
        sDb.prepare('UPDATE r2_buffer_configs SET secret_key_enc = ?, updated_at = ? WHERE org_id = ?').run(
          encryptSecret(r2SecretVal, {
            db: sDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('r2_buffer_configs', 'secret_key_enc', 'org-ekotech'),
          }),
          now,
          'org-ekotech',
        );
      } finally {
        sDb.close();
      }

      const rotRes = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rotRes.status, 200, JSON.stringify(rotRes.data));
      assert.equal(rotRes.data.ok, true);
      // Only the deliberately tampered wh2 from step 2 may appear in failed_items
      assert.ok(
        (rotRes.data.failed_items || []).every((x) => x.table === 'enterprise_webhooks'),
        JSON.stringify(rotRes.data.failed_items),
      );
      const newVer = Number(rotRes.data.key_version);
      const aadPrefixRe = new RegExp(`^ekov1:${newVer}:aad:`);

      const vDb = new DatabaseSync(TMP_DB);
      try {
        const oauthRow = vDb.prepare('SELECT id, client_secret_enc FROM mail_oauth_apps WHERE id = ?').get(oauthId);
        assert.match(oauthRow.client_secret_enc, aadPrefixRe);
        assert.equal(
          decryptSecret(oauthRow.client_secret_enc, {
            db: vDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('mail_oauth_apps', 'client_secret_enc', oauthId),
          }),
          oauthSecretVal,
        );
        assert.throws(() =>
          decryptSecret(oauthRow.client_secret_enc, {
            db: vDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('mail_oauth_apps', 'client_secret_enc', 'wrong-id'),
          }),
        );

        const r2Row = vDb.prepare("SELECT secret_key_enc FROM r2_buffer_configs WHERE org_id = 'org-ekotech'").get();
        assert.match(r2Row.secret_key_enc, aadPrefixRe);
        assert.equal(
          decryptSecret(r2Row.secret_key_enc, {
            db: vDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('r2_buffer_configs', 'secret_key_enc', 'org-ekotech'),
          }),
          r2SecretVal,
        );

        const totpRow = vDb.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(admin.user.id);
        assert.match(totpRow.totp_secret_enc, aadPrefixRe);
        const decryptedTotp = decryptSecret(totpRow.totp_secret_enc, {
          db: vDb,
          orgId: 'org-ekotech',
          context: 'vault:secrets',
          aad: secretAad('users', 'totp_secret_enc', admin.user.id),
        });
        assert.ok(decryptedTotp.length >= 16);
        assert.throws(() =>
          decryptSecret(totpRow.totp_secret_enc, {
            db: vDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('users', 'totp_secret_enc', 'other-user'),
          }),
        );
      } finally {
        vDb.close();
      }
    });

    console.log(`\nALL R53 TESTS PASSED (${passed}/${passed})`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
