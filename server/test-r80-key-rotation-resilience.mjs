import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RUN_ID = Date.now();
const TEST_PORT = 4011;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = path.join(os.tmpdir(), `ekoflow-r80-${RUN_ID}`);
const TMP_DB = path.join(TMP_ROOT, 'ekoflow.db');
fs.mkdirSync(TMP_ROOT, { recursive: true });

process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
process.env.EKOFLOW_DB_PATH = TMP_DB;

const { decryptField, decryptSecret, encryptField, encryptSecret, secretAad } = await import('./cryptoVault.mjs');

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

const { getChunkPath } = await import('./cloud.mjs');

function openDb() {
  return new DatabaseSync(TMP_DB);
}

const BAD_SECRET = `ekov1:1:${Buffer.from('0123456789abcdef0123456789abcdef0123456789').toString('base64')}`;
const BAD_FIELD = `ekof1:1:${Buffer.from('0123456789abcdef0123456789abcdef0123456789').toString('base64')}`;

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
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Drain both pipes: a full pipe buffer stalls the server on Windows.
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const now = new Date().toISOString();

    await step('1. Rotation keeps going past broken rows: good rows move to the new key with the same AAD, broken rows are counted', async () => {
      const chId = `ch-r80-${RUN_ID}`;
      const goodMsgIds = [];
      const badMsgIds = [];
      const goodWh = `wh-r80-good-${RUN_ID}`;
      const badWh = `wh-r80-bad-${RUN_ID}`;
      const mailId = `mail-r80-${RUN_ID}`;
      const db = openDb();
      try {
        db.prepare('INSERT INTO channels (id, org_id, name, slug, type, created_at) VALUES (?,?,?,?,?,?)').run(
          chId, 'org-ekotech', `r80-${RUN_ID}`, `r80-${RUN_ID}`, 'channel', now,
        );
        const insMsg = db.prepare('INSERT INTO messages (id, channel_id, sender_id, content, created_at) VALUES (?,?,?,?,?)');
        db.exec('BEGIN IMMEDIATE');
        // 520 good rows (more than one 500-row batch) with 3 broken rows inside the first batch.
        for (let i = 0; i < 520; i++) {
          const id = `msg-r80-${RUN_ID}-${String(i).padStart(4, '0')}`;
          goodMsgIds.push(id);
          insMsg.run(id, chId, admin.user.id, encryptField(`good #${i}`, { db, orgId: 'org-ekotech', aad: `msg:${id}` }), now);
          if (i === 10 || i === 200 || i === 499) {
            const badId = `${id}-bad`;
            badMsgIds.push(badId);
            insMsg.run(badId, chId, admin.user.id, BAD_FIELD, now);
          }
        }
        const insWh = db.prepare(
          'INSERT INTO enterprise_webhooks (id, org_id, name, url, events_json, secret, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        );
        insWh.run(goodWh, 'org-ekotech', 'good', 'https://example.invalid/good', '["*"]',
          encryptSecret('whsec-good', { db, orgId: 'org-ekotech', aad: secretAad('enterprise_webhooks', 'secret', goodWh) }),
          1, admin.user.id, now, now);
        insWh.run(badWh, 'org-ekotech', 'bad', 'https://example.invalid/bad', '["*"]', BAD_SECRET, 1, admin.user.id, now, now);
        // One mail account: SMTP password broken, IMAP password fine. The good column must still rotate.
        db.prepare(
          'INSERT INTO mail_accounts (id, org_id, user_id, email_address, smtp_host, smtp_user, smtp_pass_enc, imap_host, imap_user, imap_pass_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        ).run(
          mailId, 'org-ekotech', admin.user.id, `r80-${RUN_ID}@example.invalid`, 'smtp.example.invalid', 'u', BAD_SECRET,
          'imap.example.invalid', 'u',
          encryptSecret('imap-good', { db, orgId: 'org-ekotech', aad: secretAad('mail_accounts', 'imap_pass_enc', mailId) }),
          now, now,
        );
        db.exec('COMMIT');
      } finally {
        db.close();
      }

      const rot = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rot.status, 200, JSON.stringify(rot.data).slice(0, 500));
      const ver = Number(rot.data.key_version);
      const failed = rot.data.failed_items || [];
      const failedKey = (t, id) => failed.some((f) => f.table === t && f.id === id);
      for (const id of badMsgIds) assert.ok(failedKey('messages', id), `bad message ${id} should be reported`);
      assert.ok(failedKey('enterprise_webhooks', badWh));
      assert.ok(failed.some((f) => f.table === 'mail_accounts' && f.column === 'smtp_pass_enc' && f.id === mailId));
      assert.ok(!failedKey('enterprise_webhooks', goodWh));
      assert.ok(!failed.some((f) => f.table === 'mail_accounts' && f.column === 'imap_pass_enc'));
      assert.ok(rot.data.failed_count >= badMsgIds.length + 2);

      const v = openDb();
      try {
        const verRe = new RegExp(`^ekof1:${ver}:`);
        const getMsg = v.prepare('SELECT content FROM messages WHERE id = ?');
        for (const [i, id] of goodMsgIds.entries()) {
          const row = getMsg.get(id);
          assert.match(row.content, verRe, `message ${id} should be on key v${ver}`);
          assert.equal(decryptField(row.content, { db: v, orgId: 'org-ekotech', aad: `msg:${id}` }), `good #${i}`);
        }
        for (const id of badMsgIds) assert.equal(getMsg.get(id).content, BAD_FIELD, 'broken rows are left as they were');

        const wh = v.prepare('SELECT secret FROM enterprise_webhooks WHERE id = ?');
        const goodSecret = wh.get(goodWh).secret;
        assert.match(goodSecret, new RegExp(`^ekov1:${ver}:aad:`));
        assert.equal(
          decryptSecret(goodSecret, { db: v, orgId: 'org-ekotech', aad: secretAad('enterprise_webhooks', 'secret', goodWh) }),
          'whsec-good',
        );
        assert.equal(wh.get(badWh).secret, BAD_SECRET);

        const mail = v.prepare('SELECT smtp_pass_enc, imap_pass_enc FROM mail_accounts WHERE id = ?').get(mailId);
        assert.equal(mail.smtp_pass_enc, BAD_SECRET);
        assert.match(mail.imap_pass_enc, new RegExp(`^ekov1:${ver}:aad:`));
        assert.equal(
          decryptSecret(mail.imap_pass_enc, { db: v, orgId: 'org-ekotech', aad: secretAad('mail_accounts', 'imap_pass_enc', mailId) }),
          'imap-good',
        );
        // The AAD of another column does not open it.
        assert.throws(() =>
          decryptSecret(mail.imap_pass_enc, { db: v, orgId: 'org-ekotech', aad: secretAad('mail_accounts', 'smtp_pass_enc', mailId) }),
        );
      } finally {
        v.close();
      }
    });

    await step('2. A flood of broken rows is counted in full but the reported list stays capped', async () => {
      const chId = `ch-r80-flood-${RUN_ID}`;
      const db = openDb();
      try {
        db.prepare('INSERT INTO channels (id, org_id, name, slug, type, created_at) VALUES (?,?,?,?,?,?)').run(
          chId, 'org-ekotech', `r80-flood-${RUN_ID}`, `r80-flood-${RUN_ID}`, 'channel', now,
        );
        const ins = db.prepare('INSERT INTO messages (id, channel_id, sender_id, content, created_at) VALUES (?,?,?,?,?)');
        db.exec('BEGIN IMMEDIATE');
        for (let i = 0; i < 260; i++) ins.run(`msg-r80-flood-${RUN_ID}-${i}`, chId, admin.user.id, BAD_FIELD, now);
        db.exec('COMMIT');
      } finally {
        db.close();
      }
      const rot = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rot.status, 200, JSON.stringify(rot.data).slice(0, 300));
      assert.ok(rot.data.failed_count >= 260, `failed_count=${rot.data.failed_count}`);
      assert.ok(rot.data.failed_items.length <= 200, `failed_items=${rot.data.failed_items.length}`);
    });

    await step("3. encrypt-existing run from another company never touches org-ekotech's legacy Gemini key", async () => {
      const legacyPlain = 'AIzaLegacyEkotechKey000000000000';
      const db = openDb();
      try {
        db.prepare(
          "INSERT INTO bot_settings (key, value, updated_at) VALUES ('gemini_api_key', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(legacyPlain, now);
      } finally {
        db.close();
      }

      const founder = await login('giahuy@ekotech.io.vn');
      const orgRes = await founder.http.post('/api/orgs', { name: `R80 Org ${RUN_ID}` });
      assert.equal(orgRes.status, 201, JSON.stringify(orgRes.data));
      const orgB = orgRes.data.organization.id;
      assert.equal((await founder.http.post('/api/orgs/switch', { org_id: orgB })).status, 200);
      const orgBPlain = 'AIzaOrgBPlainKey0000000000000000';
      const db2 = openDb();
      try {
        db2.prepare('INSERT INTO bot_settings (key, value, updated_at) VALUES (?, ?, ?)').run(`${orgB}:gemini_api_key`, orgBPlain, now);
      } finally {
        db2.close();
      }

      const enc = await founder.http.post('/api/admin/vault/encrypt-existing', {});
      assert.equal(enc.status, 200, JSON.stringify(enc.data));

      const v = openDb();
      try {
        const legacy = v.prepare("SELECT value FROM bot_settings WHERE key = 'gemini_api_key'").get();
        assert.equal(legacy.value, legacyPlain, "org B's run must not encrypt org-ekotech's key with org B's DEK");
        const own = v.prepare('SELECT value FROM bot_settings WHERE key = ?').get(`${orgB}:gemini_api_key`);
        assert.match(own.value, /^ekov1:\d+:aad:/);
        assert.equal(
          decryptSecret(own.value, { db: v, orgId: orgB, aad: secretAad('bot_settings', 'value', `${orgB}:gemini_api_key`) }),
          orgBPlain,
        );
      } finally {
        v.close();
      }

      // Run from org-ekotech: the legacy key is encrypted with org-ekotech's DEK and its own row name as AAD.
      const enc2 = await admin.http.post('/api/admin/vault/encrypt-existing', {});
      assert.equal(enc2.status, 200);
      const v2 = openDb();
      try {
        const legacy = v2.prepare("SELECT value FROM bot_settings WHERE key = 'gemini_api_key'").get();
        assert.match(legacy.value, /^ekov1:\d+:aad:/);
        assert.equal(
          decryptSecret(legacy.value, { db: v2, orgId: 'org-ekotech', aad: secretAad('bot_settings', 'value', 'gemini_api_key') }),
          legacyPlain,
        );
      } finally {
        v2.close();
      }
    });

    await step('4. A swapped Cloud chunk file is refused instead of served under the wrong name', async () => {
      const a = await admin.http.post('/api/cloud/files/create-text', { name: `r80-a-${RUN_ID}.txt`, content: `ALPHA-${RUN_ID}` });
      const b = await admin.http.post('/api/cloud/files/create-text', { name: `r80-b-${RUN_ID}.txt`, content: `BRAVO-${RUN_ID}` });
      assert.ok(a.status === 200 || a.status === 201, JSON.stringify(a.data));
      assert.ok(b.status === 200 || b.status === 201, JSON.stringify(b.data));
      const fileA = a.data.file || a.data;
      const fileB = b.data.file || b.data;

      const readContent = async (id) => {
        const r = await fetch(`${BASE}/api/cloud/files/${id}/content`, { headers: { Authorization: `Bearer ${admin.token}` } });
        let text = '';
        try { text = await r.text(); } catch {}
        return { status: r.status, text };
      };
      assert.equal((await readContent(fileA.id)).text, `ALPHA-${RUN_ID}`);

      const db = openDb();
      let hashA;
      let hashB;
      try {
        const chunkOf = (fid) =>
          JSON.parse(
            db.prepare('SELECT v.chunk_hashes_json AS h FROM cloud_file_versions v JOIN cloud_files f ON f.current_version_id = v.id WHERE f.id = ?').get(fid).h,
          )[0];
        hashA = chunkOf(fileA.id);
        hashB = chunkOf(fileB.id);
      } finally {
        db.close();
      }
      assert.ok(fs.existsSync(getChunkPath(hashA)), getChunkPath(hashA));
      fs.copyFileSync(getChunkPath(hashB), getChunkPath(hashA));

      const swapped = await readContent(fileA.id);
      assert.ok(!swapped.text.includes(`BRAVO-${RUN_ID}`), `must not serve file B under file A (status ${swapped.status})`);
    });

    console.log(`\nALL R80 TESTS PASSED (${passed}/${passed})`);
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
