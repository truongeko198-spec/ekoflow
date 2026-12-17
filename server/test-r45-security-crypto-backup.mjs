import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RUN_ID = Date.now();
const TEST_PORT = 3975;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = path.join(os.tmpdir(), `ekoflow-r45-${RUN_ID}`);
const TMP_DB = path.join(TMP_ROOT, 'ekoflow.db');
fs.mkdirSync(TMP_ROOT, { recursive: true });

process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
process.env.EKOFLOW_DB_PATH = TMP_DB;

const {
  decryptField,
  decryptFileToPath,
  decryptSecret,
  encryptField,
  encryptFileInPlace,
  encryptSecret,
  getEncryptedFileMeta,
  readEncryptedFileRange,
  secretAad,
} = await import('./cryptoVault.mjs');
const { assertProductionPublicOrigin, resolveTrustedOrigin } = await import('./utils/requestOrigin.mjs');
const { sha256Hex } = await import('./meshStorage.mjs');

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
  const call = async (method, url, body, extraHeaders = {}) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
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
    return { status: r.status, headers: r.headers, data };
  };
  return {
    get: (u, h) => call('GET', u, undefined, h),
    post: (u, b = {}, h) => call('POST', u, b, h),
    put: (u, b = {}, h) => call('PUT', u, b, h),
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
  delete env.PUBLIC_BASE_URL;
  delete env.EKOFLOW_PUBLIC_ORIGIN;

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    await step('1. Ignore X-Forwarded-Host across resolveTrustedOrigin and OAuth status routes', async () => {
      const originSpoof = resolveTrustedOrigin({
        protocol: 'http',
        headers: {
          host: `127.0.0.1:${TEST_PORT}`,
          'x-forwarded-host': 'evil.attacker.example',
          'x-forwarded-proto': 'https',
        },
        get: (h) => (String(h).toLowerCase() === 'host' ? `127.0.0.1:${TEST_PORT}` : ''),
        app: { get: () => false },
      });
      assert.equal(originSpoof, `http://127.0.0.1:${TEST_PORT}`);

      const apiRes = await admin.http.get('/api/mail/oauth/status', {
        'X-Forwarded-Host': 'evil.attacker.example',
      });
      assert.equal(apiRes.status, 200);
      const googleRedirect = String(apiRes.data?.providers?.google?.redirect_uri || '');
      const msRedirect = String(apiRes.data?.providers?.microsoft?.redirect_uri || '');
      assert.ok(googleRedirect.includes(`127.0.0.1:${TEST_PORT}`), `Got ${googleRedirect}`);
      assert.ok(!googleRedirect.includes('evil.attacker.example'), `Spoofed host leaked into ${googleRedirect}`);
      assert.ok(!msRedirect.includes('evil.attacker.example'), `Spoofed host leaked into ${msRedirect}`);

      const adminRes = await admin.http.get('/api/admin/mail/oauth-apps', {
        'X-Forwarded-Host': 'evil.attacker.example',
      });
      assert.equal(adminRes.status, 200);
      assert.ok(!String(adminRes.data?.apps?.google?.redirect_uri || '').includes('evil.attacker.example'));
    });

    await step('2. Backup download rejects URL ?token= (401) and accepts Authorization header (200)', async () => {
      const bakRes = await admin.http.post('/api/admin/vault/backup', {});
      assert.equal(bakRes.status, 201);
      const backup = bakRes.data.backup;
      assert.ok(backup?.id && fs.existsSync(backup.storage_path));

      const diskBytes = fs.readFileSync(backup.storage_path);
      assert.equal(diskBytes.subarray(0, 5).toString('ascii'), 'EKOB1');
      assert.equal(diskBytes[5], 2, 'New backup must be written as EKOB1 v2 with block AAD');

      const queryRejected = await fetch(
        `${BASE}/api/admin/vault/backups/${backup.id}/download?token=${encodeURIComponent(admin.token)}`,
      );
      assert.equal(queryRejected.status, 401);

      const headerAccepted = await fetch(`${BASE}/api/admin/vault/backups/${backup.id}/download`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(headerAccepted.status, 200);
      const dlBuf = Buffer.from(await headerAccepted.arrayBuffer());
      assert.equal(Buffer.compare(dlBuf, diskBytes), 0);
    });

    await step('3. Key rotation re-encrypts ALL encrypted secrets, fields, and mesh envelopes to new DEK version', async () => {
      const rawDb = new DatabaseSync(TMP_DB);
      const now = new Date().toISOString();
      const ids = {
        wh: `wh-r45-${RUN_ID}`,
        mailAcc: `macc-r45-${RUN_ID}`,
        oauthApp: `moauth-r45-${RUN_ID}`,
        ch: `ch-r45-${RUN_ID}`,
        msg: `msg-r45-${RUN_ID}`,
        doc: `doc-r45-${RUN_ID}`,
        rev: `rev-r45-${RUN_ID}`,
        manifest: `mesh-r45-${RUN_ID}`,
      };
      const expected = {
        gemini: 'AIzaSyR45TestGeminiSecretKey1234',
        turnPass: 'turn-secret-r45-pass',
        vapidPriv: 'vapid-priv-r45-key',
        whSecret: 'whsec_r45_rotation_test',
        smtpPass: 'smtp-pass-r45',
        imapPass: 'imap-pass-r45',
        dkimKey: '-----BEGIN RSA PRIVATE KEY-----\nR45\n-----END RSA PRIVATE KEY-----',
        whMail: 'whmail_r45_secret',
        oauthAccess: 'ya29.r45-access-token',
        oauthRefresh: '1//r45-refresh-token',
        oauthClientSecret: 'GOCSPX-r45-client-secret',
        r2Secret: 'r2-secret-access-key-r45',
        totpSecret: 'JBSWY3DPEHPK3PXP',
        msgContent: 'Confidential R45 message body',
        docBlocks: JSON.stringify([{ id: 'b1', type: 'paragraph', text: 'Confidential R45 doc block' }]),
        revBlocks: JSON.stringify([{ id: 'b1', type: 'paragraph', text: 'Confidential R45 rev block' }]),
      };

      try {
        const upsertBot = rawDb.prepare(
          'INSERT INTO bot_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
        );
        upsertBot.run(
          'org-ekotech:gemini_api_key',
          encryptSecret(expected.gemini, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
          now,
        );
        upsertBot.run(
          'org-ekotech:rtc_turn_pass',
          encryptSecret(expected.turnPass, { db: rawDb, orgId: 'org-ekotech', context: 'vault:rtc-turn' }),
          now,
        );
        upsertBot.run(
          'push_vapid_private',
          encryptSecret(expected.vapidPriv, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
          now,
        );

        rawDb
          .prepare(
            "INSERT INTO enterprise_webhooks (id, org_id, name, url, events_json, secret, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            ids.wh,
            'org-ekotech',
            'R45 Webhook',
            'https://example.invalid/hook',
            '["*"]',
            encryptSecret(expected.whSecret, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            1,
            admin.user.id,
            now,
            now,
          );

        rawDb
          .prepare(
            `INSERT INTO mail_accounts
             (id, org_id, user_id, display_name, email_address, provider, auth_type,
              smtp_pass_enc, imap_pass_enc, dkim_private_key_enc, inbound_webhook_secret_enc,
              oauth_access_token_enc, oauth_refresh_token_enc, active, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
          )
          .run(
            ids.mailAcc,
            'org-ekotech',
            admin.user.id,
            'R45 User',
            `r45-${RUN_ID}@ekotech.io.vn`,
            'gmail',
            'oauth2',
            encryptSecret(expected.smtpPass, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            encryptSecret(expected.imapPass, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            encryptSecret(expected.dkimKey, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            encryptSecret(expected.whMail, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            encryptSecret(expected.oauthAccess, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            encryptSecret(expected.oauthRefresh, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            now,
            now,
          );

        rawDb
          .prepare(
            `INSERT INTO mail_oauth_apps (id, org_id, provider, client_id, client_secret_enc, tenant_id, redirect_uri, enabled, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?)
             ON CONFLICT(org_id, provider) DO UPDATE SET client_secret_enc=excluded.client_secret_enc, updated_at=excluded.updated_at`,
          )
          .run(
            ids.oauthApp,
            'org-ekotech',
            'google',
            `cid-${RUN_ID}`,
            encryptSecret(expected.oauthClientSecret, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            'common',
            '',
            1,
            now,
          );

        rawDb
          .prepare('UPDATE r2_buffer_configs SET secret_key_enc = ?, updated_at = ? WHERE org_id = ?')
          .run(
            encryptSecret(expected.r2Secret, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }),
            now,
            'org-ekotech',
          );

        rawDb
          .prepare('UPDATE users SET totp_secret_enc = ? WHERE id = ?')
          .run(encryptSecret(expected.totpSecret, { db: rawDb, orgId: 'org-ekotech', context: 'vault:secrets' }), admin.user.id);

        rawDb
          .prepare("INSERT INTO channels (id, org_id, name, slug, type, created_at) VALUES (?,?,?,?,?,?)")
          .run(ids.ch, 'org-ekotech', `r45-sec-${RUN_ID}`, `r45-sec-${RUN_ID}`, 'channel', now);
        rawDb
          .prepare('INSERT INTO messages (id, channel_id, sender_id, content, created_at) VALUES (?,?,?,?,?)')
          .run(
            ids.msg,
            ids.ch,
            admin.user.id,
            encryptField(expected.msgContent, { db: rawDb, orgId: 'org-ekotech', aad: `msg:${ids.msg}` }),
            now,
          );

        rawDb
          .prepare('INSERT INTO docs (id, org_id, title, blocks_json, author_id, updated_at, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(
            ids.doc,
            'org-ekotech',
            'R45 Doc',
            encryptField(expected.docBlocks, { db: rawDb, orgId: 'org-ekotech', aad: `doc:${ids.doc}` }),
            admin.user.id,
            now,
            now,
          );
        rawDb
          .prepare(
            'INSERT INTO doc_revisions (id, doc_id, version_num, title, blocks_json, editor_id, summary, created_at) VALUES (?,?,?,?,?,?,?,?)',
          )
          .run(
            ids.rev,
            ids.doc,
            1,
            'R45 Doc v1',
            encryptField(expected.revBlocks, { db: rawDb, orgId: 'org-ekotech', aad: `doc:${ids.doc}` }),
            admin.user.id,
            'init',
            now,
          );
      } finally {
        rawDb.close();
      }

      // Also upload a small mesh file so mesh_manifests has a real key envelope
      const uploadRes = await fetch(`${BASE}/api/cloud/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: `r45-mesh-${RUN_ID}.txt`,
          mime_type: 'text/plain',
          content_base64: Buffer.from('R45 mesh plaintext payload', 'utf8').toString('base64'),
        }),
      });
      // Non-fatal if upload uses multipart instead; check mesh_manifests count and seed one if needed
      const checkDb1 = new DatabaseSync(TMP_DB);
      const manifestBefore = checkDb1.prepare("SELECT COUNT(*) as c FROM mesh_manifests WHERE org_id = 'org-ekotech'").get()?.c || 0;
      if (manifestBefore === 0) {
        const { encryptAndShardBuffer } = await import('./meshStorage.mjs');
        await encryptAndShardBuffer(checkDb1, {
          orgId: 'org-ekotech',
          ownerId: admin.user.id,
          fileName: `r45-mesh-${RUN_ID}.bin`,
          buffer: Buffer.from('R45 mesh envelope test payload', 'utf8'),
        });
      }
      checkDb1.close();
      assert.ok(uploadRes.status >= 200);

      const rotRes = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rotRes.status, 200, JSON.stringify(rotRes.data));
      assert.equal(rotRes.data.ok, true);
      const newVer = rotRes.data.key_version;
      assert.ok(newVer >= 2, `Expected new key_version >= 2, got ${newVer}`);
      assert.ok(rotRes.data.breakdown.bot_settings >= 3);
      assert.ok(rotRes.data.breakdown.enterprise_webhooks >= 1);
      assert.equal(rotRes.data.breakdown.mail_accounts, 6);
      assert.ok(rotRes.data.breakdown.mail_oauth_apps >= 1);
      assert.ok(rotRes.data.breakdown.r2_buffer_configs >= 1);
      assert.ok(rotRes.data.breakdown.users_totp >= 1);
      assert.ok(rotRes.data.breakdown.messages >= 1);
      assert.ok(rotRes.data.breakdown.docs >= 1);
      assert.ok(rotRes.data.breakdown.doc_revisions >= 1);
      assert.ok(rotRes.data.breakdown.mesh_manifests >= 1);

      const verifyDb = new DatabaseSync(TMP_DB);
      try {
        const prefixV = `ekov1:${newVer}:`;
        const prefixF = `ekof1:${newVer}:`;

        const gRow = verifyDb.prepare("SELECT value FROM bot_settings WHERE key = 'org-ekotech:gemini_api_key'").get();
        const tRow = verifyDb.prepare("SELECT value FROM bot_settings WHERE key = 'org-ekotech:rtc_turn_pass'").get();
        const vRow = verifyDb.prepare("SELECT value FROM bot_settings WHERE key = 'push_vapid_private'").get();
        assert.ok(gRow.value.startsWith(prefixV));
        assert.ok(tRow.value.startsWith(prefixV));
        assert.ok(vRow.value.startsWith(prefixV));
        assert.equal(
          decryptSecret(gRow.value, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('bot_settings', 'value', 'org-ekotech:gemini_api_key'),
          }),
          expected.gemini,
        );
        assert.equal(
          decryptSecret(tRow.value, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:rtc-turn',
            aad: secretAad('bot_settings', 'value', 'org-ekotech:rtc_turn_pass'),
          }),
          expected.turnPass,
        );
        assert.equal(
          decryptSecret(vRow.value, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('bot_settings', 'value', 'push_vapid_private'),
          }),
          expected.vapidPriv,
        );

        const whRow = verifyDb.prepare('SELECT secret FROM enterprise_webhooks WHERE id = ?').get(ids.wh);
        assert.ok(whRow.secret.startsWith(prefixV));
        assert.equal(
          decryptSecret(whRow.secret, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('enterprise_webhooks', 'secret', ids.wh),
          }),
          expected.whSecret,
        );

        const mailRow = verifyDb.prepare('SELECT * FROM mail_accounts WHERE id = ?').get(ids.mailAcc);
        for (const [col, expVal] of [
          ['smtp_pass_enc', expected.smtpPass],
          ['imap_pass_enc', expected.imapPass],
          ['dkim_private_key_enc', expected.dkimKey],
          ['inbound_webhook_secret_enc', expected.whMail],
          ['oauth_access_token_enc', expected.oauthAccess],
          ['oauth_refresh_token_enc', expected.oauthRefresh],
        ]) {
          assert.ok(mailRow[col].startsWith(prefixV), `${col} did not rotate to ${prefixV}`);
          assert.equal(
            decryptSecret(mailRow[col], {
              db: verifyDb,
              orgId: 'org-ekotech',
              context: 'vault:secrets',
              aad: secretAad('mail_accounts', col, ids.mailAcc),
            }),
            expVal,
          );
        }

        const oauthRow = verifyDb.prepare('SELECT client_secret_enc FROM mail_oauth_apps WHERE id = ?').get(ids.oauthApp);
        assert.ok(oauthRow.client_secret_enc.startsWith(prefixV));
        assert.equal(
          decryptSecret(oauthRow.client_secret_enc, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('mail_oauth_apps', 'client_secret_enc', ids.oauthApp),
          }),
          expected.oauthClientSecret,
        );

        const r2Row = verifyDb.prepare("SELECT secret_key_enc FROM r2_buffer_configs WHERE org_id = 'org-ekotech'").get();
        assert.ok(r2Row.secret_key_enc.startsWith(prefixV));
        assert.equal(
          decryptSecret(r2Row.secret_key_enc, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('r2_buffer_configs', 'secret_key_enc', 'org-ekotech'),
          }),
          expected.r2Secret,
        );

        const totpRow = verifyDb.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(admin.user.id);
        assert.ok(totpRow.totp_secret_enc.startsWith(prefixV));
        assert.equal(
          decryptSecret(totpRow.totp_secret_enc, {
            db: verifyDb,
            orgId: 'org-ekotech',
            context: 'vault:secrets',
            aad: secretAad('users', 'totp_secret_enc', admin.user.id),
          }),
          expected.totpSecret,
        );

        const msgRow = verifyDb.prepare('SELECT content FROM messages WHERE id = ?').get(ids.msg);
        assert.ok(msgRow.content.startsWith(prefixF));
        assert.equal(decryptField(msgRow.content, { db: verifyDb, orgId: 'org-ekotech', aad: `msg:${ids.msg}` }), expected.msgContent);

        const docRow = verifyDb.prepare('SELECT blocks_json FROM docs WHERE id = ?').get(ids.doc);
        assert.ok(docRow.blocks_json.startsWith(prefixF));
        assert.equal(decryptField(docRow.blocks_json, { db: verifyDb, orgId: 'org-ekotech', aad: `doc:${ids.doc}` }), expected.docBlocks);

        const revRow = verifyDb.prepare('SELECT blocks_json FROM doc_revisions WHERE id = ?').get(ids.rev);
        assert.ok(revRow.blocks_json.startsWith(prefixF));
        assert.equal(decryptField(revRow.blocks_json, { db: verifyDb, orgId: 'org-ekotech', aad: `doc:${ids.doc}` }), expected.revBlocks);

        const meshRows = verifyDb.prepare("SELECT key_envelope_json, org_key_version FROM mesh_manifests WHERE org_id = 'org-ekotech'").all();
        assert.ok(meshRows.length >= 1);
        for (const mr of meshRows) {
          assert.equal(Number(mr.org_key_version), newVer);
          const envJson = JSON.parse(mr.key_envelope_json);
          assert.equal(Number(envJson.org_key_version), newVer);
        }
      } finally {
        verifyDb.close();
      }
    });

    await step('4. EKOB1 v2 binds blocks to blockIndex/sizes via GCM AAD, detects tampering, and keeps v1 compat', async () => {
      const multiPath = path.join(TMP_ROOT, 'multi-block.bin');
      const plainBuf = crypto.randomBytes(150 * 1024 + 123); // 3 blocks (64K + 64K + 22651)
      fs.writeFileSync(multiPath, plainBuf);

      const encRes = encryptFileInPlace(multiPath, 'vault:media');
      assert.equal(encRes.encrypted, true);
      const meta = getEncryptedFileMeta(multiPath);
      assert.equal(meta.isEncrypted, true);
      assert.equal(meta.formatVersion, 2);
      assert.equal(meta.origSize, plainBuf.length);

      // Exact round-trip via range + decryptFileToPath
      const roundTripPath = path.join(TMP_ROOT, 'multi-block-out.bin');
      decryptFileToPath(multiPath, roundTripPath, 'vault:media');
      assert.equal(sha256Hex(fs.readFileSync(roundTripPath)), sha256Hex(plainBuf));

      const slice = readEncryptedFileRange(multiPath, 65000, 132000, 'vault:media');
      assert.equal(Buffer.compare(slice, plainBuf.subarray(65000, 132001)), 0);

      // (a) Wrong context rejected
      assert.throws(() => readEncryptedFileRange(multiPath, 0, 100, 'vault:backup'));

      // (b) Block swap (block 0 <-> block 1, both full 64KB blocks) rejected by AAD blockIndex!
      const rawEnc = fs.readFileSync(multiPath);
      const stride = meta.blockSize + 28;
      const swapped = Buffer.from(rawEnc);
      const blk0 = rawEnc.subarray(18, 18 + stride);
      const blk1 = rawEnc.subarray(18 + stride, 18 + 2 * stride);
      blk1.copy(swapped, 18);
      blk0.copy(swapped, 18 + stride);
      const swapPath = path.join(TMP_ROOT, 'swapped.bin');
      fs.writeFileSync(swapPath, swapped);
      assert.throws(() => readEncryptedFileRange(swapPath, 0, 1023, 'vault:media'));

      // (c) Header origSize tampering rejected by AAD
      const hdrTamper = Buffer.from(rawEnc);
      hdrTamper.writeBigUInt64BE(BigInt(plainBuf.length - 1), 10);
      const hdrPath = path.join(TMP_ROOT, 'hdr-tamper.bin');
      fs.writeFileSync(hdrPath, hdrTamper);
      assert.throws(() => readEncryptedFileRange(hdrPath, 0, 1023, 'vault:media'));

      // (d) Last block truncation rejected
      const truncPath = path.join(TMP_ROOT, 'trunc.bin');
      fs.writeFileSync(truncPath, rawEnc.subarray(0, rawEnc.length - 1));
      assert.throws(() => readEncryptedFileRange(truncPath, plainBuf.length - 100, plainBuf.length - 1, 'vault:media'));

      // (e) Empty 0-byte v2 file round-trip + tamper detection
      const emptyPath = path.join(TMP_ROOT, 'empty.bin');
      fs.writeFileSync(emptyPath, Buffer.alloc(0));
      encryptFileInPlace(emptyPath, 'vault:media');
      const emptyOut = path.join(TMP_ROOT, 'empty-out.bin');
      decryptFileToPath(emptyPath, emptyOut, 'vault:media');
      assert.equal(fs.statSync(emptyOut).size, 0);

      const zeroSpoofPath = path.join(TMP_ROOT, 'zero-spoof.bin');
      const zeroSpoofBuf = Buffer.from(rawEnc);
      zeroSpoofBuf.writeBigUInt64BE(0n, 10);
      fs.writeFileSync(zeroSpoofPath, zeroSpoofBuf);
      assert.throws(() => decryptFileToPath(zeroSpoofPath, path.join(TMP_ROOT, 'zero-spoof-out.bin'), 'vault:media'));

      // (f) Legacy v1 compatibility check
      const { deriveSubkey } = await import('./cryptoVault.mjs');
      const v1Plain = Buffer.from('Legacy v1 encrypted payload without block AAD', 'utf8');
      const v1Key = deriveSubkey('vault:media');
      const v1Iv = crypto.randomBytes(12);
      const v1Cipher = crypto.createCipheriv('aes-256-gcm', v1Key, v1Iv);
      const v1Enc = Buffer.concat([v1Cipher.update(v1Plain), v1Cipher.final()]);
      const v1Tag = v1Cipher.getAuthTag();
      const v1Hdr = Buffer.allocUnsafe(18);
      Buffer.from('EKOB1', 'ascii').copy(v1Hdr, 0);
      v1Hdr.writeUInt8(1, 5);
      v1Hdr.writeUInt32BE(65536, 6);
      v1Hdr.writeBigUInt64BE(BigInt(v1Plain.length), 10);
      const v1Path = path.join(TMP_ROOT, 'legacy-v1.bin');
      fs.writeFileSync(v1Path, Buffer.concat([v1Hdr, v1Iv, v1Tag, v1Enc]));
      assert.equal(getEncryptedFileMeta(v1Path).formatVersion, 1);
      const v1Out = readEncryptedFileRange(v1Path, 0, v1Plain.length - 1, 'vault:media');
      assert.equal(Buffer.compare(v1Out, v1Plain), 0);
    });

    await step('5. Production missing origin fails startup; rotate-key skips bad rows and commits >500-row batches', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevPublicUrl = process.env.PUBLIC_BASE_URL;
      const prevPublicOrigin = process.env.EKOFLOW_PUBLIC_ORIGIN;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.PUBLIC_BASE_URL;
        delete process.env.EKOFLOW_PUBLIC_ORIGIN;
        assert.throws(() => assertProductionPublicOrigin(), /PUBLIC_BASE_URL/);
        assert.throws(() => resolveTrustedOrigin({ headers: { host: 'evil.example' } }), /PUBLIC_BASE_URL/);
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevPublicUrl === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevPublicUrl;
        if (prevPublicOrigin === undefined) delete process.env.EKOFLOW_PUBLIC_ORIGIN;
        else process.env.EKOFLOW_PUBLIC_ORIGIN = prevPublicOrigin;
      }

      const prodFail = await new Promise((resolve) => {
        const prodEnv = {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(TEST_PORT + 1),
          EKOFLOW_DATA_ROOT: path.join(TMP_ROOT, 'prod-boot-check'),
          EKOFLOW_DB_PATH: path.join(TMP_ROOT, 'prod-boot-check', 'ekoflow.db'),
          EKOFLOW_DISABLE_PUBLIC_OPS: '1',
          EKOFLOW_DISABLE_RATE_LIMIT: '1',
        };
        delete prodEnv.PUBLIC_BASE_URL;
        delete prodEnv.EKOFLOW_PUBLIC_ORIGIN;
        const p = spawn(process.execPath, ['server/index.mjs'], {
          cwd: 'd:\\ekoflow',
          env: prodEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        p.stderr.on('data', (d) => {
          stderr += String(d);
        });
        const timer = setTimeout(() => {
          try { p.kill(); } catch {}
          resolve({ code: null, stderr });
        }, 8000);
        p.on('exit', (code) => {
          clearTimeout(timer);
          resolve({ code, stderr });
        });
      });
      assert.notEqual(prodFail.code, 0, `Expected non-zero exit in production without PUBLIC_BASE_URL, got ${prodFail.code}`);
      assert.match(prodFail.stderr, /PUBLIC_BASE_URL|EKOFLOW_PUBLIC_ORIGIN/);

      // Seed > 500 encrypted messages + 1 corrupted message + 1 corrupted webhook
      const bulkCount = 560;
      const chId = `ch-r45-batch-${RUN_ID}`;
      const badMsgId = `msg-r45-corrupt-${RUN_ID}`;
      const badWhId = `wh-r45-corrupt-${RUN_ID}`;
      const now = new Date().toISOString();
      const seedDb = new DatabaseSync(TMP_DB);
      try {
        seedDb.prepare("INSERT INTO channels (id, org_id, name, slug, type, created_at) VALUES (?,?,?,?,?,?)")
          .run(chId, 'org-ekotech', `r45-batch-${RUN_ID}`, `r45-batch-${RUN_ID}`, 'channel', now);
        const insMsg = seedDb.prepare('INSERT INTO messages (id, channel_id, sender_id, content, created_at) VALUES (?,?,?,?,?)');
        seedDb.exec('BEGIN IMMEDIATE');
        for (let i = 0; i < bulkCount; i++) {
          const mid = `msg-r45-b-${String(i).padStart(4, '0')}`;
          insMsg.run(
            mid,
            chId,
            admin.user.id,
            encryptField(`Batch secret payload #${i}`, { db: seedDb, orgId: 'org-ekotech', aad: `msg:${mid}` }),
            now,
          );
        }
        insMsg.run(
          badMsgId,
          chId,
          admin.user.id,
          `ekof1:1:${Buffer.from('0123456789abcdef0123456789abcdef0123456789').toString('base64')}`,
          now,
        );
        seedDb.prepare(
          "INSERT INTO enterprise_webhooks (id, org_id, name, url, events_json, secret, enabled, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        ).run(
          badWhId,
          'org-ekotech',
          'Corrupted Webhook',
          'https://example.invalid/bad',
          '["*"]',
          `ekov1:1:${Buffer.from('0123456789abcdef0123456789abcdef0123456789').toString('base64')}`,
          1,
          admin.user.id,
          now,
          now,
        );
        seedDb.exec('COMMIT');
      } finally {
        seedDb.close();
      }

      const rot2 = await admin.http.post('/api/admin/vault/rotate-key', {});
      assert.equal(rot2.status, 200, JSON.stringify(rot2.data));
      assert.equal(rot2.data.ok, true);
      assert.equal(rot2.data.batch_size, 500);
      assert.ok(rot2.data.breakdown.messages >= bulkCount, `Expected >= ${bulkCount} messages rotated`);
      assert.equal(rot2.data.failed_count, 2, JSON.stringify(rot2.data.failed_items));
      const failedIds = new Set((rot2.data.failed_items || []).map((x) => x.id));
      assert.ok(failedIds.has(badMsgId), 'Corrupted message ID must be reported in failed_items');
      assert.ok(failedIds.has(badWhId), 'Corrupted webhook ID must be reported in failed_items');

      const vDb = new DatabaseSync(TMP_DB);
      try {
        const nextVer = rot2.data.key_version;
        for (const checkIdx of [0, 499, 500, 559]) {
          const mid = `msg-r45-b-${String(checkIdx).padStart(4, '0')}`;
          const row = vDb.prepare('SELECT content FROM messages WHERE id = ?').get(mid);
          assert.ok(row.content.startsWith(`ekof1:${nextVer}:`), `${mid} did not rotate to v${nextVer}`);
          assert.equal(
            decryptField(row.content, { db: vDb, orgId: 'org-ekotech', aad: `msg:${mid}` }),
            `Batch secret payload #${checkIdx}`,
          );
        }
        const auditRow = vDb
          .prepare("SELECT detail_json FROM audit_logs WHERE action = 'vault.rotate_key' ORDER BY rowid DESC LIMIT 1")
          .get();
        const auditDetail = JSON.parse(auditRow.detail_json || '{}');
        assert.equal(auditDetail.failed_count, 2);
        assert.ok((auditDetail.failed_items || []).some((x) => x.id === badMsgId));
        assert.ok((auditDetail.failed_items || []).some((x) => x.id === badWhId));
      } finally {
        vDb.close();
      }
    });

    console.log(`\nALL R45 TESTS PASSED (${passed}/${passed})`);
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
