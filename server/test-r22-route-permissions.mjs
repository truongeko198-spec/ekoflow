import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const TEST_PORT = 3893;
const OPS_PORT = 3894;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r22-perms-'));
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
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('R22 test server failed to become healthy');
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
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        events,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 2500, label = 'WS event') => {
          const hit = events.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`Timed out waiting for ${label}; received: ${JSON.stringify(events.map((e) => e.type))}`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        clearEvents: () => {
          events.length = 0;
        },
      });
    });
    ws.on('error', reject);
  });
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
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
  await waitForHealth();
  console.log('\nR22 Route Permissions & Guard Hardening Suite');

  const anon = makeClient();
  const loginA1 = await anon.post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
  assert.equal(loginA1.status, 200);
  const adminA = makeClient(loginA1.data.token);
  const adminAId = loginA1.data.user.id;

  const loginA2 = await anon.post('/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
  assert.equal(loginA2.status, 200);
  const memberA2 = makeClient(loginA2.data.token);
  const memberA2Id = loginA2.data.user.id;

  // Create another non-admin member A3 in Org A for non-creator event / sender checks
  const regA3 = await adminA.post('/api/admin/users', {
    name: 'Staff R22 A3',
    email: 'staffa3@ekotech.io.vn',
    password: 'Password123',
    role_key: 'member',
  });
  assert.equal(regA3.status, 201);
  const memberA3Id = regA3.data.id;
  const loginA3 = await anon.post('/api/auth/login', { email: 'staffa3@ekotech.io.vn', password: 'Password123' });
  const memberA3 = makeClient(loginA3.data.token);

  const loginMgrA = await anon.post('/api/auth/login', { email: 'thaovy@ekotech.io.vn', password: '123456' });
  assert.equal(loginMgrA.status, 200);
  const managerA = makeClient(loginMgrA.data.token);
  const managerAId = loginMgrA.data.user.id;

  // Register Org B founder
  const regB = await anon.post('/api/auth/register', {
    name: 'Founder Beta R22',
    email: 'founder@beta-r22.io',
    password: 'Password123',
    company_name: 'Beta Org R22',
  });
  assert.equal(regB.status, 201);
  const userB = makeClient(regB.data.token);
  const userBId = regB.data.user.id;

  await step('1. Calendar: leaveDays cross-org isolated, PATCH/DELETE/RSVP enforce 404/403/200 & scoped delete broadcast', async () => {
    const monthNow = '2026-12';
    // Seed a leave checkin directly for User B in Org B
    const rwDb = new DatabaseSync(TMP_DB);
    try {
      rwDb.prepare(
        `INSERT INTO checkins (id, user_id, mode, mood, checked_in_at, work_date, note, status_tag)
         VALUES ('chk-r22-b', ?, 'leave', '🌴', '2026-12-03T08:30:00+07:00', '2026-12-03', 'Beta org private leave', 'leave')`,
      ).run(userBId);
    } finally {
      rwDb.close();
    }

    const calA = await adminA.get(`/api/calendar?month=${monthNow}`);
    assert.equal(calA.status, 200);
    assert.equal(calA.data.leaveDays.some((l) => l.user_id === userBId), false);

    // Non-admin member A2 creates an event inviting A3 (NOT inviting Admin A or anything cross-org; let's have A3 create event inviting A1, leaving A2 out!)
    const evRes = await memberA3.post('/api/calendar', {
      title: 'Private Sync A3',
      event_date: '2026-12-10',
      start_time: '10:00',
      end_time: '11:00',
      attendees: [memberA3Id, adminAId],
    });
    assert.equal(evRes.status, 201);
    const evId = evRes.data.id;

    // Cross-org B -> 404 on PATCH, DELETE, GET RSVPs, POST RSVP
    assert.equal((await userB.patch(`/api/calendar/${evId}`, { title: 'hijack' })).status, 404);
    assert.equal((await userB.del(`/api/calendar/${evId}`)).status, 404);
    assert.equal((await userB.get(`/api/calendar/${evId}/rsvps`)).status, 404);
    assert.equal((await userB.post(`/api/calendar/${evId}/rsvp`, { status: 'accepted' })).status, 404);

    // Same-org unrelated non-creator/non-attendee A2 -> 403 on PATCH, DELETE, RSVP
    assert.equal((await memberA2.patch(`/api/calendar/${evId}`, { title: 'a2 edit' })).status, 403);
    assert.equal((await memberA2.del(`/api/calendar/${evId}`)).status, 403);
    assert.equal((await memberA2.post(`/api/calendar/${evId}/rsvp`, { status: 'accepted' })).status, 403);

    // Attendee A1 can RSVP -> 200; Creator A3 can PATCH -> 200 and DELETE -> 200
    assert.equal((await adminA.post(`/api/calendar/${evId}/rsvp`, { status: 'accepted' })).status, 200);
    assert.equal((await memberA3.patch(`/api/calendar/${evId}`, { title: 'Updated A3 Event' })).status, 200);

    const wsB = await connectWs(userB.token);
    const wsA2 = await connectWs(memberA2.token);
    try {
      wsB.clearEvents();
      wsA2.clearEvents();
      assert.equal((await memberA3.del(`/api/calendar/${evId}`)).status, 200);
      const delEvt = await wsA2.waitFor((m) => m.type === 'calendar:updated' && m.payload?.id === evId, 2500, 'calendar:updated');
      assert.equal(delEvt.payload.deleted, true);
      assert.equal(delEvt.payload.org_id, 'org-ekotech');
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(wsB.events.some((m) => m.type === 'calendar:updated' && m.payload?.id === evId), false);
    } finally {
      wsB.ws.close();
      wsA2.ws.close();
    }
  });

  await step('2. Mail: owner/org checks (404/403/200), strict PATCH folder/scheduled_at (400), user-only mail:* WS isolation', async () => {
    const wsA1 = await connectWs(adminA.token);
    const wsA2 = await connectWs(memberA2.token);
    const wsB = await connectWs(userB.token);
    try {
      wsA1.clearEvents();
      wsA2.clearEvents();
      wsB.clearEvents();

      // A3 sends email to A1 -> produces sent copy for A3 and inbox copy for A1
      const sentRes = await memberA3.post('/api/mail', {
        to_emails: ['minhanh@ekotech.io.vn'],
        subject: 'R22 Private Payroll Note',
        body: 'Confidential mail for A1 only',
      });
      assert.equal(sentRes.status, 201);

      const rxEvtA1 = await wsA1.waitFor((m) => m.type === 'mail:created' && m.payload?.subject === 'R22 Private Payroll Note', 2500, 'A1 mail:created');
      const a1MailId = rxEvtA1.payload.id;
      assert.ok(a1MailId);

      // Give WS delivery window and confirm A2 (same org!) and B received ZERO mail:* for A1's inbox item
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(wsA2.events.some((m) => m.type.startsWith('mail:') && m.payload?.id === a1MailId), false);
      assert.equal(wsB.events.some((m) => m.type.startsWith('mail:') && m.payload?.id === a1MailId), false);

      // Cross-org B -> 404
      assert.equal((await userB.patch(`/api/mail/${a1MailId}`, { is_read: true })).status, 404);
      assert.equal((await userB.del(`/api/mail/${a1MailId}`)).status, 404);
      assert.equal((await userB.post(`/api/mail/${a1MailId}/share-to-chat`, { channel_id: 'ch-general' })).status, 404);
      assert.equal((await userB.post(`/api/mail/${a1MailId}/to-task`, {})).status, 404);

      // Same-org non-owner A2 -> 403
      assert.equal((await memberA2.patch(`/api/mail/${a1MailId}`, { is_read: true })).status, 403);
      assert.equal((await memberA2.del(`/api/mail/${a1MailId}`)).status, 403);
      assert.equal((await memberA2.post(`/api/mail/${a1MailId}/share-to-chat`, { channel_id: 'ch-general' })).status, 403);
      assert.equal((await memberA2.post(`/api/mail/${a1MailId}/to-task`, {})).status, 403);

      // Invalid PATCH transitions -> 400
      assert.equal((await adminA.patch(`/api/mail/${a1MailId}`, { folder: 'sent' })).status, 400);
      assert.equal((await adminA.patch(`/api/mail/${a1MailId}`, { scheduled_at: '2026-12-05T10:00:00Z' })).status, 400);

      // Owner A1 valid PATCH -> 200, WS update sent ONLY to A1
      wsA2.clearEvents();
      assert.equal((await adminA.patch(`/api/mail/${a1MailId}`, { folder: 'archive', is_read: true, starred: true })).status, 200);
      await wsA1.waitFor((m) => m.type === 'mail:updated' && m.payload?.id === a1MailId, 2500, 'A1 mail:updated');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(wsA2.events.some((m) => m.type === 'mail:updated' && m.payload?.id === a1MailId), false);
    } finally {
      wsA1.ws.close();
      wsA2.ws.close();
      wsB.ws.close();
    }
  });

  let privChId = '';
  await step('3. Chat: read/scheduled/edit/reactions/recall(24h + admin)/DING(sender + 5/h)/announcement ACL', async () => {
    const chRes = await managerA.post('/api/channels', {
      name: 'Private Group R22',
      visibility: 'private',
      member_ids: [managerAId, memberA3Id, memberA2Id],
    });
    assert.equal(chRes.status, 201);
    privChId = chRes.data.id;

    // Create a second private channel WITHOUT A2 to test non-member 403 cleanly
    const chPrivNoA2Res = await managerA.post('/api/channels', {
      name: 'Secret Group No A2',
      visibility: 'private',
      member_ids: [managerAId, memberA3Id],
    });
    assert.equal(chPrivNoA2Res.status, 201);
    const chNoA2 = chPrivNoA2Res.data.id;

    // Create channel message from A3 in privChId
    const mA3 = await memberA3.post(`/api/channels/${privChId}/messages`, { content: 'R22 message from A3' });
    assert.equal(mA3.status, 201);
    const msgId = mA3.data.id;

    // A2 not member of chNoA2 -> 403; Org B -> 404
    assert.equal((await memberA2.post(`/api/channels/${chNoA2}/read`, {})).status, 403);
    assert.equal((await userB.post(`/api/channels/${chNoA2}/read`, {})).status, 404);
    assert.equal((await memberA2.get(`/api/channels/${chNoA2}/scheduled`)).status, 403);
    assert.equal((await userB.get(`/api/channels/${chNoA2}/scheduled`)).status, 404);

    // Scheduled isolation in shared channel: A3 schedules a message; A2 only sees A2's own scheduled
    await memberA3.post(`/api/channels/${privChId}/scheduled`, { content: 'A3 future msg', send_at: '2026-12-20T09:00:00Z' });
    const schA2 = await memberA2.get(`/api/channels/${privChId}/scheduled`);
    assert.equal(schA2.status, 200);
    assert.equal(schA2.data.length, 0);

    // Reactions & Edit & Recall on chNoA2 blocked for non-member A2 (403)
    const mSecret = await memberA3.post(`/api/channels/${chNoA2}/messages`, { content: 'Inside secret group' });
    assert.equal((await memberA2.post(`/api/messages/${mSecret.data.id}/reactions`, { emoji: '👍' })).status, 403);
    assert.equal((await userB.post(`/api/messages/${mSecret.data.id}/reactions`, { emoji: '👍' })).status, 404);
    assert.equal((await memberA2.patch(`/api/messages/${mSecret.data.id}`, { content: 'hijack' })).status, 403);

    // Inside privChId (A2 IS a member): non-sender A2 cannot edit content or recall A3's msg (403), nor DING A3's msg (403)
    assert.equal((await memberA2.patch(`/api/messages/${msgId}`, { content: 'a2 edit' })).status, 403);
    assert.equal((await memberA2.post(`/api/messages/${msgId}/recall`, {})).status, 403);
    assert.equal((await memberA2.post(`/api/lark-power/messages/${msgId}/ding`, {})).status, 403);

    // Announcement: A2 regular member -> 403, creator/group owner managerA -> 200
    assert.equal((await memberA2.put(`/api/lark-power/channels/${privChId}/announcement`, { text: 'No' })).status, 403);
    assert.equal((await managerA.put(`/api/lark-power/channels/${privChId}/announcement`, { text: 'Group admin OK' })).status, 200);

    // Sender A3 can edit, DING 5x (6th -> 429), and test 24h recall limit vs group admin override
    assert.equal((await memberA3.patch(`/api/messages/${msgId}`, { content: 'R22 edited by A3' })).status, 200);
    for (let i = 0; i < 5; i++) {
      assert.equal((await memberA3.post(`/api/lark-power/messages/${msgId}/ding`, {})).status, 200);
    }
    assert.equal((await memberA3.post(`/api/lark-power/messages/${msgId}/ding`, {})).status, 429);

    // Test >24h recall failure for sender A2, while group admin managerA CAN recall A2's old message & cannot edit recalled msg
    const mA2 = await memberA2.post(`/api/channels/${privChId}/messages`, { content: 'A2 quick msg' });
    assert.equal(mA2.status, 201);
    const rwDb = new DatabaseSync(TMP_DB);
    try {
      rwDb.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run('2026-11-01T00:00:00.000Z', mA2.data.id);
    } finally {
      rwDb.close();
    }
    assert.equal((await memberA2.post(`/api/messages/${mA2.data.id}/recall`, {})).status, 403, 'Sender past 24h blocked from recalling');
    assert.equal((await managerA.post(`/api/messages/${mA2.data.id}/recall`, {})).status, 200);
    assert.equal((await memberA2.patch(`/api/messages/${mA2.data.id}`, { content: 'edit after recall' })).status, 400);
  });

  await step('4. Huddles / Meetings + WebRTC WS: ACL-filtered list/detail/join, participant-only state/reaction/recording & rtc:join', async () => {
    // Private channel where only A1 is member (A2 excluded)
    const chOnlyA1 = (await adminA.post('/api/channels', { name: 'Executive Huddle Ch', visibility: 'private', member_ids: [adminAId] })).data.id;
    const startRes = await adminA.post('/api/huddles/start', { channel_id: chOnlyA1, title: 'Private Huddle R22' });
    assert.equal(startRes.status, 201);
    const hudId = startRes.data.id;

    // A2 cannot see in list, cannot view, cannot join (403); B gets 404
    const listA2 = await memberA2.get('/api/huddles');
    assert.equal(listA2.data.active.some((h) => h.id === hudId), false);
    assert.equal((await memberA2.get(`/api/huddles/${hudId}`)).status, 403);
    assert.equal((await memberA2.post(`/api/huddles/${hudId}/join`, {})).status, 403);
    assert.equal((await userB.get(`/api/huddles/${hudId}`)).status, 404);
    assert.equal((await userB.post(`/api/huddles/${hudId}/join`, {})).status, 404);

    // Non-participant A2 blocked from state/reaction/recordings (403)
    assert.equal((await memberA2.patch(`/api/huddles/${hudId}/state`, { muted: true })).status, 403);
    assert.equal((await memberA2.post(`/api/huddles/${hudId}/reaction`, { emoji: '👍' })).status, 403);
    assert.equal((await memberA2.get(`/api/huddles/${hudId}/recordings`)).status, 403);

    // Upload recording as non-participant A2 -> 403
    const fdA2 = new FormData();
    fdA2.append('file', new Blob([Buffer.from('fake-webm')], { type: 'video/webm' }), 'unauth.webm');
    const upUnauth = await fetch(`${BASE}/api/huddles/${hudId}/recording`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberA2.token}` },
      body: fdA2,
    });
    assert.equal(upUnauth.status, 403);

    // Participant A1 can update state, send reaction, upload recording & list recordings
    assert.equal((await adminA.patch(`/api/huddles/${hudId}/state`, { muted: true })).status, 200);
    assert.equal((await adminA.post(`/api/huddles/${hudId}/reaction`, { emoji: '👍' })).status, 200);
    const fdA1 = new FormData();
    fdA1.append('file', new Blob([Buffer.from('WEBM_R22_VALID_PAYLOAD')], { type: 'video/webm' }), 'auth.webm');
    const upAuth = await fetch(`${BASE}/api/huddles/${hudId}/recording`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminA.token}` },
      body: fdA1,
    });
    assert.equal(upAuth.status, 201);
    assert.equal((await adminA.get(`/api/huddles/${hudId}/recordings`)).status, 200);

    // WS rtc:join by non-participant A2 must be rejected
    const wsA2 = await connectWs(memberA2.token);
    try {
      wsA2.clearEvents();
      wsA2.send('rtc:join', { huddleId: hudId });
      const errPkt = await wsA2.waitFor((m) => m.type === 'rtc:room-full', 2500, 'rtc:room-full denial');
      assert.ok(String(errPkt.payload.error).includes('tham gia phòng họp'));
    } finally {
      wsA2.ws.close();
    }
  });

  await step('5. Tasks & OKR: CSV export org filter, org guards (404), bulk checks (400/409), PATCH validation (400/404), OKR progress ACL', async () => {
    const taskA1 = (await adminA.post('/api/tasks', { title: 'OrgA R22 Blocker' })).data;
    const taskA2 = (await adminA.post('/api/tasks', { title: 'OrgA R22 Blocked Task' })).data;
    const projB = (await userB.post('/api/projects', { name: 'Beta Project' })).data;
    const taskB = (await userB.post('/api/tasks', { title: 'OrgB Secret Task R22' })).data;

    // Task CSV export must not contain Org B task
    const csvRes = await adminA.get('/api/tasks/export/csv');
    assert.equal(csvRes.status, 200);
    assert.equal(String(csvRes.data).includes('OrgB Secret Task R22'), false);

    // Cross-org B on A task endpoints -> 404
    assert.equal((await userB.post(`/api/tasks/${taskA1.id}/comments`, { content: 'hi' })).status, 404);
    assert.equal((await userB.post(`/api/tasks/${taskA1.id}/timer/toggle`, {})).status, 404);
    assert.equal((await userB.post(`/api/tasks/${taskA1.id}/time-logs`, { duration_minutes: 15 })).status, 404);
    assert.equal((await userB.get(`/api/tasks/${taskA1.id}/dependencies`)).status, 404);
    assert.equal((await userB.post(`/api/tasks/${taskA1.id}/dependencies`, { depends_on_task_id: taskB.id })).status, 404);

    // Add dependency inside Org A, then test bulk done blocker -> 409 & cross-org assignee -> 400
    assert.equal((await adminA.post(`/api/tasks/${taskA2.id}/dependencies`, { depends_on_task_id: taskA1.id })).status, 201);
    assert.equal((await adminA.post('/api/tasks/bulk', { ids: [taskA2.id], action: 'assignee', value: userBId })).status, 400);
    assert.equal((await adminA.post('/api/tasks/bulk', { ids: [taskA2.id], action: 'status', value: 'done' })).status, 409);

    // PATCH validation
    assert.equal((await adminA.patch(`/api/tasks/${taskA1.id}`, { status: 'invalid_state' })).status, 400);
    assert.equal((await adminA.patch(`/api/tasks/${taskA1.id}`, { priority: 'super_high' })).status, 400);
    assert.equal((await adminA.patch(`/api/tasks/${taskA1.id}`, { due_date: 'not-a-date' })).status, 400);
    assert.equal((await adminA.patch(`/api/tasks/${taskA1.id}`, { project_id: projB.id })).status, 404);

    // OKR link-task & PATCH /api/okrs/:id
    const okrRes = await adminA.post('/api/okrs', {
      objective: 'R22 Objective',
      key_results: [{ title: 'KR 1', progress: 65 }],
    });
    assert.equal(okrRes.status, 201);
    const okrId = okrRes.data.id;
    assert.equal((await adminA.post(`/api/okrs/${okrId}/link-task`, { task_id: taskB.id })).status, 404);
    assert.equal((await userB.patch(`/api/okrs/${okrId}`, { objective: 'hijack' })).status, 404);
    assert.equal((await memberA2.patch(`/api/okrs/${okrId}`, { objective: 'a2 hijack' })).status, 403);
    const okrPatch = await adminA.patch(`/api/okrs/${okrId}`, {
      objective: 'R22 Updated Objective',
      key_results: [{ id: okrRes.data.key_results[0].id, title: 'KR 1', target: '100', progress: 80 }],
    });
    assert.equal(okrPatch.status, 200);
    assert.equal(okrPatch.data.progress, 80);
  });

  await step('6. Approvals/Attendance/Admin/Pulse: CSV ACL, cross-org assign/roster (404), role guards (400), temp password & must_change_password, nudge ACL (403/200)', async () => {
    // Approvals CSV: A3 creates private-to-A1 expense approval; unrelated Member A2 must NOT see it in CSV
    const appRes = await memberA3.post('/api/approvals', { title: 'R22_SECRET_APPROVAL_ONLY_A3_A1', amount_vnd: 500000 });
    assert.equal(appRes.status, 201);
    const csvA2 = await memberA2.get('/api/approvals/export/csv');
    assert.equal(csvA2.status, 200);
    assert.equal(String(csvA2.data).includes('R22_SECRET_APPROVAL_ONLY_A3_A1'), false);
    const csvA1 = await adminA.get('/api/approvals/export/csv');
    assert.equal(csvA1.status, 200);
    assert.equal(String(csvA1.data).includes('R22_SECRET_APPROVAL_ONLY_A3_A1'), true);

    // Attendance cross-org guards
    const shiftsA = await adminA.get('/api/attendance/shifts');
    assert.equal(shiftsA.status, 200);
    const shiftAId = shiftsA.data.shifts[0].id;
    const shiftsB = await userB.get('/api/attendance/shifts');
    const shiftBId = shiftsB.data.shifts[0].id;

    assert.equal((await adminA.patch(`/api/attendance/leave-balances/${userBId}`, { annual_total: 15 })).status, 404);
    assert.equal((await adminA.post('/api/attendance/shifts/assign', { user_id: userBId, shift_id: shiftAId })).status, 404);
    const grpA = (await adminA.post('/api/attendance/groups', { name: 'R22 Roster Group', default_shift_id: shiftAId })).data;
    assert.equal(
      (await adminA.put(`/api/attendance/groups/${grpA.id}/roster`, { entries: [{ user_id: userBId, work_date: '2026-12-10', shift_id: shiftAId }] })).status,
      404,
    );
    assert.equal(
      (await adminA.put(`/api/attendance/groups/${grpA.id}/roster`, { entries: [{ user_id: memberA2Id, work_date: '2026-12-10', shift_id: shiftBId }] })).status,
      404,
    );

    // Role change guards: invalid role, self-demote, last admin demote
    assert.equal((await adminA.patch(`/api/admin/users/${memberA2Id}/role`, { role_key: 'nonexistent_role' })).status, 400);
    assert.equal((await adminA.patch(`/api/admin/users/${adminAId}/role`, { role_key: 'member' })).status, 400);
    assert.equal((await userB.patch(`/api/admin/users/${userBId}/role`, { role_key: 'member' })).status, 400);

    // Admin creates user WITHOUT password -> random temp_password generated (not 123456), must_change_password=1 enforced
    const createdTmp = await adminA.post('/api/admin/users', { name: 'Temp User R22', email: 'tempr22@ekotech.io.vn', role_key: 'member' });
    assert.equal(createdTmp.status, 201);
    assert.ok(createdTmp.data.temp_password && createdTmp.data.temp_password !== '123456');
    assert.equal(createdTmp.data.must_change_password, true);

    const oldPwFail = await anon.post('/api/auth/login', { email: 'tempr22@ekotech.io.vn', password: '123456' });
    assert.equal(oldPwFail.status, 401);

    const tmpLogin = await anon.post('/api/auth/login', { email: 'tempr22@ekotech.io.vn', password: createdTmp.data.temp_password });
    assert.equal(tmpLogin.status, 200);
    const tmpClient = makeClient(tmpLogin.data.token);
    const blockedBeforeChange = await tmpClient.get('/api/channels');
    assert.equal(blockedBeforeChange.status, 403);
    assert.equal(blockedBeforeChange.data.code, 'MUST_CHANGE_PASSWORD');

    assert.equal((await tmpClient.post('/api/auth/change-password', { current_password: createdTmp.data.temp_password, new_password: 'NewStrongPassword1' })).status, 200);
    assert.equal((await tmpClient.get('/api/channels')).status, 200);

    // Nudge bottlenecks: regular member -> 403, admin -> 200
    assert.equal((await memberA2.post('/api/pulse/nudge-bottlenecks', {})).status, 403);
    assert.equal((await adminA.post('/api/pulse/nudge-bottlenecks', {})).status, 200);
  });

  console.log(`\nALL R22 ROUTE PERMISSION CHECKS PASSED (${passed}/${passed})\n`);
} finally {
  try {
    serverProc.kill();
  } catch {}
  await new Promise((r) => setTimeout(r, 250));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
