import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

const TEST_PORT = 3969;
const BASE = `http://localhost:${TEST_PORT}`;
const WS_URL = `ws://localhost:${TEST_PORT}/ws`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r5-push-${Date.now()}.db`);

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
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const events = [];
    const ws = new WebSocket(`${WS_URL}`, { headers: { Authorization: `Bearer ${token}` } });
    ws.on('open', () => resolve({ ws, events }));
    ws.on('message', (buf) => {
      try {
        events.push(JSON.parse(buf.toString()));
      } catch {}
    });
    ws.on('error', reject);
  });
}

async function waitForEvent(events, predicate, timeoutMs = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const match = events.find(predicate);
    if (match) return match;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let wsAdmin = null;
  let wsPeer1 = null;

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const bootstrapRes = await admin.http.get('/api/bootstrap');
    const peers = (bootstrapRes.data.users || []).filter(
      (u) => u.id !== admin.user.id && u.id !== 'u-ekobot' && u.active !== 0 && u.email,
    );
    assert.ok(peers.length >= 2, 'Need at least 2 peers');
    const peer1 = await login(peers[0].email);
    const peer2 = await login(peers[1].email);

    wsAdmin = await connectWs(admin.token);
    wsPeer1 = await connectWs(peer1.token);

    await step('1. VAPID public key + Push Subscription CRUD + Notification Preferences CRUD', async () => {
      const vapid = await admin.http.get('/api/push/vapid-public-key');
      assert.equal(vapid.status, 200);
      assert.ok(vapid.data.publicKey && vapid.data.publicKey.length > 20, 'Expected VAPID public key');

      const subRes = await peer1.http.post('/api/push/subscribe', {
        endpoint: 'https://push.example.invalid/sub/peer1-r5',
        keys: { p256dh: 'BTestKeyP256dhValue123456', auth: 'AuthSecretValue12' },
        device_label: 'QA Chrome Device',
      });
      assert.equal(subRes.status, 201);
      assert.equal(subRes.data.ok, true);

      const listSubs = await peer1.http.get('/api/push/subscriptions');
      assert.equal(listSubs.status, 200);
      assert.equal(listSubs.data.count, 1);

      const prefs0 = await peer1.http.get('/api/notifications/preferences');
      assert.equal(prefs0.status, 200);
      assert.equal(prefs0.data.push_enabled, true);

      const prefs1 = await peer1.http.patch('/api/notifications/preferences', {
        dnd_enabled: true,
        dnd_start: '23:30',
        dnd_end: '06:30',
        mute_mail: true,
      });
      assert.equal(prefs1.status, 200);
      assert.equal(prefs1.data.dnd_enabled, true);
      assert.equal(prefs1.data.dnd_start, '23:30');
      assert.equal(prefs1.data.mute_mail, true);

      await peer1.http.patch('/api/notifications/preferences', { dnd_enabled: false, mute_mail: false });
      const unsub = await peer1.http.post('/api/push/unsubscribe', {
        endpoint: 'https://push.example.invalid/sub/peer1-r5',
      });
      assert.equal(unsub.status, 200);
      assert.equal((await peer1.http.get('/api/push/subscriptions')).data.count, 0);
    });

    await step('2. User-scoped WS privacy isolation (test push for Admin does not leak to Peer1 WS)', async () => {
      const adminLenBefore = wsAdmin.events.length;
      const peer1LenBefore = wsPeer1.events.length;
      const res = await admin.http.post('/api/push/test', {
        title: 'Admin Private Push R5',
        body: 'Only admin socket receives this',
      });
      assert.equal(res.status, 201);

      const gotAdmin = await waitForEvent(
        wsAdmin.events.slice(adminLenBefore),
        (ev) => ev.type === 'notification:created' && ev.payload?.title === 'Admin Private Push R5',
      );
      assert.ok(gotAdmin, 'Admin WS must receive notification:created');

      await new Promise((r) => setTimeout(r, 150));
      const leakedPeer1 = wsPeer1.events
        .slice(peer1LenBefore)
        .some((ev) => ev.type === 'notification:created' && ev.payload?.user_id === admin.user.id);
      assert.equal(leakedPeer1, false, 'Peer1 WS MUST NOT receive Admin notification');
    });

    await step('3. Chat DM + @mention + silent message notifications', async () => {
      const dmRes = await admin.http.post('/api/channels/dm', { target_user_id: peer1.user.id });
      assert.ok(dmRes.data?.id, 'Expected DM channel id');
      const dmId = dmRes.data.id;

      const dmMsg = await admin.http.post(`/api/channels/${dmId}/messages`, {
        content: 'R5 Direct message alert check',
      });
      assert.equal(dmMsg.status, 201);

      const peer1Notifs = (await peer1.http.get('/api/notifications')).data.notifications;
      assert.ok(
        peer1Notifs.some((n) => n.type === 'chat' && n.target_id === dmId && n.body.includes('Direct message alert check')),
        'DM recipient must receive chat notification',
      );

      // Silent message should NOT notify
      const beforeCount = peer1Notifs.length;
      await admin.http.post(`/api/channels/${dmId}/messages`, {
        content: 'R5 Silent ping',
        is_silent: true,
      });
      const afterSilent = (await peer1.http.get('/api/notifications')).data.notifications;
      assert.equal(afterSilent.length, beforeCount, 'is_silent must suppress notifications');

      // Group @mention check in general channel
      const mentionRes = await admin.http.post('/api/channels/ch-general/messages', {
        content: `Kiểm tra @${peer2.user.name} trong nhóm chung R5`,
        mentions: [peer2.user.id],
      });
      assert.equal(mentionRes.status, 201);
      const p2Notifs = (await peer2.http.get('/api/notifications')).data.notifications;
      assert.ok(
        p2Notifs.some((n) => n.type === 'mention' && n.target_id === 'ch-general'),
        'Mentioned teammate must receive mention notification',
      );
    });

    await step('4. Internal Email triggers mail notification for recipient', async () => {
      const subj = `R5 Mail Push Alert ${Date.now()}`;
      const mailRes = await admin.http.post('/api/mail', {
        subject: subj,
        body: 'Nội dung email test push đa người dùng',
        to_emails: [peer1.user.email],
        priority: 'high',
      });
      assert.equal(mailRes.status, 201);

      const p1Notifs = (await peer1.http.get('/api/notifications')).data.notifications;
      const mailNotif = p1Notifs.find((n) => n.type === 'mail' && n.body === subj);
      assert.ok(mailNotif, 'Internal email recipient must get mail notification');
      assert.equal(mailNotif.urgent, true);
    });

    await step('5. Overdue task + Due-today task + 15m Calendar scheduler & dedup', async () => {
      const vnNow = new Date(Date.now() + 7 * 3600_000);
      const todayVn = vnNow.toISOString().slice(0, 10);
      const yesterdayVn = new Date(vnNow.getTime() - 86400_000).toISOString().slice(0, 10);
      const fiveMinsLater = new Date(vnNow.getTime() + 5 * 60_000);
      const startTime = `${String(fiveMinsLater.getUTCHours()).padStart(2, '0')}:${String(fiveMinsLater.getUTCMinutes()).padStart(2, '0')}`;
      const endMins = new Date(vnNow.getTime() + 35 * 60_000);
      const endTime = `${String(endMins.getUTCHours()).padStart(2, '0')}:${String(endMins.getUTCMinutes()).padStart(2, '0')}`;

      const tOver = await admin.http.post('/api/tasks', {
        title: `R5 Trễ hạn QA ${Date.now()}`,
        assignee_id: peer1.user.id,
        due_date: yesterdayVn,
        priority: 'high',
      });
      assert.equal(tOver.status, 201);

      const tToday = await admin.http.post('/api/tasks', {
        title: `R5 Hôm nay đến hạn ${Date.now()}`,
        assignee_id: peer1.user.id,
        due_date: todayVn,
        priority: 'medium',
      });
      assert.equal(tToday.status, 201);

      const calRes = await admin.http.post('/api/calendar', {
        title: `R5 Họp gấp 5 phút nữa ${Date.now()}`,
        event_date: todayVn,
        start_time: startTime,
        end_time: endTime,
        attendees: [peer1.user.id],
      });
      assert.equal(calRes.status, 201);

      const run1 = await admin.http.post('/api/notifications/run-checks', {});
      assert.equal(run1.status, 200);
      assert.ok(run1.data.overdue_notified >= 1, 'Expected overdue_notified >= 1');
      assert.ok(run1.data.due_soon_notified >= 1, 'Expected due_soon_notified >= 1');
      assert.ok(run1.data.calendar_notified >= 1, 'Expected calendar_notified >= 1');

      const p1Notifs = (await peer1.http.get('/api/notifications')).data.notifications;
      assert.ok(p1Notifs.some((n) => n.type === 'task_overdue' && n.target_id === tOver.data.id && n.urgent === true));
      assert.ok(p1Notifs.some((n) => n.type === 'task_due_soon' && n.target_id === tToday.data.id));
      assert.ok(p1Notifs.some((n) => n.type === 'calendar' && n.target_id === calRes.data.id));

      // Dedup check: running immediately again produces 0 new notifications for same day
      const run2 = await admin.http.post('/api/notifications/run-checks', {});
      assert.equal(run2.status, 200);
      assert.equal(run2.data.overdue_notified, 0);
      assert.equal(run2.data.due_soon_notified, 0);
      assert.equal(run2.data.calendar_notified, 0);
    });

    await step('6. Incoming Call WebSocket ringing (call:incoming) & decline flow (call:declined / call:dismissed)', async () => {
      const startRes = await admin.http.post('/api/huddles/start', {
        title: 'Cuộc gọi test chuông R5',
        participant_ids: [peer1.user.id],
      });
      assert.equal(startRes.status, 201);
      const huddleId = startRes.data.id;

      const ringEv = await waitForEvent(
        wsPeer1.events,
        (ev) => ev.type === 'call:incoming' && ev.payload?.huddle_id === huddleId,
      );
      assert.ok(ringEv, 'Peer1 must receive call:incoming WS event');
      assert.equal(ringEv.payload.caller_id, admin.user.id);

      const decRes = await peer1.http.post(`/api/huddles/${huddleId}/decline`, {});
      assert.equal(decRes.status, 200);

      const declinedEv = await waitForEvent(
        wsAdmin.events,
        (ev) => ev.type === 'call:declined' && ev.payload?.huddle_id === huddleId,
      );
      assert.ok(declinedEv, 'Caller must receive call:declined WS event');
      assert.equal(declinedEv.payload.declined_by, peer1.user.id);

      const dismissedEv = await waitForEvent(
        wsPeer1.events,
        (ev) => ev.type === 'call:dismissed' && ev.payload?.huddle_id === huddleId,
      );
      assert.ok(dismissedEv, 'Decliner must receive call:dismissed WS event');

      await admin.http.post(`/api/huddles/${huddleId}/end`, { post_summary: false });
    });

    console.log(`\nPASS: test-r5-push-notifications (${passed}/6 steps passed)\n`);
  } finally {
    try { wsAdmin?.ws?.close(); } catch {}
    try { wsPeer1?.ws?.close(); } catch {}
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_DB, { force: true });
      fs.rmSync(`${TMP_DB}-wal`, { force: true });
      fs.rmSync(`${TMP_DB}-shm`, { force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
