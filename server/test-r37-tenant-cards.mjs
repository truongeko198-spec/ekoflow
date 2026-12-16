import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}:`, err?.stack || err);
  }
}


function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: resp.status, data, text };
    },
  };
}

async function waitForHealth(proc, baseUrl) {
  for (let i = 0; i < 75; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', () => resolve());
    try {
      proc.kill('SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
      resolve();
    }, 2000);
  });
}



async function run() {
  console.log('\n=== R37 Tenant isolation for chat cards (polls, standups, kudos, deals, scheduled) ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r37-tenant-'));
  let serverProc = null;
  try {
    const APP_PORT = 3995;
    const OPS_PORT = 3996;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'ekoflow-v2.db');
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r37-tenant-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    serverProc.stdout.on('data', () => {});
    await waitForHealth(serverProc, APP_BASE);

    const loginAs = async (email, password = '123456') => {
      const c = makeClient(APP_BASE);
      const r = await c.req('POST', '/api/auth/login', { email, password });
      assert.equal(r.status, 200, `login ${email}: ${r.text} ${serverErr}`);
      c.setToken(r.data.token);
      c.user = r.data.user;
      return c;
    };
    const adminA = await loginAs('minhanh@ekotech.io.vn');
    const memberA = await loginAs('ducminh@ekotech.io.vn');
    const anon = makeClient(APP_BASE);
    const regB = await anon.req('POST', '/api/auth/register', {
      name: 'Founder Gamma R37',
      email: 'founder@gamma-r37.io',
      password: 'Password123',
      company_name: 'Gamma Org R37',
    });
    assert.equal(regB.status, 201, regB.text);
    const adminB = makeClient(APP_BASE);
    adminB.setToken(regB.data.token);
    adminB.user = regB.data.user;
    const orgB = (await adminB.req('GET', '/api/auth/me')).data?.active_org_id || adminB.user.active_org_id;
    assert.ok(orgB && orgB !== 'org-ekotech', `org B id: ${orgB}`);

    const countMsgs = (channelId) => {
      const c = new DatabaseSync(dbPath, { readOnly: true });
      const n = c.prepare('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?').get(channelId).n;
      c.close();
      return n;
    };

    await test('Polls: no posting or voting into another company channel; options are validated', async () => {
      const before = countMsgs('ch-general');
      const cross = await adminB.req('POST', '/api/polls', { question: 'Hijack?', options: ['a', 'b'], channel_id: 'ch-general' });
      assert.equal(cross.status, 404, cross.text);
      assert.equal(countMsgs('ch-general'), before, 'no message may land in EkoTech general');

      const ok = await adminA.req('POST', '/api/polls', { question: 'Ăn trưa ở đâu?', options: ['Phở', ' ', 'Cơm'], channel_id: 'ch-general' });
      assert.equal(ok.status, 201, ok.text);
      assert.equal(ok.data.poll.options.length, 2, 'blank options are dropped');
      const pollId = ok.data.poll.id;
      const row = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(row.prepare('SELECT org_id FROM polls WHERE id = ?').get(pollId).org_id, 'org-ekotech');
      row.close();

      assert.equal((await adminB.req('POST', `/api/polls/${pollId}/vote`, { option_id: 'opt-1' })).status, 404);
      assert.equal((await memberA.req('POST', `/api/polls/${pollId}/vote`, { option_id: 'opt-99' })).status, 400);
      const vote = await memberA.req('POST', `/api/polls/${pollId}/vote`, { option_id: 'opt-1' });
      assert.equal(vote.status, 200, vote.text);

      const many = await adminA.req('POST', '/api/polls', { question: 'Q', options: Array.from({ length: 13 }, (_, i) => `o${i}`) });
      assert.equal(many.status, 400);
    });

    await test('Standups: saved under the poster company; posting into a foreign channel is refused', async () => {
      const before = countMsgs('ch-general');
      const cross = await adminB.req('POST', '/api/standups', { today: 'Hack', channel_id: 'ch-general' });
      assert.equal(cross.status, 404, cross.text);
      assert.equal(countMsgs('ch-general'), before);
      const quiet = await adminB.req('POST', '/api/standups', { today: 'Làm báo cáo' });
      assert.equal(quiet.status, 201, quiet.text);
      assert.equal(quiet.data.org_id, orgB);
      const mine = await memberA.req('POST', '/api/standups', { today: 'Thiết kế màn hình', channel_id: 'ch-general' });
      assert.equal(mine.status, 201);
      assert.equal(mine.data.org_id, 'org-ekotech');
    });

    await test('Kudos: only to colleagues in the same company, not to yourself, at most 10 a day', async () => {
      const xpBefore = new DatabaseSync(dbPath, { readOnly: true });
      const xp0 = xpBefore.prepare("SELECT xp FROM users WHERE id = 'u-ducminh'").get().xp;
      xpBefore.close();
      const cross = await adminB.req('POST', '/api/kudos', { to_user_id: 'u-ducminh', message: 'free xp', xp_amount: 100 });
      assert.equal(cross.status, 404, cross.text);
      const self = await memberA.req('POST', '/api/kudos', { to_user_id: memberA.user.id, message: 'me' });
      assert.equal(self.status, 400);
      const xpAfter = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(xpAfter.prepare("SELECT xp FROM users WHERE id = 'u-ducminh'").get().xp, xp0, 'no XP from another company');
      xpAfter.close();
      let last = null;
      for (let i = 0; i < 11; i++) {
        last = await adminA.req('POST', '/api/kudos', { to_user_id: 'u-ducminh', message: `Cảm ơn ${i}`, xp_amount: 5 });
        if (i < 10) assert.equal(last.status, 201, last.text);
      }
      assert.equal(last.status, 429);
    });

    await test('Deals: a new deal belongs to its own company and cannot be edited from another', async () => {
      const dB = await adminB.req('POST', '/api/deals', { brand_name: 'Gamma Brand', campaign_title: 'Tết' });
      assert.equal(dB.status, 201, dB.text);
      assert.equal(dB.data.org_id, orgB, 'deal must not fall into EkoTech');
      const dA = await adminA.req('POST', '/api/deals', { brand_name: 'Eko Brand', campaign_title: 'Noel' });
      assert.equal(dA.data.org_id, 'org-ekotech');
      assert.equal((await adminB.req('PATCH', `/api/deals/${dA.data.id}`, { stage: 'won' })).status, 404);
      assert.equal((await adminA.req('PATCH', `/api/deals/${dA.data.id}`, { stage: 'won' })).data.stage, 'won');
    });

    await test('Scheduled messages: an admin of another company cannot send or delete them', async () => {
      const sendAt = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
      const sch = await memberA.req('POST', '/api/channels/ch-general/scheduled', { content: 'Họp lúc 3h', send_at: sendAt });
      assert.equal(sch.status, 201, sch.text);
      assert.equal((await adminB.req('POST', `/api/scheduled/${sch.data.id}/send-now`)).status, 404);
      assert.equal((await adminB.req('DELETE', `/api/scheduled/${sch.data.id}`)).status, 404);
      assert.equal((await adminB.req('PATCH', `/api/scheduled/${sch.data.id}`, { content: 'x' })).status, 404);
      const stillThere = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(stillThere.prepare('SELECT status FROM scheduled_messages WHERE id = ?').get(sch.data.id).status, 'pending');
      stillThere.close();
      assert.equal((await adminA.req('DELETE', `/api/scheduled/${sch.data.id}`)).status, 200);
    });
  } finally {
    await stopProc(serverProc);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== R37 Tenant cards Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
