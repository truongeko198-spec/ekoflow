import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { getPlanCallLimits, vnMonthStartIso } from './utils/planConfig.mjs';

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
  console.log('\n=== R36 Call limits per plan ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r36-limits-'));
  let serverProc = null;

  try {
    await test('Unit: plan names map to call limits, month starts in Vietnam time', async () => {
      assert.deepEqual(getPlanCallLimits('Startup Free'), {
        tier: 'free',
        maxParticipants: 5,
        maxMinutes: 45,
        monthlyMinutes: 1500,
        relayQuotaBytes: 5 * 1024 * 1024 * 1024,
      });
      assert.equal(getPlanCallLimits('').tier, 'free');
      assert.equal(getPlanCallLimits('Standard F3').maxParticipants, 10);
      assert.equal(getPlanCallLimits('Business').maxMinutes, 240);
      assert.equal(getPlanCallLimits('Pro').tier, 'pro');
      assert.equal(getPlanCallLimits('Enterprise Plus').monthlyMinutes, null);
      // 2026-12-31 18:00 UTC is already Jan 1 in Vietnam.
      assert.equal(vnMonthStartIso(Date.parse('2026-12-31T18:00:00Z')), '2026-12-31T17:00:00.000Z');
      assert.equal(vnMonthStartIso(Date.parse('2026-12-15T03:00:00Z')), '2026-11-30T17:00:00.000Z');
    });

    const APP_PORT = 3993;
    const OPS_PORT = 3994;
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
        EKOFLOW_PLATFORM_OPS_KEY: 'r36-limits-ops-key',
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

    const admin = makeClient(APP_BASE);
    const login = await admin.req('POST', '/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(login.status, 200, `login failed: ${login.text} ${serverErr}`);
    admin.setToken(login.data.token);

    const setPlan = (plan) => {
      const c = new DatabaseSync(dbPath);
      c.prepare("UPDATE organizations SET plan = ? WHERE id = 'org-ekotech'").run(plan);
      c.close();
    };
    const start = (title) => admin.req('POST', '/api/huddles/start', { channel_id: 'ch-general', title });
    const leave = (id) => admin.req('POST', `/api/huddles/${id}/leave`);

    await test('A call takes its people and minute limits from the company plan', async () => {
      setPlan('Standard F3');
      const a = await start('Hop plan standard');
      assert.ok(a.status === 200 || a.status === 201, a.text);
      // No SFU is configured here, so peer-to-peer calls keep the cap of 5.
      assert.equal(a.data.max_participants, 5);
      assert.equal(a.data.max_duration_minutes, 120);
      const mins = (Date.parse(a.data.expires_at) - Date.parse(a.data.started_at)) / 60000;
      assert.ok(Math.abs(mins - 120) < 1, `expires after ${mins} minutes`);
      await leave(a.data.id);

      setPlan('Enterprise');
      const b = await start('Hop plan enterprise');
      assert.equal(b.data.max_participants, 5);
      assert.equal(b.data.max_duration_minutes, 480);
      await leave(b.data.id);
    });

    await test('Usage shows the plan, the monthly allowance and the minutes used', async () => {
      setPlan('Startup Free');
      const u = await admin.req('GET', '/api/calls/usage');
      assert.equal(u.status, 200, u.text);
      assert.equal(u.data.tier, 'free');
      assert.equal(u.data.max_participants, 5);
      assert.equal(u.data.monthly_minutes, 1500);
      assert.equal(typeof u.data.used_minutes, 'number');
      assert.equal(u.data.remaining_minutes, Math.max(0, 1500 - u.data.used_minutes));
      assert.equal((await makeClient(APP_BASE).req('GET', '/api/calls/usage')).status, 401);
    });

    await test('When the monthly minutes run out, a new call is refused with a clear reason', async () => {
      setPlan('Startup Free');
      const c = new DatabaseSync(dbPath);
      const startedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const ins = c.prepare(
        "INSERT INTO huddles (id, org_id, channel_id, title, host_id, participants_json, active, started_at, ended_at, max_participants, max_duration_minutes, status_json) VALUES (?, 'org-ekotech', 'ch-general', 'Fake', 'u-minhanh', '[]', 0, ?, ?, 5, 45, '{}')",
      );
      // 35 past calls of 45 minutes = 1575 minutes, over the 1500 free allowance.
      for (let i = 0; i < 35; i++) {
        const s = new Date(Date.now() - (i + 2) * 46 * 60 * 1000).toISOString();
        if (s < vnMonthStartIso()) break;
        ins.run(`hud-r36-fake-${i}`, s, new Date(Date.parse(s) + 45 * 60 * 1000).toISOString());
      }
      // Calls from last month never count.
      ins.run('hud-r36-old', new Date(Date.parse(vnMonthStartIso()) - 3 * 3600 * 1000).toISOString(), startedAt);
      const used = c.prepare("SELECT COUNT(*) AS n FROM huddles WHERE id LIKE 'hud-r36-fake-%'").get().n;
      c.close();
      const u = await admin.req('GET', '/api/calls/usage');
      assert.ok(u.data.used_minutes >= used * 45, `used ${u.data.used_minutes}`);
      if (used * 45 < 1500) return; // Too early in the month to fit 1500 minutes; the counting check above still ran.
      assert.equal(u.data.remaining_minutes, 0);
      const r = await start('Hop khi het phut');
      assert.equal(r.status, 429, r.text);
      assert.equal(r.data.code, 'CALL_MINUTES_EXHAUSTED');
      assert.match(r.data.error, /1500 phút/);

      setPlan('Enterprise');
      const ok = await start('Hop goi enterprise khong gioi han');
      assert.ok(ok.status === 200 || ok.status === 201, ok.text);
      await leave(ok.data.id);
    });
  } finally {
    await stopProc(serverProc);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== R36 Call limits Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
