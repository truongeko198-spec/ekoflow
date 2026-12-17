import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHealth(proc, baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early with code ${proc.exitCode}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for /api/health');
}

async function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t;
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {}
      return { status: res.status, ok: res.ok, text, data };
    },
  };
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r39-'));
  const dataDir = path.join(tmpRoot, 'data');
  const dbPath = path.join(dataDir, 'ekoflow-r39.db');
  fs.mkdirSync(dataDir, { recursive: true });

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let serverErr = '';
  let serverProc = null;
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  FAIL  ${name}`);
      console.error(err);
    }
  }

  try {
    serverProc = spawn(process.execPath, ['server/index.mjs'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r39-ops-key',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    serverProc.stdout.on('data', () => {});
    await waitForHealth(serverProc, baseUrl);

    // Seed second org, rival admin, rival channel, and a private channel excluding minhanh
    const nowIso = new Date().toISOString();
    const seedDb = new DatabaseSync(dbPath);
    try {
      const adminRow = seedDb.prepare("SELECT password_hash FROM users WHERE id = 'u-minhanh'").get();
      assert.ok(adminRow?.password_hash, 'minhanh password_hash must exist');
      seedDb
        .prepare('INSERT OR IGNORE INTO organizations (id, name, org_code, plan, updated_at) VALUES (?,?,?,?,?)')
        .run('org-rival', 'Rival Corp R39', 'RIVAL-R39', 'Standard F3', nowIso);
      seedDb
        .prepare(
          'INSERT OR IGNORE INTO users (id, email, password_hash, role_key, name, role, department, active_org_id, avatar_initials, avatar_color, status, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          'u-rival-1',
          'rival@ekoflow.test',
          adminRow.password_hash,
          'admin',
          'Rival Admin',
          'Admin',
          'Security',
          'org-rival',
          'RA',
          '#DC2626',
          'online',
          1,
        );
      seedDb
        .prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)')
        .run('org-rival', 'u-rival-1', 'admin', nowIso);
      seedDb
        .prepare('INSERT OR IGNORE INTO channels (id, org_id, name, slug, type, visibility, created_at) VALUES (?,?,?,?,?,?,?)')
        .run('ch-rival-pub', 'org-rival', 'Rival General', 'rival-general', 'channel', 'public', nowIso);
      seedDb
        .prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, joined_at) VALUES (?,?,?,?)')
        .run('ch-rival-pub', 'u-rival-1', 'owner', nowIso);

      // Private channel inside org-ekotech where ONLY u-ducminh is a member (u-minhanh is NOT a member)
      seedDb
        .prepare('INSERT OR IGNORE INTO channels (id, org_id, name, slug, type, visibility, created_at) VALUES (?,?,?,?,?,?,?)')
        .run('ch-priv-nomember', 'org-ekotech', 'Design Secret R39', 'design-secret-r39', 'channel', 'private', nowIso);
      seedDb
        .prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, joined_at) VALUES (?,?,?,?)')
        .run('ch-priv-nomember', 'u-ducminh', 'owner', nowIso);
    } finally {
      seedDb.close();
    }

    const loginAs = async (email, password = '123456') => {
      const c = makeClient(baseUrl);
      const r = await c.req('POST', '/api/auth/login', { email, password });
      assert.equal(r.status, 200, `login ${email}: ${r.text} ${serverErr}`);
      c.setToken(r.data.token);
      c.user = r.data.user;
      return c;
    };

    const admin = await loginAs('minhanh@ekotech.io.vn');
    const member = await loginAs('ducminh@ekotech.io.vn');
    const outsider = await loginAs('linhchi@ekotech.io.vn');
    const rivalAdmin = await loginAs('rival@ekoflow.test');

    // Create a private channel owned by admin (ducminh & linhchi are NOT members)
    const privRes = await admin.req('POST', '/api/channels', {
      name: 'Boardroom Secret R39',
      visibility: 'private',
      member_ids: [],
    });
    assert.ok([200, 201].includes(privRes.status), privRes.text);
    const privAdminChId = privRes.data.id || privRes.data.channel?.id;
    assert.ok(privAdminChId, privRes.text);

    const countMsgs = (channelId) => {
      const c = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return c.prepare('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?').get(channelId).n;
      } finally {
        c.close();
      }
    };

    await test('Workflows: automation-resources hides inaccessible private and foreign channels', async () => {
      const r = await admin.req('GET', '/api/workflows/automation-resources');
      assert.equal(r.status, 200, r.text);
      const ids = new Set((r.data.channels || []).map((c) => c.id));
      assert.ok(ids.has('ch-general'), 'ch-general should be listed');
      assert.ok(ids.has(privAdminChId), 'admin owns privAdminChId');
      assert.ok(!ids.has('ch-priv-nomember'), 'admin must not see private channel without membership');
      assert.ok(!ids.has('ch-rival-pub'), 'admin must not see foreign org channel');
    });

    await test('Workflows: POST/PUT template rejects action_chat targeting inaccessible private or foreign channel', async () => {
      const badPriv = await admin.req('POST', '/api/workflows/templates', {
        name: 'WF Bad Private R39',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'ap-1', type: 'approver', label: 'Duyệt', approver_role: 'admin' },
            { id: 'au-1', type: 'action_chat', channel_id: 'ch-priv-nomember', message_template: 'Leak' },
          ],
        },
      });
      assert.equal(badPriv.status, 403, `expected 403, got ${badPriv.status}: ${badPriv.text}`);
      assert.equal(badPriv.data?.code, 'CHANNEL_ACCESS_DENIED');

      // Also check nested inside condition_router branches
      const badForeignBranch = await admin.req('POST', '/api/workflows/templates', {
        name: 'WF Bad Foreign Branch R39',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            {
              id: 'rt-1',
              type: 'condition_router',
              branches: [
                {
                  id: 'br-cond',
                  name: 'Trên 1 triệu',
                  condition: { field: 'amount_vnd', operator: 'gt', value: 1000000 },
                  nodes: [{ id: 'ap-br', type: 'approver', label: 'Duyệt nhanh', approver_role: 'admin' }],
                },
                {
                  id: 'br-1',
                  name: 'Mặc định',
                  is_default: true,
                  nodes: [{ id: 'au-2', type: 'action_chat', channel_id: 'ch-rival-pub', message_template: 'Cross-org' }],
                },
              ],
            },
          ],
        },
      });
      assert.equal(badForeignBranch.status, 403, `expected 403, got ${badForeignBranch.status}: ${badForeignBranch.text}`);

      const okCreate = await admin.req('POST', '/api/workflows/templates', {
        name: 'WF Good Update Test R39',
        type: 'expense',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'ap-1', type: 'approver', label: 'Duyệt', approver_role: 'admin' },
            { id: 'au-ok', type: 'action_chat', channel_id: 'ch-general', message_template: 'OK' },
          ],
        },
      });
      assert.equal(okCreate.status, 201, okCreate.text);
      const wfId = okCreate.data.id;

      const badPut = await admin.req('PUT', `/api/workflows/templates/${wfId}`, {
        name: 'WF Good Update Test R39',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'ap-1', type: 'approver', label: 'Duyệt', approver_role: 'admin' },
            { id: 'au-ok', type: 'action_chat', channel_id: 'ch-priv-nomember', message_template: 'Tamper' },
          ],
        },
      });
      assert.equal(badPut.status, 403, `expected 403 on PUT, got ${badPut.status}: ${badPut.text}`);
      assert.equal(badPut.data?.code, 'CHANNEL_ACCESS_DENIED');
    });

    await test('Workflows runtime: action_chat and SLA check do not post to private channel requester cannot access and do not fall back', async () => {
      const wfRes = await admin.req('POST', '/api/workflows/templates', {
        name: 'WF Boardroom AutoPost R39',
        type: 'purchase',
        process_graph: {
          version: 1,
          nodes: [
            { id: 'ap-s1', type: 'approver', label: 'CEO duyệt', approver_role: 'admin', sla_hours: 1 },
            {
              id: 'au-chat',
              type: 'action_chat',
              channel_id: privAdminChId,
              trigger_timing: 'on_submit',
              message_template: 'SECRET_BOT_NODE_R39 {{title}}',
            },
          ],
        },
      });
      assert.equal(wfRes.status, 201, wfRes.text);
      const wfId = wfRes.data.id;

      const beforePriv = countMsgs(privAdminChId);
      const beforeGeneral = countMsgs('ch-general');

      // ducminh is NOT a member of privAdminChId
      const reqRes = await member.req('POST', '/api/approvals/request', {
        title: 'Đề xuất bí mật R39',
        workflow_id: wfId,
        channel_id: privAdminChId,
      });
      assert.equal(reqRes.status, 201, reqRes.text);
      const approvalId = reqRes.data?.approval?.id || reqRes.data?.id;
      assert.equal(countMsgs(privAdminChId), beforePriv, 'must not post action_chat or card into inaccessible private channel');
      assert.equal(countMsgs('ch-general'), beforeGeneral, 'must not silently fall back to ch-general');

      // Verify SLA overdue check also respects explicit private channel + requester membership
      const futureIso = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
      const slaRes = await admin.req('POST', '/api/approvals/check-sla', { now: futureIso });
      assert.equal(slaRes.status, 200, slaRes.text);
      assert.equal(countMsgs(privAdminChId), beforePriv, `SLA must not leak into ${privAdminChId} for non-member requester`);

      // Check ch-general didn't receive a spurious SLA message for this approvalId
      const c = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const leaked = c
          .prepare("SELECT COUNT(*) AS n FROM messages WHERE channel_id = 'ch-general' AND (content LIKE '%SECRET_BOT_NODE_R39%' OR content LIKE '%Đề xuất bí mật R39%')")
          .get().n;
        assert.equal(leaked, 0, 'explicit inaccessible channel must not fall back to ch-general');
        assert.ok(approvalId, 'approvalId created');
      } finally {
        c.close();
      }
    });

    await test('LarkPower approvals create-chat enforces participation/admin and org isolation', async () => {
      const adminOnlyWf = await admin.req('POST', '/api/workflows/templates', {
        name: 'WF Admin Only R39',
        type: 'purchase',
        process_graph: {
          version: 1,
          nodes: [{ id: 'ap-adm', type: 'approver', label: 'Admin duyệt', approver_role: 'admin' }],
        },
      });
      assert.equal(adminOnlyWf.status, 201, adminOnlyWf.text);

      const apRes = await member.req('POST', '/api/approvals/request', {
        title: 'Đơn cần nhóm chat R39',
        workflow_id: adminOnlyWf.data.id,
      });
      assert.equal(apRes.status, 201, apRes.text);
      const apId = apRes.data?.approval?.id || apRes.data?.id;
      assert.ok(apId, apRes.text);

      // linhchi is neither requester, approver, cc, nor admin
      const outsiderTry = await outsider.req('POST', `/api/lark-power/approvals/${apId}/create-chat`, {});
      assert.equal(outsiderTry.status, 403, `expected 403 for outsider, got ${outsiderTry.status}: ${outsiderTry.text}`);

      // rivalAdmin from org-rival
      const crossOrgTry = await rivalAdmin.req('POST', `/api/lark-power/approvals/${apId}/create-chat`, {});
      assert.equal(crossOrgTry.status, 404, `expected 404 for cross-org, got ${crossOrgTry.status}: ${crossOrgTry.text}`);

      // requester succeeds
      const okChat = await member.req('POST', `/api/lark-power/approvals/${apId}/create-chat`, {});
      assert.ok([200, 201].includes(okChat.status), okChat.text);
      assert.ok(okChat.data.channel?.id, okChat.text);
    });

    await test('LarkPower calendar create-chat and checkins enforce org isolation and private event access', async () => {
      const startAt = new Date(Date.now() + 3600 * 1000).toISOString();
      const endAt = new Date(Date.now() + 7200 * 1000).toISOString();
      const evRes = await admin.req('POST', '/api/calendar', {
        title: 'Họp riêng R39',
        start_at: startAt,
        end_at: endAt,
        visibility: 'private',
        attendees: ['u-minhanh', 'u-ducminh'],
      });
      assert.equal(evRes.status, 201, evRes.text);
      const evId = evRes.data.id;

      // linhchi (not attendee/organizer/admin) cannot create chat for private event
      const outsiderChat = await outsider.req('POST', `/api/lark-power/calendar/${evId}/create-chat`, {});
      assert.equal(outsiderChat.status, 403, `expected 403, got ${outsiderChat.status}: ${outsiderChat.text}`);

      // rivalAdmin gets 404 on checkins
      const crossCheckins = await rivalAdmin.req('GET', `/api/lark-power/calendar/${evId}/checkins`);
      assert.equal(crossCheckins.status, 404, `expected 404, got ${crossCheckins.status}: ${crossCheckins.text}`);

      // organizer creates chat -> ok
      const okEvChat = await admin.req('POST', `/api/lark-power/calendar/${evId}/create-chat`, {});
      assert.ok([200, 201].includes(okEvChat.status), okEvChat.text);
      assert.ok(okEvChat.data.channel?.id, okEvChat.text);
    });

    await test('Base automations validate channel permissions on create/patch and skip unauthorized runtime channels without fallback', async () => {
      const tblRes = await member.req('POST', '/api/base/tables', { name: 'Base Security R39' });
      assert.equal(tblRes.status, 201, tblRes.text);
      const tableId = tblRes.data.id;

      // member cannot configure chat_message targeting privAdminChId
      const badCreate = await member.req('POST', `/api/base/tables/${tableId}/automations`, {
        name: 'Post secret',
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: privAdminChId, message_template: 'Leak base' },
      });
      assert.equal(badCreate.status, 403, `expected 403, got ${badCreate.status}: ${badCreate.text}`);
      assert.equal(badCreate.data?.code, 'CHANNEL_ACCESS_DENIED');

      // admin cannot target foreign org channel
      const badForeign = await admin.req('POST', `/api/base/tables/${tableId}/automations`, {
        name: 'Post rival',
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: 'ch-rival-pub', message_template: 'Cross org base' },
      });
      assert.equal(badForeign.status, 403, `expected 403, got ${badForeign.status}: ${badForeign.text}`);

      // member can create for ch-general, then PATCHing to ch-priv-nomember succeeds ONLY for ducminh if member, so test admin patching to ch-priv-nomember -> 403
      const goodAuto = await member.req('POST', `/api/base/tables/${tableId}/automations`, {
        name: 'Post general',
        trigger: { event: 'record_created' },
        action: { type: 'chat_message', channel_id: 'ch-general', message_template: 'OK base' },
      });
      assert.equal(goodAuto.status, 201, goodAuto.text);
      const autoId = goodAuto.data.id;

      const badPatch = await admin.req('PATCH', `/api/base/automations/${autoId}`, {
        action: { type: 'chat_message', channel_id: 'ch-priv-nomember', message_template: 'Admin hijack' },
      });
      assert.equal(badPatch.status, 403, `expected 403 on PATCH, got ${badPatch.status}: ${badPatch.text}`);
      assert.equal(badPatch.data?.code, 'CHANNEL_ACCESS_DENIED');

      // Disable the ch-general rule so manual run tests ONLY the admin rule targeting privAdminChId
      const dis = await member.req('PATCH', `/api/base/automations/${autoId}`, { enabled: false });
      assert.equal(dis.status, 200, dis.text);

      // Admin creates a rule targeting privAdminChId (valid for admin), then member (not in privAdminChId) runs automations
      const adminRuleRes = await admin.req('POST', `/api/base/tables/${tableId}/automations`, {
        name: 'Admin boardroom alert',
        trigger: { event: 'manual' },
        action: { type: 'chat_message', channel_id: privAdminChId, message_template: 'BASE_SECRET_R39' },
      });
      assert.equal(adminRuleRes.status, 201, adminRuleRes.text);
      const adminRuleId = adminRuleRes.data.id;

      const beforePriv = countMsgs(privAdminChId);
      const beforeGeneral = countMsgs('ch-general');
      const runRes = await member.req('POST', `/api/base/tables/${tableId}/automations/run`, {
        automation_id: adminRuleId,
      });
      assert.equal(runRes.status, 200, runRes.text);
      assert.equal(countMsgs(privAdminChId), beforePriv, 'must not post into private channel when actor lacks membership');
      assert.equal(countMsgs('ch-general'), beforeGeneral, 'must not fall back to ch-general when explicit channel is skipped');
    });
  } finally {
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nR39 Bot/Workflow Channel Security: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
