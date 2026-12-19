import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3972;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r8-lark-power-${Date.now()}.db`);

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
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Login failed for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function googleLogin(email, name) {
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password: 'Password123' }),
  });
  const data = await r.json();
  assert.ok(data.token);
  return { http: client(data.token), token: data.token, user: data.user };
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

  try {
    await waitForHealth();

    const admin = await login('minhanh@ekotech.io.vn', '123456');
    const peer = await login('giahuy@ekotech.io.vn', '123456');
    const partner = await googleLogin(`partner.r8.${Date.now()}@startup.vn`, 'Partner R8');
    await partner.http.post('/api/orgs', { name: 'Partner R8 Venture', plan: 'Startup Mesh' });

    await step('1. EkoMoments: anonymous posting masks identity, reactions, pin & comments work cleanly', async () => {
      const feed0 = await admin.http.get('/api/lark-power/moments');
      assert.equal(feed0.status, 200);
      assert.ok(feed0.data.posts.length >= 3);

      const post = await peer.http.post('/api/lark-power/moments', {
        category: 'qa',
        content: 'Đề xuất bổ sung khu vực nghỉ trưa yên tĩnh hơn ở tầng 3.',
        is_anonymous: true,
      });
      assert.equal(post.status, 201);
      assert.equal(post.data.is_anonymous, true);
      assert.equal(post.data.author.id, 'anon');
      assert.equal(post.data.author.name, 'Đồng nghiệp ẩn danh');

      // Peer reading the feed sees masked author even on API JSON
      const feed1 = await admin.http.get('/api/lark-power/moments?category=qa');
      const anonRow = feed1.data.posts.find((p) => p.id === post.data.id);
      assert.ok(anonRow);
      assert.equal(anonRow.author.id, 'anon');

      const react = await admin.http.post(`/api/lark-power/moments/${post.data.id}/react`, { emoji: '👍' });
      assert.equal(react.status, 200);
      assert.deepEqual(react.data.reactions['👍'], [admin.user.id]);

      const cmt = await admin.http.post(`/api/lark-power/moments/${post.data.id}/comments`, {
        content: 'Ý kiến rất hay, Ban điều hành sẽ triển khai trong tuần tới.',
      });
      assert.equal(cmt.status, 201);

      const pin = await admin.http.post(`/api/lark-power/moments/${post.data.id}/pin`, {});
      assert.equal(pin.status, 200);
      assert.equal(pin.data.is_pinned, true);
    });

    await step('2. EkoLingo: seeded terms + CRUD + strict multi-tenant org isolation', async () => {
      const listA = await admin.http.get('/api/lark-power/lingo');
      assert.equal(listA.status, 200);
      assert.ok(listA.data.terms.some((t) => t.term === 'ROAS'));

      const created = await admin.http.post('/api/lark-power/lingo', {
        term: 'AOV',
        aliases: ['Average Order Value'],
        category: 'Kinh doanh',
        definition: 'Giá trị trung bình trên mỗi đơn hàng.',
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.term, 'AOV');

      const upd = await admin.http.patch(`/api/lark-power/lingo/${created.data.id}`, {
        definition: 'Giá trị đơn hàng trung bình theo phiên Mega Live.',
      });
      assert.equal(upd.status, 200);
      assert.ok(upd.data.definition.includes('Mega Live'));

      // Partner org has its own isolated dictionary and cannot see EkoTech's AOV term
      const listPartner = await partner.http.get('/api/lark-power/lingo');
      assert.equal(listPartner.status, 200);
      assert.equal(listPartner.data.terms.some((t) => t.term === 'AOV'), false);
    });

    await step('3. EkoChat DING urgent buzz + ack tracking + Group Announcement + Custom Chat Folders', async () => {
      const sent = await admin.http.post('/api/channels/ch-general/messages', {
        content: 'Kiểm tra KPI ROAS trước giờ lên sóng Live 12.12!',
      });
      assert.equal(sent.status, 201);

      const ding = await admin.http.post(`/api/lark-power/messages/${sent.data.id}/ding`, {});
      assert.equal(ding.status, 200);
      assert.equal(ding.data.is_ding, true);
      assert.ok(ding.data.ding_acks.includes(admin.user.id));

      const ack = await peer.http.post(`/api/lark-power/messages/${sent.data.id}/ding-ack`, {});
      assert.equal(ack.status, 200);
      assert.equal(ack.data.ack_count, 2);

      const ann = await admin.http.put('/api/lark-power/channels/ch-general/announcement', {
        announcement_text: 'Tài liệu chốt KPI tháng 12 đã cập nhật.',
      });
      assert.equal(ann.status, 200);
      assert.equal(ann.data.announcement_text, 'Tài liệu chốt KPI tháng 12 đã cập nhật.');

      const fld = await admin.http.post('/api/lark-power/chat-folders', {
        name: 'Dự án 12.12',
        channel_ids: ['ch-general'],
      });
      assert.equal(fld.status, 201);
      assert.deepEqual(fld.data.channel_ids, ['ch-general']);
    });

    await step('4. EkoMail Attachments Hub aggregates attachments cleanly across inbox/sent', async () => {
      const cfRes = await admin.http.post('/api/cloud/files/create-text', {
        name: 'Hop-dong-Q4-EkoTech.pdf',
        mime_type: 'application/pdf',
        content: 'Hop dong Q4 EkoTech',
        visibility: 'team',
      });
      assert.equal(cfRes.status, 201);
      const cf = cfRes.data.file;
      const mail = await admin.http.post('/api/mail', {
        to_emails: ['giahuy@ekotech.io.vn'],
        subject: 'Gửi hợp đồng đối tác Q4',
        body: 'Đính kèm file hợp đồng.',
        cloud_files: [{ id: cf.id, name: cf.name, size: cf.size_bytes, mime_type: cf.mime_type }],
      });
      assert.equal(mail.status, 201);

      const hub = await peer.http.get('/api/lark-power/mail/attachments?q=Hop-dong');
      assert.equal(hub.status, 200);
      assert.ok(hub.data.attachments.some((a) => a.name === 'Hop-dong-Q4-EkoTech.pdf'));
    });

    await step('5. EkoApprovals -> Create Discussion Group creates private channel with card & members', async () => {
      const ap = await peer.http.post('/api/approvals', {
        type: 'expense',
        title: 'Chi phí thuê studio quay 12.12',
        amount_vnd: 8500000,
      });
      assert.equal(ap.status, 201);

      const chat = await admin.http.post(`/api/lark-power/approvals/${ap.data.id}/create-chat`, {});
      assert.equal(chat.status, 201);
      assert.ok(chat.data.channel.id);
      assert.ok(chat.data.channel.name.includes('Thảo luận:'));
    });

    await step('6. EkoCalendar -> Event Check-In + Idempotent Linked Chat Group creation', async () => {
      const ev = await admin.http.post('/api/calendar', {
        title: 'Họp tổng duyệt Mega Live 12.12',
        event_date: new Date().toISOString().slice(0, 10),
        start_time: '14:00',
        end_time: '15:00',
        attendees: [admin.user.id, peer.user.id],
      });
      assert.equal(ev.status, 201);

      const ci1 = await admin.http.post(`/api/lark-power/calendar/${ev.data.id}/checkin`, {});
      assert.equal(ci1.status, 200);
      const ci2 = await peer.http.post(`/api/lark-power/calendar/${ev.data.id}/checkin`, {});
      assert.equal(ci2.status, 200);
      assert.equal(ci2.data.checkins.length, 2);

      const ch1 = await admin.http.post(`/api/lark-power/calendar/${ev.data.id}/create-chat`, {});
      assert.equal(ch1.status, 201);
      assert.equal(ch1.data.created, true);

      const ch2 = await admin.http.post(`/api/lark-power/calendar/${ev.data.id}/create-chat`, {});
      assert.equal(ch2.status, 200);
      assert.equal(ch2.data.created, false);
      assert.equal(ch2.data.channel.id, ch1.data.channel.id);
    });

    await step('7. Standalone /ops portal SPA route serves HTTP 200 while /api/platform/* enforces Partner 403', async () => {
      const opsHtml = await fetch(`${BASE}/ops`);
      assert.equal(opsHtml.status, 200);
      const body = await opsHtml.text();
      assert.ok(body.includes('<!doctype html>') || body.includes('<div id="root">'));

      const okOv = await admin.http.get('/api/platform/overview');
      assert.equal(okOv.status, 200);

      const blockedOv = await partner.http.get('/api/platform/overview');
      assert.equal(blockedOv.status, 403);
    });

    console.log(`\nPASS: test-r8-standalone-ops-lark-suite (${passed}/7 steps passed)\n`);
  } finally {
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
