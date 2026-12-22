import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const TEST_PORT = 3895;
const OPS_PORT = 3896;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r23-chat-'));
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
  throw new Error('R23 test server failed to become healthy');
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
    return { status: r.status, data, headers: r.headers };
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
        waitFor: (pred, timeoutMs = 2500, label = 'WS event') => {
          const hit = events.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`Timed out waiting for ${label}; got=${JSON.stringify(events.map((e) => e.type))}`));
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

async function login(email, password = '123456') {
  const anon = makeClient();
  const r = await anon.post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return { user: r.data.user, token: r.data.token, client: makeClient(r.data.token) };
}

console.log('\n🔬 R23 Chat Core & Huddle Verification Suite');

const serverProc = spawn(process.execPath, ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_OPS_PORT: String(OPS_PORT),
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_TEST_CLOCK: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const serverLogs = [];
serverProc.stdout.on('data', (d) => serverLogs.push(d.toString()));
serverProc.stderr.on('data', (d) => serverLogs.push(d.toString()));

let sockets = [];
try {
  await waitForHealth();

  const admin = await login('minhanh@ekotech.io.vn');
  const manager = await login('giahuy@ekotech.io.vn');
  const memberA = await login('thaovy@ekotech.io.vn');
  const memberB = await login('ducminh@ekotech.io.vn');
  const memberC = await login('linhchi@ekotech.io.vn');

  const wsB = await connectWs(memberB.token);
  const wsC = await connectWs(memberC.token);
  sockets.push(wsB.ws, wsC.ws);

  let testChannelId = '';

  await step('1. Per-user unread_count & optimized channel_reads + visible-only message_reads', async () => {
    const chRes = await admin.client.post('/api/channels', {
      name: 'R23 Unread Channel',
      visibility: 'private',
      member_ids: [memberB.user.id, memberC.user.id],
    });
    assert.equal(chRes.status, 201);
    testChannelId = chRes.data.id;

    // Clear initial system message baseline for both B and C
    assert.equal((await memberB.client.post(`/api/channels/${testChannelId}/read`, {})).status, 200);
    assert.equal((await memberC.client.post(`/api/channels/${testChannelId}/read`, {})).status, 200);

    // Admin sends 2 messages
    const m1 = await admin.client.post(`/api/channels/${testChannelId}/messages`, { content: 'Tin nhắn 1 cho team' });
    const m2 = await admin.client.post(`/api/channels/${testChannelId}/messages`, { content: 'Tin nhắn 2 cho team' });
    assert.equal(m1.status, 201);
    assert.equal(m2.status, 201);

    // Sender (admin) has unread = 0; recipients B & C each have unread = 2
    const chAdmin = (await admin.client.get('/api/channels')).data.find((c) => c.id === testChannelId);
    const chB = (await memberB.client.get('/api/channels')).data.find((c) => c.id === testChannelId);
    const chC = (await memberC.client.get('/api/channels')).data.find((c) => c.id === testChannelId);
    assert.equal(chAdmin.unread_count, 0, 'Sender unread_count must be 0');
    assert.equal(chB.unread_count, 2, 'Recipient B unread_count must be 2');
    assert.equal(chC.unread_count, 2, 'Recipient C unread_count must be 2');

    // User B marks read supplying ONLY visible message [m2.id]
    const readB = await memberB.client.post(`/api/channels/${testChannelId}/read`, {
      message_ids: [m2.data.id],
    });
    assert.equal(readB.status, 200);
    assert.equal(readB.data.unread_count, 0);

    // B now has 0 unread, C still has 2 unread
    const chBAfter = (await memberB.client.get('/api/channels')).data.find((c) => c.id === testChannelId);
    const chCAfter = (await memberC.client.get('/api/channels')).data.find((c) => c.id === testChannelId);
    assert.equal(chBAfter.unread_count, 0);
    assert.equal(chCAfter.unread_count, 2);

    // DB check: channel_reads has 1 row for B, message_reads has ONLY m2 for B (NOT m1), yet /reads on m1 still counts B via channel_reads
    const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
    const mrM1 = roDb.prepare('SELECT 1 FROM message_reads WHERE message_id = ? AND user_id = ?').get(m1.data.id, memberB.user.id);
    const mrM2 = roDb.prepare('SELECT 1 FROM message_reads WHERE message_id = ? AND user_id = ?').get(m2.data.id, memberB.user.id);
    assert.equal(mrM1, undefined, 'Must NOT bulk-insert message_reads for unrequested message m1');
    assert.ok(mrM2, 'Must insert message_reads for supplied visible message m2');
    roDb.close();

    const readsM1 = await admin.client.get(`/api/messages/${m1.data.id}/reads`);
    assert.equal(readsM1.status, 200);
    assert.ok(readsM1.data.read_users.some((u) => u.id === memberB.user.id), 'm1 read receipt includes B via channel_reads watermark');

    // Clean read for C too
    await memberC.client.post(`/api/channels/${testChannelId}/read`, {});
  });

  await step('2. Per-user mention_count (@user + @all) & reset on read', async () => {
    const chM = await admin.client.post('/api/channels', {
      name: 'R23 Mentions Group',
      visibility: 'private',
      member_ids: [memberB.user.id, memberC.user.id],
    });
    assert.equal(chM.status, 201);
    const chId = chM.data.id;
    await memberB.client.post(`/api/channels/${chId}/read`, {});
    await memberC.client.post(`/api/channels/${chId}/read`, {});

    await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Tin thường không nhắc ai' });
    await admin.client.post(`/api/channels/${chId}/messages`, {
      content: `Nhờ @${memberB.user.name} kiểm tra giúp`,
      mentions: [memberB.user.id],
    });
    await admin.client.post(`/api/channels/${chId}/messages`, {
      content: 'Thông báo @all họp đầu tuần',
      mentions: ['all'],
    });

    const bInfo = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    const cInfo = (await memberC.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(bInfo.unread_count, 3);
    assert.equal(bInfo.mention_count, 2, 'B got @B + @all = 2 mentions');
    assert.equal(cInfo.unread_count, 3);
    assert.equal(cInfo.mention_count, 1, 'C got only @all = 1 mention');

    await memberB.client.post(`/api/channels/${chId}/read`, {});
    const bAfter = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(bAfter.unread_count, 0);
    assert.equal(bAfter.mention_count, 0);
  });

  await step('3. Thread unread isolation via thread_reads', async () => {
    const chT = await admin.client.post('/api/channels', {
      name: 'R23 Threads Group',
      visibility: 'private',
      member_ids: [memberB.user.id],
    });
    const chId = chT.data.id;
    const rootRes = await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Chủ đề gốc thảo luận' });
    const rootId = rootRes.data.id;

    // B reads main channel -> unread_count = 0
    await memberB.client.post(`/api/channels/${chId}/read`, {});
    let bCh = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(bCh.unread_count, 0);
    assert.equal(bCh.thread_unread_count, 0);

    // Admin posts 2 replies in thread
    await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Reply 1', thread_root_id: rootId });
    await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Reply 2', thread_root_id: rootId });

    // Channel root unread stays 0; thread_unread_count is 2 on channel and root message
    bCh = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(bCh.unread_count, 0, 'Thread replies must not inflate channel root unread_count');
    assert.equal(bCh.thread_unread_count, 2, 'Channel thread_unread_count must be 2');

    const bMsgs = (await memberB.client.get(`/api/channels/${chId}/messages`)).data;
    const rootForB = bMsgs.find((m) => m.id === rootId);
    assert.equal(rootForB.thread_reply_count, 2);
    assert.equal(rootForB.thread_unread_count, 2);

    // B marks thread as read
    const readThread = await memberB.client.post(`/api/messages/${rootId}/thread/read`, {});
    assert.equal(readThread.status, 200);
    assert.equal(readThread.data.thread_unread_count, 0);

    bCh = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(bCh.thread_unread_count, 0);
    const rootAfter = (await memberB.client.get(`/api/channels/${chId}/messages`)).data.find((m) => m.id === rootId);
    assert.equal(rootAfter.thread_unread_count, 0);
  });

  await step('4. Neutral message:updated WS broadcasts (no is_saved/saved leak on reaction/edit/DING)', async () => {
    const chN = await admin.client.post('/api/channels', {
      name: 'R23 Neutral Broadcast',
      visibility: 'private',
      member_ids: [memberB.user.id],
    });
    const chId = chN.data.id;
    const msgRes = await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Tin nhắn kiểm tra neutral WS' });
    const msgId = msgRes.data.id;

    // Admin saves message privately
    const togAdmin = await admin.client.post(`/api/saved-messages/${msgId}/toggle`, {});
    assert.equal(togAdmin.data.saved, true);

    wsB.clearEvents();
    await admin.client.post(`/api/messages/${msgId}/reactions`, { emoji: '👍' });
    const reactEv = await wsB.waitFor((e) => e.type === 'message:updated' && e.payload?.id === msgId, 2500, 'reaction message:updated');
    assert.equal('is_saved' in reactEv.payload, false, 'Reaction WS broadcast MUST NOT include is_saved');
    assert.equal('saved' in reactEv.payload, false, 'Reaction WS broadcast MUST NOT include saved');
    assert.equal('thread_unread_count' in reactEv.payload, false, 'WS broadcast MUST NOT include thread_unread_count');

    wsB.clearEvents();
    await admin.client.patch(`/api/messages/${msgId}`, { content: 'Tin nhắn đã chỉnh sửa neutral' });
    const editEv = await wsB.waitFor((e) => e.type === 'message:updated' && e.payload?.id === msgId, 2500, 'edit message:updated');
    assert.equal('is_saved' in editEv.payload, false);
    assert.equal(editEv.payload.edit_count, 1);

    wsB.clearEvents();
    await admin.client.post(`/api/lark-power/messages/${msgId}/ding`, {});
    const dingEv = await wsB.waitFor((e) => e.type === 'message:updated' && e.payload?.id === msgId, 2500, 'ding message:updated');
    assert.equal('is_saved' in dingEv.payload, false);
    assert.equal(dingEv.payload.is_ding, true);

    wsB.clearEvents();
    await memberB.client.post(`/api/lark-power/messages/${msgId}/ding-ack`, {});
    const ackEv = await wsB.waitFor((e) => e.type === 'message:updated' && e.payload?.id === msgId, 2500, 'ding-ack message:updated');
    assert.equal('is_saved' in ackEv.payload, false);
    assert.ok(ackEv.payload.ding_acks.includes(memberB.user.id));
  });

  await step('5. Huddle concurrent calls & ended payload { id, ended: true } (never null)', async () => {
    const hud1Res = await admin.client.post('/api/huddles/start', { channel_id: testChannelId, title: 'Phòng họp A' });
    assert.equal(hud1Res.status, 201);
    const hud1Id = hud1Res.data.id;

    // Member B starts another huddle in the same org -> does NOT terminate Huddle A
    const hud2Res = await memberB.client.post('/api/huddles/start', { channel_id: testChannelId, title: 'Phòng họp B' });
    assert.equal(hud2Res.status, 201);
    const hud2Id = hud2Res.data.id;
    assert.notEqual(hud1Id, hud2Id);

    const hud1StillActive = await admin.client.get(`/api/huddles/${hud1Id}`);
    assert.equal(hud1StillActive.status, 200);
    assert.equal(hud1StillActive.data.huddle.active, true, 'Starting Huddle B must not close Huddle A');

    // Member B ends Huddle B -> WS broadcast MUST be { id, ..., ended: true } and NEVER null
    wsC.clearEvents();
    const endB = await memberB.client.post(`/api/huddles/${hud2Id}/end`, {});
    assert.equal(endB.status, 200);

    const hudEndEv = await wsC.waitFor(
      (e) => e.type === 'huddle:updated' && e.payload && e.payload.id === hud2Id && e.payload.ended === true,
      2500,
      'huddle:updated ended payload',
    );
    assert.notEqual(hudEndEv.payload, null);
    assert.equal(hudEndEv.payload.id, hud2Id);
    assert.equal(hudEndEv.payload.ended, true);

    // Bootstrap for admin still returns Huddle 1 as their activeHuddle; Member C has null
    const bootAdmin = await admin.client.get('/api/bootstrap');
    assert.equal(bootAdmin.data.activeHuddle?.id, hud1Id);
    const bootC = await memberC.client.get('/api/bootstrap');
    assert.equal(bootC.data.activeHuddle, null);

    await admin.client.post(`/api/huddles/${hud1Id}/end`, {});
  });

  await step('6. Scheduled messages: UTC validation, simulated dispatch + @mention notif, & ACL revocation check', async () => {
    // Reject past time & > 30 days
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const tooFarIso = new Date(Date.now() + 31 * 86400_000).toISOString();
    assert.equal((await admin.client.post(`/api/channels/${testChannelId}/scheduled`, { content: 'Past msg', send_at: pastIso })).status, 400);
    assert.equal((await admin.client.post(`/api/channels/${testChannelId}/scheduled`, { content: 'Far msg', send_at: tooFarIso })).status, 400);

    // Schedule valid future message mentioning memberB, then edit it
    const targetIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const schRes = await admin.client.post(`/api/channels/${testChannelId}/scheduled`, {
      content: 'Ban đầu @Duc Minh',
      send_at: targetIso,
    });
    assert.equal(schRes.status, 201);
    const schId = schRes.data.id;

    const patchSch = await admin.client.patch(`/api/scheduled/${schId}`, {
      content: `Tin hẹn giờ đã sửa gửi @${memberB.user.name} lúc 14h`,
      send_at: new Date(Date.now() + 3 * 3600_000).toISOString(),
    });
    assert.equal(patchSch.status, 200);
    assert.ok(patchSch.data.content.includes('Tin hẹn giờ đã sửa'));

    // Before target time: simulated clock 1h ahead -> NOT sent yet
    const earlyDispatch = await admin.client.post('/api/scheduled/dispatch-due', {
      now: new Date(Date.now() + 1 * 3600_000).toISOString(),
    });
    assert.equal(earlyDispatch.status, 200);
    assert.equal(earlyDispatch.data.sent, 0);

    // Clear B notifications count
    const notifsBefore = (await memberB.client.get('/api/notifications')).data.notifications.length;

    // Simulate clock passing 4h ahead -> dispatches message & sends @mention notification to B!
    const dueDispatch = await admin.client.post('/api/scheduled/dispatch-due', {
      now: new Date(Date.now() + 4 * 3600_000).toISOString(),
    });
    assert.equal(dueDispatch.status, 200);
    assert.equal(dueDispatch.data.sent, 1);

    const msgsAfter = (await memberB.client.get(`/api/channels/${testChannelId}/messages`)).data;
    assert.ok(msgsAfter.some((m) => m.content.includes('Tin hẹn giờ đã sửa')));
    const notifsAfter = (await memberB.client.get('/api/notifications')).data.notifications;
    assert.ok(notifsAfter.length > notifsBefore, 'Dispatched scheduled @mention must create notification');

    // Lost channel access at dispatch time -> rejected cleanly
    const privCh = (
      await manager.client.post('/api/channels', {
        name: 'R23 Revoked Scheduled Ch',
        visibility: 'private',
        member_ids: [memberC.user.id],
      })
    ).data;
    const revSch = await memberC.client.post(`/api/channels/${privCh.id}/scheduled`, {
      content: 'C lost access msg',
      send_at: new Date(Date.now() + 5 * 3600_000).toISOString(),
    });
    assert.equal(revSch.status, 201);
    // Remove C from channel before scheduled time arrives
    assert.equal((await manager.client.del(`/api/channels/${privCh.id}/members/${memberC.user.id}`)).status, 200);

    const revDispatch = await admin.client.post('/api/scheduled/dispatch-due', {
      now: new Date(Date.now() + 6 * 3600_000).toISOString(),
    });
    assert.equal(revDispatch.status, 200);
    assert.equal(revDispatch.data.rejected, 1, 'Removed member scheduled message must be rejected');

    const privMsgs = (await manager.client.get(`/api/channels/${privCh.id}/messages`)).data;
    assert.equal(privMsgs.some((m) => m.content === 'C lost access msg'), false, 'Rejected message must NOT appear in channel');

    // Announcement-mode rejection at dispatch time for regular member
    const annCh = (
      await manager.client.post('/api/channels', {
        name: 'R23 Ann Sched Ch',
        visibility: 'private',
        member_ids: [memberB.user.id],
      })
    ).data;
    const annSch = await memberB.client.post(`/api/channels/${annCh.id}/scheduled`, {
      content: 'B scheduled before announcement lock',
      send_at: new Date(Date.now() + 7 * 3600_000).toISOString(),
    });
    assert.equal(annSch.status, 201);
    assert.equal((await manager.client.patch(`/api/channels/${annCh.id}/mode`, { channel_mode: 'announcement' })).status, 200);
    const annNow = await memberB.client.post(`/api/scheduled/${annSch.data.id}/send-now`, {});
    assert.equal(annNow.status, 403, 'Scheduled send to announcement channel by non-admin must be rejected');
  });

  await step('7. FTS5 Vietnamese search (accented + unaccented đ/Đ), filters, & pagination', async () => {
    const chF = await admin.client.post('/api/channels', {
      name: 'R23 FTS Vietnamese',
      visibility: 'private',
      member_ids: [memberB.user.id],
    });
    const chId = chF.data.id;

    await admin.client.post(`/api/channels/${chId}/messages`, {
      content: 'Báo cáo doanh thu quý 4 năm nay rất khả quan',
    });
    await memberB.client.post(`/api/channels/${chId}/messages`, {
      content: 'Đề xuất địa điểm tổ chức sự kiện tại Đà Nẵng https://ekotech.io.vn/event',
    });
    await admin.client.post(`/api/channels/${chId}/messages`, {
      content: 'Kế hoạch ngân sách quý 1 và kiểm thử hệ thống',
    });

    // Accented Vietnamese FTS
    const rAccented = await admin.client.get(`/api/channels/${chId}/messages?q=${encodeURIComponent('Báo cáo doanh thu')}`);
    assert.equal(rAccented.status, 200);
    assert.equal(rAccented.data.length, 1);
    assert.ok(rAccented.data[0].content.includes('doanh thu quý 4'));

    // Unaccented search matching Vietnamese including đ/Đ
    const rUnaccented = await admin.client.get(`/api/channels/${chId}/messages?q=${encodeURIComponent('dia diem Da Nang')}`);
    assert.equal(rUnaccented.status, 200);
    assert.equal(rUnaccented.data.length, 1);
    assert.ok(rUnaccented.data[0].content.includes('Đà Nẵng'));

    // Filter by sender_id
    const rSenderB = await admin.client.get(`/api/channels/${chId}/messages?sender_id=${memberB.user.id}`);
    assert.equal(rSenderB.status, 200);
    assert.equal(rSenderB.data.length, 1);
    assert.equal(rSenderB.data[0].sender_id, memberB.user.id);

    // Filter by type=link
    const rLinks = await admin.client.get(`/api/channels/${chId}/messages?type=link`);
    assert.equal(rLinks.status, 200);
    assert.equal(rLinks.data.length, 1);
    assert.ok(rLinks.data[0].content.includes('https://ekotech.io.vn/event'));

    // Pagination on search results (all 3 contain 1..4 / common filter via date_from/limit/offset)
    const todayVn = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const p1 = await admin.client.get(`/api/channels/${chId}/messages?date_from=${todayVn}&date_to=${todayVn}&limit=2&offset=0`);
    assert.equal(p1.status, 200);
    assert.equal(p1.data.length, 2);
    assert.equal(p1.headers.get('X-Has-More'), 'true');
    assert.ok(Number(p1.headers.get('X-Total-Count')) >= 3);

    const p2 = await admin.client.get(`/api/channels/${chId}/messages?date_from=${todayVn}&date_to=${todayVn}&limit=2&offset=2`);
    assert.equal(p2.status, 200);
    assert.ok(p2.data.length >= 1);
  });

  await step('8. Notification modes (all/mentions/mute), DND, Edit history + recall, & Synced drafts', async () => {
    const chExtra = await admin.client.post('/api/channels', {
      name: 'R23 Notif Edit Draft',
      visibility: 'private',
      member_ids: [memberB.user.id, memberC.user.id],
    });
    const chId = chExtra.data.id;

    // Notification modes: B = mentions, C = mute
    assert.equal((await memberB.client.patch(`/api/channels/${chId}/notification-mode`, { notification_mode: 'mentions' })).status, 200);
    assert.equal((await memberC.client.patch(`/api/channels/${chId}/notification-mode`, { notification_mode: 'mute' })).status, 200);

    const bNotifs0 = (await memberB.client.get('/api/notifications')).data.notifications.length;
    const cNotifs0 = (await memberC.client.get('/api/notifications')).data.notifications.length;

    // Regular message: B (mentions-only) & C (mute) get 0 new notifications
    await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Tin nhắn thường kiểm tra mode' });
    assert.equal((await memberB.client.get('/api/notifications')).data.notifications.length, bNotifs0, 'mentions mode ignores normal chat');
    assert.equal((await memberC.client.get('/api/notifications')).data.notifications.length, cNotifs0, 'mute mode ignores normal chat');

    // @all message: B (mentions-only) gets notified; C (mute) still silent
    await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Chú ý @all nhé!', mentions: ['all'] });
    const bNotifs1 = (await memberB.client.get('/api/notifications')).data.notifications.length;
    const cNotifs1 = (await memberC.client.get('/api/notifications')).data.notifications.length;
    assert.equal(bNotifs1, bNotifs0 + 1, 'mentions mode MUST notify on @all');
    assert.equal(cNotifs1, cNotifs0, 'mute mode MUST suppress even @mentions');

    // DND schedule 00:00 -> 23:59 suppresses non-urgent mention notification for B
    await memberB.client.patch('/api/notifications/preferences', { dnd_enabled: true, dnd_start: '00:00', dnd_end: '23:59' });
    await admin.client.post(`/api/channels/${chId}/messages`, { content: `Ping lúc DND @${memberB.user.name}`, mentions: [memberB.user.id] });
    assert.equal(
      (await memberB.client.get('/api/notifications')).data.notifications.length,
      bNotifs1,
      'DND schedule active window must suppress non-urgent notification',
    );
    await memberB.client.patch('/api/notifications/preferences', { dnd_enabled: false });

    // Edit history (2 edits -> 2 records, recall -> cleared)
    const origRes = await admin.client.post(`/api/channels/${chId}/messages`, { content: 'Bản gốc v1' });
    const editMsgId = origRes.data.id;
    await admin.client.patch(`/api/messages/${editMsgId}`, { content: 'Bản sửa v2' });
    await admin.client.patch(`/api/messages/${editMsgId}`, { content: 'Bản sửa v3' });
    const histRes = await memberB.client.get(`/api/messages/${editMsgId}/history`);
    assert.equal(histRes.status, 200);
    assert.equal(histRes.data.edits.length, 2);
    assert.equal(histRes.data.current_content, 'Bản sửa v3');
    assert.ok(histRes.data.edits.some((h) => h.previous_content === 'Bản gốc v1' && h.new_content === 'Bản sửa v2'));

    await admin.client.post(`/api/messages/${editMsgId}/recall`, {});
    const histAfterRecall = await memberB.client.get(`/api/messages/${editMsgId}/history`);
    assert.equal(histAfterRecall.data.recalled, true);
    assert.equal(histAfterRecall.data.edits.length, 0);

    // Synced Drafts (PUT draft -> WS draft:updated to owner only -> bootstrap/channels -> cleared on send)
    wsB.clearEvents();
    wsC.clearEvents();
    const putDraft = await memberB.client.put(`/api/channels/${chId}/draft`, { content: 'Bản nháp đồng bộ giữa desktop & web' });
    assert.equal(putDraft.status, 200);
    const draftEvB = await wsB.waitFor((e) => e.type === 'draft:updated' && e.payload?.channel_id === chId, 2500, 'draft:updated');
    assert.equal(draftEvB.payload.content, 'Bản nháp đồng bộ giữa desktop & web');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(wsC.events.some((e) => e.type === 'draft:updated'), false, 'draft:updated must be isolated to acting user only');

    const chDraftRow = (await memberB.client.get('/api/channels')).data.find((c) => c.id === chId);
    assert.equal(chDraftRow.draft_content, 'Bản nháp đồng bộ giữa desktop & web');
    const allDrafts = await memberB.client.get('/api/channels/drafts');
    assert.ok(allDrafts.data.some((d) => d.channel_id === chId));

    // Sending message clears draft automatically
    await memberB.client.post(`/api/channels/${chId}/messages`, { content: 'Đã hoàn chỉnh và gửi tin' });
    const draftAfterSend = await memberB.client.get(`/api/channels/${chId}/draft`);
    assert.equal(draftAfterSend.data.content, '');
  });

  console.log(`\n✅ R23 test-r23-chat-core.mjs passed ${passed}/8 steps!\n`);
} finally {
  for (const s of sockets) {
    try {
      s.close();
    } catch {}
  }
  serverProc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
