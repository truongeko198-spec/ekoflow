import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3956;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m6-${Date.now()}.db`);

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

    await step('Video Call lifecycle: start, join-code, media state, chat, live EkoDocs notes sync & end summary', async () => {
      const startRes = await admin.http.post('/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Họp triển khai Q4',
      });
      assert.equal(startRes.status, 201);
      const huddle = startRes.data;
      assert.ok(huddle.id);
      assert.match(huddle.meeting_code, /^\d{3}-\d{3}-\d{3}$/);
      assert.ok(huddle.notes_doc_id);

      const docsRes = await admin.http.get('/api/docs');
      assert.equal(docsRes.status, 200);
      assert.ok(docsRes.data.some((d) => d.id === huddle.notes_doc_id), 'Linked meeting note must exist in /api/docs');

      const joinCodeRes = await member.http.post('/api/huddles/join-code', {
        code: huddle.meeting_code.replace(/-/g, ''),
      });
      assert.equal(joinCodeRes.status, 200);
      assert.ok(joinCodeRes.data.participants.includes(member.user.id));

      const stateRes = await member.http.patch(`/api/huddles/${huddle.id}/state`, {
        muted: true,
        camOn: true,
        handRaised: true,
      });
      assert.equal(stateRes.status, 200);
      assert.equal(stateRes.data.participant_states[member.user.id].muted, true);
      assert.equal(stateRes.data.participant_states[member.user.id].camOn, true);
      assert.equal(stateRes.data.participant_states[member.user.id].handRaised, true);

      const chatSend = await member.http.post(`/api/huddles/${huddle.id}/messages`, {
        content: 'Đã kiểm tra tiến độ sprint tuần này',
      });
      assert.equal(chatSend.status, 201);

      const chatList = await admin.http.get(`/api/huddles/${huddle.id}/messages`);
      assert.equal(chatList.status, 200);
      assert.ok(chatList.data.some((m) => m.content.includes('tiến độ sprint')));

      const notesPut = await admin.http.put(`/api/huddles/${huddle.id}/notes`, {
        notes_md: '# Biên bản Q4\n## Quyết định\n- Chốt phát hành bản mới\n- [ ] Gửi email thông báo khách hàng',
      });
      assert.equal(notesPut.status, 200);

      const docsAfter = await admin.http.get('/api/docs');
      const syncedDoc = docsAfter.data.find((d) => d.id === huddle.notes_doc_id);
      assert.ok(syncedDoc);
      assert.ok(syncedDoc.blocks.some((b) => String(b.text).includes('Chốt phát hành bản mới')));
      assert.ok(syncedDoc.blocks.some((b) => b.type === 'todo' && String(b.text).includes('Gửi email thông báo')));

      const reactRes = await admin.http.post(`/api/huddles/${huddle.id}/reaction`, { emoji: '👍' });
      assert.equal(reactRes.status, 200);

      const inviteRes = await admin.http.post(`/api/huddles/${huddle.id}/invite`, {
        user_ids: ['u-thaovy'],
      });
      assert.equal(inviteRes.status, 200);
      assert.equal(inviteRes.data.invited, 1);

      const endRes = await admin.http.post(`/api/huddles/${huddle.id}/end`, {
        post_summary: true,
        duration_text: '02:15',
      });
      assert.equal(endRes.status, 200);

      const chMsgs = await admin.http.get('/api/channels/ch-general/messages');
      assert.equal(chMsgs.status, 200);
      assert.ok(chMsgs.data.some((m) => m.content.includes('Họp triển khai Q4') && m.content.includes('02:15')));

      const historyRes = await admin.http.get('/api/huddles');
      assert.equal(historyRes.status, 200);
      assert.equal(historyRes.data.active.length, 0);
      assert.ok(historyRes.data.history.some((h) => h.id === huddle.id && h.message_count === 1));
    });

    await step('Workplace favorites persistence toggle', async () => {
      const defRes = await member.http.get('/api/workplace/favorites');
      assert.equal(defRes.status, 200);
      assert.ok(Array.isArray(defRes.data.favorites) && defRes.data.favorites.length > 0);

      const addRes = await member.http.post('/api/workplace/favorites/toggle', { app_key: 'meetings' });
      assert.equal(addRes.status, 200);
      assert.ok(addRes.data.favorites.includes('meetings'));

      const remRes = await member.http.post('/api/workplace/favorites/toggle', { app_key: 'meetings' });
      assert.equal(remRes.status, 200);
      assert.ok(!remRes.data.favorites.includes('meetings'));
    });

    await step('Contacts DM & Calendar Quick Task with subtasks sync', async () => {
      const dmRes = await admin.http.post('/api/channels/dm', { target_user_id: member.user.id });
      assert.ok([200, 201].includes(dmRes.status));
      assert.equal(dmRes.data.type, 'dm');

      const quickTaskRes = await admin.http.post('/api/tasks', {
        title: 'Hoàn thiện báo cáo từ Lịch',
        description: 'Tạo trực tiếp trên ô ngày lịch',
        assignee_id: member.user.id,
        due_date: '2026-11-30',
        priority: 'high',
        subtasks: [{ id: 's1', title: 'Kiểm tra số liệu', done: false }],
      });
      assert.equal(quickTaskRes.status, 201);
      assert.equal(quickTaskRes.data.subtasks.length, 1);

      const calRes = await admin.http.get('/api/calendar?month=2026-11');
      assert.equal(calRes.status, 200);
      assert.ok(calRes.data.taskDeadlines.some((t) => t.id === quickTaskRes.data.id));
    });

    console.log(`\nPASS: ${passed}/3 M6 Calls, Workplace & Contacts checks passed!`);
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
