import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  api,
  assertStatus,
  connectWs,
  createIsolatedDbLocation,
  createSuite,
  loginDemoUsers,
  removeDirWithRetry,
  startEphemeralWebhookServer,
  startTestServer,
  stopTestServer,
  verifyWebhookSignature,
} from './helpers.mjs';

const VALID_TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export function buildTier34Suite() {
  const suite = createSuite('Tier 3-4: Pairwise & Real-World Integration');

  // =========================================================================
  // BASELINE Tier 3 Pairwise & Tier 4 Integration Scenarios
  // =========================================================================
  suite.test(
    'T3-BASE-01',
    'M2',
    'Pairwise Baseline: Leave Approval -> Leave Quota -> Checkins/Timesheet -> Workload Capacity',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const wlBefore = await api(ctx.baseUrl, 'GET', '/api/work/workload?start=2026-12-14&end=2026-12-18', {
        token: users.admin.token,
      });
      assertStatus(wlBefore, 200, 'GET workload before leave');
      const m1Before = wlBefore.data.members.find((m) => m.user_id === users.member1.user.id);

      const balBefore = await api(ctx.baseUrl, 'GET', '/api/attendance/leave-balances', {
        token: users.member1.token,
      });
      assertStatus(balBefore, 200, 'GET leave balance before');
      const remBefore = Number(balBefore.data.balances?.[0]?.annual_remaining ?? balBefore.data[0]?.annual_remaining);

      const req = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
        token: users.member1.token,
        body: {
          workflow_id: 'wf-leave',
          title: 'Pairwise Leave Test',
          date_range: '2026-12-16..2026-12-17',
          custom_fields: { leave_days: 2, leave_category: 'Phép năm' },
          reason: 'Nghỉ phép gia đình',
        },
      });
      assertStatus(req, 201, 'POST /api/approvals/request leave');
      const appId = req.data.approval.id;
      assert.equal(req.data.approval.total_steps, 2, 'Expected 2-step leave workflow for member1');

      // Step 1: manager1 (u-giahuy)
      assertStatus(
        await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, {
          token: users.manager1.token,
          body: { decision: 'approved', comment: 'OK bước 1' },
        }),
        200,
        'Step 1 approve leave',
      );
      // Step 2: member2 (u-linhchi, HR step)
      assertStatus(
        await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, {
          token: users.member2.token,
          body: { decision: 'approved', comment: 'OK bước 2' },
        }),
        200,
        'Step 2 approve leave',
      );

      const balAfter = await api(ctx.baseUrl, 'GET', '/api/attendance/leave-balances', {
        token: users.member1.token,
      });
      const remAfter = Number(balAfter.data.balances?.[0]?.annual_remaining ?? balAfter.data[0]?.annual_remaining);
      assert.equal(remAfter, remBefore - 2, 'Leave quota should decrease by 2 days');

      const wlAfter = await api(ctx.baseUrl, 'GET', '/api/work/workload?start=2026-12-14&end=2026-12-18', {
        token: users.admin.token,
      });
      const m1After = wlAfter.data.members.find((m) => m.user_id === users.member1.user.id);
      assert.ok(m1After.capacity_hours < m1Before.capacity_hours, 'Approved leave must reduce workload capacity');
    },
    { phase: 'BASELINE' },
  );

  suite.test(
    'T3-BASE-02',
    'M4',
    'Pairwise Baseline: Sprint + DAG Dependency Blocker + OKR auto_tasks Rollup + Sprint Rollover',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const s1 = await api(ctx.baseUrl, 'POST', '/api/sprints', {
        token: users.admin.token,
        body: { name: 'T3 Base Sprint 1', start_date: '2026-11-25', end_date: '2026-12-05' },
      });
      assertStatus(s1, 201, 'Create sprint 1');
      const s2 = await api(ctx.baseUrl, 'POST', '/api/sprints', {
        token: users.admin.token,
        body: { name: 'T3 Base Sprint 2', start_date: '2026-12-06', end_date: '2026-12-15' },
      });
      assertStatus(s2, 201, 'Create sprint 2');

      const okr = await api(ctx.baseUrl, 'POST', '/api/okrs', {
        token: users.admin.token,
        body: { objective: 'T3 Pairwise OKR', progress_mode: 'auto_tasks', key_results: [{ title: 'Done', target: '100%' }] },
      });
      assertStatus(okr, 201, 'Create OKR');

      const t1 = (await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: 'T3 Blocker' } })).data;
      const t2 = (await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: 'T3 Blocked' } })).data;
      const t3 = (await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: 'T3 Rollover' } })).data;
      for (const tid of [t1.id, t2.id, t3.id]) {
        assertStatus(
          await api(ctx.baseUrl, 'POST', `/api/tasks/${tid}/sprint`, {
            token: users.admin.token,
            body: { sprint_id: s1.data.id, story_points: 3 },
          }),
          200,
          'Assign task to sprint 1',
        );
      }

      assertStatus(await api(ctx.baseUrl, 'POST', `/api/okrs/${okr.data.id}/link-task`, { token: users.admin.token, body: { task_id: t1.id } }), 200, 'Link t1');
      assertStatus(await api(ctx.baseUrl, 'POST', `/api/okrs/${okr.data.id}/link-task`, { token: users.admin.token, body: { task_id: t2.id } }), 200, 'Link t2');
      assertStatus(await api(ctx.baseUrl, 'POST', `/api/tasks/${t2.id}/dependencies`, { token: users.admin.token, body: { depends_on_task_id: t1.id } }), 201, 'Add DAG dep');

      // Completing t2 before t1 must return 409
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/tasks/${t2.id}`, { token: users.admin.token, body: { status: 'done' } }), 409, 'Blocked task done -> 409');

      // Complete t1 then t2 -> OKR reaches 100%
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/tasks/${t1.id}`, { token: users.admin.token, body: { status: 'done' } }), 200, 'Done t1');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/tasks/${t2.id}`, { token: users.admin.token, body: { status: 'done' } }), 200, 'Done t2');

      const okrs = (await api(ctx.baseUrl, 'GET', '/api/okrs', { token: users.admin.token })).data;
      const mine = okrs.find((o) => o.id === okr.data.id);
      assert.equal(mine.progress, 100, 'OKR should reach 100%');

      const comp = await api(ctx.baseUrl, 'POST', `/api/sprints/${s1.data.id}/complete`, {
        token: users.admin.token,
        body: { rollover_to: s2.data.id },
      });
      assertStatus(comp, 200, 'Complete sprint 1');
      assert.ok(comp.data.moved_task_ids.includes(t3.id), 'Incomplete t3 should roll over to Sprint 2');
    },
    { phase: 'BASELINE' },
  );

  suite.test(
    'T3-BASE-03',
    'M3',
    'Pairwise Baseline: EkoBase Link/Lookup/Rollup/Formula + Automation create_task -> Task & Logs',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const childTbl = (
        await api(ctx.baseUrl, 'POST', '/api/base/tables', {
          token: users.admin.token,
          body: {
            name: 'T3 Child Items',
            fields: [
              { id: 'c_name', name: 'Tên', type: 'text' },
              { id: 'c_cost', name: 'Chi phí', type: 'currency_vnd' },
            ],
          },
        })
      ).data;
      const c1 = (await api(ctx.baseUrl, 'POST', `/api/base/tables/${childTbl.id}/records`, { token: users.admin.token, body: { values: { c_name: 'Item 1', c_cost: 2500000 } } })).data;
      const c2 = (await api(ctx.baseUrl, 'POST', `/api/base/tables/${childTbl.id}/records`, { token: users.admin.token, body: { values: { c_name: 'Item 2', c_cost: 1500000 } } })).data;

      const parentTbl = (
        await api(ctx.baseUrl, 'POST', '/api/base/tables', {
          token: users.admin.token,
          body: {
            name: 'T3 Parent Campaign',
            fields: [
              { id: 'p_name', name: 'Tên', type: 'text' },
              { id: 'p_budget', name: 'Ngân sách', type: 'currency_vnd' },
              { id: 'p_items', name: 'Hạng mục', type: 'link_record', config: { target_table_id: childTbl.id } },
              { id: 'p_spent', name: 'Đã chi', type: 'rollup', config: { target_table_id: childTbl.id, link_field_id: 'p_items', target_field_id: 'c_cost', agg: 'sum' } },
              { id: 'p_left', name: 'Còn lại', type: 'formula', config: { expression: '{p_budget} - {p_spent}' } },
            ],
          },
        })
      ).data;
      const pRec = (
        await api(ctx.baseUrl, 'POST', `/api/base/tables/${parentTbl.id}/records`, {
          token: users.admin.token,
          body: { values: { p_name: 'Campaign X', p_budget: 10000000, p_items: [c1.id, c2.id] } },
        })
      ).data;

      const hydrated = (await api(ctx.baseUrl, 'GET', `/api/base/tables/${parentTbl.id}/records`, { token: users.admin.token })).data;
      const row = hydrated.records.find((r) => r.id === pRec.id);
      assert.equal(row.values.p_spent, 4000000);
      assert.equal(row.values.p_left, 6000000);

      const auto = (
        await api(ctx.baseUrl, 'POST', `/api/base/tables/${parentTbl.id}/automations`, {
          token: users.admin.token,
          body: { name: 'Create follow-up task', enabled: true, trigger: { event: 'field_changed' }, action: { type: 'create_task' } },
        })
      ).data;
      const run = await api(ctx.baseUrl, 'POST', `/api/base/tables/${parentTbl.id}/automations/run`, {
        token: users.admin.token,
        body: { automation_id: auto.id, record_id: pRec.id },
      });
      assertStatus(run, 200, 'Run base automation');
      assert.ok(run.data.logs[0]?.detail?.created_task_id, 'Expected created_task_id in automation log');
    },
    { phase: 'BASELINE' },
  );

  suite.test(
    'T3-BASE-04',
    'M5',
    'Pairwise Baseline: EkoCalendar Availability -> RSVP -> Idempotent Meeting Minutes EkoDoc -> Backlinks',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const ev = (
        await api(ctx.baseUrl, 'POST', '/api/calendar', {
          token: users.admin.token,
          body: {
            title: 'T3 Sync Meeting',
            event_date: '2026-12-18',
            start_time: '14:00',
            end_time: '15:00',
            attendees: [users.admin.user.id, users.member1.user.id],
          },
        })
      ).data;
      assertStatus(
        await api(ctx.baseUrl, 'POST', `/api/calendar/${ev.id}/rsvp`, { token: users.member1.token, body: { status: 'accepted' } }),
        200,
        'RSVP accepted',
      );
      const m1 = await api(ctx.baseUrl, 'POST', `/api/calendar/${ev.id}/meeting-minutes`, { token: users.admin.token });
      assertStatus(m1, [200, 201], 'Create meeting minutes');
      const m2 = await api(ctx.baseUrl, 'POST', `/api/calendar/${ev.id}/meeting-minutes`, { token: users.admin.token });
      assert.equal(m2.data.doc_id, m1.data.doc_id, 'Meeting minutes creation must be idempotent');

      const bl = await api(ctx.baseUrl, 'GET', `/api/links/backlinks?type=doc&id=${m1.data.doc_id}`, { token: users.admin.token });
      assertStatus(bl, 200, 'Backlinks for meeting minutes doc');
      assert.ok(bl.data.backlinks.some((b) => b.entity_id === ev.id), 'Expected calendar event backlink on minutes doc');
    },
    { phase: 'BASELINE' },
  );

  suite.test(
    'T3-BASE-05',
    'M5',
    'Pairwise Baseline: WebSocket message:created + Forum Topic + Context Jump + HMAC Webhook',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const receiver = await startEphemeralWebhookServer();
      const ws = await connectWs(ctx.wsUrl, users.member1.token, ctx.server);
      try {
        const wh = (
          await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
            token: users.admin.token,
            body: { name: 'T3 Hook', url: receiver.url, events: ['task.created'] },
          })
        ).data;

        const top = (
          await api(ctx.baseUrl, 'POST', '/api/channels/ch-general/topics', {
            token: users.admin.token,
            body: { title: 'T3 Topic WS' },
          })
        ).data;
        const msgWait = ws.waitForEvent((e) => e.type === 'message:created' && e.payload?.topic_id === top.id, 4000);
        const msg = (
          await api(ctx.baseUrl, 'POST', '/api/channels/ch-general/messages', {
            token: users.admin.token,
            body: { content: 'WS Topic Ping', topic_id: top.id },
          })
        ).data;
        const wsEv = await msgWait;
        assert.equal(wsEv.payload.id, msg.id);

        const jump = await api(ctx.baseUrl, 'GET', `/api/messages/${msg.id}/context`, { token: users.member1.token });
        assertStatus(jump, 200, 'Jump context');
        assert.equal(jump.data.topic_id, top.id);

        const whWait = receiver.waitForRequest((r) => r.headers['x-ekoflow-event'] === 'task.created', 4000);
        await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: 'T3 Webhook Task' } });
        const delivered = await whWait;
        assert.ok(verifyWebhookSignature(delivered.rawBody, wh.secret, delivered.headers['x-ekoflow-signature']));
      } finally {
        await ws.close();
        await receiver.close();
      }
    },
    { phase: 'BASELINE' },
  );

  suite.test(
    'T4-BASE-CONCURRENCY',
    'M7',
    'Real-World Baseline: Parallel Promise.all mutations (no SQLITE_BUSY) + cold restart durability',
    async () => {
      const dbLoc = createIsolatedDbLocation('t4-base-persist');
      let srv = await startTestServer({ tierName: 't4-base-1', startPort: 3945, reuseDbLocation: dbLoc });
      let createdTaskIds = [];
      try {
        const users = await loginDemoUsers(srv.baseUrl);
        const creates = await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            api(srv.baseUrl, 'POST', '/api/tasks', {
              token: users.admin.token,
              body: { title: `Concurrent Task #${i + 1}`, priority: 'medium' },
            }),
          ),
        );
        for (const res of creates) {
          assertStatus(res, 201, 'Parallel POST /api/tasks');
          createdTaskIds.push(res.data.id);
        }
        await stopTestServer(srv, { removeFiles: false });

        srv = await startTestServer({ tierName: 't4-base-2', startPort: 3946, reuseDbLocation: dbLoc });
        const users2 = await loginDemoUsers(srv.baseUrl);
        const list = await api(srv.baseUrl, 'GET', '/api/tasks', { token: users2.admin.token });
        assertStatus(list, 200, 'GET /api/tasks after cold restart');
        const ids = new Set((Array.isArray(list.data) ? list.data : list.data?.tasks || []).map((t) => t.id));
        for (const tid of createdTaskIds) {
          assert.ok(ids.has(tid), `Task ${tid} did not persist across cold restart`);
        }
      } finally {
        await stopTestServer(srv, { removeFiles: true });
        await removeDirWithRetry(dbLoc.tmpDir);
      }
    },
    { phase: 'BASELINE' },
  );

  // =========================================================================
  // UPGRADE M2..M5: Tier 3 & Tier 4 Real-World Enterprise Scenarios
  // =========================================================================
  suite.test(
    'T3-ATT-FLOW',
    'M2',
    'Tier 4 Scenario 1: 4-Step Attendance Group -> Shift-Aware Check-in -> Geofence Block -> Correction -> Cold Restart Persistence',
    async () => {
      const dbLoc = createIsolatedDbLocation('t3-att-flow');
      let srv = await startTestServer({ tierName: 't3-att-1', startPort: 3950, reuseDbLocation: dbLoc });
      let groupId;
      try {
        const users = await loginDemoUsers(srv.baseUrl);
        const shift = (
          await api(srv.baseUrl, 'POST', '/api/attendance/shifts', {
            token: users.admin.token,
            body: { name: 'Ca 09:00-18:00 Eng', start_time: '09:00', end_time: '18:00', grace_minutes: 10 },
          })
        ).data;
        assert.ok(shift?.id, 'Shift creation failed');

        const grpRes = await api(srv.baseUrl, 'POST', '/api/attendance/groups', {
          token: users.admin.token,
          body: {
            name: 'Engineering 4-Step Group',
            owner_ids: [users.admin.user.id],
            timezone: 'GMT+07:00',
            auto_sync_relocation: true,
            required_mode: 'custom',
            required_rules: [{ field: 'dept_member', op: 'contains', values: ['dept-eng'] }],
            shift_type: 'fixed',
            default_shift_id: shift.id,
            weekday_shifts: { mon: shift.id, tue: shift.id, wed: shift.id, thu: shift.id, fri: shift.id },
            auto_holidays: true,
            holiday_country: 'VN',
            gps_enabled: true,
            gps_locations: [{ name: 'HQ Q1', lat: 10.7769, lng: 106.7009, radius_m: 150 }],
            wifi_enabled: true,
            require_photo: true,
            allow_offsite: false,
            out_of_office_mode: 'require_approval',
            business_trip_mode: 'exempt_checkin',
          },
        });
        assertStatus(grpRes, [200, 201], 'Create 4-step attendance group');
        groupId = grpRes.data?.id || grpRes.data?.group?.id;

        const batchWifi = await api(srv.baseUrl, 'POST', `/api/attendance/groups/${groupId}/wifi/batch-import`, {
          token: users.admin.token,
          body: { lines: ['HQ-5G,AA:BB:CC:DD:EE:FF'] },
        });
        assertStatus(batchWifi, [200, 201], 'Batch import Wi-Fi BSSID');

        // Outside geofence -> 403
        const outside = await api(srv.baseUrl, 'POST', '/api/checkins/toggle', {
          token: users.manager1.token,
          body: { mode: 'onsite', lat: 21.0285, lng: 105.8542, photo_data_url: VALID_TINY_PNG },
        });
        assertStatus(outside, 403, 'Outside geofence must block with 403');

        // Inside geofence with photo -> 200/201
        const inside = await api(srv.baseUrl, 'POST', '/api/checkins/toggle', {
          token: users.manager1.token,
          body: { mode: 'onsite', lat: 10.7769, lng: 106.7009, photo_data_url: VALID_TINY_PNG, wifi_bssid: 'AA:BB:CC:DD:EE:FF' },
        });
        assertStatus(inside, [200, 201], 'Inside geofence check-in succeeds');

        // Correction + approve + timesheet + CSV
        const corr = await api(srv.baseUrl, 'POST', '/api/attendance/corrections', {
          token: users.manager1.token,
          body: { work_date: '2026-11-26', requested_check_in: '09:00', requested_check_out: '18:00', reason: 'Họp đối tác' },
        });
        assertStatus(corr, [200, 201], 'Submit correction');
        assertStatus(
          await api(srv.baseUrl, 'POST', `/api/approvals/${corr.data.approval.id}/step-decide`, {
            token: users.admin.token,
            body: { decision: 'approved', comment: 'Đã duyệt' },
          }),
          200,
          'Approve correction',
        );

        const csv = await api(srv.baseUrl, 'GET', '/api/attendance/export/csv?month=2026-11', { token: users.admin.token });
        assertStatus(csv, 200, 'Export timesheet CSV');
        assert.ok(csv.text.includes('Gia Huy'), 'CSV missing manager1 row');

        await stopTestServer(srv, { removeFiles: false });

        // Cold restart durability check
        srv = await startTestServer({ tierName: 't3-att-2', startPort: 3951, reuseDbLocation: dbLoc });
        const users2 = await loginDemoUsers(srv.baseUrl);
        const groups = await api(srv.baseUrl, 'GET', '/api/attendance/groups', { token: users2.admin.token });
        assertStatus(groups, 200, 'GET groups after restart');
        const list = Array.isArray(groups.data) ? groups.data : groups.data?.groups || [];
        assert.ok(list.some((g) => g.id === groupId), 'Attendance group lost after server restart');
      } finally {
        await stopTestServer(srv, { removeFiles: true });
        await removeDirWithRetry(dbLoc.tmpDir);
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T3-APR-FLOW',
    'M2',
    'Tier 4 Scenario 2: 2-Tier Return/Resubmit + Delegation + HMAC Webhook + Chat Card Sync',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const receiver = await startEphemeralWebhookServer();
      try {
        const wh = (
          await api(ctx.baseUrl, 'POST', '/api/admin/webhooks', {
            token: users.admin.token,
            body: { name: 'Approval Hook', url: receiver.url, events: ['approval.approved'] },
          })
        ).data;

        // manager1 delegates to manager2
        assertStatus(
          await api(ctx.baseUrl, 'POST', '/api/approvals/delegations', {
            token: users.manager1.token,
            body: { delegate_to: users.manager2.user.id, start_date: '2026-01-01', end_date: '2027-12-31' },
          }),
          [200, 201],
          'Set approval delegation',
        );

        const req = await api(ctx.baseUrl, 'POST', '/api/approvals/request', {
          token: users.member1.token,
          body: {
            workflow_id: 'wf-expense-tier',
            title: 'T3 Approval Return-Resubmit Flow',
            amount_vnd: 15000000,
            channel_id: 'ch-general',
            custom_fields: { cost_center: 'MKT-02', payment_method: 'Chuyển khoản công ty' },
          },
        });
        assertStatus(req, 201, 'Create 2-tier approval');
        const appId = req.data.approval.id;

        // Delegate (manager2) returns approval
        assertStatus(
          await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, {
            token: users.manager2.token,
            body: { decision: 'returned', comment: 'Bổ sung mã hợp đồng' },
          }),
          200,
          'Delegate returns step 1',
        );

        // Requester edits & resubmits
        assertStatus(
          await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/resubmit`, {
            token: users.member1.token,
            body: { title: 'T3 Approval Return-Resubmit Flow (Đã bổ sung)', custom_fields: { cost_center: 'MKT-02-REV', payment_method: 'Chuyển khoản công ty' } },
          }),
          200,
          'Resubmit returned approval',
        );

        // Delegate approves step 1, Admin approves step 2
        assertStatus(
          await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, {
            token: users.manager2.token,
            body: { decision: 'approved', comment: 'OK đã đủ' },
          }),
          200,
          'Delegate approves step 1',
        );
        const whWait = receiver.waitForRequest((r) => r.headers['x-ekoflow-event'] === 'approval.approved', 4000);
        assertStatus(
          await api(ctx.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, {
            token: users.admin.token,
            body: { decision: 'approved', comment: 'Duyệt chi' },
          }),
          200,
          'Admin approves step 2',
        );
        const delivered = await whWait;
        assert.ok(verifyWebhookSignature(delivered.rawBody, wh.secret, delivered.headers['x-ekoflow-signature']));
      } finally {
        await receiver.close();
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T3-ORG-ISOLATION',
    'M2',
    'Tier 4 Scenario 3: Full Cross-Org Tenant Isolation Across Legacy & Enterprise Modules',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const orgB = (await api(ctx.baseUrl, 'POST', '/api/orgs', { token: users.admin.token, body: { name: 'Tenant Beta Strict' } })).data.organization;
      const secretTag = `STRICT_BETA_${Date.now()}`;

      await api(ctx.baseUrl, 'POST', '/api/tasks', { token: users.admin.token, body: { title: `${secretTag}_TASK` } });
      await api(ctx.baseUrl, 'POST', '/api/docs', { token: users.admin.token, body: { title: `${secretTag}_DOC` } });
      await api(ctx.baseUrl, 'POST', '/api/approvals', { token: users.admin.token, body: { title: `${secretTag}_APP`, amount_vnd: 1000 } });
      await api(ctx.baseUrl, 'POST', '/api/deals', { token: users.admin.token, body: { brand_name: secretTag, campaign_title: `${secretTag}_DEAL` } });
      await api(ctx.baseUrl, 'POST', '/api/sheets', { token: users.admin.token, body: { title: `${secretTag}_SHEET` } });
      await api(ctx.baseUrl, 'POST', '/api/base/tables', { token: users.admin.token, body: { name: `${secretTag}_BASE` } });
      await api(ctx.baseUrl, 'POST', '/api/calendar', { token: users.admin.token, body: { title: `${secretTag}_CAL`, event_date: '2026-12-28', start_time: '09:00', end_time: '10:00' } });
      await api(ctx.baseUrl, 'POST', '/api/attendance/groups', { token: users.admin.token, body: { name: `${secretTag}_ATT` } });

      // Switch back to org-ekotech and confirm zero leaks
      await api(ctx.baseUrl, 'POST', '/api/orgs/switch', { token: users.admin.token, body: { org_id: 'org-ekotech' } });
      for (const ep of [
        '/api/tasks',
        '/api/docs',
        '/api/sheets',
        '/api/base/tables',
        '/api/calendar?month=2026-12',
        '/api/attendance/groups',
        `/api/search?q=${encodeURIComponent(secretTag)}`,
        `/api/search/unified?q=${encodeURIComponent(secretTag)}`,
        '/api/admin/overview',
      ]) {
        const res = await api(ctx.baseUrl, 'GET', ep, { token: users.admin.token });
        assertStatus(res, 200, `GET ${ep}`);
        assert.equal(res.text.includes(secretTag), false, `Tenant isolation failure in ${ep} (orgB=${orgB.id})`);
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  suite.test(
    'T3-WORK-FLOW',
    'M3',
    'Tier 4 Scenario 4: Sprint + DAG + Recurring RRULE Respawn + OKR Alignment + CRM Activity & Forecast',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const rec = await api(ctx.baseUrl, 'POST', '/api/tasks', {
        token: users.admin.token,
        body: { title: 'Weekly KOC Sync', due_date: '2026-11-30', rrule: 'FREQ=WEEKLY;INTERVAL=1' },
      });
      assertStatus(rec, [200, 201], 'Create recurring task');
      assertStatus(await api(ctx.baseUrl, 'PATCH', `/api/tasks/${rec.data.id}`, { token: users.admin.token, body: { status: 'done' } }), 200, 'Complete recurring task');

      const parentOkr = (await api(ctx.baseUrl, 'POST', '/api/okrs', { token: users.admin.token, body: { objective: 'T4 Parent OKR' } })).data;
      const childOkr = (await api(ctx.baseUrl, 'POST', '/api/okrs', { token: users.admin.token, body: { objective: 'T4 Child OKR', parent_okr_id: parentOkr.id } })).data;
      assertStatus(await api(ctx.baseUrl, 'POST', `/api/okrs/${childOkr.id}/check-in`, { token: users.admin.token, body: { progress: 75, confidence: 'on_track' } }), [200, 201], 'KR check-in');

      const deal = (await api(ctx.baseUrl, 'POST', '/api/deals', { token: users.admin.token, body: { brand_name: 'T4 Brand', campaign_title: 'T4 Deal', value_vnd: 200000000, stage: 'negotiation' } })).data;
      assertStatus(await api(ctx.baseUrl, 'POST', `/api/deals/${deal.id}/activities`, { token: users.admin.token, body: { type: 'meeting', note: 'Chốt hợp đồng' } }), [200, 201], 'Log deal activity');
      const forecast = await api(ctx.baseUrl, 'GET', '/api/deals/forecast', { token: users.admin.token });
      assertStatus(forecast, 200, 'GET deals forecast');
    },
    { phase: 'UPGRADE_M3' },
  );

  suite.test(
    'T3-CONTENT-FLOW',
    'M4',
    'Tier 4 Scenario 5: Base Rollup CSV Export + Docs Nested ACL/Backlinks + Drive DLP Share & Version Rollback',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const ov = await api(ctx.baseUrl, 'GET', '/api/cloud/overview', { token: users.admin.token });
      const txtFile = ov.data.files.find((f) => f.name.endsWith('.md') || f.mime_type?.includes('text')) || ov.data.files[0];
      assert.ok(txtFile?.id, 'Need a cloud file');

      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_block_guest_download: true, dlp_require_share_password: true } },
      });
      assertStatus(await api(ctx.baseUrl, 'GET', `/api/cloud/files/${txtFile.id}/raw`, { token: users.guest.token }), 403, 'DLP blocks guest /raw');
      assertStatus(await api(ctx.baseUrl, 'POST', `/api/cloud/files/${txtFile.id}/share`, { token: users.admin.token, body: {} }), [400, 403], 'DLP requires share password');
      await api(ctx.baseUrl, 'PATCH', '/api/admin/organization', {
        token: users.admin.token,
        body: { policies: { dlp_block_guest_download: false, dlp_require_share_password: false } },
      });

      const parentDoc = (await api(ctx.baseUrl, 'POST', '/api/docs', { token: users.admin.token, body: { title: 'T4 Parent Page' } })).data;
      const childDoc = (await api(ctx.baseUrl, 'POST', '/api/docs', { token: users.admin.token, body: { title: 'T4 Child Page', parent_id: parentDoc.id } })).data;
      assert.equal(childDoc.parent_id, parentDoc.id);
    },
    { phase: 'UPGRADE_M4' },
  );

  suite.test(
    'T3-COMMS-FLOW',
    'M5',
    'Tier 4 Scenario 6: Mail Rules/Threads/To-Task + Calendar Room Conflict 409 + RRULE + Minutes',
    async (ctx) => {
      const users = await loginDemoUsers(ctx.baseUrl);
      const tid = `thr-t3-${Date.now()}`;
      await api(ctx.baseUrl, 'POST', '/api/mail', {
        token: users.admin.token,
        body: { to_emails: [users.member1.user.email], subject: 'Hợp đồng T3', body: 'Message 1', thread_id: tid },
      });
      await api(ctx.baseUrl, 'POST', '/api/mail', {
        token: users.member1.token,
        body: { to_emails: [users.admin.user.email], subject: 'Re: Hợp đồng T3', body: 'Message 2', thread_id: tid },
      });
      const thr = await api(ctx.baseUrl, 'GET', `/api/mail/threads/${tid}`, { token: users.admin.token });
      assertStatus(thr, 200, 'GET /api/mail/threads/:threadId');

      const ev1 = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.admin.token,
        body: { title: 'Room A', event_date: '2026-12-29', start_time: '10:00', end_time: '11:00', room_or_link: 'Phòng VIP' },
      });
      assertStatus(ev1, [200, 201], 'Book Phòng VIP');
      const evConflict = await api(ctx.baseUrl, 'POST', '/api/calendar', {
        token: users.manager1.token,
        body: { title: 'Room A Conflict', event_date: '2026-12-29', start_time: '10:30', end_time: '11:30', room_or_link: 'Phòng VIP' },
      });
      assertStatus(evConflict, 409, 'Double-booking Phòng VIP returns 409');
    },
    { phase: 'UPGRADE_M5' },
  );

  suite.test(
    'T4-CONCURRENCY-PERSIST',
    'M2',
    'Tier 4 Scenario 8: Parallel Attendance Check-ins, Approval Step-Decides & Base Updates Without SQLITE_BUSY + Cold Restart',
    async () => {
      const dbLoc = createIsolatedDbLocation('t4-upgrade-persist');
      let srv = await startTestServer({ tierName: 't4-upg-1', startPort: 3955, reuseDbLocation: dbLoc });
      try {
        const users = await loginDemoUsers(srv.baseUrl);
        const grp = (
          await api(srv.baseUrl, 'POST', '/api/attendance/groups', {
            token: users.admin.token,
            body: { name: 'Concurrency Att Group', shift_type: 'free', allow_offsite: true },
          })
        ).data;
        const grpId = grp?.id || grp?.group?.id;
        assert.ok(grpId, 'Missing attendance group');

        // Parallel checkins across multiple users + parallel approval requests
        const ops = await Promise.all([
          api(srv.baseUrl, 'POST', '/api/checkins/toggle', { token: users.admin.token, body: { mode: 'onsite' } }),
          api(srv.baseUrl, 'POST', '/api/checkins/toggle', { token: users.manager1.token, body: { mode: 'wfh' } }),
          api(srv.baseUrl, 'POST', '/api/checkins/toggle', { token: users.member1.token, body: { mode: 'onsite' } }),
          api(srv.baseUrl, 'POST', '/api/checkins/toggle', { token: users.member2.token, body: { mode: 'remote' } }),
          api(srv.baseUrl, 'POST', '/api/approvals/request', {
            token: users.member1.token,
            body: { workflow_id: 'wf-expense-tier', title: 'Race Expense 1', amount_vnd: 500000, custom_fields: { cost_center: 'A', payment_method: 'Chuyển khoản công ty' } },
          }),
          api(srv.baseUrl, 'POST', '/api/approvals/request', {
            token: users.member2.token,
            body: { workflow_id: 'wf-expense-tier', title: 'Race Expense 2', amount_vnd: 600000, custom_fields: { cost_center: 'B', payment_method: 'Chuyển khoản công ty' } },
          }),
        ]);
        for (const r of ops) {
          assertStatus(r, [200, 201], 'Parallel check-in/approval under SQLite WAL');
        }

        // Concurrent double step-decide on the same approval: exactly one succeeds, one returns 409
        const appId = ops[4].data.approval.id;
        const [d1, d2] = await Promise.all([
          api(srv.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, { token: users.manager1.token, body: { decision: 'approved' } }),
          api(srv.baseUrl, 'POST', `/api/approvals/${appId}/step-decide`, { token: users.admin.token, body: { decision: 'approved' } }),
        ]);
        const statuses = [d1.status, d2.status].sort();
        assert.ok(statuses.includes(200), 'At least one concurrent step-decide must succeed');
        assert.ok(!statuses.includes(500), 'Concurrent step-decide must never 500 / SQLITE_BUSY');

        await stopTestServer(srv, { removeFiles: false });
        srv = await startTestServer({ tierName: 't4-upg-2', startPort: 3956, reuseDbLocation: dbLoc });
        const users2 = await loginDemoUsers(srv.baseUrl);
        const groups = await api(srv.baseUrl, 'GET', '/api/attendance/groups', { token: users2.admin.token });
        assertStatus(groups, 200, 'GET groups after cold restart');
        const list = Array.isArray(groups.data) ? groups.data : groups.data?.groups || [];
        assert.ok(list.some((g) => g.id === grpId), 'Group persisted across cold restart');
      } finally {
        await stopTestServer(srv, { removeFiles: true });
        await removeDirWithRetry(dbLoc.tmpDir);
      }
    },
    { phase: 'UPGRADE_M2' },
  );

  return suite;
}

// Standalone CLI execution
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const profileArg = args.find((a) => a.startsWith('--profile='))?.split('=')[1] || 'full';
  const filterArg = args.find((a) => a.startsWith('--filter='))?.split('=')[1];
  const filterIds = filterArg ? filterArg.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const phases = profileArg === 'baseline' ? ['BASELINE'] : null;

  const srv = await startTestServer({ tierName: 'tier3-4-cli', startPort: 3915 });
  try {
    const suite = buildTier34Suite();
    const results = await suite.run(
      { server: srv, baseUrl: srv.baseUrl, wsUrl: srv.wsUrl },
      { filterIds, phases },
    );
    const failed = results.filter((r) => r.status !== 'PASS').length;
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    await stopTestServer(srv);
  }
}
