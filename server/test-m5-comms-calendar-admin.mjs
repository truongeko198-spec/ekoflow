import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3955;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m5-${Date.now()}.db`);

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
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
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
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), user: data.user };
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

    await step('EkoChat channel mode, forum topics, silent message & jump context', async () => {
      const modeRes = await admin.http.patch('/api/channels/ch-general/mode', { channel_mode: 'forum' });
      assert.equal(modeRes.status, 200);
      assert.equal(modeRes.data.channel_mode, 'forum');

      const topicRes = await member.http.post('/api/channels/ch-general/topics', { title: 'Kế hoạch Q4' });
      assert.equal(topicRes.status, 201);

      const msgRes = await member.http.post('/api/channels/ch-general/messages', {
        content: 'Báo cáo im lặng trong chủ đề Q4',
        topic_id: topicRes.data.id,
        is_silent: true,
      });
      assert.equal(msgRes.status, 201);
      assert.equal(Boolean(msgRes.data.is_silent), true);
      assert.equal(msgRes.data.topic_id, topicRes.data.id);

      const topicMsgs = await admin.http.get(`/api/channels/ch-general/topics/${topicRes.data.id}/messages`);
      assert.equal(topicMsgs.status, 200);
      assert.ok(topicMsgs.data.some((m) => m.id === msgRes.data.id));

      const ctx = await admin.http.get(`/api/messages/${msgRes.data.id}/context`);
      assert.equal(ctx.status, 200);
      assert.equal(ctx.data.target_id, msgRes.data.id);
    });

    await step('EkoMail templates, mail rules & mail signatures CRUD', async () => {
      const tpl = await member.http.post('/api/mail/templates', {
        name: 'Mẫu M5',
        category: 'Khách hàng',
        subject: 'Cảm ơn quý khách',
        body: 'Nội dung mẫu M5',
      });
      assert.equal(tpl.status, 201);
      assert.equal((await member.http.del(`/api/mail/templates/${tpl.data.id}`)).status, 200);

      const rule = await member.http.post('/api/mail/rules', {
        name: 'Lọc hóa đơn',
        match_field: 'subject',
        match_value: 'Hóa đơn',
        action_type: 'label',
        action_value: 'Kế toán',
      });
      assert.equal(rule.status, 201);
      const rules = await member.http.get('/api/mail/rules');
      assert.ok(rules.data.some((r) => r.id === rule.data.id));
      assert.equal((await member.http.del(`/api/mail/rules/${rule.data.id}`)).status, 200);

      const sig = await member.http.post('/api/mail/signatures', {
        name: 'Chữ ký M5',
        content: 'Trân trọng,\nĐức Minh',
        is_default: true,
      });
      assert.equal(sig.status, 201);
      const sigs = await member.http.get('/api/mail/signatures');
      assert.ok(sigs.data.some((s) => s.id === sig.data.id && s.is_default));
      assert.equal((await member.http.del(`/api/mail/signatures/${sig.data.id}`)).status, 200);
    });

    await step('EkoCalendar availability, RSVP, patch event & 1-click meeting minutes', async () => {
      const ev = await admin.http.post('/api/calendar', {
        title: 'Họp đồng bộ M5',
        event_date: '2026-11-28',
        start_time: '09:00',
        end_time: '10:00',
        event_type: 'meeting',
        attendees: [admin.user.id, member.user.id],
      });
      assert.equal(ev.status, 201);

      const avail = await admin.http.get(`/api/calendar/availability?date=2026-11-28&users=${member.user.id}&duration=60`);
      assert.equal(avail.status, 200);
      assert.ok(Array.isArray(avail.data.free_slots));

      const rsvp = await member.http.post(`/api/calendar/${ev.data.id}/rsvp`, { status: 'accepted', note: 'Sẽ tham gia' });
      assert.equal(rsvp.status, 200);

      const rsvps = await admin.http.get(`/api/calendar/${ev.data.id}/rsvps`);
      assert.equal(rsvps.status, 200);
      assert.ok(rsvps.data.some((r) => r.user_id === member.user.id && r.status === 'accepted'));

      const patched = await admin.http.patch(`/api/calendar/${ev.data.id}`, { title: 'Họp đồng bộ M5 (Updated)' });
      assert.equal(patched.status, 200);

      const mins = await admin.http.post(`/api/calendar/${ev.data.id}/meeting-minutes`, {});
      assert.equal(mins.status, 201);
      assert.ok(mins.data.doc_id);
    });

    await step('Admin webhooks, custom RBAC role, DLP policies & audit CSV export', async () => {
      const hook = await admin.http.post('/api/admin/webhooks', {
        name: 'ERP Sync M5',
        url: 'https://example.invalid/webhook',
        events: ['approval.created', 'task.completed'],
      });
      assert.equal(hook.status, 201);
      assert.ok(hook.data.secret);

      const delivs = await admin.http.get(`/api/admin/webhooks/${hook.data.id}/deliveries`);
      assert.equal(delivs.status, 200);
      assert.equal((await admin.http.del(`/api/admin/webhooks/${hook.data.id}`)).status, 200);

      const role = await admin.http.post('/api/admin/roles', {
        role_key: 'auditor_m5',
        label: 'Kiểm toán viên',
        clone_from: 'member',
      });
      assert.equal(role.status, 201);
      assert.equal((await admin.http.del('/api/admin/roles/auditor_m5')).status, 200);

      const pol = await admin.http.patch('/api/admin/organization', {
        policies: { watermark_enabled: true, dlp_block_guest_download: true },
      });
      assert.equal(pol.status, 200);
      const orgPol = await member.http.get('/api/org/policies');
      assert.equal(orgPol.status, 200);
      assert.equal(orgPol.data.policies.watermark_enabled, true);
      assert.equal(orgPol.data.policies.dlp_block_guest_download, true);

      const csvRes = await admin.http.get('/api/admin/audit-logs/export?limit=10');
      assert.equal(csvRes.status, 200);
      assert.ok(typeof csvRes.data === 'string' && csvRes.data.includes('"Time","Actor","Action"'));
    });

    console.log(`\nPASS: ${passed}/4 M5 Comms, Calendar & Admin Enterprise checks passed!`);
  } finally {
    proc.kill();
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
