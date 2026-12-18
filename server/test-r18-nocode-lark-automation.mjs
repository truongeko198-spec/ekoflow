import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3865;
const OPS_PORT = 3866;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r18-nocode-'));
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

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

function makeClient(baseUrl, token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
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
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

const receivedWebhooks = [];
const webhookServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => {
    raw += c.toString();
  });
  req.on('end', () => {
    try {
      receivedWebhooks.push(JSON.parse(raw || '{}'));
    } catch {
      receivedWebhooks.push({ raw });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});

await new Promise((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
const webhookAddr = webhookServer.address();
const LOCAL_WEBHOOK_URL = `http://127.0.0.1:${webhookAddr.port}/base-hook`;

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_OPS_PORT: String(OPS_PORT),
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_ALLOW_PRIVATE_WEBHOOKS: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  await waitForHealth(OPS_BASE);
  console.log('\nR18 Non-Code Mind-Map Feature Composer, EkoBase Reminder & Ops OAuth2 Suite');

  const anon = makeClient(BASE);
  let founderClient;
  let staffClient;
  let opsClient;
  let founderId;
  let staffId;
  let defaultChannelId;
  let baseTableId;
  let wfId;

  await step('Provision startup org, staff member & fetch /api/workflows/automation-resources', async () => {
    const reg = await anon.post('/api/auth/register', {
      name: 'Founder NonCode',
      email: 'founder@mindmap.io',
      password: 'Password123',
      company_name: 'MindMap Startup',
    });
    assert.equal(reg.status, 201);
    founderClient = makeClient(BASE, reg.data.token);
    founderId = reg.data.user.id;

    const staffRes = await founderClient.post('/api/admin/users', {
      name: 'Staff Requester',
      email: 'staff@mindmap.io',
      password: 'Password123',
      role_key: 'member',
      department: 'Vận hành',
    });
    assert.equal(staffRes.status, 201);
    staffId = staffRes.data.id;

    const staffLogin = await anon.post('/api/auth/login', {
      email: 'staff@mindmap.io',
      password: 'Password123',
    });
    assert.equal(staffLogin.status, 200);
    staffClient = makeClient(BASE, staffLogin.data.token);

    // Create an EkoBase table for workflow -> base record automation
    const tbl = await founderClient.post('/api/base/tables', {
      name: 'Sổ Chi Tiêu & Công Nợ',
      fields: [
        { id: 'f_title', name: 'Nội dung', type: 'text', width: 200 },
        { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 140, options: ['Chờ thanh toán', 'Đã duyệt chi', 'Đã nhắc hạn'] },
        { id: 'f_due', name: 'Hạn thanh toán', type: 'date', width: 140 },
      ],
    });
    assert.equal(tbl.status, 201);
    baseTableId = tbl.data.id;

    const res = await founderClient.get('/api/workflows/automation-resources');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.channels) && res.data.channels.length >= 1);
    assert.ok(Array.isArray(res.data.base_tables) && res.data.base_tables.some((t) => t.id === baseTableId));
    defaultChannelId = res.data.channels[0].id;
  });

  await step('Workflow Mind-Map with Compound AND Rule + Real Chat, Task, Base & Email Actions (on_submit & on_approved)', async () => {
    const wf = await founderClient.post('/api/workflows/templates', {
      name: 'Quy trình Ghép Tính Năng Non-Code',
      type: 'expense',
      group_name: 'Tài chính',
      form_schema: [
        { key: 'has_vat', label: 'Hóa đơn VAT', type: 'select', options: ['Có VAT', 'Không VAT'], required: true },
      ],
      process_graph: {
        version: 1,
        start_label: 'Nhân viên gửi đề xuất',
        nodes: [
          {
            id: 'ap-1',
            type: 'approver',
            label: 'Giám đốc duyệt',
            approver_role: 'admin',
            approver_id: founderId,
          },
          {
            id: 'cr-1',
            type: 'condition_router',
            label: 'Rẽ nhánh VAT & Giá trị',
            branches: [
              {
                id: 'br-compound',
                name: 'Có VAT >= 5 triệu',
                priority: 1,
                is_default: false,
                conditions: {
                  logic: 'and',
                  rules: [
                    { field: 'has_vat', operator: 'eq', value: 'Có VAT' },
                    { field: 'amount_vnd', operator: 'gte', value: '5000000' },
                  ],
                },
                nodes: [
                  {
                    id: 'au-chat-submit',
                    type: 'action_chat',
                    label: 'Báo Kênh khi gửi',
                    channel_id: defaultChannelId,
                    trigger_timing: 'on_submit',
                    message_template: '[MỚI] {{title}} - {{amount_vnd}} đ bởi {{requester}}',
                  },
                  {
                    id: 'au-task-approved',
                    type: 'action_task',
                    label: 'Giao Task Kế toán sau khi duyệt',
                    trigger_timing: 'on_approved',
                    task_title: 'Xuất lệnh chi VAT: {{title}}',
                    assignee_id: founderId,
                    priority: 'high',
                    due_days: 1,
                  },
                  {
                    id: 'au-base-approved',
                    type: 'action_base',
                    label: 'Ghi dòng vào EkoBase sau khi duyệt',
                    trigger_timing: 'on_approved',
                    table_id: baseTableId,
                    field_mapping: { f_title: '{{title}}', f_status: 'Đã duyệt chi' },
                  },
                  {
                    id: 'au-email-approved',
                    type: 'action_email',
                    label: 'Gửi Email xác nhận sau khi duyệt',
                    trigger_timing: 'on_approved',
                    to_user_ids: [staffId],
                    subject_template: 'Đã duyệt chi VAT: {{title}}',
                    body_template: 'Phiếu {{title}} đã duyệt xong.',
                  },
                ],
              },
              {
                id: 'br-default',
                name: 'Mặc định',
                priority: 2,
                is_default: true,
                nodes: [],
              },
            ],
          },
        ],
      },
    });
    assert.equal(wf.status, 201);
    assert.equal(wf.data.graph_summary.automationCount, 4);
    wfId = wf.data.id;

    // Submit matching request -> on_submit chat fires immediately; on_approved waits
    const submitRes = await staffClient.post('/api/approvals/request', {
      workflow_id: wfId,
      title: 'Mua license Figma năm 2027',
      amount_vnd: 8500000,
      custom_fields: { has_vat: 'Có VAT' },
    });
    assert.equal(submitRes.status, 201);
    assert.deepEqual(submitRes.data.matched_branches, ['Có VAT >= 5 triệu']);
    assert.equal(submitRes.data.triggered_automations.length, 1);
    assert.equal(submitRes.data.triggered_automations[0].type, 'action_chat');

    // Verify Base table does NOT have the record before approval
    const beforeRecs = await founderClient.get(`/api/base/tables/${baseTableId}/records`);
    assert.equal(beforeRecs.data.records.length, 0);

    // Founder approves final step -> triggers action_task + action_base + action_email
    const approveRes = await founderClient.post(`/api/approvals/${submitRes.data.approval.id}/step-decide`, {
      decision: 'approved',
      comment: 'OK chi',
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.approval.status, 'approved');

    const afterRecs = await founderClient.get(`/api/base/tables/${baseTableId}/records`);
    assert.equal(afterRecs.data.records.length, 1);
    assert.equal(afterRecs.data.records[0].values.f_title, 'Mua license Figma năm 2027');
    assert.equal(afterRecs.data.records[0].values.f_status, 'Đã duyệt chi');

    const tasksRes = await founderClient.get('/api/tasks');
    assert.ok(tasksRes.data.some((t) => String(t.title).includes('Xuất lệnh chi VAT: Mua license Figma năm 2027')));

    const staffInbox = await staffClient.get('/api/mail?folder=inbox');
    assert.ok((staffInbox.data.emails || []).some((m) => String(m.subject).includes('Đã duyệt chi VAT: Mua license Figma năm 2027')));
  });

  await step('EkoBase Reminder Automation (date_reminder + Mind-Map 4-step chain: Notify + Chat + Update Column + Webhook)', async () => {
    const tomorrowIso = new Date(Date.now() + 7 * 3600 * 1000 + 86400 * 1000).toISOString().slice(0, 10);

    const recRes = await founderClient.post(`/api/base/tables/${baseTableId}/records`, {
      values: {
        f_title: 'Hóa đơn AWS Tháng 12',
        f_status: 'Chờ thanh toán',
        f_due: tomorrowIso,
      },
    });
    assert.equal(recRes.status, 201);
    const recId = recRes.data.id;

    const autoRes = await founderClient.post(`/api/base/tables/${baseTableId}/automations`, {
      name: 'Nhắc hạn thanh toán trước 1 ngày',
      enabled: true,
      trigger: {
        event: 'date_reminder',
        date_field_id: 'f_due',
        offset_days: 1,
        include_overdue: true,
        field_id: 'f_status',
        operator: 'eq',
        equals: 'Chờ thanh toán',
      },
      action: {
        type: 'remind_notify',
        actions: [
          { type: 'remind_notify', template: 'Sắp đến hạn: {{Nội dung}} ({{Hạn thanh toán}})' },
          { type: 'chat_message', channel_id: defaultChannelId, template: 'Nhắc hạn Base: {{Nội dung}}' },
          { type: 'update_record', target_field_id: 'f_status', new_value: 'Đã nhắc hạn' },
          { type: 'webhook', event_name: 'base.reminder_due', webhook_url: LOCAL_WEBHOOK_URL },
        ],
      },
    });
    assert.equal(autoRes.status, 201);

    const runRes = await founderClient.post(`/api/base/tables/${baseTableId}/automations/run`, {
      automation_id: autoRes.data.id,
      record_id: recId,
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.executed, 1);
    assert.ok(runRes.data.logs[0].detail.steps_executed.includes('update_record(f_status)'));
    assert.ok(runRes.data.logs[0].detail.steps_executed.includes('webhook'));

    // Verify record column f_status was auto-updated to "Đã nhắc hạn"
    const recsAfter = await founderClient.get(`/api/base/tables/${baseTableId}/records`);
    const target = recsAfter.data.records.find((r) => r.id === recId);
    assert.equal(target.values.f_status, 'Đã nhắc hạn');

    // Wait briefly for webhook delivery
    for (let i = 0; i < 20 && receivedWebhooks.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(receivedWebhooks.length, 1);
    assert.equal(receivedWebhooks[0].event, 'base.reminder_due');
    assert.equal(receivedWebhooks[0].record_id, recId);
  });

  await step('EkoTech Ops manages Global 1-Click OAuth2 Apps centrally & End-User inherits status cleanly', async () => {
    const opsLogin = await makeClient(OPS_BASE).post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    opsClient = makeClient(OPS_BASE, opsLogin.data.token);

    // End-user port must block /api/platform/mail/oauth-apps
    const blocked = await founderClient.put('/api/platform/mail/oauth-apps/google', {
      client_id: 'rogue-id',
      client_secret: 'rogue-secret',
    });
    assert.equal(blocked.status, 404);

    // Ops saves Global Google OAuth2 App
    const saveOpsG = await opsClient.put('/api/platform/mail/oauth-apps/google', {
      client_id: 'global-eko-google-client.apps.googleusercontent.com',
      client_secret: 'global-eko-secret-123',
      enabled: true,
    });
    assert.equal(saveOpsG.status, 200);
    assert.equal(saveOpsG.data.apps.google.configured, true);

    // Startup inherits global configured status via GET /api/admin/mail/oauth-apps
    const startupStatus = await founderClient.get('/api/admin/mail/oauth-apps');
    assert.equal(startupStatus.status, 200);
    assert.equal(startupStatus.data.apps.google.configured, true);
  });

  console.log(`\nPASS R18: ${passed} checks passed.\n`);
} finally {
  serverProc.kill();
  webhookServer.close();
  await new Promise((r) => setTimeout(r, 400));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
