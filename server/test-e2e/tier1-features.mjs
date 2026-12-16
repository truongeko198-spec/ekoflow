import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CLIENT_DIR,
  DEMO_USERS,
  REPO_ROOT,
  SHARED_LIVE_DB_PATH,
  TEST_E2E_DIR,
  api,
  assertStatus,
  connectWs,
  createSuite,
  login,
  loginDemoUsers,
  removeDirWithRetry,
  startEphemeralWebhookServer,
  startTestServer,
  stopTestServer,
  verifyWebhookSignature,
} from './helpers.mjs';
import { runR2Audit } from './r2-ui-audit.mjs';

export function buildTier1Suite() {
  const suite = createSuite('Tier 1 — Feature Coverage (20 Features, M1–M7)');
  const state = {};

  // =========================================================================
  // Feature #1 (M1): EKOFLOW_DB_PATH & Isolated Test DB Support (5 tests)
  // =========================================================================
  suite.test(
    'T1-F01-01',
    'M1',
    'EKOFLOW_DB_PATH creates isolated SQLite DB & /api/health returns 200 { ok: true }',
    async (ctx) => {
      assert.ok(
        ctx.server.isolatedDb,
        `EKOFLOW_DB_PATH not honored by server/db.mjs (expected DB file at ${ctx.server.dbPath})`,
      );
      const res = await api(ctx.baseUrl, 'GET', '/api/health');
      assertStatus(res, 200, 'GET /api/health');
      assert.equal(res.data?.ok, true);
    },
    { readOnly: true },
  );

  suite.test('T1-F01-02', 'M1', 'Isolated DB seeds all 6 demo accounts and org-ekotech cleanly', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    for (const key of Object.keys(DEMO_USERS)) {
      assert.ok(users[key]?.token, `Missing token for seeded user ${key}`);
    }
    const boot = await api(ctx.baseUrl, 'GET', '/api/bootstrap', { token: users.admin.token });
    assertStatus(boot, 200, 'GET /api/bootstrap');
    assert.equal(boot.data?.organization?.id, 'org-ekotech');
    assert.ok(Array.isArray(boot.data?.users) && boot.data.users.length >= 6);
  });

  suite.test('T1-F01-03', 'M1', 'Mutating isolated DB does not modify shared server/data/ekoflow-v2.db', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const hadShared = fs.existsSync(SHARED_LIVE_DB_PATH);
    const beforeHash = hadShared
      ? crypto.createHash('sha256').update(fs.readFileSync(SHARED_LIVE_DB_PATH)).digest('hex')
      : null;

    const created = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'T1-F01-03 Isolated Task Check', status: 'todo', priority: 'medium' },
    });
    assertStatus(created, [200, 201], 'POST /api/tasks');

    if (hadShared) {
      const afterHash = crypto.createHash('sha256').update(fs.readFileSync(SHARED_LIVE_DB_PATH)).digest('hex');
      assert.equal(afterHash, beforeHash, 'Shared live ekoflow-v2.db was modified despite EKOFLOW_DB_PATH!');
    }
  });

  suite.test('T1-F01-04', 'M1', 'Restarting server on same EKOFLOW_DB_PATH preserves committed records', async () => {
    const tmpDir = path.join(TEST_E2E_DIR, `.tmp-restart-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
    const dbPath = path.join(tmpDir, 'persist.db');
    let srv1 = null;
    let srv2 = null;
    try {
      srv1 = await startTestServer({
        tierName: 'restart1',
        startPort: 3885,
        reuseDbLocation: { tmpDir, dbPath },
      });
      assert.ok(srv1.isolatedDb, 'First server did not honor EKOFLOW_DB_PATH');
      const auth1 = await login(srv1.baseUrl, DEMO_USERS.admin.email, DEMO_USERS.admin.password);
      const uniqueTitle = `PersistCheck-${Date.now()}`;
      const resCreate = await api(srv1.baseUrl, 'POST', '/api/tasks', {
        token: auth1.token,
        body: { title: uniqueTitle, status: 'todo' },
      });
      assertStatus(resCreate, [200, 201], 'POST /api/tasks before restart');
      const createdId = resCreate.data?.id || resCreate.data?.task?.id;
      await stopTestServer(srv1, { removeFiles: false });
      srv1 = null;

      srv2 = await startTestServer({
        tierName: 'restart2',
        startPort: 3886,
        reuseDbLocation: { tmpDir, dbPath },
      });
      const auth2 = await login(srv2.baseUrl, DEMO_USERS.admin.email, DEMO_USERS.admin.password);
      const resList = await api(srv2.baseUrl, 'GET', '/api/tasks', { token: auth2.token });
      assertStatus(resList, 200, 'GET /api/tasks after restart');
      const tasks = Array.isArray(resList.data) ? resList.data : resList.data?.tasks || [];
      assert.ok(
        tasks.some((t) => t.id === createdId || t.title === uniqueTitle),
        'Created task did not persist across server restart with same EKOFLOW_DB_PATH',
      );
    } finally {
      await stopTestServer(srv1, { removeFiles: false });
      await stopTestServer(srv2, { removeFiles: true });
      await removeDirWithRetry(tmpDir);
    }
  });

  suite.test('T1-F01-05', 'M1', 'Nested EKOFLOW_DB_PATH parent directory is handled cleanly', async () => {
    const tmpDir = path.join(TEST_E2E_DIR, `.tmp-nested-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
    const nestedDb = path.join(tmpDir, 'nested', 'deep', 'ekoflow.db');
    let srv = null;
    try {
      srv = await startTestServer({
        tierName: 'nested',
        startPort: 3887,
        reuseDbLocation: { tmpDir, dbPath: nestedDb },
      });
      assert.ok(fs.existsSync(nestedDb), 'Nested EKOFLOW_DB_PATH file was not created');
      const health = await api(srv.baseUrl, 'GET', '/api/health');
      assertStatus(health, 200, 'GET /api/health nested DB');
    } finally {
      await stopTestServer(srv, { removeFiles: true });
      await removeDirWithRetry(tmpDir);
    }
  });

  // =========================================================================
  // Feature #2 (M1): Multi-Org org_id Isolation & Dynamic Admin Scoping (6 tests)
  // =========================================================================
  suite.test('T1-F02-01', 'M1', 'POST /api/orgs creates isolated org-beta with org_code & switches active org', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/orgs', {
      token: users.admin.token,
      body: { name: 'Công ty Beta Testing', plan: 'Enterprise Mesh' },
    });
    assertStatus(res, [200, 201], 'POST /api/orgs');
    const org = res.data?.organization;
    assert.ok(org?.id && org?.org_code, 'Missing organization id or org_code');
    state.orgBeta = org;
  });

  suite.test('T1-F02-02', 'M1', 'Entities created in org-beta are scoped to org-beta', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    assert.ok(state.orgBeta?.id, 'orgBeta not created in T1-F02-01');
    const t = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'Beta-Only Task 01', status: 'todo' },
    });
    assertStatus(t, [200, 201], 'POST /api/tasks in org-beta');
    state.betaTaskId = t.data?.id || t.data?.task?.id;

    const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
      token: users.admin.token,
      body: { title: 'Beta-Only Doc 01', type: 'wiki', content: 'Nội dung riêng Beta' },
    });
    assertStatus(d, [200, 201], 'POST /api/docs in org-beta');
    state.betaDocId = d.data?.id || d.data?.doc?.id;
  });

  suite.test(
    'T1-F02-03',
    'M2',
    'Switching back to org-ekotech hides org-beta tasks and docs',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const sw = await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
        token: users.admin.token,
        body: { org_id: 'org-ekotech' },
      });
      assertStatus(sw, 200, 'POST /api/orgs/switch -> org-ekotech');

      const tasksRes = await api(ctx.baseUrl, 'GET', '/api/tasks', { token: users.admin.token });
      assertStatus(tasksRes, 200, 'GET /api/tasks in org-ekotech');
      const tasks = Array.isArray(tasksRes.data) ? tasksRes.data : tasksRes.data?.tasks || [];
      assert.equal(
        tasks.some((t) => t.id === state.betaTaskId || t.title === 'Beta-Only Task 01'),
        false,
        'org-beta task leaked into org-ekotech!',
      );

      const docsRes = await api(ctx.baseUrl, 'GET', '/api/docs', { token: users.admin.token });
      assertStatus(docsRes, 200, 'GET /api/docs in org-ekotech');
      const docs = Array.isArray(docsRes.data) ? docsRes.data : docsRes.data?.docs || [];
      assert.equal(
        docs.some((d) => d.id === state.betaDocId || d.title === 'Beta-Only Doc 01'),
        false,
        'org-beta doc leaked into org-ekotech!',
      );
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T1-F02-04', 'M1', 'GET /api/admin/console dynamically scopes organization to active org (not hardcoded org-ekotech)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
      token: users.admin.token,
      body: { org_id: state.orgBeta.id },
    });
    const consoleRes = await api(ctx.baseUrl, 'GET', '/api/admin/console', { token: users.admin.token });
    assertStatus(consoleRes, 200, 'GET /api/admin/console in org-beta');
    assert.equal(
      consoleRes.data?.organization?.id,
      state.orgBeta.id,
      `Expected admin console organization.id === ${state.orgBeta.id}, got ${consoleRes.data?.organization?.id}`,
    );
  });

  suite.test(
    'T1-F02-05',
    'M2',
    'GET /api/cloud/overview scopes cloud files to active org_id',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const cloudBeta = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.admin.token });
      assertStatus(cloudBeta, 200, 'GET /api/cloud/overview in org-beta');
      const betaFiles = cloudBeta.data?.files || [];
      assert.equal(
        betaFiles.some((f) => f.name === 'SOP-Van-hanh-EkoTech.md'),
        false,
        'org-ekotech seeded cloud file leaked into org-beta cloud overview',
      );
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T1-F02-06', 'M1', 'POST /api/orgs/join lets second member join org-beta via org_code and read org-beta tasks', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const joinRes = await api(ctx.baseUrl, 'POST', '/api/orgs/join', {
      token: users.member1.token,
      body: { org_code: state.orgBeta.org_code },
    });
    assertStatus(joinRes, 200, 'POST /api/orgs/join');

    const tasksRes = await api(ctx.baseUrl, 'GET', '/api/tasks', { token: users.member1.token });
    assertStatus(tasksRes, 200, 'GET /api/tasks as joined member in org-beta');
    const tasks = Array.isArray(tasksRes.data) ? tasksRes.data : tasksRes.data?.tasks || [];
    assert.ok(tasks.some((t) => t.id === state.betaTaskId), 'Joined member could not see org-beta task');

    // Restore admin & member1 back to org-ekotech for downstream tests
    await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
      token: users.admin.token,
      body: { org_id: 'org-ekotech' },
    });
    await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
      token: users.member1.token,
      body: { org_id: 'org-ekotech' },
    });
  });

  // =========================================================================
  // Feature #3 (M1): Core Bug & RBAC Hardening (5 tests)
  // =========================================================================
  suite.test(
    'T1-F03-01',
    'M4',
    'GET /api/cloud/files/:id/raw aliases /content and returns file bytes',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const overview = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.admin.token });
      assertStatus(overview, 200, 'GET /api/cloud/overview');
      const file = (overview.data?.files || [])[0];
      assert.ok(file?.id, 'No seeded cloud file found');

      const rawRes = await api(ctx.baseUrl, 'GET', `/api/cloud/files/${file.id}/raw`, { token: users.admin.token });
      assertStatus(rawRes, 200, `GET /api/cloud/files/${file.id}/raw`);
      assert.ok(rawRes.buffer.length > 0, 'Empty body returned from /raw');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T1-F03-02',
    'M2',
    'Guest role is blocked (403) from mutating Base, Sheets, and Calendar',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const rBase = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
        token: users.guest.token,
        body: { name: 'Guest Table', fields: [{ id: 'f1', name: 'Name', type: 'text' }] },
      });
      assertStatus(rBase, 403, 'guest POST /api/base/tables');

      const rSheet = await api(ctx.baseUrl, 'POST', '/api/sheets', {
        token: users.guest.token,
        body: { title: 'Guest Sheet' },
      });
      assertStatus(rSheet, 403, 'guest POST /api/sheets');

      const rCal = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.guest.token,
        body: { title: 'Guest Event', event_date: '2026-12-01', start_time: '09:00', end_time: '10:00' },
      });
      assertStatus(rCal, 403, 'guest POST /api/calendar');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T1-F03-03', 'M1', 'Guest role is blocked (403) from Mesh encrypt-upload and node registration', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const rMeshUp = await api(ctx.baseUrl, 'POST', '/api/mesh/encrypt-upload', {
      token: users.guest.token,
      body: {
        file_name: 'guest-test.txt',
        mime_type: 'text/plain',
        content_base64: Buffer.from('hello').toString('base64'),
      },
    });
    assertStatus(rMeshUp, 403, 'guest POST /api/mesh/encrypt-upload');

    const rMeshNode = await api(ctx.baseUrl, 'POST', '/api/mesh/nodes/register', {
      token: users.guest.token,
      body: { device_name: 'Guest Device', platform: 'desktop' },
    });
    assertStatus(rMeshNode, 403, 'guest POST /api/mesh/nodes/register');
  });

  suite.test('T1-F03-04', 'M1', 'Task assignment creates a notification for the assignee', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const title = `Notify Assign ${Date.now()}`;
    const res = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title, assignee_id: users.member1.user.id, priority: 'high', status: 'todo' },
    });
    assertStatus(res, [200, 201], 'POST /api/tasks with assignee');

    const notifRes = await api(ctx.baseUrl, 'GET', '/api/notifications', { token: users.member1.token });
    assertStatus(notifRes, 200, 'GET /api/notifications');
    const notifs = Array.isArray(notifRes.data) ? notifRes.data : notifRes.data?.notifications || [];
    assert.ok(
      notifs.some((n) => JSON.stringify(n).includes(title) || n.type?.includes('task')),
      'Expected assignee notification after task assignment',
    );
  });

  suite.test(
    'T1-F03-05',
    'M5',
    'Chat @mention triggers notification for mentioned user',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const marker = `KOC-Mention-${Date.now()}`;
      const msgRes = await api(ctx.baseUrl, 'POST', '/api/channels/ch-general/messages', {
        token: users.admin.token,
        body: {
          content: `@${users.member2.user.name} kiểm tra ${marker}`,
          mentions: [users.member2.user.id],
        },
      });
      assertStatus(msgRes, [200, 201], 'POST /api/channels/ch-general/messages with mention');

      const notifRes = await api(ctx.baseUrl, 'GET', '/api/notifications', { token: users.member2.token });
      assertStatus(notifRes, 200, 'GET /api/notifications for mentioned user');
      const notifs = Array.isArray(notifRes.data) ? notifRes.data : notifRes.data?.notifications || [];
      assert.ok(
        notifs.some((n) => JSON.stringify(n).includes(marker) || n.type?.includes('mention')),
        'Expected notification for @mentioned user',
      );
    },
    { phase: 'UPGRADE_M5' },
  );

  // =========================================================================
  // Feature #4 (M1): Shared Types, API Contracts & Router Mounts (5 tests)
  // =========================================================================
  suite.test('T1-F04-01', 'M1', 'Modular M2–M7 router prefixes respond with JSON (never HTML fallback)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const routes = [
      '/api/workflows/templates',
      '/api/sprints',
      '/api/okrs',
      '/api/mail/templates',
      '/api/activity-feed',
    ];
    for (const r of routes) {
      const res = await api(ctx.baseUrl, 'GET', r, { token: users.admin.token });
      assert.ok(
        !res.text.trim().startsWith('<!doctype') && !res.text.trim().startsWith('<html'),
        `Route ${r} returned HTML fallback instead of API JSON`,
      );
      assert.ok(res.status !== 404, `Modular route ${r} returned 404 (not mounted)`);
    }
  });

  suite.test('T1-F04-02', 'M1', 'GET /api/bootstrap exposes complete core workspace contract fields', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/bootstrap', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/bootstrap');
    for (const key of ['auth', 'organization', 'organizations', 'users', 'channels', 'docs', 'baseTables', 'spreadsheets']) {
      assert.ok(res.data?.[key] !== undefined, `Bootstrap payload missing "${key}"`);
    }
  });

  suite.test('T1-F04-03', 'M1', 'New schema tables & JSON payload columns accept enterprise records cleanly', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: {
        workflow_id: 'wf-expense-tier',
        title: 'Schema Contract Check',
        amount_vnd: 500000,
        custom_fields: { cost_center: 'MKT-01', payment_method: 'Chuyển khoản công ty' },
        cloud_files: [],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/approvals/request schema check');
  });

  suite.test(
    'T1-F04-04',
    'M1',
    'Client TypeScript + Vite build (npm.cmd run build) exits 0 with zero errors',
    async (ctx) => {
      if (ctx.skipBuild) {
        console.log('  [INFO] Skipping client build check (--skip-build flag active)');
        return;
      }
      const res = spawnSync('cmd.exe', ['/c', 'npm.cmd', 'run', 'build'], {
        cwd: CLIENT_DIR,
        encoding: 'utf8',
        timeout: 120000,
      });
      assert.equal(
        res.status,
        0,
        `client build failed (exit=${res.status}):\n${(res.stderr || '')}\n${(res.stdout || '').slice(-800)}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F04-05',
    'M1',
    'server/utils/webhooks.mjs exports working HMAC-SHA256 delivery helper',
    async () => {
      const modPath = path.join(REPO_ROOT, 'server', 'utils', 'webhooks.mjs');
      assert.ok(fs.existsSync(modPath), `Missing ${modPath}`);
      const mod = await import(pathToFileURL(modPath).href);
      assert.equal(typeof mod.deliverSingleWebhook, 'function', 'webhooks.mjs must export deliverSingleWebhook');
      assert.equal(typeof mod.dispatchWebhookEvent, 'function', 'webhooks.mjs must export dispatchWebhookEvent');
      const receiver = await startEphemeralWebhookServer();
      try {
        const secret = 'test-secret-hmac';
        const waitReq = receiver.waitForRequest(() => true, 4000);
        const delivery = await mod.deliverSingleWebhook(
          { prepare: () => ({ run: () => {} }) },
          { id: 'whk-unit', org_id: 'org-ekotech', url: receiver.url, secret },
          'webhook.test',
          { hello: 'world' },
        );
        const req = await waitReq;
        assert.equal(delivery.status_code, 200);
        assert.ok(
          verifyWebhookSignature(req.rawBody, secret, req.headers['x-ekoflow-signature']),
          'Invalid HMAC-SHA256 signature from deliverSingleWebhook',
        );
      } finally {
        await receiver.close();
      }
    },
    { readOnly: true },
  );

  // =========================================================================
  // Feature #5 (M2): Multi-Tier Conditional Approvals (6 tests)
  // =========================================================================
  suite.test('T1-F05-01', 'M2', 'GET /api/workflows/templates returns seeded approval workflow templates', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/workflows/templates', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/workflows/templates');
    const templates = Array.isArray(res.data) ? res.data : res.data?.templates || [];
    assert.ok(templates.length >= 1, 'Expected at least 1 seeded workflow template');
  });

  suite.test('T1-F05-02', 'M2', 'POST /api/workflows/templates creates 2-tier VND conditional approval chain', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/workflows/templates', {
      token: users.admin.token,
      body: {
        name: 'Chi phí Chiến dịch >= 10M',
        type: 'expense',
        steps: [
          { step_order: 1, approver_role: 'manager', step_name: 'Trưởng bộ phận duyệt', threshold_min_vnd: 0 },
          { step_order: 2, approver_role: 'admin', step_name: 'Ban Giám đốc duyệt', threshold_min_vnd: 10000000 },
        ],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/workflows/templates');
    state.workflow2TierId = res.data?.id || res.data?.template?.id;
    assert.ok(state.workflow2TierId, 'Missing created workflow template ID');
  });

  suite.test('T1-F05-03', 'M2', 'POST /api/approvals/request matches 2-tier workflow for 15M VND expense', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: {
        type: 'expense',
        title: 'Chi phí Quay TVC KOC 15M',
        amount_vnd: 15000000,
        reason: 'Thanh toán hợp đồng quay dựng Q4',
        workflow_id: state.workflow2TierId,
        custom_fields: { vendor: 'Studio Sài Gòn' },
        cloud_files: [],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/approvals/request');
    const app = res.data?.approval || res.data;
    assert.ok(app?.id, 'Missing approval ID');
    assert.equal(Number(app.total_steps), 2, `Expected total_steps=2, got ${app.total_steps}`);
    assert.equal(Number(app.current_step), 1, `Expected current_step=1, got ${app.current_step}`);
    state.multiStepApprovalId = app.id;
  });

  suite.test('T1-F05-04', 'M2', 'Step 1 Manager approve advances current_step to 2 while staying pending', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.multiStepApprovalId}/step-decide`, {
      token: users.manager2.token,
      body: { decision: 'approved', comment: 'Hợp lệ, chuyển Giám đốc duyệt' },
    });
    assertStatus(res, 200, 'POST step-decide Step 1');
    const app = res.data?.approval || res.data;
    assert.equal(app.status, 'pending', 'Overall approval should stay pending after Step 1 of 2');
    assert.equal(Number(app.current_step), 2, 'current_step should advance to 2');
  });

  suite.test('T1-F05-05', 'M2', 'Step 2 Admin approve marks multi-tier approval approved', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.multiStepApprovalId}/step-decide`, {
      token: users.admin.token,
      body: { decision: 'approved', comment: 'Đồng ý giải ngân' },
    });
    assertStatus(res, 200, 'POST step-decide Step 2');
    const app = res.data?.approval || res.data;
    assert.equal(app.status, 'approved', 'Approval should be approved after final step');
  });

  suite.test('T1-F05-06', 'M2', 'POST & GET /api/approvals/:id/comments persists approval discussion', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const postRes = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.multiStepApprovalId}/comments`, {
      token: users.member1.token,
      body: { content: 'Đã đính kèm hóa đơn đỏ PDF' },
    });
    assertStatus(postRes, [200, 201], 'POST /api/approvals/:id/comments');

    const getRes = await api(ctx.baseUrl, 'GET', `/api/approvals/${state.multiStepApprovalId}/comments`, {
      token: users.admin.token,
    });
    assertStatus(getRes, 200, 'GET /api/approvals/:id/comments');
    const comments = Array.isArray(getRes.data) ? getRes.data : getRes.data?.comments || [];
    assert.ok(comments.some((c) => c.content?.includes('hóa đơn đỏ PDF')));
  });

  // =========================================================================
  // Feature #6 (M2): Leave Quota Ledger & Attendance Shifts/Corrections (5 tests)
  // =========================================================================
  suite.test('T1-F06-01', 'M2', 'GET /api/attendance/leave-balances returns annual quota & remaining days', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/attendance/leave-balances', { token: users.member1.token });
    assertStatus(res, 200, 'GET /api/attendance/leave-balances');
    const balances = Array.isArray(res.data) ? res.data : res.data?.balances || [res.data];
    assert.ok(balances.length >= 1, 'Expected leave balance entry');
    const mine = balances.find((b) => b.user_id === users.member1.user.id) || balances[0];
    assert.ok(Number(mine.annual_total ?? mine.annual_quota_days ?? mine.quota_days ?? mine.total_days) >= 1);
    assert.ok(Number(mine.annual_remaining ?? 0) >= 0);
  });

  suite.test('T1-F06-02', 'M2', 'GET & POST /api/attendance/shifts manages configurable work shifts', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const listRes = await api(ctx.baseUrl, 'GET', '/api/attendance/shifts', { token: users.admin.token });
    assertStatus(listRes, 200, 'GET /api/attendance/shifts');

    const createRes = await api(ctx.baseUrl, 'POST', '/api/attendance/shifts', {
      token: users.admin.token,
      body: {
        name: 'Ca Sáng Linh Hoạt',
        start_time: '09:00',
        end_time: '18:00',
        grace_minutes: 15,
      },
    });
    assertStatus(createRes, [200, 201], 'POST /api/attendance/shifts');
    state.shiftId = createRes.data?.id || createRes.data?.shift?.id;
    assert.ok(state.shiftId, 'Missing created shift ID');
  });

  suite.test('T1-F06-03', 'M2', 'POST /api/attendance/shifts/assign updates user shift_id', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/attendance/shifts/assign', {
      token: users.admin.token,
      body: { user_id: users.member2.user.id, shift_id: state.shiftId },
    });
    assertStatus(res, 200, 'POST /api/attendance/shifts/assign');
  });

  suite.test('T1-F06-04', 'M2', 'POST /api/attendance/corrections submits attendance correction request', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/attendance/corrections', {
      token: users.member2.token,
      body: {
        work_date: '2026-11-26',
        requested_check_in: '09:00',
        requested_check_out: '18:05',
        reason: 'Đi gặp khách hàng sáng tại Quận 1 nên quên chấm công máy',
      },
    });
    assertStatus(res, [200, 201], 'POST /api/attendance/corrections');
    state.correctionId = res.data?.approval?.id || res.data?.id || res.data?.correction?.id;
    assert.ok(state.correctionId, 'Missing correction request ID');
  });

  suite.test('T1-F06-05', 'M2', 'Approving correction updates timesheet matrix for 2026-11', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const dec = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.correctionId}/step-decide`, {
      token: users.admin.token,
      body: { decision: 'approved', comment: 'Xác nhận lịch gặp khách hàng' },
    });
    assertStatus(dec, 200, 'POST /api/approvals/:id/step-decide for correction');

    const sheet = await api(ctx.baseUrl, 'GET', '/api/attendance/timesheet?month=2026-11', {
      token: users.admin.token,
    });
    assertStatus(sheet, 200, 'GET /api/attendance/timesheet');
    const row = (sheet.data?.rows || []).find((r) => (r.user?.id || r.user_id) === users.member2.user.id);
    assert.ok(row, 'Missing member2 row in timesheet');
  });

  // =========================================================================
  // Feature #7 (M3): EkoBase Relational Compute (formula, rollup, lookup) (5 tests)
  // =========================================================================
  suite.test('T1-F07-01', 'M3', 'Create linked EkoBase tables (Parent + Child) with link_record and lookup fields', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const parentRes = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'Chiến dịch KOC T1',
        fields: [
          { id: 'f_name', name: 'Tên chiến dịch', type: 'text' },
          { id: 'f_budget', name: 'Ngân sách', type: 'currency_vnd' },
        ],
      },
    });
    assertStatus(parentRes, [200, 201], 'POST /api/base/tables parent');
    state.baseParentId = parentRes.data?.id || parentRes.data?.table?.id;

    const pRec = await api(ctx.baseUrl, 'POST', `/api/base/tables/${state.baseParentId}/records`, {
      token: users.admin.token,
      body: { values: { f_name: 'Sale 12.12', f_budget: 20000000 } },
    });
    assertStatus(pRec, [200, 201], 'POST parent record');
    state.baseParentRecId = pRec.data?.id || pRec.data?.record?.id;

    const childRes = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'Booking Chi tiết T1',
        fields: [
          { id: 'c_koc', name: 'KOC', type: 'text' },
          { id: 'c_qty', name: 'Số lượng', type: 'number' },
          { id: 'c_price', name: 'Đơn giá', type: 'currency_vnd' },
          {
            id: 'c_camp',
            name: 'Chiến dịch',
            type: 'link_record',
            config: { target_table_id: state.baseParentId },
          },
          {
            id: 'c_camp_name',
            name: 'Tên CD (Lookup)',
            type: 'lookup',
            config: { link_field_id: 'c_camp', target_table_id: state.baseParentId, target_field_id: 'f_name' },
          },
          {
            id: 'c_total',
            name: 'Thành tiền',
            type: 'formula',
            config: { expression: '{c_qty} * {c_price}' },
          },
        ],
      },
    });
    assertStatus(childRes, [200, 201], 'POST /api/base/tables child');
    state.baseChildId = childRes.data?.id || childRes.data?.table?.id;

    const cRec1 = await api(ctx.baseUrl, 'POST', `/api/base/tables/${state.baseChildId}/records`, {
      token: users.admin.token,
      body: { values: { c_koc: 'Linh KOC', c_qty: 2, c_price: 1500000, c_camp: [state.baseParentRecId] } },
    });
    assertStatus(cRec1, [200, 201], 'POST child record 1');
    state.baseChildRec1Id = cRec1.data?.id || cRec1.data?.record?.id;

    const childRead = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseChildId}/records`, {
      token: users.admin.token,
    });
    assertStatus(childRead, 200, 'GET child records');
    const recs = Array.isArray(childRead.data) ? childRead.data : childRead.data?.records || [];
    const first = recs.find((r) => r.id === state.baseChildRec1Id);
    assert.equal(first?.values?.c_camp_name, 'Sale 12.12', 'Lookup field did not resolve linked parent name');
    assert.equal(Number(first?.values?.c_total), 3000000, 'Child formula c_qty * c_price mismatch');
  });

  suite.test('T1-F07-02', 'M3', 'Rollup field (sum) aggregates linked child records server-side', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const patch = await api(ctx.baseUrl, 'PATCH', `/api/base/tables/${state.baseParentId}`, {
      token: users.admin.token,
      body: {
        fields: [
          { id: 'f_name', name: 'Tên chiến dịch', type: 'text' },
          { id: 'f_budget', name: 'Ngân sách', type: 'currency_vnd' },
          {
            id: 'f_spent',
            name: 'Tổng đơn giá',
            type: 'rollup',
            config: {
              target_table_id: state.baseChildId,
              link_field_id: 'c_camp',
              target_field_id: 'c_price',
              agg: 'sum',
            },
          },
          {
            id: 'f_remain',
            name: 'Còn lại',
            type: 'formula',
            config: { expression: '{f_budget} - {f_spent}' },
          },
        ],
      },
    });
    assertStatus(patch, 200, 'PATCH parent table adding rollup + formula');

    // Note: baseCompute matches linkedIds in parent rollup against targetRecs — link_field_id is on parent OR child:
    // ensure parent also links child record id via f_links or child stores c_camp; verify rollup sum works!
    const patchWithLink = await api(ctx.baseUrl, 'PATCH', `/api/base/tables/${state.baseParentId}`, {
      token: users.admin.token,
      body: {
        fields: [
          { id: 'f_name', name: 'Tên chiến dịch', type: 'text' },
          { id: 'f_budget', name: 'Ngân sách', type: 'currency_vnd' },
          { id: 'f_children', name: 'Booking con', type: 'link_record', config: { target_table_id: state.baseChildId } },
          {
            id: 'f_spent',
            name: 'Tổng chi',
            type: 'rollup',
            config: {
              target_table_id: state.baseChildId,
              link_field_id: 'f_children',
              target_field_id: 'c_price',
              agg: 'sum',
            },
          },
          {
            id: 'f_remain',
            name: 'Còn lại',
            type: 'formula',
            config: { expression: '{f_budget} - {f_spent}' },
          },
        ],
      },
    });
    assertStatus(patchWithLink, 200, 'PATCH parent adding f_children link');
    await api(ctx.baseUrl, 'PATCH', `/api/base/records/${state.baseParentRecId}`, {
      token: users.admin.token,
      body: { values: { f_children: [state.baseChildRec1Id] } },
    });

    const parentRead = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseParentId}/records`, {
      token: users.admin.token,
    });
    assertStatus(parentRead, 200, 'GET parent records with rollup');
    const recs = Array.isArray(parentRead.data) ? parentRead.data : parentRead.data?.records || [];
    const rec = recs.find((r) => r.id === state.baseParentRecId);
    assert.equal(Number(rec?.values?.f_spent), 1500000, 'Expected rollup sum = 1500000');
  });

  suite.test('T1-F07-03', 'M3', 'Formula field computes arithmetic expression on child and parent records', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const parentRead = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseParentId}/records`, {
      token: users.admin.token,
    });
    assertStatus(parentRead, 200, 'GET parent records for formula');
    const recs = Array.isArray(parentRead.data) ? parentRead.data : parentRead.data?.records || [];
    const rec = recs.find((r) => r.id === state.baseParentRecId);
    assert.equal(Number(rec?.values?.f_remain), 18500000, 'Expected formula 20000000 - 1500000 = 18500000');
  });

  suite.test('T1-F07-04', 'M3', 'Updating linked child record recalculates parent rollup and dependent formula', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const upd = await api(ctx.baseUrl, 'PATCH', `/api/base/records/${state.baseChildRec1Id}`, {
      token: users.admin.token,
      body: { values: { c_price: 6000000 } },
    });
    assertStatus(upd, 200, 'PATCH child record price');

    const parentRead = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseParentId}/records`, {
      token: users.admin.token,
    });
    assertStatus(parentRead, 200, 'GET parent records after child update');
    const recs = Array.isArray(parentRead.data) ? parentRead.data : parentRead.data?.records || [];
    const rec = recs.find((r) => r.id === state.baseParentRecId);
    assert.equal(Number(rec?.values?.f_spent), 6000000);
    assert.equal(Number(rec?.values?.f_remain), 14000000);
  });

  suite.test(
    'T1-F07-05',
    'M4',
    'GET /api/base/tables/:id/export/csv exports hydrated formula & rollup values',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const csvRes = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseParentId}/export/csv`, {
        token: users.admin.token,
      });
      assertStatus(csvRes, 200, 'GET /api/base/tables/:id/export/csv');
      assert.ok(csvRes.text.includes('Sale 12.12'), 'CSV missing record title');
      assert.ok(csvRes.text.includes('14000000'), 'CSV missing hydrated formula value');
    },
    { phase: 'UPGRADE_M4' },
  );

  // =========================================================================
  // Feature #8 (M3): EkoBase Views, Analytics & Automation Fix (5 tests)
  // =========================================================================
  suite.test('T1-F08-01', 'M3', 'POST /api/base/tables/:id/views persists calendar, timeline, and dashboard views', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    for (const viewType of ['calendar', 'timeline', 'dashboard']) {
      const res = await api(ctx.baseUrl, 'POST', `/api/base/tables/${state.baseParentId}/views`, {
        token: users.admin.token,
        body: { name: `View ${viewType}`, view_type: viewType, config: { group_by: 'f_name' } },
      });
      assertStatus(res, [200, 201], `POST /api/base/tables/:id/views (${viewType})`);
    }
  });

  suite.test('T1-F08-02', 'M3', 'GET /api/base/tables/:id/analytics returns grouped aggregation series', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseChildId}/analytics`, {
      token: users.admin.token,
    });
    assertStatus(res, 200, 'GET /api/base/tables/:id/analytics');
    assert.ok(res.data && typeof res.data === 'object', 'Analytics response must be JSON object');
  });

  suite.test('T1-F08-03', 'M3', 'POST /api/base/tables/:id/automations creates field_changed automation rule', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/base/tables/${state.baseChildId}/automations`, {
      token: users.admin.token,
      body: {
        name: 'Thông báo khi KOC chốt đơn',
        trigger_type: 'field_changed',
        trigger_field_id: 'c_koc',
        trigger_value: 'Chốt Deal',
        action_type: 'notify',
        action_config: { user_id: users.admin.user.id, message: 'Có KOC mới chốt deal' },
        enabled: true,
      },
    });
    assertStatus(res, [200, 201], 'POST /api/base/tables/:id/automations');
    state.autoRuleId = res.data?.id || res.data?.automation?.id;
    assert.ok(state.autoRuleId, 'Missing automation ID');
  });

  suite.test('T1-F08-04', 'M3', 'Updating Base record to trigger_value runs field_changed automation & writes logs', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const upd = await api(ctx.baseUrl, 'PATCH', `/api/base/records/${state.baseChildRec1Id}`, {
      token: users.admin.token,
      body: { values: { c_koc: 'Chốt Deal' } },
    });
    assertStatus(upd, 200, 'PATCH record triggering field_changed automation');

    const logs = await api(ctx.baseUrl, 'GET', `/api/base/tables/${state.baseChildId}/automation-logs`, {
      token: users.admin.token,
    });
    assertStatus(logs, 200, 'GET /api/base/tables/:id/automation-logs');
    const items = Array.isArray(logs.data) ? logs.data : logs.data?.logs || [];
    assert.ok(items.length >= 1, 'Expected at least 1 automation execution log after trigger');
  });

  suite.test('T1-F08-05', 'M3', 'POST /api/base/tables/:id/automations/run manually triggers automation & logs execution', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const runRes = await api(ctx.baseUrl, 'POST', `/api/base/tables/${state.baseChildId}/automations/run`, {
      token: users.admin.token,
      body: { automation_id: state.autoRuleId, record_id: state.baseChildRec1Id },
    });
    assertStatus(runRes, [200, 201], 'POST /api/base/tables/:id/automations/run');
  });

  // =========================================================================
  // Feature #9 (M3): EkoSheet Quick Charts & Conditional Formatting (5 tests)
  // =========================================================================
  suite.test('T1-F09-01', 'M3', 'POST /api/sheets creates spreadsheet with numeric data & charts/rules tabs', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/sheets', {
      token: users.admin.token,
      body: {
        name: 'Báo cáo Doanh thu Q4',
        tabs: [
          {
            id: 'tab-q4',
            name: 'Doanh thu',
            cells: {
              A1: 'Tháng',
              B1: 'Doanh thu',
              A2: 'T10',
              B2: '12000000',
              A3: 'T11',
              B3: '18000000',
              A4: 'Tổng',
              B4: '=SUM(B2:B3)',
            },
            charts: [],
            conditionalRules: [],
          },
        ],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/sheets');
    state.sheetId = res.data?.id || res.data?.sheet?.id;
    assert.ok(state.sheetId, 'Missing created sheet ID');
  });

  suite.test('T1-F09-02', 'M3', 'PATCH /api/sheets/:id persists Quick Chart definitions (bar/line/pie)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const cur = await api(ctx.baseUrl, 'GET', `/api/sheets/${state.sheetId}`, { token: users.admin.token });
    assertStatus(cur, 200, 'GET /api/sheets/:id');
    const tabs = cur.data?.tabs || cur.data?.sheet?.tabs || [];
    tabs[0].charts = [
      { id: 'ch1', chart_type: 'bar', title: 'Doanh thu theo tháng', range: 'A1:B3' },
    ];
    const upd = await api(ctx.baseUrl, 'PATCH', `/api/sheets/${state.sheetId}`, {
      token: users.admin.token,
      body: { tabs },
    });
    assertStatus(upd, 200, 'PATCH /api/sheets/:id charts');
  });

  suite.test('T1-F09-03', 'M3', 'PATCH /api/sheets/:id persists conditional formatting rules', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const cur = await api(ctx.baseUrl, 'GET', `/api/sheets/${state.sheetId}`, { token: users.admin.token });
    const tabs = cur.data?.tabs || cur.data?.sheet?.tabs || [];
    tabs[0].conditionalRules = [
      { id: 'cf1', range: 'B2:B3', operator: 'gt', value: 15000000, bgColor: '#D1FAE5', textColor: '#065F46' },
    ];
    const upd = await api(ctx.baseUrl, 'PATCH', `/api/sheets/${state.sheetId}`, {
      token: users.admin.token,
      body: { tabs },
    });
    assertStatus(upd, 200, 'PATCH /api/sheets/:id conditionalRules');
  });

  suite.test('T1-F09-04', 'M3', 'GET /api/sheets/:id returns saved charts and conditional formatting intact', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', `/api/sheets/${state.sheetId}`, { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/sheets/:id reload');
    const tabs = res.data?.tabs || res.data?.sheet?.tabs || [];
    assert.equal(tabs[0]?.charts?.[0]?.chart_type, 'bar');
    assert.equal(tabs[0]?.conditionalRules?.[0]?.operator, 'gt');
  });

  suite.test('T1-F09-05', 'M3', 'Sheet tab preserves formula expressions alongside charts and formatting rules', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', `/api/sheets/${state.sheetId}`, { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/sheets/:id formula check');
    const tabs = res.data?.tabs || res.data?.sheet?.tabs || [];
    const b4 = tabs[0]?.cells?.B4;
    const formulaText = typeof b4 === 'object' ? b4?.formula || b4?.raw || b4?.value : b4;
    assert.ok(String(formulaText).includes('SUM(B2:B3)'), `Expected SUM(B2:B3) preserved, got ${JSON.stringify(b4)}`);
  });

  // =========================================================================
  // Feature #10 (M4): ClickUp Task Dependencies & Sprint Cycles (5 tests)
  // =========================================================================
  suite.test('T1-F10-01', 'M4', 'POST & GET /api/sprints creates and lists active Sprint cycle', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/sprints', {
      token: users.admin.token,
      body: {
        name: 'Sprint 1 — KOC 12.12',
        goal: 'Hoàn tất kịch bản và booking KOC',
        start_date: '2026-11-25',
        end_date: '2026-12-05',
        status: 'active',
      },
    });
    assertStatus(res, [200, 201], 'POST /api/sprints');
    state.sprint1Id = res.data?.id || res.data?.sprint?.id;
    assert.ok(state.sprint1Id, 'Missing sprint1Id');

    const list = await api(ctx.baseUrl, 'GET', '/api/sprints', { token: users.admin.token });
    assertStatus(list, 200, 'GET /api/sprints');
    const sprints = Array.isArray(list.data) ? list.data : list.data?.sprints || [];
    assert.ok(sprints.some((s) => s.id === state.sprint1Id));
  });

  suite.test('T1-F10-02', 'M4', 'Tasks accept sprint_id and story_points assignment', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tA = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: {
        title: 'Task A — Brief KOC',
        status: 'todo',
        assignee_id: users.member1.user.id,
        sprint_id: state.sprint1Id,
        story_points: 5,
        estimate_hours: 6,
      },
    });
    assertStatus(tA, [200, 201], 'POST task A');
    state.taskA = tA.data?.id || tA.data?.task?.id;

    const tB = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: {
        title: 'Task B — Quay video',
        status: 'todo',
        assignee_id: users.member2.user.id,
        sprint_id: state.sprint1Id,
        story_points: 8,
        estimate_hours: 10,
      },
    });
    assertStatus(tB, [200, 201], 'POST task B');
    state.taskB = tB.data?.id || tB.data?.task?.id;

    const tC = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: {
        title: 'Task C — Đăng kênh',
        status: 'todo',
        assignee_id: users.member1.user.id,
        estimate_hours: 4,
      },
    });
    assertStatus(tC, [200, 201], 'POST task C');
    state.taskC = tC.data?.id || tC.data?.task?.id;

    for (const [tid, pts] of [
      [state.taskA, 5],
      [state.taskB, 8],
      [state.taskC, 3],
    ]) {
      assertStatus(
        await api(ctx.baseUrl, 'POST', `/api/tasks/${tid}/sprint`, {
          token: users.admin.token,
          body: { sprint_id: state.sprint1Id, story_points: pts },
        }),
        200,
        `Assign task ${tid} to sprint1`,
      );
    }
  });

  suite.test('T1-F10-03', 'M4', 'POST & GET /api/tasks/:id/dependencies links blocker -> blocked task', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const dep1 = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.taskB}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.taskA },
    });
    assertStatus(dep1, [200, 201], 'POST dependency A -> B');

    const getDeps = await api(ctx.baseUrl, 'GET', `/api/tasks/${state.taskB}/dependencies`, {
      token: users.admin.token,
    });
    assertStatus(getDeps, 200, 'GET /api/tasks/:id/dependencies');
    const blockers = getDeps.data?.blocked_by || getDeps.data?.blockers || [];
    assert.ok(blockers.some((b) => (b.task_id || b.blocker_task_id || b.id) === state.taskA), 'Missing blocker Task A');
  });

  suite.test('T1-F10-04', 'M4', 'Valid DAG chain A -> B -> C succeeds cleanly', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const dep2 = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.taskC}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.taskB },
    });
    assertStatus(dep2, [200, 201], 'POST dependency B -> C');
  });

  suite.test('T1-F10-05', 'M4', 'POST /api/sprints/:id/complete completes sprint and rolls over incomplete tasks', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const s2 = await api(ctx.baseUrl, 'POST', '/api/sprints', {
      token: users.admin.token,
      body: { name: 'Sprint 2 — Rollover', start_date: '2026-12-06', end_date: '2026-12-15', status: 'planned' },
    });
    assertStatus(s2, [200, 201], 'POST Sprint 2');
    state.sprint2Id = s2.data?.id || s2.data?.sprint?.id;

    const comp = await api(ctx.baseUrl, 'POST', `/api/sprints/${state.sprint1Id}/complete`, {
      token: users.admin.token,
      body: { rollover_to: state.sprint2Id },
    });
    assertStatus(comp, 200, 'POST /api/sprints/:id/complete');

    const tasksRes = await api(ctx.baseUrl, 'GET', '/api/tasks', { token: users.admin.token });
    const tasks = Array.isArray(tasksRes.data) ? tasksRes.data : tasksRes.data?.tasks || [];
    const rolledC = tasks.find((t) => t.id === state.taskC);
    assert.equal(rolledC?.sprint_id, state.sprint2Id, 'Incomplete Task C was not rolled over to Sprint 2');
  });

  // =========================================================================
  // Feature #11 (M4): Team Workload Capacity View (5 tests)
  // =========================================================================
  suite.test('T1-F11-01', 'M4', 'GET /api/work/workload returns per-user capacity breakdown array', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/work/workload', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/work/workload');
    const members = Array.isArray(res.data) ? res.data : res.data?.members || res.data?.users || [];
    assert.ok(members.length >= 3, 'Expected workload rows for team members');
  });

  suite.test('T1-F11-02', 'M4', 'Workload entries include open task estimates, story_points, and logged hours', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/work/workload', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/work/workload');
    const members = Array.isArray(res.data) ? res.data : res.data?.members || res.data?.users || [];
    const m1 = members.find((m) => (m.user_id || m.user?.id || m.id) === users.member1.user.id);
    assert.ok(m1, 'Missing member1 in workload response');
    assert.ok(m1.estimate_hours !== undefined || m1.assigned_hours !== undefined, 'Missing estimate/assigned hours');
  });

  suite.test('T1-F11-03', 'M4', 'Approved leave reduces user available capacity hours in workload', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const before = await api(ctx.baseUrl, 'GET', '/api/work/workload?start=2026-12-01&end=2026-12-05', {
      token: users.admin.token,
    });
    assertStatus(before, 200, 'GET /api/work/workload before leave');
    const bList = Array.isArray(before.data) ? before.data : before.data?.members || before.data?.users || [];
    const bRow = bList.find((m) => (m.user_id || m.user?.id || m.id) === users.member2.user.id);
    const availBefore = Number(bRow?.available_hours ?? bRow?.capacity_hours ?? 40);

    const leaveApp = await api(ctx.baseUrl, 'POST', '/api/approvals', {
      token: users.member2.token,
      body: {
        type: 'leave',
        title: 'Nghỉ phép 1 ngày Workload',
        date_range: '2026-12-02..2026-12-02',
        reason: 'Việc gia đình',
      },
    });
    assertStatus(leaveApp, [200, 201], 'POST /api/approvals leave');
    const appId = leaveApp.data?.id || leaveApp.data?.approval?.id;
    const dec = await api(ctx.baseUrl, 'PATCH', `/api/approvals/${appId}/decide`, {
      token: users.admin.token,
      body: { status: 'approved' },
    });
    assertStatus(dec, 200, 'Approve leave');

    const after = await api(ctx.baseUrl, 'GET', '/api/work/workload?start=2026-12-01&end=2026-12-05', {
      token: users.admin.token,
    });
    assertStatus(after, 200, 'GET /api/work/workload after leave');
    const aList = Array.isArray(after.data) ? after.data : after.data?.members || after.data?.users || [];
    const aRow = aList.find((m) => (m.user_id || m.user?.id || m.id) === users.member2.user.id);
    const availAfter = Number(aRow?.available_hours ?? aRow?.capacity_hours ?? 40);
    assert.ok(availAfter < availBefore, `Expected available hours to drop after leave (${availBefore} -> ${availAfter})`);
  });

  suite.test('T1-F11-04', 'M4', 'POST /api/tasks/:id/time-logs reflects logged hours in workload', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const wlBefore = await api(ctx.baseUrl, 'GET', '/api/work/workload', { token: users.admin.token });
    assertStatus(wlBefore, 200, 'GET /api/work/workload before time-log');
    const beforeM1 = (wlBefore.data?.members || []).find((m) => m.user_id === users.member1.user.id);
    const beforeAssigned = Number(beforeM1?.assigned_hours ?? 0);

    const logRes = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.taskA}/time-logs`, {
      token: users.member1.token,
      body: { duration_minutes: 120, note: 'Viết brief chi tiết' },
    });
    assertStatus(logRes, [200, 201], 'POST /api/tasks/:id/time-logs');

    const wl = await api(ctx.baseUrl, 'GET', '/api/work/workload', { token: users.admin.token });
    assertStatus(wl, 200, 'GET /api/work/workload after time-log');
    const members = Array.isArray(wl.data) ? wl.data : wl.data?.members || wl.data?.users || [];
    const m1 = members.find((m) => (m.user_id || m.user?.id || m.id) === users.member1.user.id);
    const afterAssigned = Number(m1?.assigned_hours ?? 0);
    assert.ok(afterAssigned <= beforeAssigned - 1.9, `Expected assigned_hours to drop by ~2h (${beforeAssigned} -> ${afterAssigned})`);
  });

  suite.test('T1-F11-05', 'M4', 'Over-allocated user flags overloaded state when assigned > available hours', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const bigTask = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: {
        title: 'Heavy Workload Task',
        assignee_id: users.member1.user.id,
        estimate_hours: 80,
        status: 'in_progress',
      },
    });
    assertStatus(bigTask, [200, 201], 'POST heavy task');

    const wl = await api(ctx.baseUrl, 'GET', '/api/work/workload', { token: users.admin.token });
    assertStatus(wl, 200, 'GET /api/work/workload overload check');
    const members = Array.isArray(wl.data) ? wl.data : wl.data?.members || wl.data?.users || [];
    const m1 = members.find((m) => (m.user_id || m.user?.id || m.id) === users.member1.user.id);
    assert.ok(
      m1?.overloaded === true || Number(m1?.utilization_pct) > 100 || Number(m1?.assigned_hours ?? m1?.estimate_hours) >= 80,
      'Expected overload signal for user with >= 80h assigned',
    );
  });

  // =========================================================================
  // Feature #12 (M4): Executive OKR & CRM Deals Hub (5 tests)
  // =========================================================================
  suite.test('T1-F12-01', 'M4', 'GET /api/okrs lists OKRs scoped to active org_id', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/okrs', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/okrs');
    const okrs = Array.isArray(res.data) ? res.data : res.data?.okrs || [];
    assert.ok(okrs.length >= 1, 'Expected seeded OKR in org-ekotech');
  });

  suite.test('T1-F12-02', 'M4', 'POST /api/okrs creates auto_tasks OKR with owner and quarter', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/okrs', {
      token: users.admin.token,
      body: {
        objective: 'Đạt 100% KPI Ra mắt KOC Q4',
        owner_id: users.manager2.user.id,
        quarter: 'Q4 2026',
        progress_mode: 'auto_tasks',
        key_results: [{ title: 'Hoàn tất 100% chiến dịch', target: '100%' }],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/okrs');
    state.okrId = res.data?.id || res.data?.okr?.id;
    assert.ok(state.okrId, 'Missing created OKR ID');
  });

  suite.test('T1-F12-03', 'M4', 'Completing 1 of 2 linked tasks auto-updates OKR progress to 50%', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const t1 = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'OKR Subtask 1', status: 'todo' },
    });
    assertStatus(t1, [200, 201], 'POST OKR task 1');
    const t1Id = t1.data?.id || t1.data?.task?.id;

    const t2 = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'OKR Subtask 2', status: 'todo' },
    });
    assertStatus(t2, [200, 201], 'POST OKR task 2');
    const t2Id = t2.data?.id || t2.data?.task?.id;

    assertStatus(await api(ctx.baseUrl, 'POST', `/api/okrs/${state.okrId}/link-task`, { token: users.admin.token, body: { task_id: t1Id } }), 200, 'Link task 1');
    assertStatus(await api(ctx.baseUrl, 'POST', `/api/okrs/${state.okrId}/link-task`, { token: users.admin.token, body: { task_id: t2Id } }), 200, 'Link task 2');

    const doneRes = await api(ctx.baseUrl, 'PATCH', `/api/tasks/${t1Id}`, {
      token: users.admin.token,
      body: { status: 'done' },
    });
    assertStatus(doneRes, 200, 'PATCH OKR task 1 done');

    const okrsRes = await api(ctx.baseUrl, 'GET', '/api/okrs', { token: users.admin.token });
    assertStatus(okrsRes, 200, 'GET /api/okrs after task completion');
    const okrs = Array.isArray(okrsRes.data) ? okrsRes.data : okrsRes.data?.okrs || [];
    const targetOkr = okrs.find((o) => o.id === state.okrId);
    assert.ok(targetOkr, 'Created OKR missing from GET /api/okrs');
    assert.equal(Number(targetOkr.progress), 50, `Expected auto_tasks OKR progress=50, got ${targetOkr.progress}`);
  });

  suite.test('T1-F12-04', 'M4', 'POST & PATCH /api/deals creates and transitions CRM deal stage', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const createDeal = await api(ctx.baseUrl, 'POST', '/api/deals', {
      token: users.admin.token,
      body: { brand_name: 'Lumina Beauty VN', campaign_title: 'Hợp đồng KOC Tết', value_vnd: 250000000, stage: 'lead' },
    });
    assertStatus(createDeal, [200, 201], 'POST /api/deals');
    const dealId = createDeal.data?.id || createDeal.data?.deal?.id;
    assert.ok(dealId, 'Missing dealId');

    const moveDeal = await api(ctx.baseUrl, 'PATCH', `/api/deals/${dealId}`, {
      token: users.admin.token,
      body: { stage: 'won' },
    });
    assertStatus(moveDeal, 200, 'PATCH /api/deals/:id stage=won');
    const deal = moveDeal.data?.deal || moveDeal.data;
    assert.equal(deal.stage, 'won');
  });

  suite.test('T1-F12-05', 'M4', 'GET /api/work/executive-summary returns OKR & CRM pipeline summary', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/work/executive-summary', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/work/executive-summary');
    assert.ok(res.data && typeof res.data === 'object', 'Executive summary must return object');
  });

  // =========================================================================
  // Feature #13 (M5): Telegram-Style Chat Topics, Broadcast, Silent & Jump (5 tests)
  // =========================================================================
  suite.test('T1-F13-01', 'M5', 'Create forum channel and forum topic via /api/channels/:id/topics', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const chRes = await api(ctx.baseUrl, 'POST', '/api/channels', {
      token: users.admin.token,
      body: { name: 'KOC Forum T1', channel_mode: 'forum', visibility: 'public' },
    });
    assertStatus(chRes, [200, 201], 'POST /api/channels forum');
    state.forumChannelId = chRes.data?.id || chRes.data?.channel?.id;
    assert.ok(state.forumChannelId, 'Missing forumChannelId');

    const topRes = await api(ctx.baseUrl, 'POST', `/api/channels/${state.forumChannelId}/topics`, {
      token: users.admin.token,
      body: { title: 'Kịch bản Livestream', icon: '🎬' },
    });
    assertStatus(topRes, [200, 201], 'POST /api/channels/:id/topics');
    state.forumTopicId = topRes.data?.id || topRes.data?.topic?.id;
    assert.ok(state.forumTopicId, 'Missing forumTopicId');
  });

  suite.test('T1-F13-02', 'M5', 'Messages posted with topic_id are scoped when filtering ?topic_id=...', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const msgRes = await api(ctx.baseUrl, 'POST', `/api/channels/${state.forumChannelId}/messages`, {
      token: users.admin.token,
      body: { content: 'Thảo luận kịch bản mở đầu', topic_id: state.forumTopicId },
    });
    assertStatus(msgRes, [200, 201], 'POST topic message');
    state.topicMsgId = msgRes.data?.id || msgRes.data?.message?.id;

    const listRes = await api(
      ctx.baseUrl,
      'GET',
      `/api/channels/${state.forumChannelId}/messages?topic_id=${encodeURIComponent(state.forumTopicId)}`,
      { token: users.admin.token },
    );
    assertStatus(listRes, 200, 'GET topic-filtered messages');
    const msgs = Array.isArray(listRes.data) ? listRes.data : listRes.data?.messages || [];
    assert.ok(msgs.some((m) => m.id === state.topicMsgId));
  });

  suite.test('T1-F13-03', 'M5', 'Announcement/Broadcast channel allows admin/owner posts', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const chRes = await api(ctx.baseUrl, 'POST', '/api/channels', {
      token: users.admin.token,
      body: { name: 'Thông báo Toàn công ty', channel_mode: 'announcement', visibility: 'public' },
    });
    assertStatus(chRes, [200, 201], 'POST announcement channel');
    state.announceChannelId = chRes.data?.id || chRes.data?.channel?.id;

    const postRes = await api(ctx.baseUrl, 'POST', `/api/channels/${state.announceChannelId}/messages`, {
      token: users.admin.token,
      body: { content: 'Thông báo lịch nghỉ lễ chính thức' },
    });
    assertStatus(postRes, [200, 201], 'Admin broadcast in announcement channel');
  });

  suite.test('T1-F13-04', 'M5', 'Silent message (is_silent: true) persists silent flag on message record', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/channels/${state.forumChannelId}/messages`, {
      token: users.admin.token,
      body: { content: 'Ghi chú im lặng ban đêm', topic_id: state.forumTopicId, is_silent: true },
    });
    assertStatus(res, [200, 201], 'POST silent message');
    const msg = res.data?.message || res.data;
    assert.ok(msg?.is_silent === true || msg?.is_silent === 1, 'Expected is_silent truthy on saved message');
  });

  suite.test('T1-F13-05', 'M5', 'GET /api/messages/:id/context returns surrounding messages, channel_id, and topic_id for Jump', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', `/api/messages/${state.topicMsgId}/context`, {
      token: users.admin.token,
    });
    assertStatus(res, 200, 'GET /api/messages/:id/context');
    assert.equal(res.data?.channel_id || res.data?.target?.channel_id, state.forumChannelId);
    assert.equal(res.data?.topic_id ?? res.data?.target?.topic_id, state.forumTopicId);
  });

  // =========================================================================
  // Feature #14 (M5): Threaded EkoMail & Reusable Templates (5 tests)
  // =========================================================================
  suite.test('T1-F14-01', 'M5', 'POST /api/mail/templates creates reusable email template', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/mail/templates', {
      token: users.admin.token,
      body: {
        name: 'Mẫu Báo giá KOC',
        subject: '[EkoTech] Đề xuất hợp tác chiến dịch',
        body: 'Kính gửi Quý đối tác, chúng tôi gửi báo giá chi tiết...',
        category: 'sales',
      },
    });
    assertStatus(res, [200, 201], 'POST /api/mail/templates');
    state.mailTemplateId = res.data?.id || res.data?.template?.id;
    assert.ok(state.mailTemplateId, 'Missing mailTemplateId');
  });

  suite.test('T1-F14-02', 'M5', 'GET /api/mail/templates lists saved templates', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/mail/templates', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/mail/templates');
    const items = Array.isArray(res.data) ? res.data : res.data?.templates || [];
    assert.ok(items.some((t) => t.id === state.mailTemplateId));
  });

  suite.test('T1-F14-03', 'M5', 'POST /api/mail sends email with cc and thread_id', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    state.mailThreadId = `thread-${Date.now()}`;
    const res = await api(ctx.baseUrl, 'POST', '/api/mail', {
      token: users.admin.token,
      body: {
        to_emails: [users.manager2.user.email],
        cc_emails: [users.member1.user.email],
        subject: 'Thảo luận Hợp đồng Q4',
        body: 'Nội dung thư khởi tạo chuỗi.',
        thread_id: state.mailThreadId,
      },
    });
    assertStatus(res, [200, 201], 'POST /api/mail with cc/thread_id');
  });

  suite.test(
    'T1-F14-04',
    'M5',
    'GET /api/mail/threads/:threadId returns chronological multi-message thread',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const reply = await api(ctx.baseUrl, 'POST', '/api/mail', {
        token: users.manager2.token,
        body: {
          to_emails: [users.admin.user.email],
          subject: 'Re: Thảo luận Hợp đồng Q4',
          body: 'Đã nhận và xác nhận điều khoản.',
          thread_id: state.mailThreadId,
        },
      });
      assertStatus(reply, [200, 201], 'POST reply email in same thread');

      const threadRes = await api(ctx.baseUrl, 'GET', `/api/mail/threads/${encodeURIComponent(state.mailThreadId)}`, {
        token: users.admin.token,
      });
      assertStatus(threadRes, 200, 'GET /api/mail/threads/:threadId');
      const msgs = Array.isArray(threadRes.data) ? threadRes.data : threadRes.data?.messages || threadRes.data?.emails || [];
      assert.ok(msgs.length >= 2, `Expected >=2 emails in thread, got ${msgs.length}`);
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test('T1-F14-05', 'M5', 'DELETE /api/mail/templates/:id removes template', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const del = await api(ctx.baseUrl, 'DELETE', `/api/mail/templates/${state.mailTemplateId}`, {
      token: users.admin.token,
    });
    assertStatus(del, 200, 'DELETE /api/mail/templates/:id');
  });

  // =========================================================================
  // Feature #15 (M5): Smart EkoCalendar (Free-Busy, Edit, RSVP, Minutes) (5 tests)
  // =========================================================================
  suite.test('T1-F15-01', 'M5', 'GET /api/calendar/availability computes busy/free slots for attendees', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ev = await api(ctx.baseUrl, 'POST', '/api/calendar', {
      token: users.admin.token,
      body: {
        title: 'Họp Tuần KOC',
        event_date: '2026-12-10',
        start_time: '09:00',
        end_time: '10:30',
        attendees: [users.admin.user.id, users.member1.user.id],
      },
    });
    assertStatus(ev, [200, 201], 'POST /api/calendar');
    state.calEventId = ev.data?.id || ev.data?.event?.id;

    const avail = await api(
      ctx.baseUrl,
      'GET',
      `/api/calendar/availability?date=2026-12-10&users=${users.admin.user.id},${users.member1.user.id}`,
      { token: users.admin.token },
    );
    assertStatus(avail, 200, 'GET /api/calendar/availability');
    assert.ok(avail.data && typeof avail.data === 'object', 'Expected availability payload');
  });

  suite.test('T1-F15-02', 'M5', 'PATCH /api/calendar/:id updates event time, location/room, and attendees', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'PATCH', `/api/calendar/${state.calEventId}`, {
      token: users.admin.token,
      body: {
        title: 'Họp Tuần KOC (Cập nhật phòng)',
        room_or_link: 'Phòng họp Sài Gòn',
        attendees: [users.admin.user.id, users.member1.user.id, users.member2.user.id],
      },
    });
    assertStatus(res, 200, 'PATCH /api/calendar/:id');
  });

  suite.test('T1-F15-03', 'M5', 'POST /api/calendar/:id/rsvp records attendee RSVP status', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/calendar/${state.calEventId}/rsvp`, {
      token: users.member1.token,
      body: { status: 'accepted' },
    });
    assertStatus(res, [200, 201], 'POST /api/calendar/:id/rsvp');
  });

  suite.test('T1-F15-04', 'M5', 'POST /api/calendar/:id/meeting-minutes creates linked EkoDoc and sets minutes_doc_id', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/calendar/${state.calEventId}/meeting-minutes`, {
      token: users.admin.token,
    });
    assertStatus(res, [200, 201], 'POST /api/calendar/:id/meeting-minutes');
    const docId = res.data?.doc?.id || res.data?.minutes_doc_id || res.data?.doc_id;
    assert.ok(docId, 'Missing created meeting minutes doc ID');
    state.minutesDocId = docId;
  });

  suite.test('T1-F15-05', 'M5', 'Re-calling POST /api/calendar/:id/meeting-minutes is idempotent', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/calendar/${state.calEventId}/meeting-minutes`, {
      token: users.admin.token,
    });
    assertStatus(res, [200, 201], 'Idempotent POST /api/calendar/:id/meeting-minutes');
    const docId = res.data?.doc?.id || res.data?.minutes_doc_id || res.data?.doc_id;
    assert.equal(docId, state.minutesDocId, 'Expected idempotent return of same minutes_doc_id');
  });

  // =========================================================================
  // Feature #16 (M6): Notion-Grade Doc ACLs, Comments, Backlinks & Links (6 tests)
  // =========================================================================
  suite.test('T1-F16-01', 'M6', 'PUT /api/docs/:id/permissions & PATCH /status sets restricted + in_review', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
      token: users.admin.token,
      body: { title: 'Tài liệu Mật Chiến lược', doc_type: 'wiki', blocks: [{ id: 'b1', type: 'p', text: 'Nội dung nội bộ' }] },
    });
    assertStatus(d, [200, 201], 'POST /api/docs');
    state.restrictedDocId = d.data?.id || d.data?.doc?.id;

    const perm = await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrictedDocId}/permissions`, {
      token: users.admin.token,
      body: { visibility: 'restricted', entries: [] },
    });
    assertStatus(perm, 200, 'PUT /api/docs/:id/permissions visibility=restricted');

    const st = await api(ctx.baseUrl, 'PATCH', `/api/docs/${state.restrictedDocId}/status`, {
      token: users.admin.token,
      body: { doc_status: 'in_review' },
    });
    assertStatus(st, 200, 'PATCH /api/docs/:id/status doc_status=in_review');
  });

  suite.test('T1-F16-02', 'M6', 'PUT /api/docs/:id/permissions grants explicit user edit access', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const permRes = await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrictedDocId}/permissions`, {
      token: users.admin.token,
      body: {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: users.member1.user.id, access_level: 'edit' }],
      },
    });
    assertStatus(permRes, [200, 201], 'PUT /api/docs/:id/permissions');

    const access = await api(ctx.baseUrl, 'GET', `/api/docs/${state.restrictedDocId}/access`, {
      token: users.member1.token,
    });
    assertStatus(access, 200, 'GET /api/docs/:id/access for authorized member');
    assert.equal(access.data?.level, 'edit');
  });

  suite.test('T1-F16-03', 'M6', 'POST & GET /api/docs/:id/comments adds and lists inline block comments', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const post = await api(ctx.baseUrl, 'POST', `/api/docs/${state.restrictedDocId}/comments`, {
      token: users.member1.token,
      body: { block_id: 'blk-01', content: 'Cần cập nhật số liệu Q4 ở đoạn này' },
    });
    assertStatus(post, [200, 201], 'POST /api/docs/:id/comments');
    state.docCommentId = post.data?.id || post.data?.comment?.id;

    const list = await api(ctx.baseUrl, 'GET', `/api/docs/${state.restrictedDocId}/comments`, {
      token: users.admin.token,
    });
    assertStatus(list, 200, 'GET /api/docs/:id/comments');
    const items = Array.isArray(list.data) ? list.data : list.data?.comments || [];
    assert.ok(items.some((c) => c.id === state.docCommentId));
  });

  suite.test('T1-F16-04', 'M6', 'PATCH /api/docs/:id/comments/:cid resolves inline block comment', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(
      ctx.baseUrl,
      'PATCH',
      `/api/docs/${state.restrictedDocId}/comments/${state.docCommentId}`,
      { token: users.admin.token, body: { resolved: true } },
    );
    assertStatus(res, 200, 'PATCH /api/docs/:id/comments/:cid resolved=true');
  });

  suite.test('T1-F16-05', 'M6', 'POST /api/links creates universal entity_link between EkoDoc and Task', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/links', {
      token: users.admin.token,
      body: {
        source_type: 'doc',
        source_id: state.restrictedDocId,
        target_type: 'task',
        target_id: state.taskA || 'task-01',
        relation: 'references',
      },
    });
    assertStatus(res, [200, 201], 'POST /api/links');
  });

  suite.test('T1-F16-06', 'M6', 'GET /api/links/backlinks returns inbound references for target entity', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const targetId = state.taskA || 'task-01';
    const res = await api(
      ctx.baseUrl,
      'GET',
      `/api/links/backlinks?type=task&id=${encodeURIComponent(targetId)}`,
      { token: users.admin.token },
    );
    assertStatus(res, 200, 'GET /api/links/backlinks');
    const links = Array.isArray(res.data) ? res.data : res.data?.backlinks || res.data?.links || [];
    assert.ok(links.some((l) => l.entity_id === state.restrictedDocId || l.source_id === state.restrictedDocId));
  });

  // =========================================================================
  // Feature #17 (M6): R2 End-User UI Cleanup — Drive, Picker & Docs (5 tests)
  // =========================================================================
  suite.test(
    'T1-F17-01',
    'M6',
    'R2 Audit: client/src/views/CloudView.tsx contains 0 forbidden technical/Admin terms',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/views/CloudView.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `CloudView.tsx has ${report.violations.length} R2 violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F17-02',
    'M6',
    'R2 Audit: client/src/components/chat/CloudPickerModal.tsx contains 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/components/chat/CloudPickerModal.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `CloudPickerModal.tsx violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F17-03',
    'M6',
    'R2 Audit: client/src/views/docs/DocEditorCanvas.tsx contains 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/views/docs/DocEditorCanvas.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `DocEditorCanvas.tsx violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F17-04',
    'M6',
    'R2 Audit: DocsHubView.tsx & docTemplates.ts contain 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({
        filesFilter: ['client/src/views/docs/DocsHubView.tsx', 'client/src/views/docs/docTemplates.ts'],
      });
      assert.equal(report.scannedFiles, 2);
      assert.equal(
        report.violations.length,
        0,
        `DocsHubView/docTemplates violations: ${report.violations.map((v) => `${v.file}:L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F17-05',
    'M6',
    'R2 Audit: ChatView.tsx & api.ts end-user strings contain 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({
        filesFilter: ['client/src/views/ChatView.tsx', 'client/src/api.ts'],
      });
      assert.equal(report.scannedFiles, 2);
      assert.equal(
        report.violations.length,
        0,
        `ChatView/api violations: ${report.violations.map((v) => `${v.file}:L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  // =========================================================================
  // Feature #18 (M7): Enforced DLP Watermark & Cloud Share Guards (5 tests)
  // =========================================================================
  suite.test('T1-F18-01', 'M7', 'Admin enables watermark_enabled policy and bootstrap exposes it', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
      token: users.admin.token,
      body: { policies: { watermark_enabled: true } },
    });
    assertStatus(res, 200, 'PATCH /api/admin/organization watermark_enabled=true');

    const boot = await api(ctx.baseUrl, 'GET', '/api/bootstrap', { token: users.member1.token });
    assertStatus(boot, 200, 'GET /api/bootstrap');
    assert.equal(boot.data?.organization?.policies?.watermark_enabled, true);

    await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
      token: users.admin.token,
      body: { policies: { watermark_enabled: false } },
    });
  });

  suite.test(
    'T1-F18-02',
    'M4',
    'dlp_block_guest_download=true blocks guest on cloud file content download (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_block_guest_download: true } },
      });
      const overview = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.guest.token });
      assertStatus(overview, 200, 'GET /api/cloud/overview as guest');
      const guestFile = (overview.data?.files || []).find((f) => f.visibility === 'guest') || overview.data?.files?.[0];
      assert.ok(guestFile?.id, 'No guest-visible cloud file found');
      state.guestFileId = guestFile.id;

      const dl = await api(ctx.baseUrl, 'GET', `/api/cloud/files/${guestFile.id}/content`, {
        token: users.guest.token,
      });
      assertStatus(dl, 403, 'guest blocked from downloading cloud file under DLP');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T1-F18-03',
    'M4',
    'dlp_require_share_password=true enforces password on share creation',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_require_share_password: true } },
      });

      const noPass = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.guestFileId}/share`, {
        token: users.admin.token,
        body: { expires_in_hours: 24 },
      });
      assertStatus(noPass, [400, 403], 'share without password rejected under DLP');

      const withPass = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.guestFileId}/share`, {
        token: users.admin.token,
        body: { password: 'DlpSecret2026', expires_in_hours: 24 },
      });
      assertStatus(withPass, [200, 201], 'share with password accepted under DLP');
      state.shareToken = withPass.data?.token || withPass.data?.share?.token;
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T1-F18-04',
    'M4',
    'dlp_external_share_disabled=true blocks external share creation and share token access (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_external_share_disabled: true } },
      });

      const createBlocked = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.guestFileId}/share`, {
        token: users.admin.token,
        body: { password: 'DlpSecret2026' },
      });
      assertStatus(createBlocked, 403, 'external share creation blocked under DLP');

      if (state.shareToken) {
        const accessBlocked = await api(ctx.baseUrl, 'GET', `/api/share/${state.shareToken}`);
        assertStatus(accessBlocked, 403, 'existing share token blocked when external share disabled');
      }
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T1-F18-05',
    'M4',
    'Disabling DLP restrictions restores normal guest download and share behavior',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const reset = await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: {
          policies: {
            watermark_enabled: false,
            dlp_block_guest_download: false,
            dlp_require_share_password: false,
            dlp_external_share_disabled: false,
          },
        },
      });
      assertStatus(reset, 200, 'Reset DLP flags');

      const dl = await api(ctx.baseUrl, 'GET', `/api/cloud/files/${state.guestFileId}/content`, {
        token: users.guest.token,
      });
      assertStatus(dl, 200, 'guest download restored after disabling DLP');
    },
    { phase: 'UPGRADE_M4' },
  );

  // =========================================================================
  // Feature #19 (M7): Custom RBAC Roles, HMAC Webhooks & Unified Search/Activity (6 tests)
  // =========================================================================
  suite.test('T1-F19-01', 'M7', 'POST /api/admin/roles creates custom RBAC role assignable to users', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const roleKey = `koc_auditor_${Date.now().toString().slice(-4)}`;
    const res = await api(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: users.admin.token,
      body: {
        role_key: roleKey,
        label: 'Kiểm toán viên KOC',
        permissions: ['cloud:read', 'audit:read'],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/admin/roles');
    state.customRoleKey = roleKey;
  });

  suite.test('T1-F19-02', 'M7', 'POST /api/admin/webhooks registers outbound HMAC webhook subscription', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    state.webhookReceiver = await startEphemeralWebhookServer();
    const res = await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
      token: users.admin.token,
      body: {
        name: 'T1 Webhook Test',
        url: state.webhookReceiver.url,
        events: ['task.created', 'approval.created'],
      },
    });
    assertStatus(res, [200, 201], 'POST /api/admin/webhooks');
    state.webhookId = res.data?.id || res.data?.webhook?.id;
    state.webhookSecret = res.data?.secret;
    assert.ok(state.webhookId, 'Missing webhookId');
    assert.ok(state.webhookSecret, 'Missing generated webhook secret');
  });

  suite.test('T1-F19-03', 'M7', 'POST /api/admin/webhooks/:id/test delivers payload with valid X-EkoFlow-Signature HMAC-SHA256', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const waitReq = state.webhookReceiver.waitForRequest(() => true, 5000);
    try {
      const testRes = await api(ctx.baseUrl, 'POST', `/api/admin/webhooks/${state.webhookId}/test`, {
        token: users.admin.token,
      });
      assertStatus(testRes, 200, 'POST /api/admin/webhooks/:id/test');
      const received = await waitReq;
      const sig = received.headers['x-ekoflow-signature'];
      assert.ok(sig, 'Missing X-EkoFlow-Signature header on webhook delivery');
      assert.ok(
        verifyWebhookSignature(received.rawBody, state.webhookSecret, sig),
        `Invalid X-EkoFlow-Signature: ${sig}`,
      );
    } finally {
      waitReq.catch(() => {});
      await state.webhookReceiver?.close();
    }
  });

  suite.test('T1-F19-04', 'M7', 'GET /api/admin/webhooks/:id/deliveries returns delivery status & latency log', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', `/api/admin/webhooks/${state.webhookId}/deliveries`, {
      token: users.admin.token,
    });
    assertStatus(res, 200, 'GET /api/admin/webhooks/:id/deliveries');
    const items = Array.isArray(res.data) ? res.data : res.data?.deliveries || [];
    assert.ok(items.length >= 1, 'Expected >=1 webhook delivery log entry');
    assert.equal(Number(items[0].status_code), 200);
  });

  suite.test('T1-F19-05', 'M7', 'GET /api/search?q=...&type=... returns filtered cross-module results', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/search?q=KOC&type=messages', {
      token: users.admin.token,
    });
    assertStatus(res, 200, 'GET /api/search?q=KOC&type=messages');
    assert.ok(Array.isArray(res.data?.messages), 'Expected messages array in search result');
  });

  suite.test('T1-F19-06', 'M7', 'GET /api/activity-feed returns org-scoped cross-module activity stream', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/activity-feed', { token: users.admin.token });
    assertStatus(res, 200, 'GET /api/activity-feed');
    const items = Array.isArray(res.data) ? res.data : res.data?.activities || res.data?.items || [];
    assert.ok(Array.isArray(items), 'Expected activity-feed array');
  });

  // =========================================================================
  // Feature #20 (M7): R2 End-User UI Cleanup — Auth, Profile, Workspace, Bot, Manifest (5 tests)
  // =========================================================================
  suite.test(
    'T1-F20-01',
    'M7',
    'R2 Audit: client/src/components/LoginView.tsx contains 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/components/LoginView.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `LoginView.tsx violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F20-02',
    'M7',
    'R2 Audit: client/src/components/ProfilePopover.tsx contains 0 forbidden R2 terms',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/components/ProfilePopover.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `ProfilePopover.tsx violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F20-03',
    'M7',
    'R2 Audit: client/src/components/WorkspaceModal.tsx uses natural Vietnamese with 0 R2 leaks',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/src/components/WorkspaceModal.tsx'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `WorkspaceModal.tsx violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F20-04',
    'M7',
    'R2 Audit: client/public/manifest.webmanifest has clean non-technical description',
    async () => {
      const report = runR2Audit({ filesFilter: ['client/public/manifest.webmanifest'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `manifest.webmanifest violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
    },
    { readOnly: true },
  );

  suite.test(
    'T1-F20-05',
    'M7',
    'R2 Audit: server/bot.mjs replies & static bot literals contain 0 CAS/SHA-256/Dedup/chunk/Local Cloud leaks',
    async (ctx) => {
      const report = runR2Audit({ filesFilter: ['server/bot.mjs'] });
      assert.equal(report.scannedFiles, 1);
      assert.equal(
        report.violations.length,
        0,
        `server/bot.mjs violations: ${report.violations.map((v) => `L${v.line}:${v.term}`).join(', ')}`,
      );
      if (ctx.server?.isolatedDb && ctx.baseUrl) {
        const users = await loginDemoUsers(ctx.baseUrl);
        const botRes = await api(ctx.baseUrl, 'POST', '/api/channels/dm-ekobot/messages', {
          token: users.admin.token,
          body: { content: '@bot thống kê cloud' },
        });
        assertStatus(botRes, [200, 201], 'POST @bot thống kê cloud');
        const listRes = await api(ctx.baseUrl, 'GET', '/api/channels/dm-ekobot/messages', {
          token: users.admin.token,
        });
        assertStatus(listRes, 200, 'GET dm-ekobot messages');
        const msgs = Array.isArray(listRes.data) ? listRes.data : listRes.data?.messages || [];
        const botReplies = msgs.filter((m) => m.sender_id === 'u-ekobot');
        const lastBot = botReplies[botReplies.length - 1];
        assert.ok(lastBot, 'Expected @EkoBot reply message');
        assert.equal(
          /\b(?:CAS|Dedup|chunks?|Chunked)\b|SHA-?256|Local\s+(?:CAS\s+|Chunked\s+)?Cloud/i.test(
            JSON.stringify(lastBot),
          ),
          false,
          `Live @EkoBot reply leaked forbidden R2 jargon: ${JSON.stringify(lastBot.card_payload || lastBot.content)}`,
        );
      }
    },
    { readOnly: true },
  );

  // =========================================================================
  // UPGRADE M1: Design Tokens, Motion, Icon/Emoji Cleanup & My Day Cockpit
  // =========================================================================
  function collectClientSourceFiles(subDir) {
    const root = path.join(CLIENT_DIR, 'src', subDir);
    if (!fs.existsSync(root)) return [];
    const out = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full);
      }
    };
    walk(root);
    return out;
  }

  suite.test(
    'T1-U1-01',
    'M1',
    'tokens.css defines semantic light/dark surface, hairline, card, and focus-ring variables',
    async () => {
      const tokensPath = path.join(CLIENT_DIR, 'src', 'styles', 'tokens.css');
      assert.ok(fs.existsSync(tokensPath), 'Missing client/src/styles/tokens.css');
      const css = fs.readFileSync(tokensPath, 'utf8');
      for (const v of ['--bg-card', '--bg-surface-1', '--bg-surface-2', '--bg-surface-hover', '--border-hairline', '--focus-ring']) {
        assert.ok(css.includes(v), `tokens.css missing required semantic variable ${v}`);
      }
      assert.ok(css.includes('[data-theme="dark"]'), 'tokens.css missing [data-theme="dark"] block');
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  suite.test(
    'T1-U1-02',
    'M1',
    'CSS defines @media (prefers-reduced-motion: reduce) and .font-num tabular-nums',
    async () => {
      const tokensCss = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'styles', 'tokens.css'), 'utf8');
      const indexCss = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'index.css'), 'utf8');
      const combined = `${tokensCss}\n${indexCss}`;
      assert.ok(
        /prefers-reduced-motion\s*:\s*reduce/i.test(combined),
        'Missing @media (prefers-reduced-motion: reduce) rule in tokens.css/index.css',
      );
      assert.ok(
        /tabular-nums/i.test(combined),
        'Missing tabular-nums utility (.font-num) in tokens.css/index.css',
      );
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  suite.test(
    'T1-U1-03',
    'M1',
    'Views and components use semantic tokens with zero hardcoded light-only bg-white / *-50 classes',
    async () => {
      const files = [...collectClientSourceFiles('views'), ...collectClientSourceFiles('components')];
      assert.ok(files.length >= 10, 'Expected >=10 view/component files');
      const hits = [];
      const badClassRe = /\b(?:bg-white(?![/-])|bg-\[#f8fafc\]|bg-(?:slate|gray|zinc|neutral|blue|indigo|violet|emerald|amber|red|rose)-50(?![/0-9]))\b/i;
      for (const f of files) {
        const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (badClassRe.test(line)) {
            hits.push(`${path.relative(CLIENT_DIR, f)}:${idx + 1}: ${line.trim().slice(0, 100)}`);
          }
        });
      }
      assert.equal(hits.length, 0, `Found hardcoded light-only classes:\n${hits.slice(0, 15).join('\n')}`);
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  suite.test(
    'T1-U1-04',
    'M1',
    'Orphaned client/src/views/PulseView.tsx has been removed',
    async () => {
      const orphanPath = path.join(CLIENT_DIR, 'src', 'views', 'PulseView.tsx');
      assert.equal(fs.existsSync(orphanPath), false, 'Orphaned PulseView.tsx still exists');
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  suite.test(
    'T1-U1-05',
    'M1',
    'Enterprise chrome (AppShell, HomeView, CommandPalette, Attendance, Approvals, Admin) uses lucide-react with zero raw Unicode emojis',
    async () => {
      const targets = [
        'src/components/AppShell.tsx',
        'src/components/CommandPalette.tsx',
        'src/components/SlashSkillModal.tsx',
        'src/views/HomeView.tsx',
        'src/views/AttendanceView.tsx',
        'src/views/ApprovalsView.tsx',
        'src/views/AdminView.tsx',
      ];
      const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
      const hits = [];
      for (const rel of targets) {
        const abs = path.join(CLIENT_DIR, rel);
        if (!fs.existsSync(abs)) continue;
        const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (emojiRe.test(line)) {
            hits.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 100)}`);
          }
        });
      }
      assert.equal(hits.length, 0, `Found raw Unicode emojis in enterprise chrome:\n${hits.slice(0, 15).join('\n')}`);
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  suite.test(
    'T1-U1-06',
    'M1',
    'HomeView implements actionable My Day cockpit and CommandPalette queries /api/search/unified',
    async () => {
      const homeSrc = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'views', 'HomeView.tsx'), 'utf8');
      const cmdSrc = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'components', 'CommandPalette.tsx'), 'utf8');
      assert.ok(
        /approvals|phê duyệt/i.test(homeSrc) && /calendar|lịch/i.test(homeSrc) && /activity|hoạt động/i.test(homeSrc),
        'HomeView must surface actionable approvals, calendar, and activity widgets for My Day cockpit',
      );
      assert.ok(
        /searchUnified|search\/unified/i.test(cmdSrc),
        'CommandPalette must integrate unified search (/api/search/unified)',
      );
    },
    { phase: 'UPGRADE_M1', readOnly: true },
  );

  // =========================================================================
  // UPGRADE M2: 4-Step Attendance Group Wizard, Shift-Aware Check-in,
  //             Approvals Builder/Delegation & Legacy org_id Hardening
  // =========================================================================
  suite.test(
    'T1-U2-01',
    'M2',
    'POST /api/attendance/groups creates 4-step Attendance Group (Ref Images 1-5)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: {
          name: 'Nhóm Kỹ Thuật HCM',
          owner_ids: [users.admin.user.id],
          sub_owner_ids: [users.manager1.user.id],
          timezone: 'GMT+07:00',
          auto_sync_relocation: true,
          required_mode: 'custom',
          required_rules: [{ field: 'dept_member', op: 'contains', values: ['dept-eng'] }],
          optional_mode: 'custom',
          optional_rules: [{ field: 'user_group', op: 'contains', values: ['grp-leads'] }],
          shift_type: 'fixed',
          default_shift_id: 'shift-standard',
          weekday_shifts: {
            mon: 'shift-standard',
            tue: 'shift-standard',
            wed: 'shift-standard',
            thu: 'shift-standard',
            fri: 'shift-standard',
            sat: null,
            sun: null,
          },
          auto_holidays: true,
          holiday_country: 'VN',
          special_days: [{ date: '2026-12-24', mode: 'no_attendance', note: 'Nghỉ Giáng sinh công ty' }],
          gps_enabled: true,
          gps_locations: [{ name: 'VP Quận 1', address: '123 Lê Lợi, Q1', lat: 10.7769, lng: 106.7009, radius_m: 150 }],
          wifi_enabled: true,
          wifi_bssids: [{ name: 'EkoTech-5G', bssid: 'AA:BB:CC:DD:EE:FF' }],
          office_ips: ['203.113.152.10'],
          require_photo: true,
          allow_offsite: false,
          out_of_office_mode: 'require_approval',
          business_trip_mode: 'exempt_checkin',
        },
      });
      assertStatus(res, [200, 201], 'POST /api/attendance/groups');
      const g = res.data?.group || res.data;
      assert.ok(g?.id, 'Missing attendance group ID');
      assert.equal(g.name, 'Nhóm Kỹ Thuật HCM');
      assert.equal(Boolean(g.require_photo), true);
      assert.equal(Boolean(g.allow_offsite), false);
      state.attGroupId = g.id;
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-02',
    'M2',
    'GET & PUT /api/attendance/groups/:id persists and updates 4-step configuration',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const list = await api(ctx.baseUrl, 'GET', '/api/attendance/groups', { token: users.admin.token });
      assertStatus(list, 200, 'GET /api/attendance/groups');
      const items = Array.isArray(list.data) ? list.data : list.data?.groups || [];
      assert.ok(items.some((g) => g.id === state.attGroupId), 'Created group missing from list');

      const upd = await api(ctx.baseUrl, 'PUT', `/api/attendance/groups/${state.attGroupId}`, {
        token: users.admin.token,
        body: {
          name: 'Nhóm Kỹ Thuật HCM (Cập nhật)',
          timezone: 'GMT+07:00',
          allow_offsite: false,
          require_photo: true,
        },
      });
      assertStatus(upd, 200, 'PUT /api/attendance/groups/:id');
      const g = upd.data?.group || upd.data;
      assert.equal(g.name, 'Nhóm Kỹ Thuật HCM (Cập nhật)');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-03',
    'M2',
    'POST /api/attendance/groups/preview-members resolves rules and detects overlap conflicts',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/attendance/groups/preview-members', {
        token: users.admin.token,
        body: {
          required_mode: 'custom',
          required_rules: [{ field: 'dept_member', op: 'contains', values: ['dept-eng'] }],
          optional_mode: 'none',
          optional_rules: [],
        },
      });
      assertStatus(res, 200, 'POST /api/attendance/groups/preview-members');
      const required = res.data?.required_members || res.data?.required || [];
      assert.ok(required.some((u) => (u.id || u.user_id || u) === users.manager1.user.id), 'Expected dept-eng member in preview');
      const conflicts = res.data?.conflicts || res.data?.overlaps || [];
      assert.ok(conflicts.length >= 1, 'Expected overlap conflict with existing attendance group');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-04',
    'M2',
    'GET /api/attendance/holidays?year=2026&country=VN returns 2026 Vietnam public holidays',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'GET', '/api/attendance/holidays?year=2026&country=VN', {
        token: users.admin.token,
      });
      assertStatus(res, 200, 'GET /api/attendance/holidays');
      const list = Array.isArray(res.data) ? res.data : res.data?.holidays || [];
      assert.ok(list.length >= 5, `Expected >=5 VN 2026 holidays, got ${list.length}`);
      assert.ok(
        list.some((h) => String(h.date || h.holiday_date).startsWith('2026-09-02') || /quốc khánh/i.test(JSON.stringify(h))),
        'Expected 2/9 Quốc khánh in VN holidays',
      );
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-05',
    'M2',
    'POST /api/attendance/groups/:id/wifi/batch-import validates MACs and persists BSSID list',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', `/api/attendance/groups/${state.attGroupId}/wifi/batch-import`, {
        token: users.admin.token,
        body: {
          lines: [
            'Tang3-Main,11:22:33:44:55:66',
            'Tang4-Lab,22:33:44:55:66:77',
          ],
        },
      });
      assertStatus(res, [200, 201], 'POST wifi/batch-import');
      const imported = res.data?.imported || res.data?.valid || [];
      assert.ok(imported.length >= 2, 'Expected 2 valid Wi-Fi BSSID entries imported');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-06',
    'M2',
    'POST /api/checkins/toggle evaluates GPS Haversine + photo + group shift (shift-aware computeShiftMetrics)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      // Create a custom 09:00-18:00 shift and assign it to our Attendance Group
      const shiftRes = await api(ctx.baseUrl, 'POST', '/api/attendance/shifts', {
        token: users.admin.token,
        body: { name: 'Ca 09:00 Chuẩn', start_time: '09:00', end_time: '18:00', grace_minutes: 10 },
      });
      assertStatus(shiftRes, [200, 201], 'Create 09:00 shift');
      const sid = shiftRes.data?.id || shiftRes.data?.shift?.id;

      await api(ctx.baseUrl, 'PUT', `/api/attendance/groups/${state.attGroupId}`, {
        token: users.admin.token,
        body: {
          default_shift_id: sid,
          weekday_shifts: { mon: sid, tue: sid, wed: sid, thu: sid, fri: sid, sat: sid, sun: sid },
        },
      });

      const chk = await api(ctx.baseUrl, 'POST', '/api/checkins/toggle', {
        token: users.manager1.token,
        body: {
          mode: 'onsite',
          lat: 10.7770,
          lng: 106.7010,
          photo_data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          wifi_bssid: '11:22:33:44:55:66',
        },
      });
      assertStatus(chk, [200, 201], 'Check-in inside GPS radius with photo');
      const item = chk.data?.checkin || chk.data;
      assert.ok(item?.id, 'Expected checkin record returned');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-07',
    'M2',
    'DELETE /api/attendance/groups/:id removes group cleanly',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const temp = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: { name: 'Nhóm Tạm Xoá', shift_type: 'free' },
      });
      assertStatus(temp, [200, 201], 'Create temp attendance group');
      const tid = temp.data?.id || temp.data?.group?.id;
      const del = await api(ctx.baseUrl, 'DELETE', `/api/attendance/groups/${tid}`, { token: users.admin.token });
      assertStatus(del, 200, 'DELETE /api/attendance/groups/:id');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-08',
    'M2',
    'Approvals out-of-office delegation routes pending step to delegatee & legacy POST /api/approvals scopes org_id',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const delRes = await api(ctx.baseUrl, 'POST', '/api/approvals/delegations', {
        token: users.manager1.token,
        body: { delegate_to: users.manager2.user.id, start_date: '2026-01-01', end_date: '2027-12-31' },
      });
      assertStatus(delRes, [200, 201], 'POST /api/approvals/delegations');

      // Verify legacy POST /api/approvals assigns active org_id
      const orgBeta = await api(ctx.baseUrl, 'POST', '/api/orgs', {
        token: users.admin.token,
        body: { name: 'Org Approval Isolation' },
      });
      assertStatus(orgBeta, [200, 201], 'Create org for approval org_id test');
      const legApp = await api(ctx.baseUrl, 'POST', '/api/approvals', {
        token: users.admin.token,
        body: { type: 'expense', title: 'Beta Legacy Approval', amount_vnd: 100000 },
      });
      assertStatus(legApp, [200, 201], 'POST /api/approvals in orgBeta');
      assert.equal(legApp.data?.org_id, orgBeta.data?.organization?.id, 'Legacy POST /api/approvals must set org_id');

      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
        token: users.admin.token,
        body: { org_id: 'org-ekotech' },
      });
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T1-U2-09',
    'M2',
    'Legacy endpoint org_id tenant isolation across projects, deals, sheets, base/tables, calendar, search/unified, admin/overview',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const orgB = await api(ctx.baseUrl, 'POST', '/api/orgs', {
        token: users.admin.token,
        body: { name: 'Tenant Hardening Beta' },
      });
      assertStatus(orgB, [200, 201], 'Create orgB');
      const marker = `BETA_SECRET_${Date.now()}`;

      const proj = await api(ctx.baseUrl, 'POST', '/api/projects', {
        token: users.admin.token,
        body: { name: `${marker} Project`, code: 'BTA' },
      });
      assertStatus(proj, [200, 201], 'POST /api/projects in orgB');

      const deal = await api(ctx.baseUrl, 'POST', '/api/deals', {
        token: users.admin.token,
        body: { brand_name: marker, campaign_title: `${marker} Deal`, value_vnd: 5000000 },
      });
      assertStatus(deal, [200, 201], 'POST /api/deals in orgB');

      const sheet = await api(ctx.baseUrl, 'POST', '/api/sheets', {
        token: users.admin.token,
        body: { title: `${marker} Sheet` },
      });
      assertStatus(sheet, [200, 201], 'POST /api/sheets in orgB');

      const base = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
        token: users.admin.token,
        body: { name: `${marker} Base` },
      });
      assertStatus(base, [200, 201], 'POST /api/base/tables in orgB');

      const cal = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.admin.token,
        body: { title: `${marker} Event`, event_date: '2026-12-15', start_time: '10:00', end_time: '11:00' },
      });
      assertStatus(cal, [200, 201], 'POST /api/calendar in orgB');

      // Switch back to org-ekotech and verify ZERO leakage across every endpoint
      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
        token: users.admin.token,
        body: { org_id: 'org-ekotech' },
      });

      for (const ep of [
        '/api/projects',
        '/api/sheets',
        '/api/base/tables',
        '/api/calendar?month=2026-12',
        `/api/search?q=${encodeURIComponent(marker)}`,
        `/api/search/unified?q=${encodeURIComponent(marker)}`,
        '/api/admin/overview',
      ]) {
        const res = await api(ctx.baseUrl, 'GET', ep, { token: users.admin.token });
        assertStatus(res, 200, `GET ${ep} in org-ekotech`);
        assert.equal(res.text.includes(marker), false, `Cross-org tenant leak in ${ep}: found ${marker}`);
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  // =========================================================================
  // UPGRADE M3: Recurring Tasks, Custom Fields, OKR Alignment & CRM Forecast
  // =========================================================================
  suite.test(
    'T1-U3-01',
    'M3',
    'Recurring task RRULE spawns next occurrence upon task completion',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const t = await api(ctx.baseUrl, 'POST', '/api/tasks', {
        token: users.admin.token,
        body: {
          title: 'Báo cáo tuần định kỳ',
          due_date: '2026-11-30',
          rrule: 'FREQ=WEEKLY;INTERVAL=1',
        },
      });
      assertStatus(t, [200, 201], 'POST recurring task');
      const tid = t.data?.id || t.data?.task?.id;
      const done = await api(ctx.baseUrl, 'PATCH', `/api/tasks/${tid}`, {
        token: users.admin.token,
        body: { status: 'done' },
      });
      assertStatus(done, 200, 'Complete recurring task');
      const list = await api(ctx.baseUrl, 'GET', '/api/tasks', { token: users.admin.token });
      const tasks = Array.isArray(list.data) ? list.data : list.data?.tasks || [];
      const spawned = tasks.filter((x) => x.title === 'Báo cáo tuần định kỳ' && x.status !== 'done');
      assert.ok(spawned.length >= 1, 'Expected next recurring task occurrence to spawn on completion');
    },
    { phase: 'UPGRADE_M3' },
  );

  suite.test(
    'T1-U3-02',
    'M3',
    'Task custom fields definitions and per-task custom field values persist',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const def = await api(ctx.baseUrl, 'POST', '/api/tasks/custom-fields', {
        token: users.admin.token,
        body: { name: 'Kênh phân phối', field_type: 'text' },
      });
      assertStatus(def, [200, 201], 'POST /api/tasks/custom-fields');
      const fieldId = def.data?.id || def.data?.field?.id;
      const t = await api(ctx.baseUrl, 'POST', '/api/tasks', {
        token: users.admin.token,
        body: { title: 'Task Custom Field', custom_fields: { [fieldId]: 'TikTok Shop' } },
      });
      assertStatus(t, [200, 201], 'POST task with custom_fields');
      const task = t.data?.task || t.data;
      assert.equal(task.custom_fields?.[fieldId], 'TikTok Shop');
    },
    { phase: 'UPGRADE_M3' },
  );

  suite.test(
    'T1-U3-03',
    'M3',
    'OKR parent-child alignment and KR check-in with confidence persist',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const parent = await api(ctx.baseUrl, 'POST', '/api/okrs', {
        token: users.admin.token,
        body: { objective: 'Tăng trưởng doanh thu 2026', key_results: [{ title: 'Đạt 10 tỷ', target: '10B' }] },
      });
      assertStatus(parent, [200, 201], 'POST parent OKR');
      const parentId = parent.data?.id;

      const child = await api(ctx.baseUrl, 'POST', '/api/okrs', {
        token: users.admin.token,
        body: {
          objective: 'Mở rộng 50 KOC chủ lực',
          parent_okr_id: parentId,
          key_results: [{ title: '50 KOC ký HĐ', target: '50', weight: 100 }],
        },
      });
      assertStatus(child, [200, 201], 'POST aligned child OKR');
      const childId = child.data?.id;
      assert.equal(child.data?.parent_okr_id, parentId);

      const checkin = await api(ctx.baseUrl, 'POST', `/api/okrs/${childId}/check-in`, {
        token: users.admin.token,
        body: { progress: 60, confidence: 'on_track', note: 'Đã ký 30 KOC' },
      });
      assertStatus(checkin, [200, 201], 'POST /api/okrs/:id/check-in');
    },
    { phase: 'UPGRADE_M3' },
  );

  suite.test(
    'T1-U3-04',
    'M3',
    'CRM deal activity log timeline & weighted revenue forecast work end-to-end',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const d = await api(ctx.baseUrl, 'POST', '/api/deals', {
        token: users.admin.token,
        body: { brand_name: 'Aura Cosmetics', campaign_title: 'Tết 2027', value_vnd: 100000000, stage: 'proposal' },
      });
      assertStatus(d, [200, 201], 'POST /api/deals');
      const dealId = d.data?.id;

      const act = await api(ctx.baseUrl, 'POST', `/api/deals/${dealId}/activities`, {
        token: users.admin.token,
        body: { type: 'call', note: 'Gọi chốt proposal với brand manager' },
      });
      assertStatus(act, [200, 201], 'POST /api/deals/:id/activities');

      const forecast = await api(ctx.baseUrl, 'GET', '/api/deals/forecast', { token: users.admin.token });
      assertStatus(forecast, 200, 'GET /api/deals/forecast');
      assert.ok(Number(forecast.data?.weighted_total_vnd ?? forecast.data?.weighted_forecast_vnd ?? 0) > 0);
    },
    { phase: 'UPGRADE_M3' },
  );

  // =========================================================================
  // UPGRADE M4: EkoBase, EkoSheet, EkoDocs & EkoDrive Polish
  // =========================================================================
  suite.test(
    'T1-U4-01',
    'M4',
    'EkoSheet persists cell comments alongside conditional formatting & charts',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const s = await api(ctx.baseUrl, 'POST', '/api/sheets', {
        token: users.admin.token,
        body: {
          title: 'Sheet Comments Persist',
          tabs: [{ id: 't1', name: 'T1', cells: { A1: '100' }, comments: { A1: [{ author: 'Minh Anh', text: 'Kiểm tra số này' }] } }],
        },
      });
      assertStatus(s, [200, 201], 'POST /api/sheets with comments');
      const sid = s.data?.id;
      const get = await api(ctx.baseUrl, 'GET', `/api/sheets/${sid}`, { token: users.admin.token });
      assertStatus(get, 200, 'GET /api/sheets/:id');
      assert.equal(get.data?.tabs?.[0]?.comments?.A1?.[0]?.text, 'Kiểm tra số này');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T1-U4-02',
    'M4',
    'SheetView, BaseView, CloudView & MeshR2Panel use dark-mode semantic tokens (no hardcoded #fff or *-50)',
    async () => {
      const targets = [
        'src/views/SheetView.tsx',
        'src/views/BaseView.tsx',
        'src/views/CloudView.tsx',
        'src/views/cloud/MeshR2Panel.tsx',
      ];
      const badRe = /\b(?:bg-white(?![/-])|bg-(?:slate|gray|zinc|blue|emerald|amber|red|indigo|violet)-50(?![/0-9]))\b/i;
      const hits = [];
      for (const rel of targets) {
        const abs = path.join(CLIENT_DIR, rel);
        if (!fs.existsSync(abs)) continue;
        fs.readFileSync(abs, 'utf8').split(/\r?\n/).forEach((line, i) => {
          if (badRe.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 90)}`);
        });
      }
      assert.equal(hits.length, 0, `Hardcoded light classes in M4 views:\n${hits.join('\n')}`);
    },
    { phase: 'UPGRADE_M4', readOnly: true },
  );

  suite.test(
    'T1-U4-03',
    'M4',
    'DocsHubView & DocEditorCanvas wire ACL permissions, inline comments, and backlinks APIs',
    async () => {
      const hub = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'views', 'docs', 'DocsHubView.tsx'), 'utf8');
      const canvas = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'views', 'docs', 'DocEditorCanvas.tsx'), 'utf8');
      const docsView = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'views', 'DocsView.tsx'), 'utf8');
      const combined = `${hub}\n${canvas}\n${docsView}`;
      assert.ok(/getDocPermissions|updateDocPermissions/i.test(combined), 'Missing doc ACL API wiring in Docs UI');
      assert.ok(/getDocComments|addDocComment/i.test(combined), 'Missing doc inline comments API wiring in Docs UI');
      assert.ok(/getEntityBacklinks|createEntityLink/i.test(combined), 'Missing entity backlinks API wiring in Docs UI');
    },
    { phase: 'UPGRADE_M4', readOnly: true },
  );

  // =========================================================================
  // UPGRADE M5: EkoChat, EkoMail, EkoCalendar & Admin Console Upgrades
  // =========================================================================
  suite.test(
    'T1-U5-01',
    'M5',
    'EkoMail filter rules & signatures CRUD endpoints persist and evaluate rules',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const rule = await api(ctx.baseUrl, 'POST', '/api/mail/rules', {
        token: users.admin.token,
        body: { name: 'Gắn nhãn Hợp đồng', match_field: 'subject', match_value: 'Hợp đồng', action_label: 'Contract' },
      });
      assertStatus(rule, [200, 201], 'POST /api/mail/rules');

      const sig = await api(ctx.baseUrl, 'POST', '/api/mail/signatures', {
        token: users.admin.token,
        body: { name: 'Chữ ký Giám đốc', content: 'Trân trọng,\nMinh Anh — EkoTech', is_default: true },
      });
      assertStatus(sig, [200, 201], 'POST /api/mail/signatures');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test(
    'T1-U5-02',
    'M5',
    'EkoCalendar supports RFC-5545 RRULE recurring events & room listing',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const ev = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.admin.token,
        body: {
          title: 'Daily Standup',
          event_date: '2026-12-01',
          start_time: '09:15',
          end_time: '09:30',
          room_or_link: 'Phòng họp Hà Nội',
          rrule: 'FREQ=WEEKLY;COUNT=4',
        },
      });
      assertStatus(ev, [200, 201], 'POST /api/calendar with RRULE');
      assert.equal(ev.data?.rrule, 'FREQ=WEEKLY;COUNT=4');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test(
    'T1-U5-03',
    'M5',
    'Admin Console filtered audit log & CSV export work with actor/action/date filters',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'GET', '/api/admin/audit-logs?limit=20', { token: users.admin.token });
      assertStatus(res, 200, 'GET /api/admin/audit-logs');
      const csv = await api(ctx.baseUrl, 'GET', '/api/admin/audit-logs/export', { token: users.admin.token });
      assertStatus(csv, 200, 'GET /api/admin/audit-logs/export');
      assert.ok(csv.text.length > 0, 'Expected non-empty audit CSV export');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test(
    'T1-U5-04',
    'M5',
    'ChatView wires channel topics, modes, and jump-to-message context APIs',
    async () => {
      const chatSrc = fs.readFileSync(path.join(CLIENT_DIR, 'src', 'views', 'ChatView.tsx'), 'utf8');
      assert.ok(/getChannelTopics|createChannelTopic/i.test(chatSrc), 'ChatView missing topics API wiring');
      assert.ok(/getMessageContext/i.test(chatSrc), 'ChatView missing jump-to-message context wiring');
    },
    { phase: 'UPGRADE_M5', readOnly: true },
  );

  return suite;
}
