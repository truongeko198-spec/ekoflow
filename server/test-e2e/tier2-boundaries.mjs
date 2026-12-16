import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { api, assertStatus, createSuite, loginDemoUsers, verifyWebhookSignature } from './helpers.mjs';

export function buildTier2Suite() {
  const suite = createSuite('Tier 2 — Boundary, Error, RBAC & Adversarial Cases (65 Tests)');
  const state = {};

  // =========================================================================
  // Area A. Multi-Org & Auth Isolation (M1) — 7 tests
  // =========================================================================
  suite.test(
    'T2-ORG-01',
    'M2',
    'Cross-org IDOR: PATCH /api/tasks/:id from org-ekotech on org-beta task returns 403/404',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const orgRes = await api(ctx.baseUrl, 'POST', '/api/orgs', {
        token: users.admin.token,
        body: { name: 'Org Isolation A', plan: 'Enterprise Mesh' },
      });
      assertStatus(orgRes, [200, 201], 'POST /api/orgs');
      state.orgA = orgRes.data?.organization;

      const t = await api(ctx.baseUrl, 'POST', '/api/tasks', {
        token: users.admin.token,
        body: { title: 'Isolated Task A', status: 'todo' },
      });
      assertStatus(t, [200, 201], 'POST /api/tasks in orgA');
      state.orgATaskId = t.data?.id || t.data?.task?.id;

      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
        token: users.admin.token,
        body: { org_id: 'org-ekotech' },
      });

      const idor = await api(ctx.baseUrl, 'PATCH', `/api/tasks/${state.orgATaskId}`, {
        token: users.admin.token,
        body: { title: 'Tampered Cross-Org' },
      });
      assertStatus(idor, [403, 404], 'Cross-org PATCH /api/tasks/:id');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T2-ORG-02', 'M1', 'Switching to non-member org without invite returns 403', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    if (!state.orgA?.id) {
      const orgRes = await api(ctx.baseUrl, 'POST', '/api/orgs', {
        token: users.admin.token,
        body: { name: 'Org Isolation Switch Check' },
      });
      state.orgA = orgRes.data?.organization;
      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
        token: users.admin.token,
        body: { org_id: 'org-ekotech' },
      });
    }
    const res = await api(ctx.baseUrl, 'POST', '/api/orgs/switch', {
      token: users.member2.token,
      body: { org_id: state.orgA.id },
    });
    assertStatus(res, 403, 'Non-member POST /api/orgs/switch');
  });

  suite.test('T2-ORG-03', 'M1', 'POST /api/orgs with empty or 1-char company name returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const empty = await api(ctx.baseUrl, 'POST', '/api/orgs', {
      token: users.admin.token,
      body: { name: ' ' },
    });
    assertStatus(empty, 400, 'Empty org name');

    const oneChar = await api(ctx.baseUrl, 'POST', '/api/orgs', {
      token: users.admin.token,
      body: { name: 'A' },
    });
    assertStatus(oneChar, 400, '1-char org name');
  });

  suite.test('T2-ORG-04', 'M1', 'POST /api/orgs/join with unknown org_code returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/orgs/join', {
      token: users.member2.token,
      body: { org_code: 'NO-SUCH-ORG-9999' },
    });
    assertStatus(res, 404, 'Join unknown org_code');
  });

  suite.test('T2-ORG-05', 'M1', 'Unauthenticated requests to protected enterprise endpoints return 401', async (ctx) => {
    const paths = ['/api/workflows/templates', '/api/okrs', '/api/activity-feed', '/api/sprints', '/api/work/workload'];
    for (const p of paths) {
      const res = await api(ctx.baseUrl, 'GET', p);
      assertStatus(res, 401, `Unauthenticated GET ${p}`);
    }
  });

  suite.test('T2-ORG-06', 'M1', 'Invalid or revoked Bearer token returns 401', async (ctx) => {
    const res = await api(ctx.baseUrl, 'GET', '/api/bootstrap', {
      token: 'invalid-token-99999',
    });
    assertStatus(res, 401, 'Invalid Bearer token');
  });

  suite.test('T2-ORG-07', 'M1', 'Disposable account wrong password returns 401 (protecting seeded rate limits)', async (ctx) => {
    const email = `disposable-${Date.now()}@ekotech.io.vn`;
    const reg = await api(ctx.baseUrl, 'POST', '/api/auth/register', {
      body: { name: 'Disposable Tester', email, password: 'GoodPassword123' },
    });
    assertStatus(reg, [200, 201], 'Register disposable account');

    const bad = await api(ctx.baseUrl, 'POST', '/api/auth/login', {
      body: { email, password: 'WrongPassword' },
    });
    assertStatus(bad, 401, 'Wrong password login on disposable user');
  });

  // =========================================================================
  // Area B. RBAC & Guest Denial (M1/M7) — 7 tests
  // =========================================================================
  suite.test(
    'T2-RBAC-01',
    'M2',
    'Guest blocked (403) from inserting Base table records',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/base/tables/base-koc/records', {
        token: users.guest.token,
        body: { values: { name: 'Unauthorized Guest Row' } },
      });
      assertStatus(res, 403, 'guest POST /api/base/tables/:id/records');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-RBAC-02',
    'M2',
    'Guest blocked (403) from modifying EkoSheet',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'PATCH', '/api/sheets/sheet-koc-q4', {
        token: users.guest.token,
        body: { title: 'Tampered Sheet' },
      });
      assertStatus(res, 403, 'guest PATCH /api/sheets/:id');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-RBAC-03',
    'M2',
    'Guest blocked (403) from creating Calendar events',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.guest.token,
        body: { title: 'Guest Meeting', event_date: '2026-12-01', start_time: '08:00', end_time: '09:00' },
      });
      assertStatus(res, 403, 'guest POST /api/calendar');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T2-RBAC-04', 'M1', 'Guest blocked (403) from Mesh encrypt-upload', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/mesh/encrypt-upload', {
      token: users.guest.token,
      body: { file_name: 'x.txt', content_base64: Buffer.from('x').toString('base64') },
    });
    assertStatus(res, 403, 'guest POST /api/mesh/encrypt-upload');
  });

  suite.test('T2-RBAC-05', 'M7', 'Non-admin member blocked (403) from creating admin webhooks or custom roles', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const wh = await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
      token: users.member1.token,
      body: { name: 'Bad', url: 'https://example.com/hook', events: ['task.created'] },
    });
    assertStatus(wh, 403, 'member POST /api/admin/webhooks');

    const role = await api(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: users.member1.token,
      body: { role_key: 'bad_role', label: 'Bad', permissions: ['*'] },
    });
    assertStatus(role, 403, 'member POST /api/admin/roles');
  });

  suite.test('T2-RBAC-06', 'M1', 'Member blocked (403) from modifying org policies', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const pol = await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
      token: users.member1.token,
      body: { policies: { watermark_enabled: true } },
    });
    assertStatus(pol, 403, 'member PATCH /api/admin/organization');
  });

  suite.test('T2-RBAC-07', 'M1', 'Guest blocked (403) from updating/deleting cloud files without edit/delete permission', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ov = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.guest.token });
    const f = ov.data?.files?.[0];
    if (f) {
      const del = await api(ctx.baseUrl, 'DELETE', `/api/cloud/files/${f.id}`, { token: users.guest.token });
      assertStatus(del, 403, 'guest DELETE /api/cloud/files/:id');
    }
  });

  // =========================================================================
  // Area C. Approvals & Attendance Quotas (M2) — 8 tests
  // =========================================================================
  suite.test('T2-WRK-01', 'M2', 'POST /api/approvals/request rejects empty title or negative amount_vnd (400)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const emptyTitle = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: { workflow_id: 'wf-expense-tier', title: '   ', amount_vnd: 100000, custom_fields: { cost_center: 'OPS', payment_method: 'Chuyển khoản ngân hàng' } },
    });
    assertStatus(emptyTitle, 400, 'Empty approval title');

    const negAmt = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: { workflow_id: 'wf-expense-tier', title: 'Chi phí âm', amount_vnd: -50000, custom_fields: { cost_center: 'OPS', payment_method: 'Chuyển khoản ngân hàng' } },
    });
    assertStatus(negAmt, 400, 'Negative amount_vnd');
  });

  suite.test('T2-WRK-02', 'M2', 'Member or wrong-step approver cannot decide multi-tier step (403/400)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const wf = await api(ctx.baseUrl, 'POST', '/api/workflows/templates', {
      token: users.admin.token,
      body: {
        name: 'T2 2-Tier Guard',
        type: 'expense',
        steps: [
          { step_order: 1, approver_role: 'manager', step_name: 'Manager', threshold_min_vnd: 0 },
          { step_order: 2, approver_role: 'admin', step_name: 'Admin', threshold_min_vnd: 5000000 },
        ],
      },
    });
    assertStatus(wf, [200, 201], 'Create T2 workflow');
    const wfId = wf.data?.id || wf.data?.template?.id;

    const req = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: { type: 'expense', title: 'T2 Guard Expense', amount_vnd: 6000000, workflow_id: wfId },
    });
    assertStatus(req, [200, 201], 'Create T2 approval');
    state.t2ApprovalId = req.data?.id || req.data?.approval?.id;

    const memberTry = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.t2ApprovalId}/step-decide`, {
      token: users.member2.token,
      body: { decision: 'approved' },
    });
    assertStatus(memberTry, [400, 403], 'Member attempting step-decide');
  });

  suite.test('T2-WRK-03', 'M2', 'Deciding an already finalized (rejected/approved) approval returns 400/409', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const rej = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.t2ApprovalId}/step-decide`, {
      token: users.manager2.token,
      body: { decision: 'rejected', comment: 'Không đủ chứng từ' },
    });
    assertStatus(rej, 200, 'Reject Step 1');

    const again = await api(ctx.baseUrl, 'POST', `/api/approvals/${state.t2ApprovalId}/step-decide`, {
      token: users.admin.token,
      body: { decision: 'approved' },
    });
    assertStatus(again, [400, 409], 'Deciding already rejected approval');
  });

  suite.test('T2-WRK-04', 'M2', 'Leave request exceeding remaining annual leave quota returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
      token: users.member1.token,
      body: {
        workflow_id: 'wf-leave',
        title: 'Nghỉ phép quá hạn mức 90 ngày',
        date_range: '2026-12-01..2027-02-28',
        custom_fields: { leave_days: 90, leave_category: 'Nghỉ phép năm' },
        reason: 'Vượt quá phép năm',
      },
    });
    assertStatus(res, 400, 'Leave request exceeding annual quota');
  });

  suite.test('T2-WRK-05', 'M2', 'Shift creation with invalid HH:MM format or end_time <= start_time returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const badTime = await api(ctx.baseUrl, 'POST', '/api/attendance/shifts', {
      token: users.admin.token,
      body: { name: 'Bad Format', start_time: '25:99', end_time: '18:00' },
    });
    assertStatus(badTime, 400, 'Invalid time 25:99');

    const reversed = await api(ctx.baseUrl, 'POST', '/api/attendance/shifts', {
      token: users.admin.token,
      body: { name: 'Reversed', start_time: '18:00', end_time: '09:00' },
    });
    assertStatus(reversed, 400, 'end_time <= start_time');
  });

  suite.test(
    'T2-WRK-06',
    'M2',
    'Attendance correction with empty reason or invalid/future date returns 400',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const emptyReason = await api(ctx.baseUrl, 'POST', '/api/attendance/corrections', {
        token: users.member1.token,
        body: { work_date: '2026-11-25', requested_check_in: '08:30', reason: '' },
      });
      assertStatus(emptyReason, 400, 'Empty correction reason');

      const futureDate = await api(ctx.baseUrl, 'POST', '/api/attendance/corrections', {
        token: users.member1.token,
        body: { work_date: '2099-12-31', requested_check_in: '08:30', reason: 'Future test' },
      });
      assertStatus(futureDate, 400, 'Future date correction');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test('T2-WRK-07', 'M2', 'Creating workflow template with empty steps array returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/workflows/templates', {
      token: users.admin.token,
      body: { name: 'Empty Steps', type: 'expense', steps: [] },
    });
    assertStatus(res, 400, 'Empty workflow steps');
  });

  suite.test('T2-WRK-08', 'M2', 'Non-manager/non-admin blocked (403) from approving attendance correction', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const corr = await api(ctx.baseUrl, 'POST', '/api/attendance/corrections', {
      token: users.member1.token,
      body: { work_date: '2026-11-24', requested_check_in: '08:30', requested_check_out: '17:30', reason: 'Quên quẹt thẻ' },
    });
    assertStatus(corr, [200, 201], 'Create correction for RBAC test');
    const cid = corr.data?.approval?.id || corr.data?.id || corr.data?.correction?.id;

    const selfApprove = await api(ctx.baseUrl, 'POST', `/api/approvals/${cid}/step-decide`, {
      token: users.member1.token,
      body: { decision: 'approved' },
    });
    assertStatus(selfApprove, 403, 'Member self-approving correction');
  });

  // =========================================================================
  // Area D. EkoBase & EkoSheet Compute (M3) — 8 tests
  // =========================================================================
  suite.test('T2-DATA-01', 'M3', 'Formula division by zero or missing field degrades safely without HTTP 500', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tbl = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'T2 Safe Formula',
        fields: [
          { id: 'a', name: 'A', type: 'number' },
          { id: 'b', name: 'B', type: 'number' },
          { id: 'div0', name: 'Div0', type: 'formula', options: { expression: '{a} / {b}' } },
          { id: 'missing', name: 'Missing', type: 'formula', options: { expression: '{no_such_field} + 1' } },
        ],
      },
    });
    assertStatus(tbl, [200, 201], 'POST safe formula table');
    const tid = tbl.data?.id || tbl.data?.table?.id;
    await api(ctx.baseUrl, 'POST', `/api/base/tables/${tid}/records`, {
      token: users.admin.token,
      body: { values: { a: 100, b: 0 } },
    });
    const read = await api(ctx.baseUrl, 'GET', `/api/base/tables/${tid}/records`, { token: users.admin.token });
    assertStatus(read, 200, 'GET records with div-by-zero formula');
  });

  suite.test('T2-DATA-02', 'M3', 'Circular formula (F1 -> F2 -> F1) is caught cleanly without stack overflow', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tbl = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'T2 Circular Formula',
        fields: [
          { id: 'f1', name: 'F1', type: 'formula', options: { expression: '{f2} + 1' } },
          { id: 'f2', name: 'F2', type: 'formula', options: { expression: '{f1} + 1' } },
        ],
      },
    });
    assertStatus(tbl, [200, 201], 'POST circular formula table');
    const tid = tbl.data?.id || tbl.data?.table?.id;
    await api(ctx.baseUrl, 'POST', `/api/base/tables/${tid}/records`, {
      token: users.admin.token,
      body: { values: {} },
    });
    const read = await api(ctx.baseUrl, 'GET', `/api/base/tables/${tid}/records`, { token: users.admin.token });
    assertStatus(read, 200, 'GET records with circular formula does not 500');
  });

  suite.test('T2-DATA-03', 'M3', 'Rollup over 0 linked child records returns 0 or null cleanly', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tbl = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'T2 Empty Rollup',
        fields: [
          { id: 'title', name: 'Tên', type: 'text' },
          {
            id: 'cnt',
            name: 'Count',
            type: 'rollup',
            options: { source_table_id: 'base-koc', link_field_id: 'nonexistent', target_field_id: 'x', agg: 'count' },
          },
        ],
      },
    });
    assertStatus(tbl, [200, 201], 'POST empty rollup table');
    const tid = tbl.data?.id || tbl.data?.table?.id;
    await api(ctx.baseUrl, 'POST', `/api/base/tables/${tid}/records`, {
      token: users.admin.token,
      body: { values: { title: 'Row 0' } },
    });
    const read = await api(ctx.baseUrl, 'GET', `/api/base/tables/${tid}/records`, { token: users.admin.token });
    assertStatus(read, 200, 'GET empty rollup records');
    const recs = Array.isArray(read.data) ? read.data : read.data?.records || [];
    assert.ok(recs[0]?.values?.cnt === 0 || recs[0]?.values?.cnt === null || recs[0]?.values?.cnt === '');
  });

  suite.test('T2-DATA-04', 'M3', 'POST /api/base/tables/:id/records on unknown table ID returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/base/tables/no-such-table-999/records', {
      token: users.admin.token,
      body: { values: { title: 'x' } },
    });
    assertStatus(res, 404, 'Unknown Base table ID');
  });

  suite.test('T2-DATA-05', 'M3', 'field_changed automation self-update loop guard prevents infinite recursion', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tbl = await api(ctx.baseUrl, 'POST', '/api/base/tables', {
      token: users.admin.token,
      body: {
        name: 'T2 Auto Loop Guard',
        fields: [{ id: 'st', name: 'Status', type: 'text' }],
      },
    });
    const tid = tbl.data?.id || tbl.data?.table?.id;
    await api(ctx.baseUrl, 'POST', `/api/base/tables/${tid}/automations`, {
      token: users.admin.token,
      body: {
        name: 'Loop Guard Rule',
        trigger_type: 'field_changed',
        trigger_field_id: 'st',
        trigger_value: 'Done',
        action_type: 'update_record',
        action_config: { field_id: 'st', value: 'Done' },
        enabled: true,
      },
    });
    const rec = await api(ctx.baseUrl, 'POST', `/api/base/tables/${tid}/records`, {
      token: users.admin.token,
      body: { values: { st: 'Open' } },
    });
    const rid = rec.data?.id || rec.data?.record?.id;
    const upd = await api(ctx.baseUrl, 'PATCH', `/api/base/records/${rid}`, {
      token: users.admin.token,
      body: { values: { st: 'Done' } },
    });
    assertStatus(upd, 200, 'Self-triggering automation finishes cleanly without timeout/500');
  });

  suite.test('T2-DATA-06', 'M3', 'PATCH /api/sheets/:id with malformed chart range persists or rejects cleanly without 500', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const s = await api(ctx.baseUrl, 'POST', '/api/sheets', {
      token: users.admin.token,
      body: {
        name: 'T2 Bad Range Sheet',
        tabs: [{ id: 't1', name: 'T1', cells: {}, charts: [{ id: 'c1', chart_type: 'bar', range: 'INVALID_RANGE', title: 'Bad' }] }],
      },
    });
    assertStatus(s, [200, 201, 400], 'Malformed chart range handling');
  });

  suite.test('T2-DATA-07', 'M3', 'GET /api/base/tables/:id/analytics on unknown table returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/base/tables/nonexistent-tbl/analytics', {
      token: users.admin.token,
    });
    assertStatus(res, 404, 'Analytics on nonexistent table');
  });

  suite.test('T2-DATA-08', 'M3', 'GET /api/sheets/:id for nonexistent sheet returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/sheets/nonexistent-sheet-999', {
      token: users.admin.token,
    });
    assertStatus(res, 404, 'Nonexistent sheet ID');
  });

  // =========================================================================
  // Area E. Tasks Dependencies, Sprints & OKRs (M4) — 8 tests
  // =========================================================================
  suite.test('T2-TASK-01', 'M4', 'Self-dependency (task A blocks task A) returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const t = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'Self Cycle Task', status: 'todo' },
    });
    const tid = t.data?.id || t.data?.task?.id;
    state.cycleT1 = tid;

    const dep = await api(ctx.baseUrl, 'POST', `/api/tasks/${tid}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: tid },
    });
    assertStatus(dep, 400, 'Self-dependency rejected with 400');
  });

  suite.test('T2-TASK-02', 'M4', 'Direct 2-node dependency cycle (A -> B -> A) returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const t2 = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'Cycle Task 2', status: 'todo' },
    });
    state.cycleT2 = t2.data?.id || t2.data?.task?.id;

    const okDep = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.cycleT2}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.cycleT1 },
    });
    assertStatus(okDep, [200, 201], 'T1 -> T2 valid');

    const badCycle = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.cycleT1}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.cycleT2 },
    });
    assertStatus(badCycle, 400, 'Direct 2-node cycle T2 -> T1 rejected');
  });

  suite.test('T2-TASK-03', 'M4', 'Transitive 3-node cycle (T1 -> T2 -> T3 -> T1) returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const t3 = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: users.admin.token,
      body: { title: 'Cycle Task 3', status: 'todo' },
    });
    state.cycleT3 = t3.data?.id || t3.data?.task?.id;

    const okDep = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.cycleT3}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.cycleT2 },
    });
    assertStatus(okDep, [200, 201], 'T2 -> T3 valid');

    const badCycle3 = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.cycleT1}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: state.cycleT3 },
    });
    assertStatus(badCycle3, 400, 'Transitive 3-node cycle T3 -> T1 rejected');
  });

  suite.test('T2-TASK-04', 'M4', 'Marking blocked task done while blocker is incomplete returns 400/409', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'PATCH', `/api/tasks/${state.cycleT2}`, {
      token: users.admin.token,
      body: { status: 'done' },
    });
    assertStatus(res, [400, 409], 'Completing blocked task while blocker is todo');
  });

  suite.test('T2-TASK-05', 'M4', 'POST /api/sprints with end_date < start_date returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/sprints', {
      token: users.admin.token,
      body: { name: 'Bad Sprint Dates', start_date: '2026-12-20', end_date: '2026-12-01' },
    });
    assertStatus(res, 400, 'Sprint end_date < start_date');
  });

  suite.test('T2-TASK-06', 'M4', 'POST /api/okrs with empty objective or >10 key_results returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const empty = await api(ctx.baseUrl, 'POST', '/api/okrs', {
      token: users.admin.token,
      body: { objective: ' ', key_results: [] },
    });
    assertStatus(empty, 400, 'Empty OKR objective');

    const tooMany = await api(ctx.baseUrl, 'POST', '/api/okrs', {
      token: users.admin.token,
      body: { objective: 'Valid Title', key_results: Array.from({ length: 11 }, (_, i) => ({ title: `KR ${i}` })) },
    });
    assertStatus(tooMany, 400, 'Too many KRs > 10');
  });

  suite.test('T2-TASK-07', 'M4', 'POST /api/tasks/:id/dependencies referencing unknown depends_on_task_id returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/tasks/${state.cycleT1}/dependencies`, {
      token: users.admin.token,
      body: { depends_on_task_id: 'no-such-task-999' },
    });
    assertStatus(res, [400, 404], 'Unknown depends_on_task_id');
  });

  suite.test('T2-TASK-08', 'M4', 'Completing an already completed sprint returns 400/409', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const sp = await api(ctx.baseUrl, 'POST', '/api/sprints', {
      token: users.admin.token,
      body: { name: 'Sprint Double Complete', start_date: '2026-11-01', end_date: '2026-11-10', status: 'active' },
    });
    const sid = sp.data?.id || sp.data?.sprint?.id;
    const first = await api(ctx.baseUrl, 'POST', `/api/sprints/${sid}/complete`, {
      token: users.admin.token,
      body: {},
    });
    assertStatus(first, 200, 'First sprint complete');

    const second = await api(ctx.baseUrl, 'POST', `/api/sprints/${sid}/complete`, {
      token: users.admin.token,
      body: {},
    });
    assertStatus(second, [400, 409], 'Second sprint complete rejected');
  });

  // =========================================================================
  // Area F. Comms Pro: Chat, Mail, Calendar (M5) — 9 tests
  // =========================================================================
  suite.test('T2-COMM-01', 'M5', 'Non-admin member posting in announcement channel returns 403', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ch = await api(ctx.baseUrl, 'POST', '/api/channels', {
      token: users.admin.token,
      body: { name: 'Kênh Thông Báo T2', visibility: 'public' },
    });
    assertStatus(ch, [200, 201], 'Create announcement channel');
    const cid = ch.data?.id || ch.data?.channel?.id;
    assertStatus(
      await api(ctx.baseUrl, 'PATCH', `/api/channels/${cid}/mode`, {
        token: users.admin.token,
        body: { channel_mode: 'announcement' },
      }),
      200,
      'Set channel_mode=announcement',
    );

    const post = await api(ctx.baseUrl, 'POST', `/api/channels/${cid}/messages`, {
      token: users.member1.token,
      body: { content: 'Thành viên thử gửi vào kênh thông báo' },
    });
    assertStatus(post, 403, 'Member posting in announcement channel');
  });

  suite.test('T2-COMM-02', 'M5', 'Creating forum topic with empty title or unknown channel returns 400/404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ch = await api(ctx.baseUrl, 'POST', '/api/channels', {
      token: users.admin.token,
      body: { name: 'Forum T2', channel_mode: 'forum', visibility: 'public' },
    });
    const cid = ch.data?.id || ch.data?.channel?.id;

    const emptyTopic = await api(ctx.baseUrl, 'POST', `/api/channels/${cid}/topics`, {
      token: users.admin.token,
      body: { title: '   ' },
    });
    assertStatus(emptyTopic, 400, 'Empty forum topic title');

    const badCh = await api(ctx.baseUrl, 'POST', '/api/channels/no-such-channel-999/topics', {
      token: users.admin.token,
      body: { title: 'Valid Topic' },
    });
    assertStatus(badCh, 404, 'Topic on nonexistent channel');
  });

  suite.test('T2-COMM-03', 'M5', 'GET /api/messages/non-existent-id/context returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/messages/non-existent-msg-999/context', {
      token: users.admin.token,
    });
    assertStatus(res, 404, 'Context for unknown message');
  });

  suite.test(
    'T2-COMM-04',
    'M5',
    'POST /api/mail with empty recipients and empty subject returns 400',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/mail', {
        token: users.admin.token,
        body: { to_emails: [], subject: '', body: 'Test' },
      });
      assertStatus(res, 400, 'Empty mail recipients and subject');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test('T2-COMM-05', 'M5', 'POST /api/calendar with missing title/date returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/calendar', {
      token: users.admin.token,
      body: {
        title: '   ',
        event_date: '',
        start_time: '11:00',
        end_time: '09:00',
      },
    });
    assertStatus(res, 400, 'Calendar invalid title/date');
  });

  suite.test('T2-COMM-06', 'M5', 'POST /api/calendar/:id/rsvp with invalid status returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ev = await api(ctx.baseUrl, 'POST', '/api/calendar', {
      token: users.admin.token,
      body: {
        title: 'RSVP Test Event',
        event_date: '2026-12-12',
        start_time: '09:00',
        end_time: '10:00',
        attendees: [users.admin.user.id, users.member1.user.id],
      },
    });
    assertStatus(ev, [200, 201], 'Create RSVP test event');
    const evId = ev.data?.id || ev.data?.event?.id;
    const res = await api(ctx.baseUrl, 'POST', `/api/calendar/${evId}/rsvp`, {
      token: users.member1.token,
      body: { status: 'maybe_invalid' },
    });
    assertStatus(res, 400, 'Invalid RSVP status');
  });

  suite.test('T2-COMM-07', 'M5', 'POST /api/mail/templates with empty name or body returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/mail/templates', {
      token: users.admin.token,
      body: { name: '', subject: 'Test', body: '' },
    });
    assertStatus(res, 400, 'Empty mail template');
  });

  suite.test('T2-COMM-08', 'M5', 'GET /api/messages/:id/context denies non-member of private/restricted channel (403)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const ch = await api(ctx.baseUrl, 'POST', '/api/channels', {
      token: users.admin.token,
      body: { name: 'Kênh Kín T2', visibility: 'private' },
    });
    const cid = ch.data?.id || ch.data?.channel?.id;
    const m = await api(ctx.baseUrl, 'POST', `/api/channels/${cid}/messages`, {
      token: users.admin.token,
      body: { content: 'Tin nhắn mật nội bộ' },
    });
    const mid = m.data?.id || m.data?.message?.id;

    const outsider = await api(ctx.baseUrl, 'GET', `/api/messages/${mid}/context`, {
      token: users.guest.token,
    });
    assertStatus(outsider, [403, 404], 'Outsider reading private channel message context');
  });

  suite.test('T2-COMM-09', 'M5', 'Guest blocked (403) from creating mail templates or meeting minutes', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const tpl = await api(ctx.baseUrl, 'POST', '/api/mail/templates', {
      token: users.guest.token,
      body: { name: 'Guest Tpl', subject: 'Hi', body: 'Body' },
    });
    assertStatus(tpl, 403, 'Guest creating mail template');
  });

  // =========================================================================
  // Area G. Knowledge Pro: Doc ACL, Comments, Links (M6) — 8 tests
  // =========================================================================
  suite.test(
    'T2-DOC-01',
    'M4',
    'Private doc created by member1 is hidden/403 from member2 in GET /api/docs & PATCH',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
        token: users.member1.token,
        body: { title: 'Tài liệu Riêng tư M1', doc_type: 'note', blocks: [{ id: 'b1', type: 'p', text: 'Bí mật cá nhân' }] },
      });
      assertStatus(d, [200, 201], 'Create private doc');
      state.privDocId = d.data?.id || d.data?.doc?.id;
      await api(ctx.baseUrl, 'PUT', `/api/docs/${state.privDocId}/permissions`, {
        token: users.member1.token,
        body: { visibility: 'private', entries: [] },
      });

      const listM2 = await api(ctx.baseUrl, 'GET', '/api/docs', { token: users.member2.token });
      assertStatus(listM2, 200, 'GET /api/docs as member2');
      const docs = Array.isArray(listM2.data) ? listM2.data : listM2.data?.docs || [];
      assert.equal(docs.some((x) => x.id === state.privDocId), false, 'Private doc leaked in list');

      const patchM2 = await api(ctx.baseUrl, 'PATCH', `/api/docs/${state.privDocId}`, {
        token: users.member2.token,
        body: { title: 'Hack' },
      });
      assertStatus(patchM2, [403, 404], 'Non-owner PATCH private doc');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T2-DOC-02',
    'M4',
    'Restricted doc denies unlisted user on PATCH /api/docs/:id (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
        token: users.admin.token,
        body: { title: 'Restricted T2 Doc', doc_type: 'wiki', blocks: [{ id: 'b1', type: 'p', text: 'Chỉ nhóm chỉ định' }] },
      });
      assertStatus(d, [200, 201], 'Create restricted doc');
      state.restrDocId = d.data?.id || d.data?.doc?.id;
      await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrDocId}/permissions`, {
        token: users.admin.token,
        body: { visibility: 'restricted', entries: [] },
      });

      const patchDenied = await api(ctx.baseUrl, 'PATCH', `/api/docs/${state.restrDocId}`, {
        token: users.member2.token,
        body: { title: 'Unauthorized edit' },
      });
      assertStatus(patchDenied, 403, 'Unlisted user PATCH restricted doc');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T2-DOC-03',
    'M4',
    'Restricted doc with view-only permission rejects PATCH /api/docs/:id (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const perm = await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrDocId}/permissions`, {
        token: users.admin.token,
        body: {
          visibility: 'restricted',
          entries: [{ subject_type: 'user', subject_id: users.member2.user.id, access_level: 'view' }],
        },
      });
      assertStatus(perm, [200, 201], 'Grant view-only permission');

      const writeDenied = await api(ctx.baseUrl, 'PATCH', `/api/docs/${state.restrDocId}`, {
        token: users.member2.token,
        body: { title: 'View-only trying to write' },
      });
      assertStatus(writeDenied, 403, 'View-only user PATCH restricted doc');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test('T2-DOC-04', 'M6', 'Guest with view-only access cannot post inline comments on restricted doc (403)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    if (!state.restrDocId) {
      const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
        token: users.admin.token,
        body: { title: 'Restricted T2 Doc Fallback', doc_type: 'wiki', blocks: [] },
      });
      state.restrDocId = d.data?.id || d.data?.doc?.id;
    }
    await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrDocId}/permissions`, {
      token: users.admin.token,
      body: {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: users.guest.user.id, access_level: 'view' }],
      },
    });
    const res = await api(ctx.baseUrl, 'POST', `/api/docs/${state.restrDocId}/comments`, {
      token: users.guest.token,
      body: { block_id: 'b1', content: 'Guest spam' },
    });
    assertStatus(res, 403, 'Guest commenting on view-only restricted doc');
  });

  suite.test('T2-DOC-05', 'M6', 'POST /api/links with missing source_id or target_id returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', '/api/links', {
      token: users.admin.token,
      body: { source_type: 'doc', source_id: '', target_type: 'task', target_id: '' },
    });
    assertStatus(res, 400, 'POST /api/links missing IDs');
  });

  suite.test('T2-DOC-06', 'M6', 'Deleting a doc cleans up or safely excludes stale entity_links without 500', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const d = await api(ctx.baseUrl, 'POST', '/api/docs', {
      token: users.admin.token,
      body: { title: 'Temp Link Doc', doc_type: 'note', blocks: [] },
    });
    const tempDocId = d.data?.id || d.data?.doc?.id;
    await api(ctx.baseUrl, 'POST', '/api/links', {
      token: users.admin.token,
      body: { source_type: 'doc', source_id: tempDocId, target_type: 'task', target_id: 'task-01' },
    });
    const del = await api(ctx.baseUrl, 'DELETE', `/api/docs/${tempDocId}`, { token: users.admin.token });
    assertStatus(del, 200, 'Delete linked doc');

    const backlinks = await api(
      ctx.baseUrl,
      'GET',
      '/api/links/backlinks?type=task&id=task-01',
      { token: users.admin.token },
    );
    assertStatus(backlinks, 200, 'GET backlinks after source doc deletion');
  });

  suite.test('T2-DOC-07', 'M6', 'POST /api/docs/:id/comments with empty content returns 400', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'POST', `/api/docs/${state.restrDocId}/comments`, {
      token: users.admin.token,
      body: { block_id: 'b1', content: '  ' },
    });
    assertStatus(res, 400, 'Empty doc comment');
  });

  suite.test('T2-DOC-08', 'M6', 'Non-owner non-admin cannot change doc ACL permissions (403/404)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrDocId}/permissions`, {
      token: users.admin.token,
      body: {
        visibility: 'restricted',
        entries: [{ subject_type: 'user', subject_id: users.member2.user.id, access_level: 'view' }],
      },
    });
    const res = await api(ctx.baseUrl, 'PUT', `/api/docs/${state.restrDocId}/permissions`, {
      token: users.member2.token,
      body: { entries: [{ subject_type: 'user', subject_id: users.guest.user.id, access_level: 'edit' }] },
    });
    assertStatus(res, 403, 'Non-owner trying to grant doc permissions');
  });

  // =========================================================================
  // Area H. DLP, Custom Roles & Webhooks (M7) — 10 tests
  // =========================================================================
  suite.test(
    'T2-ENT-01',
    'M4',
    'dlp_block_guest_download=true blocks guest on BOTH /content and /raw (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_block_guest_download: true } },
      });
      const ov = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.guest.token });
      const f = ov.data?.files?.[0];
      assert.ok(f?.id, 'Missing cloud file for DLP test');
      state.dlpFileId = f.id;

      const r1 = await api(ctx.baseUrl, 'GET', `/api/cloud/files/${f.id}/content`, { token: users.guest.token });
      assertStatus(r1, 403, 'DLP guest /content blocked');
      const r2 = await api(ctx.baseUrl, 'GET', `/api/cloud/files/${f.id}/raw`, { token: users.guest.token });
      assertStatus(r2, 403, 'DLP guest /raw blocked');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T2-ENT-02',
    'M4',
    'dlp_require_share_password=true rejects empty or missing password on share',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_require_share_password: true, dlp_external_share_disabled: false } },
      });
      const res = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.dlpFileId}/share`, {
        token: users.admin.token,
        body: { password: '' },
      });
      assertStatus(res, [400, 403], 'Share with empty password rejected under DLP');
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T2-ENT-03',
    'M4',
    'dlp_external_share_disabled=true rejects new shares and disables existing share tokens (403)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const createdShare = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.dlpFileId}/share`, {
        token: users.admin.token,
        body: { password: 'ValidPassword99' },
      });
      assertStatus(createdShare, [200, 201], 'Create share before disabling external shares');
      const tok = createdShare.data?.token || createdShare.data?.share?.token;

      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_external_share_disabled: true } },
      });
      const blockedNew = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${state.dlpFileId}/share`, {
        token: users.admin.token,
        body: { password: 'ValidPassword99' },
      });
      assertStatus(blockedNew, 403, 'New external share blocked');

      const blockedExisting = await api(ctx.baseUrl, 'GET', `/api/share/${tok}`);
      assertStatus(blockedExisting, 403, 'Existing external share blocked');

      // Restore org-ekotech DLP flags
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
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
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test('T2-ENT-04', 'M7', 'POST /api/admin/webhooks rejects invalid or non-HTTP(S) URLs (400)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    for (const badUrl of ['not-a-url', 'ftp://files.example.com/hook', 'javascript:alert(1)']) {
      const res = await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
        token: users.admin.token,
        body: { name: 'Bad URL', url: badUrl, events: ['task.created'] },
      });
      assertStatus(res, 400, `Invalid webhook URL ${badUrl}`);
    }
  });

  suite.test(
    'T2-ENT-05',
    'M5',
    'POST /api/admin/webhooks rejects empty events array (400)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const res = await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
        token: users.admin.token,
        body: { name: 'Empty Events', url: 'https://example.com/hook', events: [] },
      });
      assertStatus(res, 400, 'Empty webhook events array');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test('T2-ENT-06', 'M7', 'Webhook HMAC-SHA256 verification fails if payload byte is tampered', async () => {
    const secret = 'tamper-secret-key';
    const raw = JSON.stringify({ event: 'task.created', id: 'task-1' });
    const sig = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
    assert.equal(verifyWebhookSignature(raw, secret, sig), true);
    assert.equal(verifyWebhookSignature(raw.replace('task-1', 'task-2'), secret, sig), false);
  });

  suite.test('T2-ENT-07', 'M7', 'Built-in admin role cannot be deleted or stripped via /api/admin/roles (400/403)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const del = await api(ctx.baseUrl, 'DELETE', '/api/admin/roles/admin', {
      token: users.admin.token,
    });
    assertStatus(del, [400, 403], 'DELETE built-in admin role blocked');

    const patch = await api(ctx.baseUrl, 'PATCH', '/api/admin/roles/admin', {
      token: users.admin.token,
      body: { permissions: [] },
    });
    assertStatus(patch, [400, 403], 'PATCH built-in admin role blocked');
  });

  suite.test('T2-ENT-08', 'M7', 'POST /api/admin/roles rejects duplicate role_key or empty role_key (400/409)', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const empty = await api(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: users.admin.token,
      body: { role_key: '', label: 'Empty', permissions: [] },
    });
    assertStatus(empty, 400, 'Empty role_key');

    const dup = await api(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: users.admin.token,
      body: { role_key: 'admin', label: 'Dup Admin', permissions: ['*'] },
    });
    assertStatus(dup, [400, 409], 'Duplicate role_key admin');
  });

  suite.test('T2-ENT-09', 'M7', 'GET /api/admin/webhooks/:id/deliveries for unknown webhook returns 404', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const res = await api(ctx.baseUrl, 'GET', '/api/admin/webhooks/no-such-wh-999/deliveries', {
      token: users.admin.token,
    });
    assertStatus(res, 404, 'Unknown webhook deliveries');
  });

  suite.test('T2-ENT-10', 'M7', 'Custom RBAC role with read-only permissions is blocked (403) on write endpoints', async (ctx) => {
    const users = await loginDemoUsers(ctx.baseUrl);
    const rKey = `readonly_${Date.now().toString().slice(-4)}`;
    const rCreate = await api(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: users.admin.token,
      body: { role_key: rKey, label: 'ReadOnly Tester', permissions: ['cloud:read', 'audit:read'] },
    });
    assertStatus(rCreate, [200, 201], 'Create readonly role');

    const uEmail = `ro-${Date.now()}@ekotech.io.vn`;
    const uCreate = await api(ctx.baseUrl, 'POST', '/api/admin/users', {
      token: users.admin.token,
      body: { email: uEmail, name: 'RO User', password: 'Password123', role_key: rKey, role: 'Auditor', department: 'Ops' },
    });
    assertStatus(uCreate, [200, 201], 'Create user with custom readonly role');

    const roLogin = await api(ctx.baseUrl, 'POST', '/api/auth/login', {
      body: { email: uEmail, password: 'Password123' },
    });
    assertStatus(roLogin, 200, 'Login custom role user');
    const roToken = roLogin.data.token;

    const readOk = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: roToken });
    assertStatus(readOk, 200, 'ReadOnly role GET /api/cloud/overview allowed');

    const writeDenied = await api(ctx.baseUrl, 'POST', '/api/tasks', {
      token: roToken,
      body: { title: 'Should Be Blocked' },
    });
    assertStatus(writeDenied, 403, 'ReadOnly role POST /api/tasks blocked');
  });

  // =========================================================================
  // UPGRADE M2: Attendance Group, Check-in, Approvals & Cross-Org IDOR Boundaries
  // =========================================================================
  suite.test(
    'T2-U2-01',
    'M2',
    'Attendance Group rejects empty name or >64 chars (400)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const empty = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: { name: '   ', shift_type: 'fixed' },
      });
      assertStatus(empty, 400, 'Empty attendance group name');

      const tooLong = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: { name: 'A'.repeat(65), shift_type: 'fixed' },
      });
      assertStatus(tooLong, 400, 'Attendance group name > 64 chars');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-02',
    'M2',
    'Attendance Group rejects invalid GPS lat/lng (lat > 90) or radius < 10m (400)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const badLat = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: {
          name: 'Bad Lat Group',
          gps_enabled: true,
          gps_locations: [{ name: 'Bad', lat: 95.5, lng: 106.7, radius_m: 100 }],
        },
      });
      assertStatus(badLat, 400, 'Invalid latitude > 90');

      const badRadius = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: {
          name: 'Bad Radius Group',
          gps_enabled: true,
          gps_locations: [{ name: 'Tiny', lat: 10.77, lng: 106.7, radius_m: 5 }],
        },
      });
      assertStatus(badRadius, 400, 'GPS radius < 10m');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-03',
    'M2',
    'POST /api/attendance/groups/:id/wifi/batch-import with mixed valid/invalid MACs returns structured per-line error report',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const grp = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: { name: 'WiFi Import Boundary Group', wifi_enabled: true },
      });
      assertStatus(grp, [200, 201], 'Create group for batch-import test');
      const gid = grp.data?.id || grp.data?.group?.id;
      state.u2GroupId = gid;

      const res = await api(ctx.baseUrl, 'POST', `/api/attendance/groups/${gid}/wifi/batch-import`, {
        token: users.admin.token,
        body: {
          lines: [
            'Office-Main,AA:BB:CC:DD:EE:FF',
            'Bad-Format,not-a-mac',
            'Invalid-Hex,ZZ:11:22:33:44:55',
          ],
        },
      });
      assertStatus(res, [200, 207, 400], 'Batch import mixed MACs without 500');
      const errors = res.data?.errors || res.data?.invalid || [];
      assert.ok(errors.length >= 2, `Expected >=2 structured per-line MAC errors, got ${JSON.stringify(res.data)}`);
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-04',
    'M2',
    'Check-in outside GPS radius with allow_offsite=false returns 403, and missing required photo returns 400',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const grp = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.admin.token,
        body: {
          name: 'Strict Geofence Group',
          required_mode: 'custom',
          required_rules: [{ field: 'dept_member', op: 'contains', values: ['dept-ops'] }],
          gps_enabled: true,
          gps_locations: [{ name: 'HQ HCM', lat: 10.7769, lng: 106.7009, radius_m: 100 }],
          require_photo: true,
          allow_offsite: false,
        },
      });
      assertStatus(grp, [200, 201], 'Create strict geofence group');

      // Missing photo even inside radius -> 400
      const noPhoto = await api(ctx.baseUrl, 'POST', '/api/checkins/toggle', {
        token: users.member2.token,
        body: { mode: 'onsite', lat: 10.7769, lng: 106.7009 },
      });
      assertStatus(noPhoto, 400, 'Missing required check-in photo');

      // Outside geofence (~1000km away in Hanoi) with photo & allow_offsite=false -> 403
      const farAway = await api(ctx.baseUrl, 'POST', '/api/checkins/toggle', {
        token: users.member2.token,
        body: {
          mode: 'onsite',
          lat: 21.0285,
          lng: 105.8542,
          photo_data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      });
      assertStatus(farAway, 403, 'Outside GPS geofence with allow_offsite=false');
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-05',
    'M2',
    'Non-admin/non-owner member blocked (403) from creating/updating/deleting Attendance Groups',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const c = await api(ctx.baseUrl, 'POST', '/api/attendance/groups', {
        token: users.member1.token,
        body: { name: 'Unauthorized Group' },
      });
      assertStatus(c, 403, 'Member POST /api/attendance/groups');

      if (state.u2GroupId) {
        const u = await api(ctx.baseUrl, 'PUT', `/api/attendance/groups/${state.u2GroupId}`, {
          token: users.member1.token,
          body: { name: 'Hacked Group' },
        });
        assertStatus(u, 403, 'Member PUT /api/attendance/groups/:id');
        const d = await api(ctx.baseUrl, 'DELETE', `/api/attendance/groups/${state.u2GroupId}`, {
          token: users.member1.token,
        });
        assertStatus(d, 403, 'Member DELETE /api/attendance/groups/:id');
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-06',
    'M2',
    'Cross-org IDOR blocked (403/404) across all legacy endpoints (tasks, docs, sheets, base/records, calendar, approvals, deals, attendance/groups)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const orgBeta = await api(ctx.baseUrl, 'POST', '/api/orgs', {
        token: users.admin.token,
        body: { name: 'IDOR Target Beta Org' },
      });
      assertStatus(orgBeta, [200, 201], 'Create orgBeta');

      const task = (await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: 'Beta Task' } })).data;
      const doc = (await api(ctx.baseUrl, 'POST', '/api/docs', { token: users.admin.token, body: { title: 'Beta Doc' } })).data;
      const sheet = (await api(ctx.baseUrl, 'POST', '/api/sheets', { token: users.admin.token, body: { title: 'Beta Sheet' } })).data;
      const tbl = (await api(ctx.baseUrl, 'POST', '/api/base/tables', { token: users.admin.token, body: { name: 'Beta Base' } })).data;
      const rec = (await api(ctx.baseUrl, 'POST', `/api/base/tables/${tbl.id}/records`, { token: users.admin.token, body: { values: { f_title: 'x' } } })).data;
      const cal = (await api(ctx.baseUrl, 'POST', '/api/calendar', { token: users.admin.token, body: { title: 'Beta Cal', event_date: '2026-12-20', start_time: '10:00', end_time: '11:00' } })).data;
      const app = (await api(ctx.baseUrl, 'POST', '/api/approvals', { token: users.admin.token, body: { title: 'Beta App', amount_vnd: 10000 } })).data;
      const deal = (await api(ctx.baseUrl, 'POST', '/api/deals', { token: users.admin.token, body: { brand_name: 'Beta', campaign_title: 'Beta Deal' } })).data;
      const grp = (await api(ctx.baseUrl, 'POST', '/api/attendance/groups', { token: users.admin.token, body: { name: 'Beta Group' } })).data;
      const grpId = grp?.id || grp?.group?.id;

      // Switch admin back to org-ekotech and attempt cross-org IDOR mutations
      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', { token: users.admin.token, body: { org_id: 'org-ekotech' } });

      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/tasks/${task.id}`, { token: users.admin.token, body: { title: 'x' } }), [403, 404], 'IDOR task');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/docs/${doc.id}`, { token: users.admin.token, body: { title: 'x' } }), [403, 404], 'IDOR doc');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/sheets/${sheet.id}`, { token: users.admin.token, body: { title: 'x' } }), [403, 404], 'IDOR sheet');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/base/records/${rec.id}`, { token: users.admin.token, body: { values: {} } }), [403, 404], 'IDOR base record');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/calendar/${cal.id}`, { token: users.admin.token, body: { title: 'x' } }), [403, 404], 'IDOR calendar');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/approvals/${app.id}/decide`, { token: users.admin.token, body: { status: 'approved' } }), [403, 404], 'IDOR approval decide');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/deals/${deal.id}`, { token: users.admin.token, body: { stage: 'won' } }), [403, 404], 'IDOR deal');
      if (grpId) {
        assertStatus(await api(ctx.baseUrl, 'PUT', `/api/attendance/groups/${grpId}`, { token: users.admin.token, body: { name: 'x' } }), [403, 404], 'IDOR attendance group');
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T2-U2-07',
    'M2',
    'Approvals self-delegation returns 400 and resubmitting non-returned approval returns 409',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const selfDel = await api(ctx.baseUrl, 'POST', '/api/approvals/delegations', {
        token: users.manager1.token,
        body: { delegate_to: users.manager1.user.id, start_date: '2026-01-01', end_date: '2026-12-31' },
      });
      assertStatus(selfDel, 400, 'Approvals self-delegation rejected');

      const req = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
        token: users.member1.token,
        body: {
          workflow_id: 'wf-expense-tier',
          title: 'Resubmit Pending Guard',
          amount_vnd: 500000,
          custom_fields: { cost_center: 'OPS', payment_method: 'Chuyển khoản công ty' },
        },
      });
      assertStatus(req, [200, 201], 'Create pending approval');
      const appId = req.data?.approval?.id || req.data?.id;
      const badResubmit = await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/resubmit`, {
        token: users.member1.token,
        body: { title: 'Resubmit pending' },
      });
      assertStatus(badResubmit, 409, 'Resubmitting non-returned approval rejected with 409');
    },
    { phase: 'UPGRADE_M2' },
  );

  // =========================================================================
  // UPGRADE M3: Tasks, OKR & CRM Boundaries
  // =========================================================================
  suite.test(
    'T2-U3-01',
    'M3',
    'Invalid RRULE on recurring task returns 400 and negative CRM deal value_vnd returns 400',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const badRrule = await api(ctx.baseUrl, 'POST', '/api/tasks', {
        token: users.admin.token,
        body: { title: 'Bad RRULE Task', rrule: 'INVALID_RRULE_XYZ' },
      });
      assertStatus(badRrule, 400, 'Invalid task RRULE');

      const negDeal = await api(ctx.baseUrl, 'POST', '/api/deals', {
        token: users.admin.token,
        body: { brand_name: 'NegBrand', campaign_title: 'NegDeal', value_vnd: -1000000 },
      });
      assertStatus(negDeal, 400, 'Negative CRM deal value_vnd');
    },
    { phase: 'UPGRADE_M3' },
  );

  suite.test(
    'T2-U3-02',
    'M3',
    'OKR check-in rejects invalid progress (<0 or >100) or invalid confidence (400)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const okr = await api(ctx.baseUrl, 'POST', '/api/okrs', {
        token: users.admin.token,
        body: { objective: 'OKR Boundary Check', key_results: [{ title: 'KR1', target: '100' }] },
      });
      assertStatus(okr, [200, 201], 'Create OKR');
      const bad = await api(ctx.baseUrl, 'POST', `/api/okrs/${okr.data.id}/check-in`, {
        token: users.admin.token,
        body: { progress: 150, confidence: 'invalid_state' },
      });
      assertStatus(bad, 400, 'Invalid OKR check-in progress/confidence');
    },
    { phase: 'UPGRADE_M3' },
  );

  // =========================================================================
  // UPGRADE M4: Base, Sheet, Docs & Drive Boundaries
  // =========================================================================
  suite.test(
    'T2-U4-01',
    'M4',
    'Wrong share password returns 401/403 and deleting parent doc with children leaves GET /api/docs healthy (200)',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const ov = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.admin.token });
      const file = ov.data?.files?.[0];
      assert.ok(file?.id, 'Missing cloud file');
      const sh = await api(ctx.baseUrl, 'POST', `/api/cloud/files/${file.id}/share`, {
        token: users.admin.token,
        body: { password: 'RightPassword123' },
      });
      assertStatus(sh, [200, 201], 'Create password share');
      const wrong = await api(ctx.baseUrl, 'POST', `/api/share/${sh.data.token}/download`, {
        body: { password: 'WrongPassword' },
      });
      assertStatus(wrong, [401, 403], 'Wrong share password rejected');

      const parent = await api(ctx.baseUrl, 'POST', '/api/docs', {
        token: users.admin.token,
        body: { title: 'Parent Doc Boundary' },
      });
      const child = await api(ctx.baseUrl, 'POST', '/api/docs', {
        token: users.admin.token,
        body: { title: 'Child Doc Boundary', parent_id: parent.data.id },
      });
      assertStatus(child, [200, 201], 'Create child doc');
      await api(ctx.baseUrl, 'DELETE', `/api/docs/${parent.data.id}`, { token: users.admin.token });
      const listAfter = await api(ctx.baseUrl, 'GET', '/api/docs', { token: users.admin.token });
      assertStatus(listAfter, 200, 'GET /api/docs after deleting parent doc');
    },
    { phase: 'UPGRADE_M4' },
  );

  // =========================================================================
  // UPGRADE M5: Calendar Room Double-Booking, RRULE & Mail Rules Boundaries
  // =========================================================================
  suite.test(
    'T2-U5-01',
    'M5',
    'Calendar meeting room double-booking on overlapping time slot returns 409',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const first = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.admin.token,
        body: {
          title: 'Room Booking 1',
          event_date: '2026-12-22',
          start_time: '14:00',
          end_time: '15:30',
          room_or_link: 'Phòng họp Sài Gòn',
        },
      });
      assertStatus(first, [200, 201], 'First room booking');

      const overlap = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.manager1.token,
        body: {
          title: 'Room Booking Conflict',
          event_date: '2026-12-22',
          start_time: '14:30',
          end_time: '16:00',
          room_or_link: 'Phòng họp Sài Gòn',
        },
      });
      assertStatus(overlap, 409, 'Overlapping room booking rejected with 409');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test(
    'T2-U5-02',
    'M5',
    'Invalid Calendar RRULE returns 400 and invalid Mail filter rule returns 400',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const badCal = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.admin.token,
        body: {
          title: 'Bad RRULE Event',
          event_date: '2026-12-23',
          start_time: '09:00',
          end_time: '10:00',
          rrule: 'NOT_AN_RRULE',
        },
      });
      assertStatus(badCal, 400, 'Invalid calendar RRULE');

      const badRule = await api(ctx.baseUrl, 'POST', '/api/mail/rules', {
        token: users.admin.token,
        body: { name: '', match_value: '' },
      });
      assertStatus(badRule, 400, 'Invalid mail filter rule');
    },
    { phase: 'UPGRADE_M5' },
  );

  return suite;
}
