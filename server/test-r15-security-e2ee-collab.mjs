import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { generateTotpCode } from './utils/totp.mjs';

const TEST_PORT = 3859;
const OPS_PORT = 3860;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r15-security-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;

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

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

function makeClient(baseUrl, token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else {
          inbox.push(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 4000) => {
          const existingIdx = inbox.findIndex(pred);
          if (existingIdx >= 0) {
            return Promise.resolve(inbox.splice(existingIdx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((x) => x.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error('WS waitFor timeout'));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        close: () =>
          new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', res);
            ws.close();
          }),
      });
    });
    ws.on('error', reject);
  });
}

// Mirror GF(256) RS(2,2) encoding from client/src/utils/meshCrypto.ts
function gfMul(a, b) {
  let x = a & 0xff;
  let y = b & 0xff;
  let res = 0;
  while (y > 0) {
    if (y & 1) res ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi) x ^= 0x1b;
    y >>= 1;
  }
  return res;
}

function encodeRs22(cipherBytes) {
  const halfLen = Math.ceil(cipherBytes.length / 2);
  const padded = new Uint8Array(halfLen * 2);
  padded.set(cipherBytes, 0);
  const d0 = padded.slice(0, halfLen);
  const d1 = padded.slice(halfLen, halfLen * 2);
  const p0 = new Uint8Array(halfLen);
  const p1 = new Uint8Array(halfLen);
  for (let i = 0; i < halfLen; i++) {
    p0[i] = d0[i] ^ d1[i];
    p1[i] = d0[i] ^ gfMul(2, d1[i]);
  }
  return [d0, d1, p0, p1];
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_OPS_PORT: String(OPS_PORT),
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
    EKOFLOW_FIELD_ENCRYPTION: '1',
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  await waitForHealth(OPS_BASE);
  console.log('\nR15 Security, Zero-Knowledge E2EE, App Split & Collab Concurrency Suite');

  const { encryptField, decryptField } = await import('./cryptoVault.mjs');

  let ekotechClient;
  let startupAClient;
  let ekotechMemberClient;
  let opsClient;
  let startupATask;
  let startupADoc;
  let restrictedDoc;
  let startupASheet;
  let startupABaseTable;
  let startupABaseRecord;

  await step('Register Startup A & Startup B (EkoTech) users and authenticate', async () => {
    const anon = makeClient(BASE);
    const loginOps = await anon.post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(loginOps.status, 200);
    ekotechClient = makeClient(BASE, loginOps.data.token);
    opsClient = makeClient(OPS_BASE, loginOps.data.token);

    const loginMember = await anon.post('/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
    assert.equal(loginMember.status, 200);
    ekotechMemberClient = makeClient(BASE, loginMember.data.token);

    const regA = await anon.post('/api/auth/register', {
      name: 'Founder Startup A',
      email: 'founder.a@startup-alpha.io',
      password: 'Password!123',
      company_name: 'Startup Alpha',
    });
    assert.equal(regA.status, 201);
    startupAClient = makeClient(BASE, regA.data.token);
  });

  await step('Create Startup A Task, Doc, Restricted Doc, Sheet & Base Table/Record', async () => {
    const tRes = await startupAClient.post('/api/tasks', { title: 'Alpha Secret Task', priority: 'P1' });
    assert.equal(tRes.status, 201);
    startupATask = tRes.data;
    assert.equal(startupATask.version, 1);

    const dRes = await startupAClient.post('/api/docs', {
      title: 'Alpha Confidential Spec',
      blocks: [{ id: 'b1', type: 'p', text: 'Alpha launch secret formula' }],
    });
    assert.equal(dRes.status, 201);
    startupADoc = dRes.data;

    // Also create a restricted EkoTech doc readable by ducminh@ekotech.io.vn only as 'view'
    const rdRes = await ekotechClient.post('/api/docs', {
      title: 'EkoTech View-Only Policy',
      blocks: [{ id: 'b2', type: 'p', text: 'Immutable policy text' }],
    });
    assert.equal(rdRes.status, 201);
    restrictedDoc = rdRes.data;
    const permRes = await ekotechClient.put(`/api/docs/${restrictedDoc.id}/permissions`, {
      visibility: 'restricted',
      entries: [{ subject_type: 'user', subject_id: 'u-ducminh', access_level: 'view' }],
    });
    assert.equal(permRes.status, 200);

    const sRes = await startupAClient.post('/api/sheets', { title: 'Alpha Budget Sheet' });
    assert.equal(sRes.status, 201);
    startupASheet = sRes.data;
    assert.equal(startupASheet.version, 1);

    const bRes = await startupAClient.post('/api/base/tables', {
      name: 'Alpha Customers',
      fields: [{ id: 'fld1', name: 'Name', type: 'text' }],
    });
    assert.equal(bRes.status, 201);
    startupABaseTable = bRes.data;

    const recRes = await startupAClient.post(`/api/base/tables/${startupABaseTable.id}/records`, {
      values: { fld1: 'VIP Client 1' },
    });
    assert.equal(recRes.status, 201);
    startupABaseRecord = recRes.data;
    assert.equal(startupABaseRecord.version, 1);
  });

  await step('Cross-org IDOR protection returns 404 across Tasks, Docs, Sheets & Base', async () => {
    const checks = await Promise.all([
      ekotechClient.get(`/api/tasks/${startupATask.id}/details`),
      ekotechClient.patch(`/api/tasks/${startupATask.id}`, { title: 'Hacked' }),
      ekotechClient.del(`/api/tasks/${startupATask.id}`),
      ekotechClient.get(`/api/docs/${startupADoc.id}/revisions`),
      ekotechClient.patch(`/api/docs/${startupADoc.id}`, { title: 'Hacked' }),
      ekotechClient.del(`/api/docs/${startupADoc.id}`),
      ekotechClient.patch(`/api/sheets/${startupASheet.id}`, { title: 'Hacked' }),
      ekotechClient.del(`/api/sheets/${startupASheet.id}`),
      ekotechClient.get(`/api/base/tables/${startupABaseTable.id}/records`),
      ekotechClient.patch(`/api/base/tables/${startupABaseTable.id}`, { name: 'Hacked' }),
      ekotechClient.patch(`/api/base/records/${startupABaseRecord.id}`, { values: { fld1: 'Hacked' } }),
      ekotechClient.del(`/api/base/records/${startupABaseRecord.id}`),
      ekotechClient.get(`/api/base/tables/${startupABaseTable.id}/export/csv`),
    ]);
    for (const r of checks) {
      assert.equal(r.status, 404, `Expected 404 on cross-org IDOR, got ${r.status}`);
    }
  });

  await step('Optimistic Locking (expected_version) rejects stale edits with 409 Conflict', async () => {
    // Task v1 -> v2, then stale v1 fails
    const tOk = await startupAClient.patch(`/api/tasks/${startupATask.id}`, { title: 'Alpha Task v2', expected_version: 1 });
    assert.equal(tOk.status, 200);
    assert.equal(tOk.data.version, 2);
    const tStale = await startupAClient.patch(`/api/tasks/${startupATask.id}`, { title: 'Stale Task', expected_version: 1 });
    assert.equal(tStale.status, 409);

    // Doc v1 -> v2, then stale v1 fails
    const dOk = await startupAClient.patch(`/api/docs/${startupADoc.id}`, {
      blocks: [{ id: 'b1', type: 'p', text: 'Updated v2' }],
      expected_version: 1,
    });
    assert.equal(dOk.status, 200);
    assert.equal(dOk.data.current_version, 2);
    const dStale = await startupAClient.patch(`/api/docs/${startupADoc.id}`, { title: 'Stale Doc', expected_version: 1 });
    assert.equal(dStale.status, 409);

    // Sheet v1 -> v2, then stale v1 fails
    const sOk = await startupAClient.patch(`/api/sheets/${startupASheet.id}`, { title: 'Alpha Sheet v2', expected_version: 1 });
    assert.equal(sOk.status, 200);
    assert.equal(sOk.data.version, 2);
    const sStale = await startupAClient.patch(`/api/sheets/${startupASheet.id}`, { title: 'Stale Sheet', expected_version: 1 });
    assert.equal(sStale.status, 409);

    // Base record v1 -> v2, then stale v1 fails
    const rOk = await startupAClient.patch(`/api/base/records/${startupABaseRecord.id}`, {
      values: { fld1: 'VIP Updated' },
      expected_version: 1,
    });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.data.version, 2);
    const rStale = await startupAClient.patch(`/api/base/records/${startupABaseRecord.id}`, {
      values: { fld1: 'Stale Record' },
      expected_version: 1,
    });
    assert.equal(rStale.status, 409);
  });

  await step('WS collab enforces org ACL & view-only guard, and persists Yjs state to SQLite', async () => {
    const wsEko = await connectWs(ekotechClient.token);
    const wsAn = await connectWs(ekotechMemberClient.token);
    const wsAlpha = await connectWs(startupAClient.token);

    try {
      // Cross-org doc join rejected with collab:denied
      wsEko.send('collab:join', { roomType: 'doc', entityId: startupADoc.id });
      const deniedCross = await wsEko.waitFor((m) => m.type === 'collab:denied');
      assert.equal(deniedCross.payload.entityId, startupADoc.id);

      // View-only user joins restricted EkoTech doc, can receive sync, but collab:update is denied
      wsAn.send('collab:join', { roomType: 'doc', entityId: restrictedDoc.id });
      await wsAn.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === restrictedDoc.id);
      const fakeDoc = new Y.Doc();
      fakeDoc.getText('test').insert(0, 'Illegal edit');
      wsAn.send('collab:update', {
        roomType: 'doc',
        entityId: restrictedDoc.id,
        updateB64: Buffer.from(Y.encodeStateAsUpdate(fakeDoc)).toString('base64'),
      });
      const deniedWrite = await wsAn.waitFor((m) => m.type === 'collab:denied');
      assert.equal(deniedWrite.payload.entityId, restrictedDoc.id);

      // Alpha owner edits CRDT doc over WS, disconnects, reconnects -> SQLite collab_yjs_states restores edit!
      wsAlpha.send('collab:join', { roomType: 'doc', entityId: startupADoc.id });
      await wsAlpha.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === startupADoc.id);
      const alphaYdoc = new Y.Doc();
      alphaYdoc.getMap('meta').set('title', 'CRDT Persisted Title');
      alphaYdoc.getText('b1').insert(0, 'Hello Persistent CRDT');
      wsAlpha.send('collab:update', {
        roomType: 'doc',
        entityId: startupADoc.id,
        updateB64: Buffer.from(Y.encodeStateAsUpdate(alphaYdoc)).toString('base64'),
      });
      // Give room leave synchronous SQLite flush
      wsAlpha.send('collab:leave', { roomType: 'doc', entityId: startupADoc.id });
      await new Promise((r) => setTimeout(r, 250));

      const wsAlpha2 = await connectWs(startupAClient.token);
      wsAlpha2.send('collab:join', { roomType: 'doc', entityId: startupADoc.id });
      const resync = await wsAlpha2.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === startupADoc.id);
      const restoredDoc = new Y.Doc();
      Y.applyUpdate(restoredDoc, new Uint8Array(Buffer.from(resync.payload.updateB64, 'base64')));
      assert.equal(restoredDoc.getMap('meta').get('title'), 'CRDT Persisted Title');
      assert.equal(restoredDoc.getText('b1').toString(), 'Hello Persistent CRDT');
      await wsAlpha2.close();
    } finally {
      await wsEko.close();
      await wsAn.close();
      await wsAlpha.close();
    }
  });

  await step('Field-level AEAD encrypts messages & docs at rest with AAD binding & tamper detection', async () => {
    // Create message in Alpha general channel and confirm DB row holds ekof1: ciphertext while API returns plaintext
    const bootA = await startupAClient.get('/api/bootstrap');
    const alphaChId = bootA.data.channels[0].id;
    const msgRes = await startupAClient.post(`/api/channels/${alphaChId}/messages`, {
      content: 'Zero-leak sensitive payroll transfer note',
    });
    assert.equal(msgRes.status, 201);
    assert.equal(msgRes.data.content, 'Zero-leak sensitive payroll transfer note');

    const rawDb = new DatabaseSync(TMP_DB);
    const dbMsg = rawDb.prepare('SELECT content FROM messages WHERE id = ?').get(msgRes.data.id);
    const dbDoc = rawDb.prepare('SELECT blocks_json FROM docs WHERE id = ?').get(startupADoc.id);
    assert.ok(dbMsg.content.startsWith('ekof1:'), 'Message content should be AES-GCM ekof1 ciphertext at rest');
    assert.ok(dbDoc.blocks_json.startsWith('ekof1:'), 'Doc blocks_json should be AES-GCM ekof1 ciphertext at rest');

    // AAD tamper check via encryptField/decryptField
    const enc = encryptField('Confidential Key', { db: rawDb, orgId: startupADoc.org_id, aad: 'doc:test-1' });
    assert.equal(decryptField(enc, { db: rawDb, orgId: startupADoc.org_id, aad: 'doc:test-1' }), 'Confidential Key');
    assert.throws(() => decryptField(enc, { db: rawDb, orgId: startupADoc.org_id, aad: 'doc:tampered' }));
    rawDb.close();
  });

  await step('Client-Side Zero-Knowledge E2EE GF(256) RS(2,2) rejects leaked keys & roundtrips shards cleanly', async () => {
    // First reject any upload trying to send passphrase/file_dek to server
    const badRes = await startupAClient.post('/api/mesh/e2ee-upload', {
      file_name: 'leak.txt',
      original_sha256: 'abc',
      client_wrap_meta: { passphrase: 'leaked-password', alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: 210000, salt_b64: 'AA==', wrap_iv_hex: '00', wrapped_dek_b64: 'AA==', data_iv_hex: '00', cipher_size: 4, version: 1 },
      shards: [{}, {}, {}, {}],
    });
    assert.equal(badRes.status, 400);

    // Real client-side PBKDF2 + AES-GCM + RS(2,2) using Node WebCrypto
    const wc = crypto.webcrypto;
    const plainText = 'EkoFlow Top Secret Startup CapTable 2026';
    const plainBytes = Buffer.from(plainText, 'utf8');
    const origSha = crypto.createHash('sha256').update(plainBytes).digest('hex');

    const salt = crypto.randomBytes(16);
    const wrapIv = crypto.randomBytes(12);
    const dataIv = crypto.randomBytes(12);
    const baseKey = await wc.subtle.importKey('raw', Buffer.from('AlphaVaultSecret99!', 'utf8'), 'PBKDF2', false, ['deriveKey']);
    const kek = await wc.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['wrapKey', 'unwrapKey'],
    );
    const fileDek = await wc.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const wrappedDek = new Uint8Array(await wc.subtle.wrapKey('raw', fileDek, kek, { name: 'AES-GCM', iv: wrapIv }));
    const cipherBuf = new Uint8Array(await wc.subtle.encrypt({ name: 'AES-GCM', iv: dataIv }, fileDek, plainBytes));

    const shardArr = encodeRs22(cipherBuf);
    const shardsPayload = shardArr.map((buf, idx) => ({
      index: idx,
      role: idx < 2 ? 'data' : 'parity',
      label: idx < 2 ? `D${idx}` : `P${idx - 2}`,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      data_base64: Buffer.from(buf).toString('base64'),
    }));

    const upRes = await startupAClient.post('/api/mesh/e2ee-upload', {
      file_name: 'cap-table.txt',
      mime_type: 'text/plain',
      original_size: plainBytes.length,
      original_sha256: origSha,
      client_wrap_meta: {
        alg: 'AES-256-GCM',
        kdf: 'PBKDF2-SHA256',
        iterations: 210000,
        salt_b64: salt.toString('base64'),
        wrap_iv_hex: wrapIv.toString('hex'),
        wrapped_dek_b64: Buffer.from(wrappedDek).toString('base64'),
        data_iv_hex: dataIv.toString('hex'),
        cipher_size: cipherBuf.length,
        version: 1,
      },
      shards: shardsPayload,
    });
    assert.equal(upRes.status, 201);
    assert.equal(upRes.data.manifest.e2ee_mode, 'client_zk');
    const manifestId = upRes.data.manifest.id;

    // Cross-org shard fetch blocked with 404
    const crossFetch = await ekotechClient.get(`/api/mesh/e2ee/${manifestId}/shards`);
    assert.equal(crossFetch.status, 404);

    // Owner fetches opaque shards & unwraps File_DEK locally -> decrypts original text
    const ownFetch = await startupAClient.get(`/api/mesh/e2ee/${manifestId}/shards`);
    assert.equal(ownFetch.status, 200);
    assert.equal(ownFetch.data.shards.length, 4);

    const d0Buf = Buffer.from(ownFetch.data.shards.find((s) => s.index === 0).data_base64, 'base64');
    const d1Buf = Buffer.from(ownFetch.data.shards.find((s) => s.index === 1).data_base64, 'base64');
    const reconstructedCipher = Buffer.concat([d0Buf, d1Buf]).subarray(0, ownFetch.data.client_wrap_meta.cipher_size);

    const unwrappedDek = await wc.subtle.unwrapKey(
      'raw',
      Buffer.from(ownFetch.data.client_wrap_meta.wrapped_dek_b64, 'base64'),
      kek,
      { name: 'AES-GCM', iv: Buffer.from(ownFetch.data.client_wrap_meta.wrap_iv_hex, 'hex') },
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const decrypted = Buffer.from(
      await wc.subtle.decrypt(
        { name: 'AES-GCM', iv: Buffer.from(ownFetch.data.client_wrap_meta.data_iv_hex, 'hex') },
        unwrappedDek,
        reconstructedCipher,
      ),
    );
    assert.equal(decrypted.toString('utf8'), plainText);
  });

  await step('RFC 6238 TOTP 2FA setup, verify, enforced login & disable work end-to-end', async () => {
    const setupRes = await opsClient.post('/api/auth/2fa/setup', {});
    assert.equal(setupRes.status, 200);
    assert.ok(setupRes.data.secret && setupRes.data.otpauth_uri.startsWith('otpauth://totp/'));

    const validCode = generateTotpCode(setupRes.data.secret);
    const verifyRes = await opsClient.post('/api/auth/2fa/verify', { code: validCode });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.totp_enabled, true);

    // Login without TOTP fails with 401 requires_2fa: true
    const anonOps = makeClient(OPS_BASE);
    const noCodeLogin = await anonOps.post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(noCodeLogin.status, 401);
    assert.equal(noCodeLogin.data.requires_2fa, true);

    // Login with valid TOTP succeeds
    const okLogin = await anonOps.post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
      totp_code: generateTotpCode(setupRes.data.secret),
    });
    assert.equal(okLogin.status, 200);
    assert.equal(okLogin.data.user.totp_enabled, true);

    // Disable 2FA cleanly
    const authedOps = makeClient(OPS_BASE, okLogin.data.token);
    const disRes = await authedOps.post('/api/auth/2fa/disable', { code: generateTotpCode(setupRes.data.secret) });
    assert.equal(disRes.status, 200);
    assert.equal(disRes.data.totp_enabled, false);
  });

  await step('Physical App Split: End-User port blocks /api/platform & /ops; Ops port isolates workspace routes', async () => {
    // Public End-User port returns 404 on platform ops API & /ops route
    const pubPlatform = await ekotechClient.get('/api/platform/overview');
    assert.equal(pubPlatform.status, 404);
    const pubOpsHtml = await fetch(`${BASE}/ops`);
    assert.equal(pubOpsHtml.status, 404);

    // Standalone Ops port allows /api/platform/overview (200) & blocks end-user /api/bootstrap (404)
    const opsOverview = await opsClient.get('/api/platform/overview');
    assert.equal(opsOverview.status, 200);
    const opsBootstrap = await opsClient.get('/api/bootstrap');
    assert.equal(opsBootstrap.status, 404);
  });

  console.log(`\nALL ${passed}/${passed} R15 SECURITY, E2EE, APP SPLIT & COLLAB CHECKS PASSED!\n`);
} finally {
  serverProc.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
