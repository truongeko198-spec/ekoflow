import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import zlib from 'node:zlib';

// R67: the server sends JSON and app files compressed, and lets browsers cache build files.

const TEST_PORT = 3983;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r67-gzip-'));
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

// Raw request, so we see the bytes on the wire (fetch would unpack them for us).
function raw(pathname, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: TEST_PORT, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const enc = res.headers['content-encoding'];
        const plain = enc === 'br' ? zlib.brotliDecompressSync(body) : enc === 'gzip' ? zlib.gunzipSync(body) : body;
        resolve({ status: res.statusCode, headers: res.headers, wire: body.length, plain: plain.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  try {
    const user = await login('thaovy@ekotech.io.vn');
    const auth = { Authorization: `Bearer ${user.token}` };
    const dist = path.join('d:\\ekoflow', 'client', 'dist');
    const jsAsset = fs.readdirSync(path.join(dist, 'assets')).find((f) => f.endsWith('.js'));

    await step('1. Large API answers come back compressed with Brotli or gzip, and unpack to the same JSON', async () => {
      const plain = await raw('/api/channels', auth);
      assert.equal(plain.status, 200);
      assert.equal(plain.headers['content-encoding'], undefined, 'no compression unless the client asks');
      const br = await raw('/api/channels', { ...auth, 'Accept-Encoding': 'gzip, deflate, br' });
      assert.equal(br.headers['content-encoding'], 'br');
      assert.match(String(br.headers.vary || ''), /Accept-Encoding/i);
      assert.match(String(br.headers['content-type'] || ''), /application\/json/);
      assert.deepEqual(JSON.parse(br.plain), JSON.parse(plain.plain));
      assert.ok(br.wire < plain.wire / 2, `br ${br.wire} vs plain ${plain.wire}`);
      const gz = await raw('/api/channels', { ...auth, 'Accept-Encoding': 'gzip' });
      assert.equal(gz.headers['content-encoding'], 'gzip');
      assert.deepEqual(JSON.parse(gz.plain), JSON.parse(plain.plain));
    });

    await step('2. Tiny answers and clients that refuse compression get plain bytes', async () => {
      const health = await raw('/api/health', { 'Accept-Encoding': 'br' });
      assert.equal(health.status, 200);
      assert.equal(health.headers['content-encoding'], undefined);
      const refused = await raw('/api/channels', { ...auth, 'Accept-Encoding': 'br;q=0, gzip;q=0' });
      assert.equal(refused.headers['content-encoding'], undefined);
      JSON.parse(refused.plain);
    });

    await step('3. Build files are compressed, cached for a year, and answer 304 when unchanged', async () => {
      const js = await raw(`/assets/${jsAsset}`, { 'Accept-Encoding': 'br' });
      assert.equal(js.status, 200);
      assert.equal(js.headers['content-encoding'], 'br');
      assert.match(String(js.headers['cache-control']), /max-age=31536000.*immutable/);
      assert.match(String(js.headers['content-type']), /javascript/);
      assert.equal(js.plain, fs.readFileSync(path.join(dist, 'assets', jsAsset), 'utf8'));
      const again = await raw(`/assets/${jsAsset}`, { 'Accept-Encoding': 'br', 'If-None-Match': js.headers.etag });
      assert.equal(again.status, 304);
      const asGzip = await raw(`/assets/${jsAsset}`, { 'Accept-Encoding': 'gzip' });
      assert.equal(asGzip.headers['content-encoding'], 'gzip');
      assert.notEqual(asGzip.headers.etag, js.headers.etag, 'each encoding has its own tag');
      const none = await raw(`/assets/${jsAsset}`);
      assert.equal(none.headers['content-encoding'], undefined);
      assert.equal(none.plain.length, js.plain.length);
    });

    await step('4. The app page is checked on every visit, so new releases show at once', async () => {
      const home = await raw('/', { 'Accept-Encoding': 'gzip' });
      assert.equal(home.status, 200);
      assert.equal(home.headers['cache-control'], 'no-cache');
      assert.match(home.plain, /<div id="root">/);
      const deep = await raw('/chat/some-channel', { 'Accept-Encoding': 'br' });
      assert.equal(deep.status, 200);
      assert.equal(deep.headers['content-encoding'], 'br');
      assert.equal(deep.headers['cache-control'], 'no-cache');
      assert.equal(deep.plain, home.plain);
      const sw = await raw('/sw.js', { 'Accept-Encoding': 'br' });
      if (sw.status === 200) assert.equal(sw.headers['cache-control'], 'no-cache');
      const escape = await raw('/assets/..%2f..%2fserver%2findex.mjs', { 'Accept-Encoding': 'br' });
      assert.ok(!escape.plain.includes('express()'), 'no reading outside the build folder');
    });

    await step('5. Chat files may be kept by the viewer\'s own browser for a day, not by shared caches', async () => {
      const fd = new FormData();
      fd.append('files', new Blob(['r67 hello'], { type: 'text/plain' }), 'r67.txt');
      const up = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: auth, body: fd });
      assert.equal(up.status, 201);
      const file = (await up.json()).files[0];
      const got = await raw(file.url, auth);
      assert.equal(got.status, 200);
      assert.equal(got.headers['cache-control'], 'private, max-age=86400');
    });

    console.log(`ALL ${passed} R67 COMPRESSION TESTS PASSED!`);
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
