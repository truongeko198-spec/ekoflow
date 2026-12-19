import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3974;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r74-${Date.now()}.db`);
const TMP_DATA_ROOT = path.join(os.tmpdir(), `ekoflow-r74-root-${Date.now()}`);
fs.mkdirSync(TMP_DATA_ROOT, { recursive: true });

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

async function waitForHealth(getErr) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server failed to start. stderr=${getErr()}`);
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
    return { status: r.status, headers: r.headers, data, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password = '123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function registerOrgUser(name, email, orgName) {
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'Password123!', org_name: orgName }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_DATA_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth(() => serverErr);
    console.log('\n=== R74 Tenant / Bot / Audit / Calendar / Calls / IDOR ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const otherMember = await login('linhchi@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');
    const orgB = await registerOrgUser('Org B Admin', 'orgb-r74@example.com', 'Org B R74');

    const { DatabaseSync } = await import('node:sqlite');

    await step('1. @EkoBot isolates Cloud/Tasks/Approvals/Checkins across orgs and blocks guest task creation', async () => {
      // Seed Org A private cloud file & task
      const cfA = await admin.http.post('/api/cloud/files/create-text', {
        name: 'TopSecretOrgAR74.txt',
        content: 'secret',
        visibility: 'private',
      });
      assert.equal(cfA.status, 201);
      const tA = await admin.http.post('/api/tasks', { title: 'OrgASecretTaskR74', visibility: 'private' });
      assert.equal(tA.status, 201);

      // Call handleBotReply directly with Org B admin user & Org A guest user
      process.env.EKOFLOW_DB_PATH = TMP_DB;
      process.env.EKOFLOW_DATA_ROOT = TMP_DATA_ROOT;
      const { handleBotReply } = await import('./bot.mjs');
      const d = new DatabaseSync(TMP_DB);
      const noop = () => {};
      try {
        const chB = d.prepare('SELECT id FROM channels WHERE org_id = ? LIMIT 1').get(orgB.user.active_org_id);
        const fileRes = await handleBotReply(d, {
          channelId: chB?.id || null,
          user: orgB.user,
          content: '@bot tìm file TopSecretOrgAR74',
          broadcast: noop,
        });
        const filePayload = JSON.parse(fileRes?.card_payload_json || '{}');
        assert.ok(
          !JSON.stringify(filePayload.items || []).includes('TopSecretOrgAR74') &&
            String(filePayload.summary || '').includes('0 tệp'),
          `Org B must not find Org A file via @EkoBot: ${JSON.stringify(fileRes)}`,
        );

        const taskRes = await handleBotReply(d, {
          channelId: chB?.id || null,
          user: orgB.user,
          content: '@bot việc cần làm',
          broadcast: noop,
        });
        assert.ok(!JSON.stringify(taskRes).includes('OrgASecretTaskR74'), 'Org B must not see Org A task via @EkoBot');

        const guestRes = await handleBotReply(d, {
          channelId: 'ch-general',
          user: guest.user,
          content: '@bot tạo task GuestHackR74',
          broadcast: noop,
        });
        assert.ok(!d.prepare("SELECT id FROM tasks WHERE title = 'GuestHackR74'").get(), 'Guest must not create task via @EkoBot');
        assert.ok(guestRes);
      } finally {
        d.close();
      }
    });

    await step('2. Audit logs and Activity Feed strictly require org_id match (no cross-org leaks)', async () => {
      const d = new DatabaseSync(TMP_DB);
      try {
        d.prepare('INSERT INTO audit_logs (id, org_id, actor_id, action, target_type, target_id, detail_json, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
          'aud-r74-orga',
          'org-ekotech',
          admin.user.id,
          'webhook.create',
          'webhook',
          'wh-secret',
          JSON.stringify({ name: 'OrgASecretAuditR74' }),
          new Date().toISOString(),
        );
      } finally {
        d.close();
      }
      const logsB = await orgB.http.get('/api/admin/audit-logs');
      assert.equal(logsB.status, 200);
      assert.ok(!JSON.stringify(logsB.data).includes('OrgASecretAuditR74'), 'Org B must not see Org A audit logs');

      const feedB = await orgB.http.get('/api/activity-feed');
      assert.equal(feedB.status, 200);
      assert.ok(!JSON.stringify(feedB.data).includes('OrgASecretAuditR74'), 'Org B must not see Org A activity feed');
    });

    await step('3. Reminders IDOR and admin role deletion cross-org blocked', async () => {
      const rem = await member.http.post('/api/reminders', { text: 'Private Reminder R74' });
      assert.equal(rem.status, 201);
      assert.equal((await otherMember.http.patch(`/api/reminders/${rem.data.id}/done`, { done: true })).status, 404);
      assert.equal((await member.http.patch(`/api/reminders/${rem.data.id}/done`, { done: true })).status, 200);

      const roleA = await admin.http.post('/api/admin/roles', { role_key: 'r74_custom', label: 'R74 Role', permissions: ['chat:read'] });
      assert.ok(roleA.status === 200 || roleA.status === 201, JSON.stringify(roleA.data));
      assert.equal((await orgB.http.del('/api/admin/roles/r74_custom')).status, 404);
    });

    await step('4. Calendar private event blocks outsiders on meeting-minutes/rsvps/checkins/availability and hides public events from guest search', async () => {
      const ev = await admin.http.post('/api/calendar', {
        title: 'Secret Board R74',
        event_date: '2026-12-22',
        start_time: '09:00',
        end_time: '10:00',
        visibility: 'private',
        attendees: [admin.user.id],
      });
      assert.equal(ev.status, 201);
      assert.equal((await otherMember.http.post(`/api/calendar/${ev.data.id}/meeting-minutes`, {})).status, 404);
      assert.equal((await otherMember.http.get(`/api/calendar/${ev.data.id}/rsvps`)).status, 404);
      assert.equal((await otherMember.http.get(`/api/calendar/${ev.data.id}/checkins`)).status, 404);
      assert.equal((await otherMember.http.post(`/api/calendar/${ev.data.id}/checkin`, {})).status, 404);

      const avail = await admin.http.get(`/api/calendar/availability?date=2026-12-22&users=${orgB.user.id}`);
      assert.equal(avail.status, 200);
      assert.equal(avail.data.people.some((p) => p.user_id === orgB.user.id), false, 'Org B user must not appear in Org A availability');

      const pubEv = await admin.http.post('/api/calendar', {
        title: 'AllHandsPublicR74',
        event_date: '2026-12-23',
        start_time: '09:00',
        end_time: '10:00',
        visibility: 'org',
        attendees: [admin.user.id],
      });
      assert.equal(pubEv.status, 201);
      const guestSearch = await guest.http.get('/api/search/unified?q=AllHandsPublicR74&type=event');
      assert.equal(guestSearch.status, 200);
      assert.equal(guestSearch.data.results.some((r) => r.id === pubEv.data.id), false);
    });

    await step('5. Calls enforce access on join-code, rtc-status, leave, and relay-usage', async () => {
      const privCh = await admin.http.post('/api/channels', { name: 'r74-call-priv', visibility: 'private', member_ids: [admin.user.id] });
      assert.equal(privCh.status, 201);
      const hud = await admin.http.post('/api/huddles/start', { channel_id: privCh.data.id, title: 'Priv Call R74' });
      assert.equal(hud.status, 201);

      assert.equal((await otherMember.http.post('/api/huddles/join-code', { code: hud.data.meeting_code })).status, 403);
      assert.equal((await otherMember.http.get(`/api/huddles/${hud.data.id}/rtc-status`)).status, 403);
      assert.equal((await otherMember.http.post(`/api/huddles/${hud.data.id}/leave`, {})).status, 403);
      assert.equal((await otherMember.http.post('/api/rtc/relay-usage', { huddle_id: hud.data.id, bytes_sent: 100 })).status, 403);
      assert.equal((await admin.http.post('/api/rtc/relay-usage', { huddle_id: hud.data.id, bytes_sent: 300 * 1024 * 1024 })).status, 400);
    });

    await step('6. Cross-org/guest/admin guards enforced on delegations, offsite-report, auto-close, check-sla, run-checks, mail spoof, tasks pre-guard, billing', async () => {
      assert.equal(
        (await admin.http.post('/api/approvals/delegations', { delegate_to_id: orgB.user.id, start_date: '2026-12-20', end_date: '2026-12-21' })).status,
        404,
      );
      assert.equal(
        (await admin.http.post('/api/approvals/delegations', { delegate_to_id: guest.user.id, start_date: '2026-12-20', end_date: '2026-12-21' })).status,
        400,
      );

      assert.equal((await member.http.post('/api/attendance/auto-close-stale', {})).status, 403);
      assert.equal((await member.http.post('/api/approvals/check-sla', {})).status, 403);
      assert.equal((await member.http.post('/api/notifications/run-checks', {})).status, 403);

      // Mail from_email spoofing prevented
      const mail = await member.http.post('/api/mail', {
        from_email: admin.user.email,
        from_name: 'Fake CEO',
        to_emails: [otherMember.user.email],
        subject: 'Spoof test R74',
        body: 'test',
      });
      assert.equal(mail.status, 201);
      assert.equal(mail.data.from_email, member.user.email);

      // Task pre-guard must not leak blocker title for task viewer cannot see
      const blocker = await admin.http.post('/api/tasks', { title: 'HiddenBlockerTitleR74', visibility: 'private' });
      const target = await admin.http.post('/api/tasks', { title: 'HiddenTargetR74', visibility: 'private' });
      assert.equal((await admin.http.post(`/api/tasks/${target.data.id}/dependencies`, { depends_on_task_id: blocker.data.id })).status, 201);
      const leakTry = await member.http.patch(`/api/tasks/${target.data.id}`, { status: 'done' });
      assert.equal(leakTry.status, 404);
      assert.ok(!JSON.stringify(leakTry.data).includes('HiddenBlockerTitleR74'));

      // Billing summary blocks guest and hides invoices from regular member
      assert.equal((await guest.http.get('/api/billing/summary')).status, 403);
      const memBilling = await member.http.get('/api/billing/summary');
      assert.equal(memBilling.status, 200);
      assert.equal(memBilling.data.invoices.length, 0);

      // Offsite report isolates multi-org member checkins by c.org_id
      const d = new DatabaseSync(TMP_DB);
      try {
        d.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)').run(
          orgB.user.active_org_id,
          member.user.id,
          'member',
          new Date().toISOString(),
        );
        d.prepare('INSERT INTO checkins (id, org_id, user_id, mode, is_offsite, work_date, checked_in_at, note) VALUES (?,?,?,?,?,?,?,?)').run(
          'chk-r74-orga',
          'org-ekotech',
          member.user.id,
          'onsite',
          1,
          '2026-12-19',
          new Date().toISOString(),
          'OrgAOffsiteNoteR74',
        );
      } finally {
        d.close();
      }
      const offsiteB = await orgB.http.get('/api/attendance/offsite-report?month=2026-12');
      assert.equal(offsiteB.status, 200);
      assert.ok(!JSON.stringify(offsiteB.data).includes('OrgAOffsiteNoteR74'));
    });

    console.log(`\nPASS: test-r74-tenant-bot-audit-idor (${passed}/6 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    for (const p of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, TMP_DATA_ROOT]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
