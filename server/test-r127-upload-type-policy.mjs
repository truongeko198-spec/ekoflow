import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R127: an org can block risky file types on upload.

const TEST_PORT = 4050;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r127-upload-'));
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
    patch: (u, b = {}) => call('PATCH', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}


async function loginAs(email, ua) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return makeClient(data.token);
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });
  await waitForHealth();

  try {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0';
    const admin = await loginAs('minhanh@ekotech.io.vn', UA);
    const manager = await loginAs('giahuy@ekotech.io.vn', UA);
    const member = await loginAs('ducminh@ekotech.io.vn', UA);

    const upload = async (client, name) => {
      const fd = new FormData();
      fd.append('files', new Blob([Buffer.from('data')], { type: 'application/octet-stream' }), name);
      const r = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${client.token}` }, body: fd });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    const uploadDir = path.join(TMP_ROOT, 'uploads');
    const countUploads = () => (fs.existsSync(uploadDir) ? fs.readdirSync(uploadDir).length : 0);

    await step('1. Off by default, only admins can change it, bad input is refused', async () => {
      assert.equal((await upload(member, 'setup.exe')).status, 201);
      assert.equal((await manager.patch('/api/admin/organization', { policies: { upload_block_executables: true } })).status, 403);
      const bad = await admin.patch('/api/admin/organization', { policies: { upload_blocked_extensions: 'zip, ../x' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.data.code, 'UPLOAD_EXT_INVALID');
      const ok = await admin.patch('/api/admin/organization', { policies: { upload_block_executables: true, upload_blocked_extensions: '.ZIP, *.rar' } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      const { DatabaseSync } = await import('node:sqlite');
      const raw = new DatabaseSync(TMP_DB);
      const policies = JSON.parse(raw.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get().policies_json || '{}');
      raw.close();
      assert.equal(policies.upload_block_executables, true);
      assert.deepEqual(policies.upload_blocked_extensions, ['zip', 'rar']);
    });

    await step('2. Chat uploads with a blocked type are refused and not kept on disk', async () => {
      const before = countUploads();
      assert.ok(before > 0, 'upload folder should hold the earlier file');
      for (const name of ['setup.exe', 'hoa-don.pdf.exe', 'SCRIPT.JS', 'tai-lieu.zip']) {
        const r = await upload(member, name);
        assert.equal(r.status, 400, name);
        assert.equal(r.data.code, 'UPLOAD_TYPE_BLOCKED');
      }
      assert.equal(countUploads(), before);
      assert.equal((await upload(member, 'bao-cao.pdf')).status, 201);
    });

    await step('3. Cloud uploads, new text files and renames follow the same rule', async () => {
      const init = await member.post('/api/cloud/uploads/init', { name: 'tool.msi', size_bytes: 4, chunk_hashes: ['x'] });
      assert.equal(init.status, 400);
      assert.equal(init.data.code, 'UPLOAD_TYPE_BLOCKED');
      const txt = await member.post('/api/cloud/files/create-text', { name: 'run.bat', content: 'x' });
      assert.equal(txt.status, 400);
      const okTxt = await member.post('/api/cloud/files/create-text', { name: 'ghi-chu.md', content: 'x' });
      assert.equal(okTxt.status, 201);
      const rename = await member.patch(`/api/cloud/files/${okTxt.data.file.id}`, { name: 'ghi-chu.rar' });
      assert.equal(rename.status, 400);
      const fine = await member.patch(`/api/cloud/files/${okTxt.data.file.id}`, { name: 'ghi-chu-2.md' });
      assert.equal(fine.status, 200);
    });

    console.log(`R127 upload type policy: ${passed}/3 passed`);
  } catch (err) {
    console.error(serverErr.slice(-2000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
