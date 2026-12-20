import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// R104: with EKOFLOW_FIELD_ENCRYPTION=1, message search still finds messages (it matches the
// decrypted text in memory) and no readable copy of a message is written to the search index.

const TEST_PORT = 4023;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r104-enc-search-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
const TOTAL = 7;
const SCAN_CAP = 12;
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
    return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) };
  };
  return { token, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b) };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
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
      EKOFLOW_FIELD_ENCRYPTION: '1',
      EKOFLOW_ENC_SEARCH_SCAN_CAP: String(SCAN_CAP),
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

async function run() {
  const proc = startServer();
  try {
    await waitForHealth();
    const owner = await login('thaovy@ekotech.io.vn');
    const member = await login('linhchi@ekotech.io.vn');
    const outsider = await login('ducminh@ekotech.io.vn');
    const ch = await owner.post('/api/channels', { name: 'R104 Enc', visibility: 'private', member_ids: ['u-linhchi'] });
    assert.equal(ch.status, 201, JSON.stringify(ch.data));
    const chId = ch.data.id;
    const send = async (client, content) => {
      const r = await client.post(`/api/channels/${chId}/messages`, { content });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.id;
    };
    const target = await send(owner, 'Chốt hợp đồng Zentaro quý bốn trước thứ sáu');
    const second = await send(member, 'Zentaro gửi lại bản hợp đồng đã ký');
    await send(owner, 'Họp giao ban sáng mai lúc chín giờ');

    const search = (client, q, extra = '') => client.get(`/api/channels/${chId}/messages?q=${encodeURIComponent(q)}&limit=50${extra}`);

    await step('1. Messages are stored encrypted and the search index holds no readable copy', async () => {
      const db = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = db.prepare('SELECT content FROM messages WHERE id = ?').get(target);
        assert.ok(String(row.content).startsWith('ekof1:'), 'content is ciphertext');
        // fts_messages only exists on databases that still have the old duplicate index.
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE name IN ('messages_fts', 'fts_messages')")
          .all()
          .map((r) => r.name);
        assert.ok(tables.includes('messages_fts'));
        for (const table of tables) {
          const hit = db.prepare(`SELECT content FROM ${table} WHERE id = ?`).get(target);
          assert.ok(!String(hit?.content || '').includes('Zentaro'), `${table} has no plain text`);
        }
      } finally {
        db.close();
      }
    });

    await step('2. Searching a chat finds the encrypted messages that contain the words', async () => {
      const r = await search(owner, 'Zentaro');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const ids = r.data.map((m) => m.id);
      assert.deepEqual(ids.sort(), [target, second].sort());
      assert.ok(r.data.every((m) => !String(m.content).startsWith('ekof1:')), 'results come back readable');
      assert.equal(r.headers.get('x-total-count'), '2');
      assert.equal(r.headers.get('x-search-scan-capped'), 'false');
    });

    await step('3. Words match without accents and by prefix, and every word must be present', async () => {
      assert.deepEqual((await search(owner, 'hop dong')).data.map((m) => m.id).sort(), [target, second].sort());
      assert.deepEqual((await search(owner, 'quy bon')).data.map((m) => m.id), [target]);
      assert.deepEqual((await search(owner, 'Zent')).data.length, 2);
      assert.deepEqual((await search(owner, 'Zentaro giao ban')).data, []);
    });

    await step('4. Paging works over the matches', async () => {
      const first = await owner.get(`/api/channels/${chId}/messages?q=Zentaro&limit=1`);
      assert.equal(first.data.length, 1);
      assert.equal(first.headers.get('x-has-more'), 'true');
      const next = await owner.get(`/api/channels/${chId}/messages?q=Zentaro&limit=1&offset=1`);
      assert.equal(next.data.length, 1);
      assert.notEqual(next.data[0].id, first.data[0].id);
      assert.equal(next.headers.get('x-has-more'), 'false');
    });

    await step('5. Global search finds them, with a readable snippet', async () => {
      const r = await member.get(`/api/search?q=${encodeURIComponent('hợp đồng Zentaro')}&type=message`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const hits = (r.data.results || []).filter((x) => x.type === 'message');
      assert.deepEqual(hits.map((h) => h.id).sort(), [target, second].sort());
      assert.ok(hits.every((h) => h.title.includes('Zentaro') && !h.title.includes('ekof1')), JSON.stringify(hits));
    });

    await step('6. Someone outside the private chat finds nothing', async () => {
      const r = await outsider.get(`/api/search?q=Zentaro&type=message`);
      assert.equal(r.status, 200);
      assert.equal((r.data.results || []).filter((x) => x.type === 'message').length, 0);
      const direct = await search(outsider, 'Zentaro');
      assert.notEqual(direct.status, 200);
    });

    await step('7. When older messages fall outside the scan limit, the answer says so', async () => {
      for (let i = 0; i < SCAN_CAP; i++) await send(owner, `Tin đệm số ${i}`);
      const r = await search(owner, 'Zentaro');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('x-search-scan-capped'), 'true');
      assert.deepEqual(r.data, [], 'the two matches are older than the newest SCAN_CAP messages');
      const g = await member.get(`/api/search?q=Zentaro&type=message`);
      assert.equal(g.data.message_scan_capped, true);
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R104 encrypted message search: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
