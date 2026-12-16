import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { computeReminderAt, toVnDateIso } from './utils/taskEngine.mjs';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r20-'));
const TMP_DB = path.join(TMP_ROOT, 'ekoflow.db');
const PORT = 4400 + Math.floor(Math.random() * 300);
const OPS_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;

async function waitForHealth(baseUrl, retries = 80) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

function makeClient(baseUrl, token = '') {
  async function req(method, urlPath, body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, b) => req('POST', p, b),
    patch: (p, b) => req('PATCH', p, b),
  };
}

let passed = 0;
async function step(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(PORT),
    EKOFLOW_OPS_PORT: String(OPS_PORT),
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  console.log('\nR20 Lark-Grade Super-Logical Task Engine Suite');

  const anon = makeClient(BASE);
  let founderA;
  let memberA2;
  let memberA3;
  let founderB;
  let founderAId;
  let memberA2Id;
  let memberA3Id;
  let founderBId;
  let orgAChannelId;
  let orgBChannelId;
  let jointTaskId;

  await step('Setup isolated startups A (with 3 members) & B', async () => {
    const regA = await anon.post('/api/auth/register', {
      name: 'Founder A',
      email: 'fa@taskpro-r20.io',
      password: 'Password123',
      company_name: 'TaskPro Startup A',
    });
    assert.equal(regA.status, 201);
    founderA = makeClient(BASE, regA.data.token);
    founderAId = regA.data.user.id;

    const u2 = await founderA.post('/api/admin/users', {
      name: 'Member A2',
      email: 'a2@taskpro-r20.io',
      password: 'Password123',
      role_key: 'member',
    });
    assert.equal(u2.status, 201);
    memberA2Id = u2.data.id;
    const login2 = await anon.post('/api/auth/login', { email: 'a2@taskpro-r20.io', password: 'Password123' });
    assert.equal(login2.status, 200);
    memberA2 = makeClient(BASE, login2.data.token);

    const u3 = await founderA.post('/api/admin/users', {
      name: 'Member A3',
      email: 'a3@taskpro-r20.io',
      password: 'Password123',
      role_key: 'member',
    });
    assert.equal(u3.status, 201);
    memberA3Id = u3.data.id;
    const login3 = await anon.post('/api/auth/login', { email: 'a3@taskpro-r20.io', password: 'Password123' });
    memberA3 = makeClient(BASE, login3.data.token);

    const regB = await anon.post('/api/auth/register', {
      name: 'Founder B',
      email: 'fb@taskpro-r20.io',
      password: 'Password123',
      company_name: 'TaskPro Startup B',
    });
    assert.equal(regB.status, 201);
    founderB = makeClient(BASE, regB.data.token);
    founderBId = regB.data.user.id;

    const bootA = await founderA.get('/api/bootstrap');
    const bootB = await founderB.get('/api/bootstrap');
    orgAChannelId = bootA.data.channels[0].id;
    orgBChannelId = bootB.data.channels[0].id;
  });

  await step('Multi-owner + Follower + Cross-Org Sanitization + Completion Mode ALL', async () => {
    const res = await founderA.post('/api/tasks', {
      title: 'Ký hợp đồng đối tác chiến lược',
      priority: 'high',
      assignee_ids: [founderAId, memberA2Id, founderBId],
      follower_ids: [memberA3Id, founderBId],
      completion_mode: 'all',
      due_date: '2026-12-10', // Thursday
      due_time: '18:00',
      reminder_rule: 'on_due_1800',
      recurrence_rule: 'weekly',
      recurrence_config: { weekdays: [1, 3, 5], end_type: 'count', max_count: 2 },
    });
    assert.equal(res.status, 201);
    jointTaskId = res.data.id;

    assert.deepEqual(res.data.assignee_ids, [founderAId, memberA2Id], 'Foreign owner must be stripped');
    assert.deepEqual(res.data.follower_ids, [memberA3Id], 'Foreign follower must be stripped');
    assert.equal(res.data.completion_mode, 'all');
    assert.equal(res.data.due_time, '18:00');
    assert.ok(res.data.reminder_at, 'reminder_at should be precomputed');
    assert.ok(res.data.recurrence_series_id);

    const notifsA2 = await memberA2.get('/api/notifications');
    assert.ok(notifsA2.data.notifications.some((n) => n.target_id === jointTaskId));
    const notifsA3 = await memberA3.get('/api/notifications');
    assert.ok(notifsA3.data.notifications.some((n) => n.target_id === jointTaskId));
  });

  await step('Joint completion mode ALL waits for every owner & auto-spawns next weekly cycle honoring max_count', async () => {
    // Non-owner A3 cannot confirm member done in mode 'all'
    const deny = await memberA3.post(`/api/tasks/${jointTaskId}/toggle-member-done`, {});
    assert.equal(deny.status, 403);

    // Founder A marks part done -> moves to in_progress, not done yet
    const t1 = await founderA.post(`/api/tasks/${jointTaskId}/toggle-member-done`, {});
    assert.equal(t1.status, 200);
    assert.equal(t1.data.status, 'in_progress');
    assert.equal(t1.data.completed_by.length, 1);

    // Member A2 marks part done -> task completes (2/2) AND auto-spawns Friday 2026-12-11
    const t2 = await memberA2.post(`/api/tasks/${jointTaskId}/toggle-member-done`, {});
    assert.equal(t2.status, 200);
    assert.equal(t2.data.status, 'done');
    assert.equal(t2.data.completed_by.length, 2);
    assert.ok(t2.data.spawned_next_task, 'Expected automatic recurring spawn');
    assert.equal(t2.data.spawned_next_task.due_date, '2026-12-11');
    assert.deepEqual(t2.data.spawned_next_task.assignee_ids, [founderAId, memberA2Id]);
    assert.equal(t2.data.spawned_next_task.recurrence_config.occurrence_index, 2);

    // Completing the 2nd occurrence (max_count: 2) must NOT spawn a 3rd occurrence
    const secondId = t2.data.spawned_next_task.id;
    const p1 = await founderA.post(`/api/tasks/${secondId}/toggle-member-done`, {});
    assert.equal(p1.status, 200);
    const p2 = await memberA2.post(`/api/tasks/${secondId}/toggle-member-done`, {});
    assert.equal(p2.status, 200);
    assert.equal(p2.data.status, 'done');
    assert.equal(p2.data.spawned_next_task, undefined, 'Series must stop at max_count = 2');
  });

  await step('Weekdays recurrence skips Sat/Sun, shifts start_date & subtask dates, resets subtasks, and deduplicates spawn-next', async () => {
    const res = await founderA.post('/api/tasks', {
      title: 'Báo cáo giao ban đầu tuần',
      start_date: '2026-12-02',
      due_date: '2026-12-04', // Friday
      recurrence_rule: 'weekdays',
      subtasks: [
        { id: 'sub-1', text: 'Tổng hợp số liệu', done: true, assignee_ids: [memberA2Id], due_date: '2026-12-03', priority: 'high' },
      ],
    });
    assert.equal(res.status, 201);

    const spawn1 = await founderA.post(`/api/tasks/${res.data.id}/spawn-next`, {});
    assert.equal(spawn1.status, 201);
    assert.equal(spawn1.data.due_date, '2026-12-07', 'Friday must skip Sat/Sun to Monday');
    assert.equal(spawn1.data.start_date, '2026-12-05', 'start_date shifts by +3 days');
    assert.equal(spawn1.data.subtasks.length, 1);
    assert.equal(spawn1.data.subtasks[0].done, false, 'Subtask must reset to unchecked');
    assert.equal(spawn1.data.subtasks[0].due_date, '2026-12-06', 'Subtask due_date shifts by +3 days');
    assert.deepEqual(spawn1.data.subtasks[0].assignee_ids, [memberA2Id], 'Subtask owner preserved');

    // Calling spawn-next again returns existing open occurrence idempotently
    const spawn2 = await founderA.post(`/api/tasks/${res.data.id}/spawn-next`, {});
    assert.equal(spawn2.status, 201);
    assert.equal(spawn2.data.id, spawn1.data.id);
  });

  await step('VN (+07:00) Reminder computation, Worker firing, Dedup, and Edit Reset', async () => {
    const remIso = computeReminderAt({ dueDate: '2026-12-10', dueTime: '18:00', reminderRule: '15m_before' });
    assert.equal(remIso, '2026-12-10T10:45:00.000Z'); // 17:45 UTC+7 == 10:45 UTC

    const todayVn = toVnDateIso();
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const tRem = await founderA.post('/api/tasks', {
      title: 'Kiểm tra nhắc hạn trực tiếp',
      assignee_ids: [memberA2Id],
      follower_ids: [memberA3Id],
      due_date: todayVn,
      due_time: '18:00',
      reminder_rule: 'custom',
      custom_reminder_at: pastIso,
      subtasks: [
        { id: 'sub-due', text: 'Chốt hóa đơn trong ngày', done: false, assignee_ids: [memberA2Id], due_date: todayVn },
      ],
    });
    assert.equal(tRem.status, 201);

    const run1 = await founderA.post('/api/tasks/reminders/run-now', {});
    assert.equal(run1.status, 200);
    assert.ok(run1.data.fired_task_reminders >= 1);
    assert.ok(run1.data.fired_subtask_reminders >= 1);

    const notifs2 = await memberA2.get('/api/notifications');
    assert.ok(notifs2.data.notifications.some((n) => n.target_id === tRem.data.id && n.title.includes('Nhắc việc')));

    // Immediate second run must not fire duplicates
    const run2 = await founderA.post('/api/tasks/reminders/run-now', {});
    assert.equal(run2.data.fired_task_reminders, 0);
    assert.equal(run2.data.fired_subtask_reminders, 0);

    // Updating reminder resets reminder_sent_at
    const patched = await founderA.patch(`/api/tasks/${tRem.data.id}`, { reminder_rule: '1h_before' });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.reminder_sent_at, null);
  });

  await step('Pro Subtask Promote to Standalone Task + Cross-Module Link & Channel Isolation', async () => {
    const parent = await founderA.post('/api/tasks', {
      title: 'Chiến dịch Tết',
      assignee_ids: [founderAId],
      source_channel_id: orgAChannelId,
      post_to_channel: true,
      subtasks: [
        { id: 'sub-promote-1', text: 'Thiết kế KV Tết', done: false, assignee_ids: [memberA2Id], due_date: '2026-12-20', due_time: '15:00', priority: 'urgent', notes: 'Size 1920x1080' },
      ],
    });
    assert.equal(parent.status, 201);

    const msgsA = await founderA.get(`/api/channels/${orgAChannelId}/messages`);
    assert.ok(Array.isArray(msgsA.data) && msgsA.data.some((m) => m.card_type === 'task' && m.card_payload?.taskId === parent.data.id));

    // Cross-org channel isolation check
    const crossTask = await founderA.post('/api/tasks', {
      title: 'Leak test',
      source_channel_id: orgBChannelId,
      post_to_channel: true,
    });
    assert.equal(crossTask.status, 201);
    const msgsB = await founderB.get(`/api/channels/${orgBChannelId}/messages`);
    assert.ok(Array.isArray(msgsB.data) && !msgsB.data.some((m) => m.card_payload?.taskId === crossTask.data.id));

    // Promote subtask to standalone Task
    const promo = await founderA.post(`/api/tasks/${parent.data.id}/subtasks/sub-promote-1/promote`, {});
    assert.equal(promo.status, 201);
    assert.equal(promo.data.task.parent_task_id, parent.data.id);
    assert.equal(promo.data.task.priority, 'urgent');
    assert.deepEqual(promo.data.task.assignee_ids, [memberA2Id]);
    assert.equal(promo.data.task.due_time, '15:00');
    assert.equal(promo.data.parent_task.subtasks[0].promoted_task_id, promo.data.task.id);

    const backlinks = await founderA.get(`/api/links/backlinks?type=task&id=${parent.data.id}`);
    assert.equal(backlinks.status, 200);
    assert.ok(backlinks.data.links.some((l) => l.entity_type === 'task' && l.entity_id === promo.data.task.id));
  });

  console.log(`\nPASS R20: ${passed} checks passed.\n`);
} finally {
  serverProc.kill();
  await new Promise((r) => setTimeout(r, 400));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
