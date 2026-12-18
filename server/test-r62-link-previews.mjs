import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// R62: link previews fetch real page metadata and never reach private networks.

const TEST_PORT = 3978;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r62-'));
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

function serverEnv() {
  return { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
}
function startServer() {
  return spawn(process.execPath, ['server/index.mjs'], { cwd: 'd:\\ekoflow', env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import http from 'node:http';
import { pathToFileURL } from 'node:url';

function startHtmlServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Fallback title</title>
          <meta property="og:title" content="R62 Bài viết &amp; tin tức">
          <meta property="og:description" content='Mô tả &quot;ngắn&quot; cho trang'>
          <meta property="og:site_name" content="R62 Site">
          <meta property="og:image" content="https://cdn.example.com/r62.png">
          </head><body>hello</body></html>`);
      } else if (req.url === '/plain') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Only a title</title><meta property="og:image" content="/rel.png"></head></html>');
      } else if (req.url === '/r') {
        res.writeHead(302, { Location: '/page' });
        res.end();
      } else if (req.url === '/to-file') {
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        res.end();
      } else if (req.url === '/json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"a":1}');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function run() {
  const mod = await import(pathToFileURL(path.join('d:\\ekoflow', 'server', 'utils', 'linkPreview.mjs')).href);
  const proc = startServer();
  let serverErr = '';
  proc.stderr.on('data', (d) => { serverErr += d.toString(); });
  await waitForHealth();
  const html = await startHtmlServer();
  const port = html.address().port;
  try {
    await step('1. Private, loopback and metadata addresses are recognised', async () => {
      for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '224.0.0.1']) {
        assert.equal(mod.isPublicAddress(ip), false, ip);
      }
      for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '172.32.0.1']) {
        assert.equal(mod.isPublicAddress(ip), true, ip);
      }
      assert.equal(mod.normalizePreviewUrl('file:///etc/passwd'), null);
      assert.equal(mod.normalizePreviewUrl('javascript:alert(1)'), null);
      assert.equal(mod.normalizePreviewUrl('http://user:pw@example.com/'), null);
      assert.equal(mod.normalizePreviewUrl('http://example.com:8080/'), null);
      assert.equal(mod.normalizePreviewUrl('https://example.com/a#frag'), 'https://example.com/a');
    });

    await step('2. The API refuses to fetch internal addresses', async () => {
      const anon = await makeClient().get(`/api/link-preview?url=${encodeURIComponent('https://example.com/')}`);
      assert.equal(anon.status, 401);
      const me = await login('ducminh@ekotech.io.vn');
      for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://[::ffff:127.0.0.1]/']) {
        const r = await me.get(`/api/link-preview?url=${encodeURIComponent(u)}`);
        assert.equal(r.status, 200, u);
        assert.equal(r.data.ok, false, `${u} ${JSON.stringify(r.data)}`);
        assert.ok(['BLOCKED', 'FETCH_FAILED'].includes(r.data.error), `${u} ${JSON.stringify(r.data)}`);
      }
      const port8080 = await me.get(`/api/link-preview?url=${encodeURIComponent(`http://127.0.0.1:${port}/page`)}`);
      assert.equal(port8080.data.ok, false);
      assert.equal(port8080.data.error, 'INVALID_URL');
      const bad = await me.get(`/api/link-preview?url=${encodeURIComponent('ftp://example.com/x')}`);
      assert.equal(bad.data.error, 'INVALID_URL');
    });

    await step('3. Page metadata is read: og tags, entities, https image, redirects', async () => {
      process.env.EKOFLOW_LINK_PREVIEW_ALLOW_PRIVATE = '1';
      const p = await mod.fetchLinkPreview(`http://127.0.0.1:${port}/page`);
      assert.equal(p.ok, true, JSON.stringify(p));
      assert.equal(p.title, 'R62 Bài viết & tin tức');
      assert.equal(p.description, 'Mô tả "ngắn" cho trang');
      assert.equal(p.site_name, 'R62 Site');
      assert.equal(p.image, 'https://cdn.example.com/r62.png');
      const plain = await mod.fetchLinkPreview(`http://127.0.0.1:${port}/plain`);
      assert.equal(plain.title, 'Only a title');
      assert.equal(plain.image, '', 'non-https image dropped');
      const red = await mod.fetchLinkPreview(`http://127.0.0.1:${port}/r`);
      assert.equal(red.title, 'R62 Bài viết & tin tức');
      assert.equal((await mod.fetchLinkPreview(`http://127.0.0.1:${port}/to-file`)).error, 'INVALID_URL');
      assert.equal((await mod.fetchLinkPreview(`http://127.0.0.1:${port}/json`)).error, 'NOT_HTML');
      delete process.env.EKOFLOW_LINK_PREVIEW_ALLOW_PRIVATE;
      const blocked = await mod.fetchLinkPreview(`http://127.0.0.1:${port}/page`);
      assert.equal(blocked.ok, false);
    });

    await step('4. Results are cached so a URL is fetched once', async () => {
      const db = new DatabaseSync(TMP_DB);
      const rows = db.prepare('SELECT url, ok FROM link_previews').all();
      db.close();
      assert.ok(rows.some((r) => r.url === 'http://169.254.169.254/latest/meta-data/' && r.ok === 0), JSON.stringify(rows));
    });

    console.log(`ALL ${passed} R62 LINK PREVIEW TESTS PASSED!`);
  } catch (err) {
    if (serverErr) console.error(serverErr.slice(-1500));
    throw err;
  } finally {
    html.close();
    proc.kill();
    await sleep(400);
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
