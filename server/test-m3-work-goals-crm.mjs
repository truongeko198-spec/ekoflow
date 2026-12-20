import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3869;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m3-${Date.now()}.db`);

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
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

function client(token) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token);
  return client(data.token);
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DB_PATH: TMP_DB },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('Task Custom Fields CRUD + meta update + recurring spawn-next', async () => {
      // Company-wide fields are managed by admins/managers (R108); members only fill them in.
      assert.equal((await member.post('/api/tasks/custom-fields', { name: 'Mã chiến dịch', field_type: 'text' })).status, 403);
      const badCf = await admin.post('/api/tasks/custom-fields', { name: '', field_type: 'text' });
      assert.equal(badCf.status, 400);
      const cf = await admin.post('/api/tasks/custom-fields', { name: 'Mã chiến dịch', field_type: 'text' });
      assert.equal(cf.status, 201);
      const list = await member.get('/api/tasks/custom-fields');
      assert.ok(list.data.some((x) => x.id === cf.data.id));

      const t = await admin.post('/api/tasks', { title: 'Báo cáo tuần thứ 2', due_date: '2026-12-01' });
      assert.equal(t.status, 201);
      // Spawn on non-recurring -> 400
      assert.equal((await member.post(`/api/tasks/${t.data.id}/spawn-next`, {})).status, 400);

      const meta = await member.patch(`/api/tasks/${t.data.id}/meta`, {
        recurrence_rule: 'weekly',
        custom_fields: { [cf.data.id]: 'CMP-1212' },
        story_points: 5,
      });
      assert.equal(meta.status, 200);
      assert.equal(meta.data.recurrence_rule, 'weekly');
      assert.equal(meta.data.custom_fields[cf.data.id], 'CMP-1212');

      const nextTask = await member.post(`/api/tasks/${t.data.id}/spawn-next`, {});
      assert.equal(nextTask.status, 201);
      assert.equal(nextTask.data.due_date, '2026-12-08');
      assert.equal(nextTask.data.status, 'todo');

      assert.equal((await member.del(`/api/tasks/custom-fields/${cf.data.id}`)).status, 403);
      assert.equal((await admin.del(`/api/tasks/custom-fields/${cf.data.id}`)).status, 200);
    });

    await step('OKR Check-in logging updates KR + Parent Alignment cycle guard', async () => {
      const p = await admin.post('/api/okrs', {
        objective: 'Mục tiêu công ty 2027',
        key_results: [{ title: 'Tăng doanh thu 50%', target: '5 tỷ', progress: 20 }],
      });
      const c = await admin.post('/api/okrs', {
        objective: 'Mục tiêu Marketing Q1',
        key_results: [{ title: 'Đạt 200 KOC', target: '200', progress: 10 }],
      });
      assert.equal(p.status, 201);
      assert.equal(c.status, 201);

      const krId = c.data.key_results[0].id;
      const ck = await member.post(`/api/okrs/${c.data.id}/checkins`, {
        kr_id: krId,
        progress: 65,
        confidence: 'high',
        note: 'Đã ký 130/200 KOC',
      });
      assert.equal(ck.status, 201);
      assert.equal(ck.data.okr.progress, 65);
      const hist = await member.get(`/api/okrs/${c.data.id}/checkins`);
      assert.equal(hist.data.length, 1);

      // Align child -> parent
      const align = await admin.patch(`/api/okrs/${c.data.id}/parent`, { parent_okr_id: p.data.id });
      assert.equal(align.status, 200);
      assert.equal(align.data.parent_okr_id, p.data.id);

      // Cycle: trying to set parent's parent to child -> 400
      const cycle = await admin.patch(`/api/okrs/${p.data.id}/parent`, { parent_okr_id: c.data.id });
      assert.equal(cycle.status, 400);
      assert.equal((await admin.patch(`/api/okrs/${p.data.id}/parent`, { parent_okr_id: p.data.id })).status, 400);
    });

    await step('CRM Deal Activities & Weighted Pipeline Forecast', async () => {
      const dealsRes = await admin.get('/api/bootstrap');
      const deal = dealsRes.data.deals[0];
      assert.ok(deal?.id);

      assert.equal((await member.post(`/api/deals/${deal.id}/activities`, { activity_type: 'call', content: '' })).status, 400);
      const act = await member.post(`/api/deals/${deal.id}/activities`, {
        activity_type: 'meeting',
        content: 'Họp chốt ngân sách quý với brand manager',
        next_action_date: '2026-12-05',
      });
      assert.equal(act.status, 201);
      const list = await member.get(`/api/deals/${deal.id}/activities`);
      assert.equal(list.data.length, 1);

      const fc = await member.get('/api/deals/forecast');
      assert.equal(fc.status, 200);
      assert.ok(fc.data.total_raw_vnd >= fc.data.total_weighted_vnd);
      assert.equal(fc.data.by_stage.length, 4);
    });

    console.log(`ALL ${passed} M3 WORK, GOALS & CRM TESTS PASSED!`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 400));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(TMP_DB + suffix);
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
