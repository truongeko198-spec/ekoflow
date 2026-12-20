import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R107: in a big group a regular member's @all pings nobody, so it must not count as a
// mention either (red badge, "mentions" filter). An allowed @all and a direct @name still do.

const TEST_PORT = 4025;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r107-all-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const BROAD = '@' + 'all';

let passed = 0;
const TOTAL = 4;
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
  for (let i = 0; i < 120; i++) {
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
  return { token, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b) };
}

async function login(user) {
  const r = await makeClient().post('/api/auth/login', { email: `${user}@ekotech.io.vn`, password: '123456' });
  assert.equal(r.status, 200, `login ${user}: ${JSON.stringify(r.data)}`);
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
      EKOFLOW_BROAD_MENTION_LIMIT: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  return proc;
}

async function run() {
  const proc = startServer();
  try {
    await waitForHealth();
    const owner = await login('giahuy');
    const regular = await login('ducminh');
    const reader = await login('linhchi');
    const grp = await owner.post('/api/channels', { name: 'R107 Big', visibility: 'private', member_ids: ['u-ducminh', 'u-linhchi'] });
    assert.equal(grp.status, 201, JSON.stringify(grp.data));
    const chId = grp.data.id;
    const mentionCount = async () => (await reader.get('/api/channels')).data.find((c) => c.id === chId)?.mention_count;
    const mentionFilter = async () => {
      const r = await reader.get(`/api/channels/${chId}/messages?filter=mentions&limit=50`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return r.data.map((m) => m.id);
    };

    let blockedId;
    await step('1. A blocked broad mention leaves the mention badge at 0', async () => {
      const m = await regular.post(`/api/channels/${chId}/messages`, { content: `${BROAD} ơi xem giúp`, mentions: ['all'] });
      assert.equal(m.status, 201, JSON.stringify(m.data));
      assert.equal(m.data.mention_all_blocked, true);
      blockedId = m.data.id;
      assert.equal(await mentionCount(), 0);
    });

    await step('2. It does not show under the "mentions" filter', async () => {
      assert.ok(!(await mentionFilter()).includes(blockedId));
    });

    await step('3. The owner\'s broad mention is allowed and counts', async () => {
      const m = await owner.post(`/api/channels/${chId}/messages`, { content: `${BROAD} họp lúc 3 giờ`, mentions: ['all'] });
      assert.equal(m.status, 201);
      assert.equal(m.data.mention_all_blocked, undefined);
      assert.equal(await mentionCount(), 1);
      assert.ok((await mentionFilter()).includes(m.data.id));
    });

    await step('4. A direct @name from a regular member still counts', async () => {
      const m = await regular.post(`/api/channels/${chId}/messages`, { content: 'nhờ @Linh Chi duyệt', mentions: ['u-linhchi'] });
      assert.equal(m.status, 201);
      assert.equal(await mentionCount(), 2);
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R107 blocked broad mention: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
