import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';

// R50: calendar invites to outside guests (iMIP REQUEST, CANCEL, REPLY).
//   viewers on the list can read but not edit.
//   calendar events they created or were invited to.

const TEST_PORT = 3955;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r50-ext-invites-'));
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

function startMockSmtpServer() {
  const captured = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let authLoginStep = 0;
    let current = { mailFrom: '', rcptTo: [], raw: '' };

    socket.write('220 ekoflow-mock-smtp ESMTP Ready\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk;
      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx < 0) break;
          current.raw = buffer.slice(0, endIdx).replace(/\r\n\.\./g, '\r\n.');
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          captured.push({ ...current });
          current = { mailFrom: '', rcptTo: [], raw: '' };
          socket.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }

        const nlIdx = buffer.indexOf('\r\n');
        if (nlIdx < 0) break;
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 2);
        const upper = line.toUpperCase();

        if (authLoginStep === 1) {
          authLoginStep = 2;
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (authLoginStep === 2) {
          authLoginStep = 0;
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('EHLO')) {
          socket.write('250-ekoflow-mock-smtp\r\n250-SIZE 20971520\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        } else if (upper.startsWith('HELO')) {
          socket.write('250 ekoflow-mock-smtp\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('AUTH LOGIN')) {
          authLoginStep = 1;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          current.mailFrom = line.slice(10).trim();
          socket.write('250 2.1.0 Ok\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          current.rcptTo.push(line.slice(8).trim());
          socket.write('250 2.1.5 Ok\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'NOOP') {
          socket.write('250 Ok\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 Ok\r\n');
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        captured,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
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
  const smtp = await startMockSmtpServer();
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_ALLOW_PRIVATE_MAIL_HOST: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  const decode = (raw) => raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const unfold = (txt) => txt.replace(/\r?\n[ \t]/g, '');
  const icsOf = (msg) => {
    const raw = msg.raw;
    // text/calendar may be quoted-printable or base64; collect the calendar text either way.
    const parts = raw.split(/\r?\n--/);
    for (const part of parts) {
      if (!/content-type:\s*text\/calendar/i.test(part)) continue;
      const sep = part.search(/\r?\n\r?\n/);
      const headers = part.slice(0, sep);
      let body = part.slice(sep).trim();
      if (/content-transfer-encoding:\s*base64/i.test(headers)) body = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
      else if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) body = decode(body);
      if (body.includes('BEGIN:VCALENDAR')) return unfold(body);
    }
    return unfold(decode(raw));
  };
  const waitForMail = async (count) => {
    for (let i = 0; i < 80 && smtp.captured.length < count; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(smtp.captured.length >= count, `expected ${count} mails, got ${smtp.captured.length}`);
    return smtp.captured[count - 1];
  };

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');

    let accountId;
    let webhookSecret;
    await step('Setup: admin connects a mail account', async () => {
      const created = await admin.post('/api/mail/accounts', {
        provider: 'outlook',
        email_address: 'minhanh.mail@ekobrand.vn',
        display_name: 'Minh Anh',
        app_password: 'secret-123',
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      accountId = created.data.account.id;
      const patched = await admin.patch(`/api/mail/accounts/${accountId}`, {
        smtp_host: '127.0.0.1',
        smtp_port: smtp.port,
        smtp_secure: false,
        imap_host: '',
      });
      assert.equal(patched.status, 200, JSON.stringify(patched.data));
      process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
      const { decryptSecret } = await import('./cryptoVault.mjs');
      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb.prepare('SELECT inbound_webhook_secret_enc FROM mail_accounts WHERE id = ?').get(accountId);
        webhookSecret = decryptSecret(row.inbound_webhook_secret_enc, {
          db: roDb,
          orgId: 'org-ekotech',
          aad: `mail_accounts:inbound_webhook_secret_enc:${accountId}`,
        });
      } finally {
        roDb.close();
      }
      assert.ok(webhookSecret, 'webhook secret readable');
    });

    const inbound = async (payloadObj) => {
      const payload = JSON.stringify({ to_emails: ['minhanh.mail@ekobrand.vn'], message_id: `<r50-${crypto.randomUUID()}@ext>`, ...payloadObj });
      const sig = `sha256=${crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex')}`;
      const r = await fetch(`${BASE}/api/mail/inbound/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EkoMail-Signature': sig },
        body: payload,
      });
      const data = await r.json().catch(() => ({}));
      assert.equal(r.status, 201, JSON.stringify(data));
      return data;
    };

    let event;
    await step('Creating an event with outside guests mails them a REQUEST invite', async () => {
      const bad = await admin.post('/api/calendar', {
        title: 'R50 bad guest', event_date: '2027-04-05', start_time: '09:00', end_time: '10:00',
        external_attendees: ['not-an-email'],
      });
      assert.equal(bad.status, 400);
      assert.equal(smtp.captured.length, 0);

      const created = await admin.post('/api/calendar', {
        title: 'R50 Kickoff with client',
        description: 'Agenda: scope, timeline',
        event_date: '2027-04-05',
        start_time: '09:00',
        end_time: '10:00',
        room_or_link: 'https://meet.example.com/r50',
        external_attendees: ['partner@client.com', { email: 'DUCMINH@ekotech.io.vn' }],
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      event = created.data;
      assert.equal(event.external_invite?.sent, true, JSON.stringify(event.external_invite));
      assert.deepEqual(event.external_attendees.map((a) => [a.email, a.status]), [['partner@client.com', 'needs-action']]);
      assert.ok(event.attendees.includes('u-ducminh'), 'a coworker address becomes an internal attendee');

      const msg = await waitForMail(1);
      assert.ok(msg.rcptTo.some((r) => r.includes('partner@client.com')));
      assert.ok(!msg.rcptTo.some((r) => r.includes('ducminh')), 'coworkers are not mailed');
      assert.match(msg.raw, /text\/calendar;[^\r\n]*method=REQUEST/i);
      const ics = icsOf(msg);
      assert.match(ics, /METHOD:REQUEST/);
      assert.ok(ics.includes(`UID:${event.id}@ekoflow`), ics);
      assert.match(ics, /SEQUENCE:0/);
      assert.match(ics, /DTSTART:20270405T020000Z/);
      assert.match(ics, /ORGANIZER;CN="[^"]+":mailto:minhanh\.mail@ekobrand\.vn/);
      assert.match(ics, /ATTENDEE;[^:]*PARTSTAT=NEEDS-ACTION;RSVP=TRUE[^:]*:mailto:partner@client\.com/);
      assert.match(ics, /ATTENDEE;[^:]*:mailto:ducminh@ekotech\.io\.vn/i);

      const sent = await admin.get('/api/mail?folder=sent');
      assert.ok((sent.data.emails || []).some((e) => String(e.subject).includes('R50 Kickoff with client')), 'copy in Sent');
    });

    await step('A REPLY from the guest records their answer; a reply from someone else is ignored', async () => {
      const replyIcs = (from, partstat) =>
        [
          'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Client//EN', 'METHOD:REPLY',
          'BEGIN:VEVENT', `UID:${event.id}@ekoflow`, 'DTSTAMP:20270301T000000Z', 'SEQUENCE:0',
          'DTSTART:20270405T020000Z', 'DTEND:20270405T030000Z', 'SUMMARY:R50 Kickoff with client',
          'ORGANIZER:mailto:minhanh.mail@ekobrand.vn',
          `ATTENDEE;PARTSTAT=${partstat}:mailto:${from}`,
          'END:VEVENT', 'END:VCALENDAR',
        ].join('\r\n');
      const r1 = await inbound({ from_email: 'partner@client.com', subject: 'Accepted: R50 Kickoff', body_text: 'ok', ics_raw: replyIcs('partner@client.com', 'ACCEPTED') });
      assert.equal(r1.invite_reply?.status, 'accepted', JSON.stringify(r1));

      const spoof = await inbound({ from_email: 'intruder@evil.com', subject: 'Declined', body_text: 'x', ics_raw: replyIcs('partner@client.com', 'DECLINED') });
      assert.equal(spoof.invite_reply, null);

      const cal = await admin.get('/api/calendar?from=2027-04-01&to=2027-04-30');
      const ev = (cal.data.events || []).find((e) => e.id === event.id);
      assert.equal(ev.external_attendees[0].status, 'accepted');

      const notes = await admin.get('/api/notifications');
      const list = Array.isArray(notes.data) ? notes.data : notes.data.notifications || notes.data.items || [];
      assert.ok(list.some((n) => String(n.title).includes('partner@client.com') && String(n.title).includes('R50 Kickoff')), 'organizer is told');
    });

    await step('Moving the event re-sends the invite with a higher SEQUENCE and resets answers', async () => {
      const before = smtp.captured.length;
      const moved = await admin.patch(`/api/calendar/${event.id}`, { event_date: '2027-04-06', start_time: '14:00', end_time: '15:00' });
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      assert.equal(moved.data.ics_sequence, 1);
      assert.equal(moved.data.external_attendees[0].status, 'needs-action');
      const msg = await waitForMail(before + 1);
      const ics = icsOf(msg);
      assert.match(ics, /METHOD:REQUEST/);
      assert.match(ics, /SEQUENCE:1/);
      assert.match(ics, /DTSTART:20270406T070000Z/);

      const titleOnly = await admin.patch(`/api/calendar/${event.id}`, { description: 'Agenda v2' });
      assert.equal(titleOnly.data.ics_sequence, 2);
      await waitForMail(before + 2);
    });

    await step('Removing a guest sends them CANCEL; a new guest gets REQUEST; deleting cancels', async () => {
      const before = smtp.captured.length;
      const swapped = await admin.patch(`/api/calendar/${event.id}`, { external_attendees: ['new.guest@client.com'] });
      assert.equal(swapped.status, 200, JSON.stringify(swapped.data));
      assert.deepEqual(swapped.data.external_attendees.map((a) => a.email), ['new.guest@client.com']);
      await waitForMail(before + 2);
      const mails = smtp.captured.slice(before);
      const cancel = mails.find((m) => /METHOD:CANCEL/.test(icsOf(m)));
      const request = mails.find((m) => /METHOD:REQUEST/.test(icsOf(m)));
      assert.ok(cancel && cancel.rcptTo.some((r) => r.includes('partner@client.com')), 'removed guest gets CANCEL');
      assert.ok(!cancel.rcptTo.some((r) => r.includes('new.guest')));
      assert.match(icsOf(cancel), /STATUS:CANCELLED/);
      assert.ok(request && request.rcptTo.some((r) => r.includes('new.guest@client.com')), 'new guest gets REQUEST');
      assert.ok(!request.rcptTo.some((r) => r.includes('partner@client.com')));

      const del = await admin.del(`/api/calendar/${event.id}`);
      assert.equal(del.status, 200, JSON.stringify(del.data));
      assert.equal(del.data.external_invite?.sent, true);
      const last = await waitForMail(before + 3);
      assert.ok(last.rcptTo.some((r) => r.includes('new.guest@client.com')));
      assert.match(icsOf(last), /METHOD:CANCEL/);
    });

    await step('Answering an outside invite sends a REPLY to its organizer', async () => {
      const inviteIcs = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Partner//EN', 'METHOD:REQUEST',
        'BEGIN:VEVENT', 'UID:partner-meeting-77@partner.org', 'DTSTAMP:20270301T000000Z', 'SEQUENCE:3',
        'DTSTART;TZID=America/New_York:20270410T100000', 'DTEND;TZID=America/New_York:20270410T110000',
        'SUMMARY:R50 Partner review', 'ORGANIZER;CN=Boss:mailto:boss@partner.org',
        'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:minhanh.mail@ekobrand.vn',
        'END:VEVENT', 'END:VCALENDAR',
      ].join('\r\n');
      const got = await inbound({ from_email: 'boss@partner.org', from_name: 'Boss', subject: 'Invitation: R50 Partner review', body_text: 'Please join', ics_raw: inviteIcs });
      const mailId = got.email_ids[0];
      assert.ok(mailId);

      const before = smtp.captured.length;
      const quiet = await admin.post(`/api/mail/${mailId}/ics/rsvp`, { status: 'tentative', send_reply: false });
      assert.equal(quiet.status, 200, JSON.stringify(quiet.data));
      assert.equal(quiet.data.reply, null);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(smtp.captured.length, before, 'send_reply:false sends nothing');

      const rsvp = await admin.post(`/api/mail/${mailId}/ics/rsvp`, { status: 'accepted' });
      assert.equal(rsvp.status, 200, JSON.stringify(rsvp.data));
      assert.equal(rsvp.data.reply?.sent, true, JSON.stringify(rsvp.data.reply));
      assert.equal(rsvp.data.reply.to, 'boss@partner.org');
      const msg = await waitForMail(before + 1);
      assert.ok(msg.rcptTo.some((r) => r.includes('boss@partner.org')));
      const ics = icsOf(msg);
      assert.match(ics, /METHOD:REPLY/);
      assert.match(ics, /UID:partner-meeting-77@partner\.org/);
      assert.match(ics, /SEQUENCE:3/);
      assert.match(ics, /ATTENDEE;PARTSTAT=ACCEPTED[^:]*:mailto:minhanh\.mail@ekobrand\.vn/);
      assert.match(ics, /ORGANIZER:mailto:boss@partner\.org/);
    });

    await step('Without a mail account the event is saved and the reason is returned', async () => {
      const before = smtp.captured.length;
      const r = await ducminh.post('/api/calendar', {
        title: 'R50 no account', event_date: '2027-04-07', start_time: '09:00', end_time: '10:00',
        external_attendees: ['someone@client.com'],
      });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.external_invite?.sent, false);
      assert.equal(r.data.external_invite?.reason, 'NO_MAIL_ACCOUNT');
      assert.equal(r.data.external_attendees.length, 1);
      await new Promise((r2) => setTimeout(r2, 300));
      assert.equal(smtp.captured.length, before);
    });

    console.log(`\nALL ${passed} R50 CALENDAR EXTERNAL INVITE TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) console.error('Server stderr:\n', serverErr.slice(-4000));
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    await smtp.close();
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
