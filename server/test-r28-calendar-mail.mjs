import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3982;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r28-${Date.now()}.db`);

let passed = 0;
let failed = 0;

function spawnServer() {
  return spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      EKOFLOW_OPS_PORT: String(PORT + 1),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_NODE_ID: 'r28-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(child, timeoutMs = 30000) {
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString(); });
  child.stderr.on('data', (c) => { logs += c.toString(); });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}. logs:\n${logs}`);
    }
    try {
      const r = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not start cleanly within ${timeoutMs}ms. logs:\n${logs}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

function makeClient() {
  let token = '';
  return {
    setToken(t) { token = t; },
    async req(method, urlPath, body) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${BASE_URL}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, headers: res.headers, data, raw: text };
    },
  };
}

async function login(client, email, password = '123456') {
  const r = await client.req('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login ${email} failed: ${JSON.stringify(r.data)}`);
  client.setToken(r.data.token);
  return r.data.user;
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
  }
}

let serverChild;
try {
  // Boot #1: initialize schema + seed data, then inject legacy calendar rows
  const initChild = spawnServer();
  await waitForHealth(initChild);
  await stopServer(initChild);

  const seedDb = new DatabaseSync(TMP_DB);
  const nowIso = new Date().toISOString();
  seedDb.prepare(`
    INSERT INTO calendar_events (
      id, org_id, title, description, event_date, start_time, end_time,
      event_type, attendees_json, creator_id, room_or_link, created_at,
      start_at, end_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)
  `).run(
    'ev-legacy-day', 'org-ekotech', 'Họp giao ban cũ', 'Legacy row',
    '2026-05-10', '09:00', '10:30',
    'meeting', '["u-minhanh"]', 'u-minhanh', 'Zoom', nowIso,
  );
  seedDb.prepare(`
    INSERT INTO calendar_events (
      id, org_id, title, description, event_date, start_time, end_time,
      event_type, attendees_json, creator_id, room_or_link, created_at,
      start_at, end_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL)
  `).run(
    'ev-legacy-overnight', 'org-ekotech', 'Bảo trì hệ thống cũ', 'Overnight legacy',
    '2026-05-11', '23:00', '01:00',
    'deadline', '["u-minhanh"]', 'u-minhanh', '', nowIso,
  );
  seedDb.prepare(`
    INSERT INTO emails (
      id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json,
      subject, body, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, owner_user_id, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    'mail-legacy-1', 'org-ekotech', 'thr-legacy-1', 'inbox', 'partner@legacy.vn', 'Đối tác cũ',
    '["minhanh@ekotech.io.vn"]', '[]',
    'Biên bản nghiệm thu cũ', 'Nội dung đề xuất hợp đồng cũ cần tra cứu.', 'Nội dung đề xuất...',
    '["Cũ"]', '[]', 0, 0, 'normal', 'u-minhanh', '2026-04-15T03:00:00.000Z',
  );
  seedDb.close();

  // Boot #2: verify startup migration + run R28 Phần A tests
  serverChild = spawnServer();
  await waitForHealth(serverChild);

  const admin = makeClient();
  const ducminh = makeClient();
  const thaovy = makeClient();
  await login(admin, 'minhanh@ekotech.io.vn');
  await login(ducminh, 'ducminh@ekotech.io.vn');
  await login(thaovy, 'thaovy@ekotech.io.vn');

  await test('C1. Legacy UTC+7 migration, overnight VN event, all_day & end<=start 400 validation', async () => {
    const legacy = await admin.req('GET', '/api/calendar?from=2026-05-10&to=2026-05-12');
    assert.equal(legacy.status, 200);
    const legDay = legacy.data.events.find((e) => e.id === 'ev-legacy-day');
    assert.ok(legDay, 'Legacy daytime event should be returned');
    assert.equal(legDay.start_at, '2026-05-10T02:00:00.000Z', '09:00 VN must migrate to 02:00 UTC');
    assert.equal(legDay.end_at, '2026-05-10T03:30:00.000Z', '10:30 VN must migrate to 03:30 UTC');

    const legNight = legacy.data.events.find((e) => e.id === 'ev-legacy-overnight');
    assert.ok(legNight, 'Legacy overnight event should be returned');
    assert.equal(legNight.start_at, '2026-05-11T16:00:00.000Z', '23:00 VN on 05-11 is 16:00 UTC');
    assert.equal(legNight.end_at, '2026-05-11T18:00:00.000Z', '01:00 VN next day is 18:00 UTC');

    // Create overnight VN event via ISO UTC (23:00 2026-05-15 -> 02:00 2026-05-16 VN)
    const overnight = await admin.req('POST', '/api/calendar', {
      title: 'Deploy qua đêm',
      start_at: '2026-05-15T16:00:00.000Z',
      end_at: '2026-05-15T19:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      all_day: false,
    });
    assert.equal(overnight.status, 201);
    assert.equal(overnight.data.event_date, '2026-05-15');
    assert.equal(overnight.data.end_date, '2026-05-16');
    assert.equal(overnight.data.start_time, '23:00');
    assert.equal(overnight.data.end_time, '02:00');

    // Create all_day event
    const allDay = await admin.req('POST', '/api/calendar', {
      title: 'Nghỉ lễ công ty',
      event_date: '2026-05-18',
      end_date: '2026-05-19',
      all_day: true,
    });
    assert.equal(allDay.status, 201);
    assert.equal(allDay.data.all_day, true);
    assert.equal(allDay.data.start_at, '2026-05-17T17:00:00.000Z');
    assert.equal(allDay.data.end_at, '2026-05-19T16:59:59.000Z');

    // Reject end <= start
    const bad = await admin.req('POST', '/api/calendar', {
      title: 'Invalid time',
      start_at: '2026-05-20T10:00:00.000Z',
      end_at: '2026-05-20T09:00:00.000Z',
    });
    assert.equal(bad.status, 400);
  });

  await test('C2. RRULE weekly/monthly ordinal & exception scopes (single, following, all)', async () => {
    // 2026-06-01 is Monday. Weekly Monday 09:00-10:00 VN x 4 occurrences (06-01, 06-08, 06-15, 06-22)
    const create = await admin.req('POST', '/api/calendar', {
      title: 'Weekly Standup',
      event_date: '2026-06-01',
      start_time: '09:00',
      end_time: '10:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    assert.equal(create.status, 201);
    const masterId = create.data.id;

    let range = await admin.req('GET', '/api/calendar?from=2026-06-01&to=2026-06-30');
    let occs = range.data.events.filter((e) => (e.master_id || e.id) === masterId);
    assert.equal(occs.length, 4, `Expected 4 occurrences, got ${occs.length}`);
    assert.deepEqual(occs.map((o) => o.event_date), ['2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22']);

    // Delete 2nd occurrence (2026-06-08T02:00:00.000Z) with scope=single
    const delOne = await admin.req('DELETE', `/api/calendar/${masterId}?scope=single&occurrence_start=${encodeURIComponent(occs[1].start_at)}`);
    assert.equal(delOne.status, 200);

    range = await admin.req('GET', '/api/calendar?from=2026-06-01&to=2026-06-30');
    occs = range.data.events.filter((e) => (e.master_id || e.id) === masterId);
    assert.deepEqual(occs.map((o) => o.event_date), ['2026-06-01', '2026-06-15', '2026-06-22']);

    // Edit 1st occurrence title with scope=single -> detaches exception preserving master series
    const patchOne = await admin.req('PATCH', `/api/calendar/${masterId}`, {
      scope: 'single',
      occurrence_start: occs[0].start_at,
      title: 'Standup Đầu Tháng',
    });
    assert.equal(patchOne.status, 200);
    assert.ok(patchOne.data.id !== masterId, 'Single edit should detach exception row');

    range = await admin.req('GET', '/api/calendar?from=2026-06-01&to=2026-06-30');
    const firstJune = range.data.events.filter((e) => e.event_date === '2026-06-01' && (e.title === 'Standup Đầu Tháng' || e.master_id === masterId));
    assert.equal(firstJune.length, 1);
    assert.equal(firstJune[0].title, 'Standup Đầu Tháng');

    // Edit scope=following from 2026-06-15 onward -> splits series into new master starting 06-15
    const june15Occ = range.data.events.find((e) => e.master_id === masterId && e.event_date === '2026-06-15');
    assert.ok(june15Occ, '2026-06-15 occurrence must exist before split');
    const split = await admin.req('PATCH', `/api/calendar/${masterId}`, {
      scope: 'following',
      occurrence_start: june15Occ.start_at,
      title: 'Standup Sau Chia',
    });
    assert.equal(split.status, 200);
    const splitMasterId = split.data.id;
    assert.notEqual(splitMasterId, masterId);

    range = await admin.req('GET', '/api/calendar?from=2026-06-01&to=2026-06-30');
    const splitOccs = range.data.events.filter((e) => (e.master_id || e.id) === splitMasterId);
    assert.deepEqual(splitOccs.map((o) => o.event_date), ['2026-06-15', '2026-06-22']);
    assert.ok(splitOccs.every((o) => o.title === 'Standup Sau Chia'));

    // Ordinal monthly rule: 2nd Tuesday (2026-06-09 & 2026-07-14)
    const monthly = await admin.req('POST', '/api/calendar', {
      title: 'Họp Thứ 3 tuần thứ 2',
      event_date: '2026-06-09',
      start_time: '14:00',
      end_time: '15:00',
      rrule: 'FREQ=MONTHLY;BYDAY=2TU;COUNT=2',
    });
    assert.equal(monthly.status, 201);
    const mRange = await admin.req('GET', '/api/calendar?from=2026-06-01&to=2026-07-31');
    const mOccs = mRange.data.events.filter((e) => (e.master_id || e.id) === monthly.data.id);
    assert.deepEqual(mOccs.map((o) => o.event_date), ['2026-06-09', '2026-07-14']);
  });

  await test('C3. Month-spanning week GET /api/calendar?from&to does not truncate across month boundary', async () => {
    await admin.req('POST', '/api/calendar', {
      title: 'Cuối tháng 5',
      event_date: '2026-05-31',
      start_time: '10:00',
      end_time: '11:00',
    });
    await admin.req('POST', '/api/calendar', {
      title: 'Đầu tháng 6',
      event_date: '2026-06-02',
      start_time: '15:00',
      end_time: '16:00',
    });
    const res = await admin.req('GET', '/api/calendar?from=2026-05-25&to=2026-06-07');
    assert.equal(res.status, 200);
    const titles = res.data.events.map((e) => e.title);
    assert.ok(titles.includes('Cuối tháng 5'), 'Should include May 31 event');
    assert.ok(titles.includes('Đầu tháng 6'), 'Should include June 2 event');
  });

  await test('C4. Meeting rooms catalog, 409 conflict guard & room schedule', async () => {
    const roomsRes = await admin.req('GET', '/api/calendar/rooms');
    assert.equal(roomsRes.status, 200);
    assert.ok(Array.isArray(roomsRes.data) && roomsRes.data.length >= 2, 'Should seed meeting rooms');
    const room = roomsRes.data[0];

    const first = await admin.req('POST', '/api/calendar', {
      title: 'Họp Phòng A 1',
      event_date: '2026-07-10',
      start_time: '09:00',
      end_time: '10:30',
      room_id: room.id,
    });
    assert.equal(first.status, 201);

    // Overlapping booking (10:00-11:00) on same room -> 409
    const overlap = await ducminh.req('POST', '/api/calendar', {
      title: 'Trùng phòng',
      event_date: '2026-07-10',
      start_time: '10:00',
      end_time: '11:00',
      room_id: room.id,
    });
    assert.equal(overlap.status, 409, `Expected 409 conflict, got ${overlap.status}`);
    assert.ok(overlap.data.conflict?.event_id === first.data.id);

    // Adjacent slot (10:30-11:30) succeeds
    const adjacent = await ducminh.req('POST', '/api/calendar', {
      title: 'Kế tiếp Phòng A',
      event_date: '2026-07-10',
      start_time: '10:30',
      end_time: '11:30',
      room_id: room.id,
    });
    assert.equal(adjacent.status, 201);

    const sched = await admin.req('GET', `/api/calendar/rooms/${room.id}/schedule?from=2026-07-10&to=2026-07-10`);
    assert.equal(sched.status, 200);
    assert.equal(sched.data.bookings.length, 2);
  });

  await test('C5. Event invites send private Bot DM RSVP card, update summary & block non-attendee (403)', async () => {
    const created = await admin.req('POST', '/api/calendar', {
      title: 'Sprint Review Q3',
      event_date: '2026-07-20',
      start_time: '14:00',
      end_time: '15:00',
      attendees: ['u-minhanh', 'u-ducminh'],
    });
    assert.equal(created.status, 201);
    const evId = created.data.id;

    // Ducminh receives private Bot DM card_type: 'event'
    const dmMsgs = await ducminh.req('GET', '/api/channels/dm-bot-org-ekotech-u-ducminh/messages');
    assert.equal(dmMsgs.status, 200);
    const inviteCard = dmMsgs.data.find((m) => m.card_type === 'event' && m.card_payload?.event_id === evId);
    assert.ok(inviteCard, 'Attendee should receive Bot DM event invite card');

    // Thaovy (not invited) gets 403 on RSVP
    const uninvited = await thaovy.req('POST', `/api/calendar/${evId}/rsvp`, { status: 'accepted' });
    assert.equal(uninvited.status, 403);

    // Ducminh accepts RSVP -> summary reflects accepted=1
    const rsvp = await ducminh.req('POST', `/api/calendar/${evId}/rsvp`, { status: 'accepted', note: 'OK đúng giờ' });
    assert.equal(rsvp.status, 200);
    assert.equal(rsvp.data.summary.accepted, 1);

    const listRsvp = await admin.req('GET', `/api/calendar/${evId}/rsvps`);
    assert.equal(listRsvp.status, 200);
    assert.equal(listRsvp.data.find((x) => x.user_id === 'u-ducminh')?.status, 'accepted');
  });

  await test('C6. Event reminders trigger at 15m before start, dedup, and skip declined RSVPs', async () => {
    // 2027-06-15 09:00 VN = 2027-06-15T02:00:00.000Z
    const ev = await admin.req('POST', '/api/calendar', {
      title: 'Họp nhắc trước 15 phút',
      start_at: '2027-06-15T02:00:00.000Z',
      end_at: '2027-06-15T03:00:00.000Z',
      reminders: [15, 1440],
      attendees: ['u-minhanh', 'u-ducminh'],
    });
    assert.equal(ev.status, 201);

    // Ducminh declines -> should NOT get reminder notification
    const dec = await ducminh.req('POST', `/api/calendar/${ev.data.id}/rsvp`, { status: 'declined' });
    assert.equal(dec.status, 200);

    // Run checks at 12 minutes before start (01:48 UTC)
    const run1 = await admin.req('POST', '/api/notifications/run-checks', { now: '2027-06-15T01:48:00.000Z' });
    assert.equal(run1.status, 200);
    assert.ok(run1.data.calendar_notified >= 1, `Expected calendar_notified >= 1, got ${JSON.stringify(run1.data)}`);

    // Second run at 10m before start -> same reminder [15] deduped (0 new)
    const run2 = await admin.req('POST', '/api/notifications/run-checks', { now: '2027-06-15T01:50:00.000Z' });
    assert.equal(run2.status, 200);
    assert.equal(run2.data.calendar_notified, 0, 'Duplicate 15m reminder must not fire twice');

    // Verify MinhAnh received reminder, DucMinh did not
    const adminNotifs = await admin.req('GET', '/api/notifications');
    assert.ok(adminNotifs.data.notifications.some((n) => n.target_id === ev.data.id && n.title.includes('Sắp họp')), 'Creator should get reminder');

    const dmNotifs = await ducminh.req('GET', '/api/notifications');
    assert.ok(!dmNotifs.data.notifications.some((n) => n.target_id === ev.data.id && n.title.includes('Sắp họp')), 'Declined attendee must NOT receive reminder');
  });

  await test('C7. Private & busy_only events mask title as "Bận" and hide details from non-participants', async () => {
    const priv = await admin.req('POST', '/api/calendar', {
      title: 'Phỏng vấn ứng viên cấp cao',
      description: 'Lương 80tr + cổ phần',
      room_or_link: 'Phòng VIP',
      event_date: '2026-08-05',
      start_time: '10:00',
      end_time: '11:00',
      visibility: 'private',
      attendees: ['u-minhanh', 'u-thaovy'],
    });
    assert.equal(priv.status, 201);

    // Creator & participant see full details
    const creatorView = await admin.req('GET', '/api/calendar?from=2026-08-05&to=2026-08-05');
    const cEv = creatorView.data.events.find((e) => e.id === priv.data.id);
    assert.equal(cEv.title, 'Phỏng vấn ứng viên cấp cao');
    assert.equal(cEv.description, 'Lương 80tr + cổ phần');

    // Non-participant querying MinhAnh sees masked 'Bận'
    const otherView = await ducminh.req('GET', '/api/calendar?from=2026-08-05&to=2026-08-05&user_ids=u-minhanh');
    const oEv = otherView.data.events.find((e) => e.id === priv.data.id);
    assert.ok(oEv, 'Busy slot from participant overlay should still block calendar slot');
    assert.equal(oEv.title, 'Bận');
    assert.equal(oEv.masked, true);
    assert.equal(oEv.description, '');
    assert.equal(oEv.room_or_link, '');
    assert.deepEqual(oEv.attendees, []);

    // Availability API also masks private title for DucMinh
    const avail = await ducminh.req('GET', '/api/calendar/availability?date=2026-08-05&users=u-minhanh');
    assert.equal(avail.status, 200);
    const maPerson = avail.data.people.find((p) => p.user_id === 'u-minhanh');
    assert.ok(maPerson.busy.some((b) => b.title === 'Bận' && b.masked === true));
    assert.ok(!maPerson.busy.some((b) => b.title.includes('Phỏng vấn')));
  });

  await test('C8. ICS export (VTIMEZONE/RRULE/VALARM), secret subscribe URL + rotate, and ICS import', async () => {
    const exp = await admin.req('GET', '/api/calendar/export.ics?from=2026-06-01&to=2026-08-31');
    assert.equal(exp.status, 200);
    assert.ok(exp.raw.includes('BEGIN:VCALENDAR'));
    assert.ok(exp.raw.includes('BEGIN:VTIMEZONE') && exp.raw.includes('TZID:Asia/Ho_Chi_Minh'));
    assert.ok(exp.raw.includes('RRULE:'));
    assert.ok(exp.raw.includes('BEGIN:VALARM'));

    // Subscribe token & unauthenticated feed fetch
    const tok1 = await admin.req('GET', '/api/calendar/subscribe-token');
    assert.equal(tok1.status, 200);
    assert.ok(tok1.data.token && tok1.data.subscribe_path.endsWith('.ics'));

    const anonClient = makeClient();
    const feed1 = await anonClient.req('GET', `/api/calendar/subscribe/${tok1.data.token}.ics`);
    assert.equal(feed1.status, 200);
    assert.ok(feed1.raw.includes('BEGIN:VCALENDAR'));

    // Rotate invalidates old token
    const rot = await admin.req('POST', '/api/calendar/subscribe-token/rotate');
    assert.equal(rot.status, 200);
    assert.notEqual(rot.data.token, tok1.data.token);

    const oldFeed = await anonClient.req('GET', `/api/calendar/subscribe/${tok1.data.token}.ics`);
    assert.equal(oldFeed.status, 404);
    const newFeed = await anonClient.req('GET', `/api/calendar/subscribe/${rot.data.token}.ics`);
    assert.equal(newFeed.status, 200);

    // Import ICS
    const icsSample = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'SUMMARY:Sự kiện nhập ICS',
      'DESCRIPTION:Ghi chú nhập từ Google Calendar',
      'DTSTART;TZID=Asia/Ho_Chi_Minh:20260910T140000',
      'DTEND;TZID=Asia/Ho_Chi_Minh:20260910T153000',
      'LOCATION:Online Meet',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const imp = await admin.req('POST', '/api/calendar/import.ics', { ics_text: icsSample });
    assert.equal(imp.status, 201);
    assert.equal(imp.data.imported, 1);
    assert.equal(imp.data.events[0].start_at, '2026-09-10T07:00:00.000Z');
  });

  await test('M1. Mail labels CRUD, multi-label filtering, legacy email preservation & user isolation', async () => {
    // Legacy email preserved cleanly
    const legRes = await admin.req('GET', '/api/mail?folder=inbox');
    assert.equal(legRes.status, 200);
    const legMail = legRes.data.emails.find((m) => m.id === 'mail-legacy-1');
    assert.ok(legMail, 'Legacy email must remain accessible');
    assert.deepEqual(legMail.labels, ['Cũ']);

    // Other user cannot see MinhAnh's legacy email
    const dmInbox = await ducminh.req('GET', '/api/mail?folder=inbox');
    assert.ok(!dmInbox.data.emails.some((m) => m.id === 'mail-legacy-1'), 'Emails must be isolated per user');

    // Create labels with colors
    const lbl1 = await admin.req('POST', '/api/mail/labels', { name: 'Dự án X', color: '#0E9F6E' });
    const lbl2 = await admin.req('POST', '/api/mail/labels', { name: 'Hợp đồng', color: '#7C3AED' });
    assert.equal(lbl1.status, 201);
    assert.equal(lbl2.status, 201);

    // User isolation on labels
    const dmLabels = await ducminh.req('GET', '/api/mail/labels');
    assert.ok(!dmLabels.data.labels.some((l) => l.id === lbl1.data.id));
    assert.equal((await ducminh.req('PATCH', `/api/mail/labels/${lbl1.data.id}`, { name: 'Hack' })).status, 404);

    // Assign multiple labels to legacy mail
    const patched = await admin.req('PATCH', '/api/mail/mail-legacy-1', { labels: ['Cũ', 'Dự án X', 'Hợp đồng'] });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.labels.length, 3);

    // Rename label updates email labels automatically
    const ren = await admin.req('PATCH', `/api/mail/labels/${lbl1.data.id}`, { name: 'Dự án Alpha' });
    assert.equal(ren.status, 200);

    const byLabel = await admin.req('GET', `/api/mail?folder=${encodeURIComponent('label:Dự án Alpha')}`);
    assert.ok(byLabel.data.emails.some((m) => m.id === 'mail-legacy-1' && m.labels.includes('Hợp đồng')));

    // Delete label removes it from emails without deleting emails
    assert.equal((await admin.req('DELETE', `/api/mail/labels/${lbl2.data.id}`)).status, 200);
    const afterDel = await admin.req('GET', '/api/mail?folder=inbox');
    const updatedLeg = afterDel.data.emails.find((m) => m.id === 'mail-legacy-1');
    assert.ok(updatedLeg && !updatedLeg.labels.includes('Hợp đồng'));
  });

  await test('M2. Server-side email_rules run automatically on incoming mail and via /rules/apply', async () => {
    const rLabel = await ducminh.req('POST', '/api/mail/rules', {
      name: 'Gắn nhãn Hóa đơn',
      match_field: 'subject',
      match_value: 'Hóa đơn',
      action_type: 'label',
      action_value: 'Kế toán',
    });
    assert.equal(rLabel.status, 201);

    const rStar = await ducminh.req('POST', '/api/mail/rules', {
      name: 'Gắn sao thư từ Minh Anh',
      match_field: 'sender',
      match_value: 'minhanh',
      action_type: 'star',
      action_value: '',
    });
    assert.equal(rStar.status, 201);

    // MinhAnh sends email -> server automatically runs DucMinh's rules on delivery
    const sent = await admin.req('POST', '/api/mail', {
      to_emails: ['ducminh@ekotech.io.vn'],
      subject: 'Thanh toán Hóa đơn tháng 12',
      body: 'Vui lòng kiểm tra hóa đơn đính kèm.',
      labels: [],
    });
    assert.equal(sent.status, 201);

    const dmInbox = await ducminh.req('GET', '/api/mail?folder=inbox');
    const received = dmInbox.data.emails.find((m) => m.subject === 'Thanh toán Hóa đơn tháng 12');
    assert.ok(received, 'Recipient should receive email');
    assert.ok(received.labels.includes('Kế toán'), `Expected server rule label "Kế toán", got ${JSON.stringify(received.labels)}`);
    assert.equal(received.is_starred, true, 'Expected server sender rule to star the message');

    // Admin adds a new rule and invokes server-side POST /api/mail/rules/apply for older mail
    const adminRule = await admin.req('POST', '/api/mail/rules', {
      name: 'Nhãn Nghiệm thu cũ',
      match_field: 'subject',
      match_value: 'nghiệm thu',
      action_type: 'label',
      action_value: 'Nghiệm thu',
    });
    assert.equal(adminRule.status, 201);
    const applied = await admin.req('POST', '/api/mail/rules/apply', {});
    assert.equal(applied.status, 200);
    assert.ok(applied.data.updated >= 1);

    const legCheck = await admin.req('GET', '/api/mail?folder=inbox');
    const legAfter = legCheck.data.emails.find((m) => m.id === 'mail-legacy-1');
    assert.ok(legAfter.labels.includes('Nghiệm thu'));
  });

  await test('M3. Undo Send (10s outbox): cancel-send prevents delivery, while flushed outbox delivers cleanly', async () => {
    const pref = await admin.req('PUT', '/api/mail/preferences', { undo_send_seconds: 10 });
    assert.equal(pref.status, 200);
    assert.equal(pref.data.undo_send_seconds, 10);

    // Send with 10s undo window -> lands in outbox, NOT recipient inbox
    const pendingSend = await admin.req('POST', '/api/mail', {
      to_emails: ['thaovy@ekotech.io.vn'],
      subject: 'Thư cần hoàn tác khẩn',
      body: 'Gửi nhầm file bảng lương',
      use_undo_delay: true,
    });
    assert.equal(pendingSend.status, 201);
    assert.equal(pendingSend.data.folder, 'outbox');
    assert.equal(pendingSend.data.delivery_status, 'undo_pending');

    const tvBefore = await thaovy.req('GET', '/api/mail?folder=inbox');
    assert.ok(!tvBefore.data.emails.some((m) => m.subject === 'Thư cần hoàn tác khẩn'), 'Outbox mail must NOT arrive yet');

    // Cancel within 10s -> returns to drafts
    const cancelled = await admin.req('POST', `/api/mail/${pendingSend.data.id}/cancel-send`);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.cancelled, true);
    assert.equal(cancelled.data.email.folder, 'drafts');

    // Even after simulated flush, cancelled mail stays draft & never reaches recipient
    await admin.req('POST', '/api/mail/run-maintenance', { now: new Date(Date.now() + 60_000).toISOString() });
    const tvAfterCancel = await thaovy.req('GET', '/api/mail?folder=inbox');
    assert.ok(!tvAfterCancel.data.emails.some((m) => m.subject === 'Thư cần hoàn tác khẩn'));

    // Second send with undo_delay_sec: 10, then flush after deadline via send_after
    const secondSend = await admin.req('POST', '/api/mail', {
      to_emails: ['thaovy@ekotech.io.vn'],
      subject: 'Thư xác nhận sau 10 giây',
      body: 'Đã kiểm tra kỹ trước khi gửi.',
      undo_delay_sec: 10,
    });
    assert.equal(secondSend.data.folder, 'outbox');
    const flush = await admin.req('POST', '/api/mail/run-maintenance', { now: new Date(Date.now() + 15_000).toISOString() });
    assert.equal(flush.status, 200);
    assert.ok(flush.data.flushed_outbox >= 1);

    const tvDelivered = await thaovy.req('GET', '/api/mail?folder=inbox');
    assert.ok(tvDelivered.data.emails.some((m) => m.subject === 'Thư xác nhận sau 10 giây'));
  });

  await test('M4. Mail search operators (from:, has:attachment, to:, is:unread, label:, before/after) + Vietnamese FTS5', async () => {
    // Seed rich searchable email with attachment & Vietnamese accents
    const seedDb2 = new DatabaseSync(TMP_DB);
    seedDb2.prepare(`
      INSERT INTO emails (
        id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json,
        subject, body, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, owner_user_id, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      'mail-search-att', 'org-ekotech', 'thr-s-1', 'inbox', 'billing@vendor.io', 'Kế toán Vendor',
      '["minhanh@ekotech.io.vn","ducminh@ekotech.io.vn"]', '[]',
      'Báo giá thiết bị quý 4', 'Gửi anh chị file báo giá chi tiết và đề xuất hợp đồng.', 'Báo giá chi tiết',
      '["Tài chính"]', JSON.stringify([{ id: 'cf-1', name: 'baogia.pdf', size_bytes: 2048 }]),
      0, 1, 'high', 'u-minhanh', '2026-08-20T05:00:00.000Z',
    );
    seedDb2.close();
    // Trigger update via PATCH to make sure even direct SQLite insert is handled if FTS triggers didn't already run (AFTER INSERT trigger DOES run!)

    // Combined from: + has:attachment
    const q1 = await admin.req('GET', `/api/mail?q=${encodeURIComponent('from:vendor.io has:attachment')}`);
    assert.equal(q1.status, 200);
    assert.equal(q1.data.emails.length, 1);
    assert.equal(q1.data.emails[0].id, 'mail-search-att');

    // Does NOT match email without attachments
    const qNoAtt = await admin.req('GET', `/api/mail?q=${encodeURIComponent('from:legacy.vn has:attachment')}`);
    assert.equal(qNoAtt.data.emails.length, 0);

    // Operator is:unread + label: + after:/before: + to:
    const qCombo = await admin.req(
      'GET',
      `/api/mail?q=${encodeURIComponent('to:ducminh label:"Tài chính" is:unread after:2026-08-01 before:2026-08-25')}`,
    );
    assert.equal(qCombo.status, 200);
    assert.ok(qCombo.data.emails.some((m) => m.id === 'mail-search-att'));

    // Vietnamese unaccented FTS5 search on đ -> d ("de xuat hop dong")
    const qFtsVi = await admin.req('GET', `/api/mail?q=${encodeURIComponent('de xuat hop dong')}`);
    assert.equal(qFtsVi.status, 200);
    assert.ok(qFtsVi.data.emails.some((m) => m.id === 'mail-legacy-1'));
    assert.ok(qFtsVi.data.emails.some((m) => m.id === 'mail-search-att'));
  });

  await test('M5. Pin mail sorting & Snooze hides from inbox until wake time', async () => {
    // Pin older legacy mail -> must appear BEFORE newer mail-search-att
    const pinned = await admin.req('PATCH', '/api/mail/mail-legacy-1', { is_pinned: true });
    assert.equal(pinned.status, 200);
    assert.equal(pinned.data.is_pinned, true);

    const list1 = await admin.req('GET', '/api/mail?folder=inbox');
    const idxPin = list1.data.emails.findIndex((m) => m.id === 'mail-legacy-1');
    const idxNewer = list1.data.emails.findIndex((m) => m.id === 'mail-search-att');
    assert.ok(idxPin !== -1 && idxPin < idxNewer, `Pinned mail (idx=${idxPin}) must sort ahead of newer unpinned mail (idx=${idxNewer})`);

    // Snooze mail-search-att until future time (2027-07-01T01:00:00.000Z)
    const futureSnooze = '2027-07-01T01:00:00.000Z';
    const snz = await admin.req('POST', '/api/mail/mail-search-att/snooze', { snoozed_until: futureSnooze });
    assert.equal(snz.status, 200);
    assert.equal(snz.data.snoozed_until, futureSnooze);

    const inboxDuringSnooze = await admin.req('GET', '/api/mail?folder=inbox');
    assert.ok(!inboxDuringSnooze.data.emails.some((m) => m.id === 'mail-search-att'), 'Snoozed email hidden from inbox');

    const snoozedFolder = await admin.req('GET', '/api/mail?folder=snoozed');
    assert.ok(snoozedFolder.data.emails.some((m) => m.id === 'mail-search-att'), 'Appears in snoozed folder');

    // Wake up via simulated maintenance after snoozed_until
    const woke = await admin.req('POST', '/api/mail/run-maintenance', { now: '2027-07-01T01:05:00.000Z' });
    assert.equal(woke.status, 200);
    assert.ok(woke.data.woken_snoozed >= 1);

    const inboxAfterWake = await admin.req('GET', '/api/mail?folder=inbox');
    const wokeMail = inboxAfterWake.data.emails.find((m) => m.id === 'mail-search-att');
    assert.ok(wokeMail, 'Woken mail returns to inbox');
    assert.equal(wokeMail.snoozed_until, null);
    assert.equal(wokeMail.is_read, false, 'Woken mail marks unread to catch user attention');
  });

  await test('M6. ICS invite in Mail parses meeting card, adds to Calendar (idempotent) & records RSVP', async () => {
    const icsInvite = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:mail-ics-uid-01',
      'ORGANIZER;CN=Minh Anh:mailto:minhanh@ekotech.io.vn',
      'ATTENDEE;CN=Duc Minh:mailto:ducminh@ekotech.io.vn',
      'SUMMARY:Review Roadmap Q4 từ Mail',
      'DESCRIPTION:Thảo luận mục tiêu quý 4',
      'DTSTART;TZID=Asia/Ho_Chi_Minh:20261015T090000',
      'DTEND;TZID=Asia/Ho_Chi_Minh:20261015T103000',
      'LOCATION:Phòng Hợp Tác 1',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const sentIcs = await admin.req('POST', '/api/mail', {
      to_emails: ['ducminh@ekotech.io.vn'],
      subject: 'Thư mời: Review Roadmap Q4',
      body: 'Mời Đức Minh tham gia cuộc họp theo lịch đính kèm.',
      ics_raw: icsInvite,
    });
    assert.equal(sentIcs.status, 201);
    assert.equal(sentIcs.data.ics_event?.title, 'Review Roadmap Q4 từ Mail');

    const dmInbox = await ducminh.req('GET', '/api/mail?folder=inbox');
    const rxMail = dmInbox.data.emails.find((m) => m.subject === 'Thư mời: Review Roadmap Q4');
    assert.ok(rxMail?.ics_event, 'Recipient mail must carry parsed ics_event');
    assert.equal(rxMail.ics_event.start_at, '2026-10-15T02:00:00.000Z');

    // Add to calendar (first call creates event, second call is idempotent)
    const add1 = await ducminh.req('POST', `/api/mail/${rxMail.id}/ics/add-to-calendar`);
    assert.equal(add1.status, 201);
    assert.equal(add1.data.created, true);
    const calId = add1.data.event.id;

    const add2 = await ducminh.req('POST', `/api/mail/${rxMail.id}/ics/add-to-calendar`);
    assert.equal(add2.status, 200);
    assert.equal(add2.data.created, false);
    assert.equal(add2.data.event.id, calId);

    const calRange = await ducminh.req('GET', '/api/calendar?from=2026-10-15&to=2026-10-15');
    assert.ok(calRange.data.events.some((e) => e.id === calId));

    // RSVP accepted from Mail -> updates both email ics_event.rsvp_status and calendar_rsvps
    const rsvp = await ducminh.req('POST', `/api/mail/${rxMail.id}/ics/rsvp`, { status: 'accepted', note: 'Sẽ tham gia' });
    assert.equal(rsvp.status, 200);
    assert.equal(rsvp.data.email.ics_event.rsvp_status, 'accepted');

    const calRsvps = await ducminh.req('GET', `/api/calendar/${calId}/rsvps`);
    assert.equal(calRsvps.status, 200);
    assert.equal(calRsvps.data.find((x) => x.user_id === 'u-ducminh')?.status, 'accepted');
  });

  await test('M7. Account-scoped signatures support reply/forward flags & per-user isolation', async () => {
    const s1 = await admin.req('POST', '/api/mail/signatures', {
      name: 'Chữ ký nội bộ',
      content: 'Thân ái,\nMinh Anh',
      is_default: true,
      account_id: null,
      apply_on_reply: true,
      apply_on_forward: false,
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.data.apply_on_reply, true);
    assert.equal(s1.data.apply_on_forward, false);

    const s2 = await admin.req('POST', '/api/mail/signatures', {
      name: 'Chữ ký Gmail riêng',
      content: 'Best regards,\nMinh Anh (CEO)',
      is_default: true,
      account_id: 'acc-gmail-test',
      apply_on_reply: true,
      apply_on_forward: true,
    });
    assert.equal(s2.status, 201);
    assert.equal(s2.data.account_id, 'acc-gmail-test');

    // Setting default on acc-gmail-test does NOT clear default on internal (account_id=null)
    const sigs = await admin.req('GET', '/api/mail/signatures');
    assert.equal(sigs.data.find((x) => x.id === s1.data.id)?.is_default, true);
    assert.equal(sigs.data.find((x) => x.id === s2.data.id)?.is_default, true);

    // Other user cannot modify admin's signature
    const unauth = await ducminh.req('PATCH', `/api/mail/signatures/${s1.data.id}`, { name: 'Hack' });
    assert.equal(unauth.status, 404);
  });

  console.log(`\nR28 Full Summary (Lịch + Mail): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await stopServer(serverChild);
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(TMP_DB + suffix, { force: true }); } catch {}
  }
}
