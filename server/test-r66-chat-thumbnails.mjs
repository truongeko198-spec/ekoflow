import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R66: chat pictures carry a small preview that loads fast and follows the picture's access rules.

const TEST_PORT = 3982;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r66-thumbs-'));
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

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

const ids = (list) => (Array.isArray(list) ? list.map((t) => t.id) : []);

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();

  // Bytes only need to look like the type for the server; it never decodes them.
  const bytes = (n, fill) => new Uint8Array(n).fill(fill);
  async function uploadRaw(client, parts, channelId, thumbFor) {
    const fd = new FormData();
    for (const p of parts) fd.append('files', new Blob([p.data], { type: p.type }), p.name);
    if (channelId) fd.append('channel_id', channelId);
    if (thumbFor) fd.append('thumb_for', JSON.stringify(thumbFor));
    const r = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${client.token}` }, body: fd });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  }
  async function download(client, url) {
    const r = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${client.token}` } });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type') || '', size: buf.length, first: buf[0] };
  }
  const uploadsDirCount = () => {
    const dir = path.join(TMP_ROOT, 'uploads');
    return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  };

  try {
    const owner = await login('thaovy@ekotech.io.vn');
    const member = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    const grp = await owner.post('/api/channels', { name: 'R66 Ảnh riêng', visibility: 'private', member_ids: ['u-linhchi'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    let photo;

    await step('1. A picture sent with its preview keeps one file record and gets a preview link', async () => {
      const up = await uploadRaw(
        owner,
        [
          { name: 'r66-photo.jpg', type: 'image/jpeg', data: bytes(200 * 1024, 7) },
          { name: 'r66-photo.thumb.webp', type: 'image/webp', data: bytes(20 * 1024, 9) },
        ],
        grp.data.id,
        [null, 0],
      );
      assert.equal(up.status, 201, JSON.stringify(up.data));
      assert.equal(up.data.files.length, 1, 'the preview is not a file of its own');
      photo = up.data.files[0];
      assert.equal(photo.original_name, 'r66-photo.jpg');
      assert.match(String(photo.thumb_url || ''), /^\/uploads\/.+\.webp$/);
      assert.notEqual(photo.thumb_url, photo.url);
    });

    await step('2. Group members load the small preview; people outside the group get 404 for it', async () => {
      const thumb = await download(member, photo.thumb_url);
      assert.equal(thumb.status, 200);
      assert.equal(thumb.type, 'image/webp');
      assert.equal(thumb.size, 20 * 1024);
      assert.equal(thumb.first, 9);
      assert.equal((await download(member, photo.url)).size, 200 * 1024);
      assert.equal((await download(outsider, photo.thumb_url)).status, 404, 'preview follows the picture');
      assert.equal((await download(outsider, photo.url)).status, 404);
    });

    await step('3. Previews that are too big, not pictures, or attached to a non-picture are dropped', async () => {
      const before = uploadsDirCount();
      const up = await uploadRaw(
        owner,
        [
          { name: 'r66-a.png', type: 'image/png', data: bytes(1000, 1) },
          { name: 'r66-notes.txt', type: 'text/plain', data: bytes(500, 2) },
          { name: 'r66-b.png', type: 'image/png', data: bytes(1000, 3) },
          { name: 'big.webp', type: 'image/webp', data: bytes(400 * 1024, 4) },
          { name: 'fake.webp', type: 'text/html', data: bytes(100, 5) },
          { name: 'for-text.webp', type: 'image/webp', data: bytes(100, 6) },
        ],
        grp.data.id,
        [null, null, null, 0, 2, 1],
      );
      assert.equal(up.status, 201, JSON.stringify(up.data));
      assert.deepEqual(up.data.files.map((f) => f.original_name), ['r66-a.png', 'r66-notes.txt', 'r66-b.png']);
      assert.ok(up.data.files.every((f) => !f.thumb_url), 'no preview kept');
      assert.equal(uploadsDirCount() - before, 3, 'dropped previews are not left on disk');
    });

    await step('4. Up to 20 files still go in one send, each with a preview; 21 files are refused', async () => {
      const parts = [];
      const thumbFor = [];
      for (let i = 0; i < 20; i++) {
        parts.push({ name: `r66-batch-${i}.jpg`, type: 'image/jpeg', data: bytes(2000, i) });
        thumbFor.push(null);
      }
      for (let i = 0; i < 20; i++) {
        parts.push({ name: `t${i}.webp`, type: 'image/webp', data: bytes(300, i) });
        thumbFor.push(i);
      }
      const up = await uploadRaw(owner, parts, grp.data.id, thumbFor);
      assert.equal(up.status, 201, JSON.stringify(up.data));
      assert.equal(up.data.files.length, 20);
      assert.ok(up.data.files.every((f) => f.thumb_url));
      const before = uploadsDirCount();
      const many = [];
      for (let i = 0; i < 21; i++) many.push({ name: `r66-x-${i}.txt`, type: 'text/plain', data: bytes(10, 1) });
      const tooMany = await uploadRaw(owner, many, grp.data.id);
      assert.equal(tooMany.status, 400, JSON.stringify(tooMany.data));
      assert.equal(uploadsDirCount(), before, 'refused files are cleaned up');
      // Uploads without previews work as before.
      const plain = await uploadRaw(owner, [{ name: 'r66-plain.jpg', type: 'image/jpeg', data: bytes(500, 8) }], grp.data.id);
      assert.equal(plain.status, 201);
      assert.ok(!plain.data.files[0].thumb_url);
    });

    await step('5. A video sent with a still frame keeps it as its preview, under the video\'s access rules', async () => {
      const up = await uploadRaw(
        owner,
        [
          { name: 'r66-clip.mp4', type: 'video/mp4', data: bytes(300 * 1024, 11) },
          { name: 'r66-clip.poster.webp', type: 'image/webp', data: bytes(15 * 1024, 12) },
          { name: 'r66-sheet.pdf', type: 'application/pdf', data: bytes(2000, 13) },
          { name: 'r66-sheet.poster.webp', type: 'image/webp', data: bytes(100, 14) },
        ],
        grp.data.id,
        [null, 0, null, 2],
      );
      assert.equal(up.status, 201, JSON.stringify(up.data));
      assert.equal(up.data.files.length, 2);
      const [clip, pdf] = up.data.files;
      assert.match(String(clip.thumb_url || ''), /^\/uploads\//);
      assert.ok(!pdf.thumb_url, 'only pictures and videos get a preview');
      const poster = await download(member, clip.thumb_url);
      assert.equal(poster.status, 200);
      assert.equal(poster.first, 12);
      assert.equal((await download(outsider, clip.thumb_url)).status, 404);
    });

    console.log(`ALL ${passed} R66 CHAT THUMBNAIL TESTS PASSED!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
    if (process.exitCode) console.error(serverErr.slice(-2000));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
