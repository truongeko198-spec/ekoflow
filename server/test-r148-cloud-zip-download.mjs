import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import JSZip from 'jszip';

const TEST_PORT = 4595;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-zip-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function step(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
}

function client(token) {
  const headers = { Authorization: `Bearer ${token}` };
  const call = async (method, url, body, extra = {}) => {
    const isBuf = Buffer.isBuffer(body);
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { ...headers, ...(isBuf ? {} : { 'Content-Type': 'application/json' }), ...extra },
      body: body === undefined ? undefined : isBuf ? body : JSON.stringify(body),
    });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, type, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  return {
    post: (u, b, e) => call('POST', u, b, e),
    put: (u, b, e) => call('PUT', u, b, e),
  };
}

async function upload(http, { name, text, folder_id = 'fld-root', visibility = 'team' }) {
  const bytes = Buffer.from(text);
  const h = crypto.createHash('sha256').update(bytes).digest('hex');
  const init = await http.post('/api/cloud/uploads/init', { name, mime_type: 'text/plain', size_bytes: bytes.length, chunk_hashes: [h], folder_id });
  assert.ok(init.status === 200 || init.status === 201, JSON.stringify(init.data));
  if (!init.data.receivedIndices.includes(0)) {
    const put = await http.put(`/api/cloud/uploads/${init.data.sessionId}/chunk/0`, bytes, {
      'Content-Type': 'application/octet-stream',
      'X-Chunk-Hash': h,
    });
    assert.equal(put.status, 200, JSON.stringify(put.data));
  }
  const done = await http.post(`/api/cloud/uploads/${init.data.sessionId}/complete`, { visibility });
  assert.equal(done.status, 201, JSON.stringify(done.data));
  return done.data.file;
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
      EKOFLOW_ZIP_MAX_BYTES: '4096',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const login = (email) =>
      fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: '123456' }),
      }).then((r) => r.json());
    const admin = client((await login('minhanh@ekotech.io.vn')).token);
    const member = client((await login('thaovy@ekotech.io.vn')).token);

    const folder = await admin.post('/api/cloud/folders', { name: 'Hợp đồng 2027' });
    assert.ok(folder.status === 200 || folder.status === 201, JSON.stringify(folder.data));
    const folderId = folder.data.id || folder.data.folder?.id;
    const sub = await admin.post('/api/cloud/folders', { name: 'Phụ lục', parent_id: folderId });
    const subId = sub.data.id || sub.data.folder?.id;
    const a = await upload(admin, { name: 'hop-dong.txt', text: 'Hop dong A', folder_id: folderId });
    const b = await upload(admin, { name: 'hop-dong.txt', text: 'Hop dong B', folder_id: folderId });
    await upload(admin, { name: 'phu-luc.txt', text: 'Phu luc 1', folder_id: subId });
    const secret = await upload(admin, { name: 'luong.txt', text: 'Bang luong', folder_id: folderId, visibility: 'private' });

    await step('selected files come back as one zip with unique names', async () => {
      const res = await admin.post('/api/cloud/download-zip', { file_ids: [a.id, b.id] });
      assert.equal(res.status, 200);
      assert.ok(res.type.includes('application/zip'));
      const zip = await JSZip.loadAsync(res.data);
      const names = Object.keys(zip.files).sort();
      assert.deepEqual(names, ['hop-dong (2).txt', 'hop-dong.txt']);
      assert.equal(await zip.file('hop-dong.txt').async('string'), 'Hop dong A');
    });

    await step('a folder keeps its subfolders and hides files the user cannot open', async () => {
      const own = await JSZip.loadAsync((await admin.post('/api/cloud/download-zip', { folder_id: folderId })).data);
      assert.ok(own.file('Phụ lục/phu-luc.txt'));
      assert.ok(own.file('luong.txt'));
      const res = await member.post('/api/cloud/download-zip', { folder_id: folderId });
      assert.equal(res.status, 200);
      const zip = await JSZip.loadAsync(res.data);
      assert.ok(zip.file('Phụ lục/phu-luc.txt'));
      assert.equal(zip.file('luong.txt'), null);
      const direct = await member.post('/api/cloud/download-zip', { file_ids: [secret.id] });
      assert.equal(direct.status, 404);
    });

    await step('empty requests and oversized archives are refused', async () => {
      assert.equal((await admin.post('/api/cloud/download-zip', {})).status, 400);
      await upload(admin, { name: 'big.txt', text: 'x'.repeat(5000), folder_id: subId });
      const big = await admin.post('/api/cloud/download-zip', { folder_id: folderId });
      assert.equal(big.status, 413);
      assert.equal(big.data.code, 'ZIP_TOO_LARGE');
    });

    console.log('\nALL R148 CLOUD ZIP DOWNLOAD CHECKS PASSED!');
  } finally {
    proc.kill();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
