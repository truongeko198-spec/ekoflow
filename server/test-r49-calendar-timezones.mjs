import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// R49: per-user time zones and time-zone-aware .ics import.
//   viewers on the list can read but not edit.
//   calendar events they created or were invited to.

const TEST_PORT = 3954;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r49-calendar-tz-'));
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
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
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
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await makeClient().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return makeClient(r.data.token);
}

const ids = (list) => (Array.isArray(list) ? list.map((t) => t.id) : []);

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');
    const linhchi = await login('linhchi@ekotech.io.vn');

    const ics = (body) =>
      ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//R49//EN', ...body, 'END:VCALENDAR'].join('\r\n');
    const importIcs = async (client, lines) => {
      const r = await client.post('/api/calendar/import.ics', { ics_text: ics(lines) });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.events;
    };

    await step('.ics import respects TZID, Windows zone names, UTC and DURATION', async () => {
      const [ny] = await importIcs(admin, [
        'BEGIN:VEVENT', 'UID:r49-ny', 'SUMMARY:R49 NY call',
        'DTSTART;TZID=America/New_York:20270115T140000', 'DTEND;TZID=America/New_York:20270115T150000',
        'END:VEVENT',
      ]);
      assert.equal(ny.start_at, '2027-01-15T19:00:00.000Z');
      assert.equal(ny.end_at, '2027-01-15T20:00:00.000Z');
      assert.equal(ny.timezone, 'America/New_York');
      // Admin has no time zone set, so the reply is shown in Viet Nam time.
      assert.equal(ny.event_date, '2027-01-16');
      assert.equal(ny.start_time, '02:00');

      const [win] = await importIcs(admin, [
        'BEGIN:VEVENT', 'UID:r49-win', 'SUMMARY:R49 Outlook call',
        'DTSTART;TZID="Eastern Standard Time":20270115T140000', 'DURATION:PT1H30M',
        'END:VEVENT',
      ]);
      assert.equal(win.start_at, '2027-01-15T19:00:00.000Z');
      assert.equal(win.end_at, '2027-01-15T20:30:00.000Z', 'DURATION gives the end');
      assert.equal(win.timezone, 'America/New_York');

      const [utc] = await importIcs(admin, [
        'BEGIN:VEVENT', 'UID:r49-utc', 'SUMMARY:R49 UTC call',
        'DTSTART:20270115T080000Z', 'DTEND:20270115T090000Z',
        'END:VEVENT',
      ]);
      assert.equal(utc.start_at, '2027-01-15T08:00:00.000Z');
    });

    await step('Floating times use X-WR-TIMEZONE, then the importer\'s own time zone', async () => {
      const [paris] = await importIcs(admin, [
        'X-WR-TIMEZONE:Europe/Paris',
        'BEGIN:VEVENT', 'UID:r49-paris', 'SUMMARY:R49 Paris floating',
        'DTSTART:20270120T100000', 'DTEND:20270120T110000',
        'END:VEVENT',
      ]);
      assert.equal(paris.start_at, '2027-01-20T09:00:00.000Z');
      assert.equal(paris.timezone, 'Europe/Paris');

      const [vn] = await importIcs(admin, [
        'BEGIN:VEVENT', 'UID:r49-vn', 'SUMMARY:R49 VN floating',
        'DTSTART:20270122T100000', 'DTEND:20270122T110000',
        'END:VEVENT',
      ]);
      assert.equal(vn.start_at, '2027-01-22T03:00:00.000Z');
      assert.equal(vn.timezone, 'Asia/Ho_Chi_Minh');

      const set = await linhchi.patch('/api/users/me/timezone', { timezone: 'Asia/Tokyo' });
      assert.equal(set.status, 200, JSON.stringify(set.data));
      const [tokyo] = await importIcs(linhchi, [
        'BEGIN:VEVENT', 'UID:r49-tokyo', 'SUMMARY:R49 Tokyo floating',
        'DTSTART:20270123T100000', 'DTEND:20270123T110000',
        'END:VEVENT',
      ]);
      assert.equal(tokyo.start_at, '2027-01-23T01:00:00.000Z');
      assert.equal(tokyo.timezone, 'Asia/Tokyo');
      assert.equal(tokyo.start_time, '10:00', 'shown back in the importer\'s own time');
    });

    await step('Each person sets a time zone and sees events in it', async () => {
      const bad = await ducminh.patch('/api/users/me/timezone', { timezone: 'Mars/Olympus' });
      assert.equal(bad.status, 400);
      const ok = await ducminh.patch('/api/users/me/timezone', { timezone: 'Europe/Paris' });
      assert.equal(ok.status, 200);
      assert.equal(ok.data.user.timezone, 'Europe/Paris');
      const me = await ducminh.get('/api/auth/me');
      const meUser = me.data.user || me.data;
      assert.equal(meUser.timezone, 'Europe/Paris');

      const created = await admin.post('/api/calendar', {
        title: 'R49 VN standup',
        event_date: '2027-02-10',
        start_time: '09:00',
        end_time: '09:30',
        attendees: ['u-ducminh'],
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.equal(created.data.start_at, '2027-02-10T02:00:00.000Z', 'admin default stays Viet Nam time');
      assert.equal(created.data.timezone, 'Asia/Ho_Chi_Minh');

      const paris = await ducminh.get('/api/calendar?from=2027-02-01&to=2027-02-28');
      assert.equal(paris.status, 200);
      assert.equal(paris.data.timezone, 'Europe/Paris');
      const ev = (paris.data.events || []).find((e) => e.title === 'R49 VN standup');
      assert.ok(ev, 'attendee sees the event');
      assert.equal(ev.event_date, '2027-02-10');
      assert.equal(ev.start_time, '03:00');
      assert.equal(ev.end_time, '03:30');

      const override = await ducminh.get('/api/calendar?from=2027-02-01&to=2027-02-28&tz=Asia/Ho_Chi_Minh');
      const ev2 = (override.data.events || []).find((e) => e.title === 'R49 VN standup');
      assert.equal(ev2.start_time, '09:00', '?tz= shows another zone');

      // Creating with no time zone uses the creator's own zone.
      const mine = await ducminh.post('/api/calendar', {
        title: 'R49 Paris lunch',
        event_date: '2027-02-11',
        start_time: '12:00',
        end_time: '13:00',
      });
      assert.equal(mine.status, 201, JSON.stringify(mine.data));
      assert.equal(mine.data.start_at, '2027-02-11T11:00:00.000Z');
      assert.equal(mine.data.timezone, 'Europe/Paris');
      assert.equal(mine.data.start_time, '12:00');

      const reset = await ducminh.patch('/api/users/me/timezone', { timezone: null });
      assert.equal(reset.status, 200);
      assert.equal(reset.data.effective_timezone, 'Asia/Ho_Chi_Minh');

      const badEvent = await admin.post('/api/calendar', {
        title: 'R49 bad tz', event_date: '2027-02-12', start_time: '09:00', end_time: '10:00', timezone: 'Nowhere/City',
      });
      assert.equal(badEvent.status, 400);
    });

    await step('A weekly event keeps its own wall clock across a daylight saving change', async () => {
      const created = await admin.post('/api/calendar', {
        title: 'R49 NY weekly',
        event_date: '2027-03-08',
        start_time: '09:00',
        end_time: '10:00',
        timezone: 'America/New_York',
        rrule: 'FREQ=WEEKLY;COUNT=3',
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.equal(created.data.start_at, '2027-03-08T14:00:00.000Z');

      await linhchi.patch('/api/users/me/timezone', { timezone: 'America/New_York' });
      const ny = await linhchi.get('/api/calendar?from=2027-03-01&to=2027-03-31');
      const occ = (ny.data.events || []).filter((e) => e.title === 'R49 NY weekly');
      assert.equal(occ.length, 3, JSON.stringify(occ.map((e) => e.start_at)));
      assert.deepEqual(occ.map((e) => e.start_time), ['09:00', '09:00', '09:00']);
      assert.deepEqual(occ.map((e) => e.start_at), [
        '2027-03-08T14:00:00.000Z',
        '2027-03-15T13:00:00.000Z',
        '2027-03-22T13:00:00.000Z',
      ]);

      const vn = await admin.get('/api/calendar?from=2027-03-01&to=2027-03-31');
      const vnOcc = (vn.data.events || []).filter((e) => e.title === 'R49 NY weekly');
      assert.deepEqual(vnOcc.map((e) => e.start_time), ['21:00', '20:00', '20:00']);
    });

    await step('Free/busy uses the viewer\'s day', async () => {
      const r = await linhchi.get('/api/calendar/availability?date=2027-03-15&users=u-minhanh&duration=30');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.timezone, 'America/New_York');
      const organizer = (r.data.people || []).find((p) => p.user_id === 'u-minhanh');
      const busy = organizer?.busy || [];
      assert.ok(busy.some((b) => b.start === '09:00' && b.end === '10:00'), `busy 09:00-10:00 New York time, got ${JSON.stringify(busy)}`);
    });

    console.log(`\nALL ${passed} R49 CALENDAR TIME ZONE TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) console.error('Server stderr:\n', serverErr.slice(-4000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
