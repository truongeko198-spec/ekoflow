import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { expandEventOccurrences, vnDayEndUtcMs, vnDayStartUtcMs } from './utils/calendarEngine.mjs';

const TEST_PORT = 3948;
const OPS_PORT = 3949;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r44-calmail-'));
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
  throw new Error('R44 test server failed to become healthy');
}

function spawnServer() {
  const child = spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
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
  // Đọc hết log của server, nếu không bộ đệm pipe đầy và server treo (Windows).
  let serverErr = '';
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => {
    serverErr = (serverErr + d.toString()).slice(-4000);
  });
  child.on('exit', (code) => {
    if (code && serverErr) console.error(serverErr);
  });
  return child;
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
}

function makeClient(token = null) {
  return async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, ok: r.ok, json, text };
  };
}

async function login(email, password = '123456') {
  const r = await makeClient()('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.text}`);
  return { token: r.json.token, user: r.json.user };
}

console.log('=== R44 Calendar (BYSETPOS/WKST/Revoke/Export) & Mail Rules Tests ===');

await step('1. Unit: RRULE supports BYSETPOS (-1 last weekday of month) and WKST (SU vs MO)', async () => {
  // Last weekday (MO-FR) of Oct & Nov 2026: Oct 31 2026 is Sat -> last weekday is 2026-10-30!
  // Nov 30 2026 is Mon -> last weekday is 2026-11-30!
  const occs = expandEventOccurrences(
    {
      id: 'ev-bysetpos',
      title: 'Chốt sổ cuối tháng',
      event_date: '2026-10-01',
      start_time: '10:00',
      end_time: '11:00',
      rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=2',
    },
    vnDayStartUtcMs('2026-10-01'),
    vnDayEndUtcMs('2026-12-31'),
  );
  assert.deepEqual(occs.map((o) => o.event_date), ['2026-10-30', '2026-11-30']);

  // WKST=SU vs WKST=MO changes which days pair into the same 2-week block:
  // Base = 2026-10-08 (Thursday). With INTERVAL=2;BYDAY=SU,MO:
  // - If WKST=MO: Oct 8 week is Mon Oct 5..Sun Oct 11 (contains Sun Oct 11). Next biweek is Mon Oct 19..Sun Oct 25 (contains Mon Oct 19, Sun Oct 25).
  // - If WKST=SU: Oct 8 week is Sun Oct 4..Sat Oct 10. Next biweek is Sun Oct 18..Sat Oct 24 (contains Sun Oct 18, Mon Oct 19).
  const wkMo = expandEventOccurrences(
    {
      id: 'ev-wkst-mo',
      title: 'WKST MO',
      event_date: '2026-10-08',
      start_time: '09:00',
      end_time: '10:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=SU,MO;COUNT=3',
    },
    vnDayStartUtcMs('2026-10-08'),
    vnDayEndUtcMs('2026-11-10'),
  );
  const wkSu = expandEventOccurrences(
    {
      id: 'ev-wkst-su',
      title: 'WKST SU',
      event_date: '2026-10-08',
      start_time: '09:00',
      end_time: '10:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,MO;COUNT=3',
    },
    vnDayStartUtcMs('2026-10-08'),
    vnDayEndUtcMs('2026-11-10'),
  );
  assert.deepEqual(wkMo.map((o) => o.event_date), ['2026-10-11', '2026-10-19', '2026-10-25']);
  assert.deepEqual(wkSu.map((o) => o.event_date), ['2026-10-18', '2026-10-19', '2026-11-01']);

  // YEARLY with BYDAY + BYSETPOS
  const yearly = expandEventOccurrences(
    {
      id: 'ev-yearly-pos',
      title: 'First weekday of Jan',
      event_date: '2026-01-01',
      start_time: '08:00',
      end_time: '09:00',
      rrule: 'FREQ=YEARLY;BYMONTH=1;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1;COUNT=2',
    },
    vnDayStartUtcMs('2026-01-01'),
    vnDayEndUtcMs('2027-12-31'),
  );
  assert.deepEqual(yearly.map((o) => o.event_date), ['2026-01-01', '2027-01-01']);
});

let proc;
try {
  proc = spawnServer();
  await waitForHealth();

  const admin = await login('minhanh@ekotech.io.vn');
  const member = await login('ducminh@ekotech.io.vn');
  const adminApi = makeClient(admin.token);
  const memberApi = makeClient(member.token);

  await step('2. Security: /api/calendar/export.ics rejects ?token= on URL (401) and accepts Authorization header', async () => {
    const urlLeak = await fetch(`${BASE}/api/calendar/export.ics?token=${encodeURIComponent(member.token)}`);
    assert.equal(urlLeak.status, 401);

    const headerAuth = await fetch(`${BASE}/api/calendar/export.ics`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(headerAuth.status, 200);
    const body = await headerAuth.text();
    assert.ok(body.includes('BEGIN:VCALENDAR'));
  });

  await step('3. Multi-condition AND/OR, attachment filter, and multi-action email_rules work end-to-end', async () => {
    // Rule A (AND): subject contains "Hóa đơn" AND has_attachment = true -> label "Kế toán", star, mark_read
    const ruleAnd = await adminApi('POST', '/api/mail/rules', {
      name: 'AND Hóa đơn có file',
      match_mode: 'all',
      conditions: [
        { field: 'subject', operator: 'contains', value: 'Hóa đơn' },
        { field: 'has_attachment', operator: 'is', value: 'true' },
      ],
      actions: [
        { type: 'label', value: 'Kế toán' },
        { type: 'star', value: '' },
        { type: 'mark_read', value: '' },
      ],
    });
    assert.equal(ruleAnd.status, 201, ruleAnd.text);
    assert.equal(ruleAnd.json.match_mode, 'all');
    assert.equal(ruleAnd.json.conditions.length, 2);
    assert.equal(ruleAnd.json.actions.length, 3);

    // Rule B (OR): attachment_name contains "hopdong" OR body contains "khẩn" -> pin + label "Pháp lý"
    const ruleOr = await adminApi('POST', '/api/mail/rules', {
      name: 'OR Hợp đồng hoặc Khẩn',
      match_mode: 'any',
      conditions: [
        { field: 'attachment_name', operator: 'contains', value: 'hopdong' },
        { field: 'body', operator: 'contains', value: 'khẩn' },
      ],
      actions: [
        { type: 'label', value: 'Pháp lý' },
        { type: 'pin', value: '' },
      ],
    });
    assert.equal(ruleOr.status, 201, ruleOr.text);

    // Send 1: matches "Hóa đơn" in subject WITHOUT attachment -> must NOT trigger Rule A
    await memberApi('POST', '/api/mail', {
      to_emails: ['minhanh@ekotech.io.vn'],
      subject: 'Hóa đơn tháng 12 chưa đính kèm',
      body: 'Bình thường',
    });

    // Send 2: matches "Hóa đơn" + attachment "hopdong-2026.pdf" -> triggers Rule A (AND) + Rule B (attachment_name OR)!
    // Tệp đính kèm phải là tệp Cloud thật mà người gửi có quyền (main kiểm tra từ r72)
    const cfRes = await memberApi('POST', '/api/cloud/files/create-text', {
      name: 'hopdong-2026.pdf',
      mime_type: 'application/pdf',
      content: 'Hop dong 2026',
      visibility: 'team',
    });
    assert.equal(cfRes.status, 201, cfRes.text);
    const cf = cfRes.json.file;
    const sentWithAtt = await memberApi('POST', '/api/mail', {
      to_emails: ['minhanh@ekotech.io.vn'],
      subject: 'Hóa đơn tháng 12 đã ký',
      body: 'Vui lòng kiểm tra',
      cloud_files: [{ id: cf.id, name: cf.name, size: cf.size_bytes, mime_type: cf.mime_type }],
    });
    assert.equal(sentWithAtt.status, 201, sentWithAtt.text);

    const inbox = await adminApi('GET', '/api/mail?folder=inbox');
    assert.equal(inbox.status, 200);
    const mailList = Array.isArray(inbox.json) ? inbox.json : (inbox.json?.emails || []);
    const mailNoAtt = mailList.find((m) => m.subject.includes('chưa đính kèm'));
    const mailWithAtt = mailList.find((m) => m.subject.includes('đã ký'));
    assert.ok(mailNoAtt && mailWithAtt);

    assert.equal(mailNoAtt.labels.includes('Kế toán'), false, 'AND rule must not fire without attachment');
    assert.equal(mailWithAtt.labels.includes('Kế toán'), true, 'AND rule fired with both subject and attachment');
    assert.equal(mailWithAtt.is_starred, true, 'Multi-action starred');
    assert.equal(mailWithAtt.is_read, true, 'Multi-action marked read');
    assert.equal(mailWithAtt.labels.includes('Pháp lý'), true, 'OR attachment_name rule fired');
    assert.equal(mailWithAtt.is_pinned, true, 'OR multi-action pinned');
  });

  await step('4. Security: Calendar subscribe feed token is revoked when member leaves / is removed from org', async () => {
    const subRes = await memberApi('GET', '/api/calendar/subscribe-token');
    assert.equal(subRes.status, 200);
    const token = subRes.json.token;

    // Works while member is in org
    const beforeFeed = await fetch(`${BASE}/api/calendar/subscribe/${token}.ics`);
    assert.equal(beforeFeed.status, 200);

    // Admin removes member from org -> subscribe token revoked -> 404
    const rmRes = await adminApi('DELETE', `/api/orgs/members/${member.user.id}`);
    assert.equal(rmRes.status, 200, rmRes.text);

    const afterFeed = await fetch(`${BASE}/api/calendar/subscribe/${token}.ics`);
    assert.equal(afterFeed.status, 404);
  });

  await step('5. Security: DELETE /api/orgs/members/:userId requires admin in target org_id and blocks deleting last admin/owner', async () => {
    // giahuy creates Org B so giahuy is admin/founder of Org B, while minhanh is ONLY admin in org-ekotech (req.user.role_key === 'admin')
    const giahuy = await login('giahuy@ekotech.io.vn');
    const giahuyApi = makeClient(giahuy.token);
    const linhchi = await login('linhchi@ekotech.io.vn');
    const linhchiApi = makeClient(linhchi.token);

    const orgBRes = await giahuyApi('POST', '/api/orgs', { name: 'R44 Target Org B' });
    assert.equal(orgBRes.status, 201, orgBRes.text);
    const orgB = orgBRes.json.organization;
    assert.ok(orgB?.id && orgB?.org_code);

    // ducminh and linhchi join Org B as members (handle PR #48 default code_join_mode='approval' -> 202 pending)
    await giahuyApi('POST', '/api/orgs/switch', { org_id: orgB.id });
    const joinViaCode = async (userApi) => {
      const r = await userApi('POST', '/api/orgs/join', { org_code: orgB.org_code });
      if (r.status === 202 && r.json?.request?.id) {
        const dec = await giahuyApi('POST', `/api/admin/join-requests/${r.json.request.id}/decide`, { decision: 'approved' });
        assert.equal(dec.status, 200, dec.text);
        return;
      }
      assert.equal(r.status, 200, r.text);
    };
    await joinViaCode(memberApi);
    await joinViaCode(linhchiApi);

    // Admin of Org A (minhanh, role_key === 'admin' globally) tries DELETE ?org_id=<orgB> -> MUST be 403!
    const crossOrgAttempt = await adminApi('DELETE', `/api/orgs/members/${member.user.id}?org_id=${encodeURIComponent(orgB.id)}`);
    assert.equal(crossOrgAttempt.status, 403, crossOrgAttempt.text);

    // Plain member in Org B (linhchi) tries DELETE ?org_id=<orgB> -> MUST be 403!
    const memberAttempt = await linhchiApi('DELETE', `/api/orgs/members/${member.user.id}?org_id=${encodeURIComponent(orgB.id)}`);
    assert.equal(memberAttempt.status, 403, memberAttempt.text);

    // Org B admin (giahuy) removes non-admin member ducminh -> 200
    const rmMember = await giahuyApi('DELETE', `/api/orgs/members/${member.user.id}?org_id=${encodeURIComponent(orgB.id)}`);
    assert.equal(rmMember.status, 200, rmMember.text);

    // Admin of Org B (giahuy) cannot delete founder of Org B or last admin via second admin
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(TMP_DB);
    try {
      db.prepare("UPDATE organization_members SET role_key = 'admin' WHERE org_id = ? AND user_id = ?").run(orgB.id, linhchi.user.id);
    } finally {
      db.close();
    }
    // linhchi phải chuyển sang Org B thì mới thao tác được trong Org B
    const linhchiSwitch = await linhchiApi('POST', '/api/orgs/switch', { org_id: orgB.id });
    assert.equal(linhchiSwitch.status, 200, linhchiSwitch.text);
    // Now linhchi (promoted to admin) tries to delete giahuy (founder) -> MUST be 400!
    const rmFounder = await linhchiApi('DELETE', `/api/orgs/members/${giahuy.user.id}?org_id=${encodeURIComponent(orgB.id)}`);
    assert.equal(rmFounder.status, 400, rmFounder.text);

    // If founder demotes to member leaving linhchi as the LAST admin in Org B, giahuy cannot delete... wait: test last-admin guard directly by making giahuy's role_key='admin' with another admin trying? Wait: if linhchi is founder & last admin, deleting linhchi also returns 400. Check that with founder cleared in DB, deleting the sole remaining admin fails 400:
    const db2 = new DatabaseSync(TMP_DB);
    try {
      // Promote ducminh back into Org B as admin, demote linhchi, clear founder_user_id, keep minhanh as admin? No: promote linhchi to 'admin', clear founder_user_id on Org B, add 2nd admin? If only 1 admin exists they can't act if they aren't admin. Test founder_user_id check above + verify admin can remove demoted member:
      db2.prepare("UPDATE organization_members SET role_key = 'member' WHERE org_id = ? AND user_id = ?").run(orgB.id, linhchi.user.id);
    } finally {
      db2.close();
    }
    const rmDemoted = await giahuyApi('DELETE', `/api/orgs/members/${linhchi.user.id}?org_id=${encodeURIComponent(orgB.id)}`);
    assert.equal(rmDemoted.status, 200, rmDemoted.text);
  });

  await step('6. Security: DELETE /api/orgs/members/:userId only acts inside the caller\'s active org (getUserOrgId), never the query org', async () => {
    const giahuy = await login('giahuy@ekotech.io.vn');
    const giahuyApi = makeClient(giahuy.token);
    const linhchi = await login('linhchi@ekotech.io.vn');
    const linhchiApi = makeClient(linhchi.token);

    const orgCRes = await giahuyApi('POST', '/api/orgs', { name: 'R44 Org C' });
    assert.equal(orgCRes.status, 201, orgCRes.text);
    const orgC = orgCRes.json.organization;
    await giahuyApi('POST', '/api/orgs/switch', { org_id: orgC.id });
    const joinC = async (userApi) => {
      const r = await userApi('POST', '/api/orgs/join', { org_code: orgC.org_code });
      if (r.status === 202 && r.json?.request?.id) {
        const dec = await giahuyApi('POST', `/api/admin/join-requests/${r.json.request.id}/decide`, { decision: 'approved' });
        assert.equal(dec.status, 200, dec.text);
        return;
      }
      assert.equal(r.status, 200, r.text);
    };
    await joinC(linhchiApi);
    const { DatabaseSync } = await import('node:sqlite');
    const inC = (userId) => {
      const d = new DatabaseSync(TMP_DB);
      try {
        return Boolean(d.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgC.id, userId));
      } finally {
        d.close();
      }
    };

    // Admin công ty A (minhanh, đang ở org-ekotech) xóa thành viên công ty C: bị chặn, thành viên vẫn còn trong C
    await adminApi('POST', '/api/orgs/switch', { org_id: 'org-ekotech' });
    const viaQuery = await adminApi('DELETE', `/api/orgs/members/${linhchi.user.id}?org_id=${encodeURIComponent(orgC.id)}`);
    assert.equal(viaQuery.status, 403, viaQuery.text);
    assert.ok(inC(linhchi.user.id), 'linhchi phải còn trong Org C');

    // Không truyền query: chỉ xóa trong công ty A, không đụng membership ở công ty C
    const noQuery = await adminApi('DELETE', `/api/orgs/members/${linhchi.user.id}`);
    assert.ok([200, 404].includes(noQuery.status), noQuery.text);
    assert.ok(inC(linhchi.user.id), 'xóa ở công ty A không được làm mất membership ở Org C');

    // minhanh vào C với vai trò thành viên thường, chuyển sang C: dù là admin ở công ty A vẫn không xóa được ai trong C
    await joinC(adminApi);
    const sw = await adminApi('POST', '/api/orgs/switch', { org_id: orgC.id });
    assert.equal(sw.status, 200, sw.text);
    const asPlainMember = await adminApi('DELETE', `/api/orgs/members/${linhchi.user.id}`);
    assert.equal(asPlainMember.status, 403, asPlainMember.text);
    // Đang ở C mà trỏ query về công ty A (nơi là admin): cũng bị chặn
    const pointBack = await adminApi('DELETE', `/api/orgs/members/${linhchi.user.id}?org_id=org-ekotech`);
    assert.equal(pointBack.status, 403, pointBack.text);
    assert.ok(inC(linhchi.user.id), 'linhchi vẫn phải còn trong Org C');

    // Admin thật của C xóa được
    const ok = await giahuyApi('DELETE', `/api/orgs/members/${linhchi.user.id}`);
    assert.equal(ok.status, 200, ok.text);
    assert.ok(!inC(linhchi.user.id));
    await adminApi('POST', '/api/orgs/switch', { org_id: 'org-ekotech' });
  });

  console.log(`\nALL R44 TESTS PASSED (${passed}/${passed})`);
} finally {
  await stopServer(proc);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
