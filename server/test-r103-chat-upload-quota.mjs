import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R103: chat uploads respect the company storage quota (refused before the body is stored),
// count toward it, and files whose messages are gone are cleaned up after a grace period.

const TEST_PORT = 4022;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r103-upload-quota-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const UPLOADS = path.join(TMP_ROOT, 'uploads');
const GRACE_MS = 2500;

let passed = 0;
const TOTAL = 5;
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

async function waitForHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

function makeClient(token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return { token, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), del: (u) => call('DELETE', u) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

async function upload(client, name, bytes, channelId) {
  const fd = new FormData();
  fd.append('files', new Blob([Buffer.alloc(bytes, 97)], { type: 'text/plain' }), name);
  if (channelId) fd.append('channel_id', channelId);
  const r = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${client.token}` }, body: fd });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

function storedName(rec) {
  return String(rec.url || '').split('/uploads/')[1];
}

function withDb(fn) {
  const db = new DatabaseSync(TMP_DB);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function startServer() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_ORPHAN_FILE_GRACE_MS: String(GRACE_MS),
      EKOFLOW_ORPHAN_SWEEP_MS: '1000',
      EKOFLOW_ORPHAN_SWEEP_FIRST_DELAY_MS: '500',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => {
    proc.errText += d.toString();
  });
  return proc;
}

// Declares a large body but sends only its first part, then waits for the answer.
// A server that checks quota first answers at once; one that stores the body first never does.
function partialUpload(token, declaredBytes, sentBytes, waitMs = 2500) {
  return new Promise((resolve) => {
    const boundary = '----r103boundary';
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const req = http.request(`${BASE}/api/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(declaredBytes),
      },
    });
    const timer = setTimeout(() => {
      req.destroy();
      resolve({ status: null });
    }, waitMs);
    req.on('response', (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        clearTimeout(timer);
        req.destroy();
        let data = {};
        try {
          data = JSON.parse(body);
        } catch {}
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', () => {});
    req.write(head);
    req.write(Buffer.alloc(sentBytes, 98));
  });
}

async function run() {
  const proc = startServer();
  try {
    await waitForHealth();
    const owner = await login('thaovy@ekotech.io.vn');
    const orgId = (await owner.get('/api/auth/me')).data.user.active_org_id;
    assert.ok(orgId);
    const ch = await owner.post('/api/channels', { name: 'R103 Files', visibility: 'private', member_ids: ['u-linhchi'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const channelId = ch.data.id;

    const usedNow = () => withDb((db) => db.prepare("SELECT COALESCE(SUM(size_bytes),0) s FROM files WHERE COALESCE(org_id,'org-ekotech') = ? AND in_cloud = 0").get(orgId).s);
    // Read the server's own usage figure from a refused upload, then leave 3000 bytes of room.
    withDb((db) => db.prepare('UPDATE organizations SET storage_quota_bytes = ? WHERE id = ?').run(1, orgId));
    const probe = await upload(owner, 'probe.txt', 10, channelId);
    assert.equal(probe.status, 413, JSON.stringify(probe.data));
    const serverUsed = Number(probe.data.used_bytes);
    assert.ok(Number.isFinite(serverUsed));
    withDb((db) => db.prepare('UPDATE organizations SET storage_quota_bytes = ? WHERE id = ?').run(serverUsed + 3000, orgId));

    let kept;
    await step('1. A chat file that fits is stored and counts toward company storage', async () => {
      const before = usedNow();
      const r = await upload(owner, 'r103-kept.txt', 2000, channelId);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      kept = r.data.files[0];
      assert.equal(usedNow() - before, 2000);
      // Attach it right away, inside the clean-up grace period.
      const sent = await owner.post(`/api/channels/${channelId}/messages`, {
        content: 'kept file',
        attachments: [{ name: kept.original_name, url: kept.url, mime_type: 'text/plain', size: 2000 }],
      });
      assert.equal(sent.status, 201, JSON.stringify(sent.data));
    });

    await step('2. The next file over the quota is refused with STORAGE_QUOTA_EXCEEDED', async () => {
      const r = await upload(owner, 'r103-over.txt', 2000, channelId);
      assert.equal(r.status, 413, JSON.stringify(r.data));
      assert.equal(r.data.code, 'STORAGE_QUOTA_EXCEEDED');
      assert.ok(Number(r.data.used_bytes) >= serverUsed + 2000, 'chat files are part of used storage');
    });

    await step('3. An upload whose declared size cannot fit is refused before its body is received', async () => {
      const filesBefore = new Set(fs.readdirSync(UPLOADS));
      const r = await partialUpload(owner.token, 50 * 1024 * 1024, 256 * 1024);
      assert.equal(r.status, 413, 'answered without waiting for the 50 MB body');
      assert.equal(r.data.code, 'STORAGE_QUOTA_EXCEEDED');
      await new Promise((res) => setTimeout(res, 200));
      const added = fs.readdirSync(UPLOADS).filter((name) => !filesBefore.has(name));
      assert.deepEqual(added, [], 'nothing was written to disk');
    });

    // Room for the clean-up checks.
    withDb((db) => db.prepare('UPDATE organizations SET storage_quota_bytes = ? WHERE id = ?').run(10 * 1024 * 1024 * 1024, orgId));

    const goneUp = await upload(owner, 'r103-deleted.txt', 500, channelId);
    assert.equal(goneUp.status, 201, JSON.stringify(goneUp.data));
    const gone = goneUp.data.files[0];
    const delMsg = await owner.post(`/api/channels/${channelId}/messages`, {
      content: 'to delete',
      attachments: [{ name: gone.original_name, url: gone.url, mime_type: 'text/plain', size: 500 }],
    });
    assert.equal(delMsg.status, 201);
    const delRes = await owner.del(`/api/messages/${delMsg.data.id}`);
    assert.equal(delRes.status, 200, JSON.stringify(delRes.data));
    const neverSent = (await upload(owner, 'r103-never-sent.txt', 500, channelId)).data.files[0];
    const noChannel = (await upload(owner, 'r103-attendance.txt', 500, null)).data.files[0];
    const inCard = (await upload(owner, 'r103-card.txt', 500, channelId)).data.files[0];
    const cardMsg = await owner.post(`/api/channels/${channelId}/messages`, { content: 'card' });
    assert.equal(cardMsg.status, 201);
    withDb((db) =>
      db.prepare('UPDATE messages SET card_payload_json = ? WHERE id = ?').run(JSON.stringify({ file_url: inCard.url }), cardMsg.data.id),
    );

    const rowExists = (rec) => withDb((db) => Boolean(db.prepare('SELECT 1 FROM files WHERE id = ?').get(rec.id)));
    const diskExists = (rec) => fs.existsSync(path.join(UPLOADS, storedName(rec)));

    await step('4. Files whose message is gone (or was never sent) are removed after the grace period', async () => {
      assert.ok(rowExists(gone) && rowExists(neverSent), 'not removed during the grace period');
      const end = Date.now() + GRACE_MS + 6000;
      while (Date.now() < end && (rowExists(gone) || rowExists(neverSent))) {
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(rowExists(gone), false, 'file of a deleted message: row removed');
      assert.equal(diskExists(gone), false, 'file of a deleted message: removed from disk');
      assert.equal(rowExists(neverSent), false, 'upload never sent: row removed');
      assert.equal(diskExists(neverSent), false, 'upload never sent: removed from disk');
    });

    await step('5. Files still attached to a message, and uploads outside chat, are kept', async () => {
      assert.ok(rowExists(kept) && diskExists(kept), 'attached file kept');
      assert.ok(rowExists(noChannel) && diskExists(noChannel), 'upload without a channel kept');
      assert.ok(rowExists(inCard) && diskExists(inCard), 'file referenced by a card kept');
      const dl = await fetch(`${BASE}${kept.url}`, { headers: { Authorization: `Bearer ${owner.token}` } });
      assert.equal(dl.status, 200);
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R103 chat upload quota: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
