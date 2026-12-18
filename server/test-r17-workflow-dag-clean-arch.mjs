import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3863;
const OPS_PORT = 3864;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r17-dag-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const FIVE_GB = 5 * 1024 * 1024 * 1024;
const SIX_GB = 6 * 1024 * 1024 * 1024;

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

// Local webhook receiver to confirm live branch webhook dispatch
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
const LOCAL_WEBHOOK_URL = `http://127.0.0.1:${webhookAddr.port}/hook`;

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
  console.log('\nR17 Fixed 50GB Quota, Global Ops WebRTC & Lark DAG Mind-Map Workflow Suite');

  const anon = makeClient(BASE);
  let founderClient;
  let memberClient;
  let founderUserId;
  let memberUserId;
  let opsClient;
  let orgId;

  await step('Startup registration & org creation standardize storage quota at 5 GB', async () => {
    const reg = await anon.post('/api/auth/register', {
      name: 'Founder MindMap',
      email: 'founder@dagflow.io',
      password: 'Password123',
      company_name: 'DAGFlow Startup',
    });
    assert.equal(reg.status, 201);
    founderClient = makeClient(BASE, reg.data.token);
    founderUserId = reg.data.user.id;

    const orgsRes = await founderClient.get('/api/orgs');
    assert.equal(orgsRes.status, 200);
    const activeOrg = orgsRes.data.organizations.find((o) => o.is_active) || orgsRes.data.organizations[0];
    assert.ok(activeOrg);
    orgId = activeOrg.id;
    assert.equal(activeOrg.storage_quota_bytes, FIVE_GB);

    const org2 = await founderClient.post('/api/orgs', { name: 'DAGFlow Branch B' });
    assert.equal(org2.status, 201);
    assert.equal(org2.data.organization.storage_quota_bytes, FIVE_GB);

    // Switch back to main startup org
    await founderClient.post('/api/orgs/switch', { org_id: orgId });

    const cloudOverview = await founderClient.get('/api/cloud/overview');
    assert.equal(cloudOverview.status, 200);
    assert.equal(typeof cloudOverview.data.stats.logical_bytes, 'number');

    // Add a regular staff user inside the startup to test submissions & approvals
    const staffRes = await founderClient.post('/api/admin/users', {
      name: 'Staff Accountant',
      email: 'kt@dagflow.io',
      password: 'Password123',
      role_key: 'member',
      department: 'Finance',
    });
    assert.equal(staffRes.status, 201);
    memberUserId = staffRes.data.id;

    const memberLogin = await anon.post('/api/auth/login', {
      email: 'kt@dagflow.io',
      password: 'Password123',
    });
    assert.equal(memberLogin.status, 200);
    memberClient = makeClient(BASE, memberLogin.data.token);
  });

  await step('Enforce 5 GB quota ceiling with HTTP 413 STORAGE_QUOTA_EXCEEDED on chunk upload init', async () => {
    const oversize = await founderClient.post('/api/cloud/uploads/init', {
      name: 'giant-backup.zip',
      size_bytes: SIX_GB,
      chunk_hashes: ['abc123'],
    });
    assert.equal(oversize.status, 413);
    assert.equal(oversize.data.code, 'STORAGE_QUOTA_EXCEEDED');
    assert.equal(oversize.data.quota_bytes, FIVE_GB);
  });

  await step('EkoTech Ops configures global TURN/SFU WebRTC and cascades cleanly to Startups', async () => {
    const opsLogin = await makeClient(OPS_BASE).post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    opsClient = makeClient(OPS_BASE, opsLogin.data.token);

    // End-User app must not expose platform ops RTC endpoint
    const blockedEndUser = await founderClient.put('/api/platform/rtc-config', {
      turn_url: 'turns:evil.example.com:5349',
    });
    assert.notEqual(blockedEndUser.status, 200);

    const putRtc = await opsClient.put('/api/platform/rtc-config', {
      turn_url: 'turns:global-turn.ekotech.io.vn:5349?transport=tcp',
      turn_user: 'eko-global',
      turn_pass: 'super-secret-turn-token',
      livekit_url: 'wss://sfu.ekotech.io.vn',
    });
    assert.equal(putRtc.status, 200);
    assert.equal(putRtc.data.turn_url, 'turns:global-turn.ekotech.io.vn:5349?transport=tcp');
    assert.equal(putRtc.data.has_turn_pass, true);

    const getOpsRtc = await opsClient.get('/api/platform/rtc-config');
    assert.equal(getOpsRtc.status, 200);
    assert.equal(getOpsRtc.data.turn_user, 'eko-global');
    assert.equal(getOpsRtc.data.turn_pass, undefined);

    const startupRtc = await memberClient.get('/api/rtc/config');
    assert.equal(startupRtc.status, 200);
    assert.ok(Array.isArray(startupRtc.data.iceServers));
    const turnServer = startupRtc.data.iceServers.find(
      (s) => String(s.urls) === 'turns:global-turn.ekotech.io.vn:5349?transport=tcp',
    );
    assert.ok(turnServer, 'Startup must inherit EkoTech global TURN server automatically');
    assert.equal(turnServer.username, 'eko-global');
    assert.equal(turnServer.credential, 'super-secret-turn-token');
    assert.equal(startupRtc.data.sfu_url, 'wss://sfu.ekotech.io.vn');
  });

  let mindMapWorkflowId;

  await step('Lark DAG workflow validates bad webhook URLs and persists Mind-Map conditional branches', async () => {
    const badWf = await founderClient.post('/api/workflows/templates', {
      name: 'Invalid Hook Flow',
      type: 'expense',
      process_graph: {
        version: 1,
        nodes: [
          {
            id: 'wh-bad',
            type: 'webhook',
            label: 'Bad Webhook',
            webhook_url: 'ftp://invalid-scheme.local/hook',
          },
        ],
      },
    });
    assert.equal(badWf.status, 400);

    const goodWf = await founderClient.post('/api/workflows/templates', {
      name: 'Đề nghị chi - Ekotech DAG',
      type: 'expense',
      group_name: 'Tài chính',
      icon_key: 'receipt',
      description: 'Có VAT -> Kế toán lập lệnh chi + Webhook; Không VAT -> Chi nhánh mặc định',
      form_schema: [
        { key: 'has_vat', label: 'Xuất hóa đơn VAT?', type: 'select', required: true, options: ['Có xuất VAT', 'Không VAT'] },
      ],
      process_graph: {
        version: 1,
        start_label: 'Người gửi đề xuất',
        nodes: [
          {
            id: 'ap-director',
            type: 'approver',
            label: 'Giám đốc duyệt chi',
            approver_role: 'admin',
            approver_id: founderUserId,
          },
          {
            id: 'router-vat',
            type: 'condition_router',
            label: 'Rẽ nhánh theo hóa đơn VAT',
            branches: [
              {
                id: 'br-vat-yes',
                name: 'Có xuất VAT',
                priority: 1,
                is_default: false,
                condition: { field: 'has_vat', operator: 'eq', value: 'Có xuất VAT' },
                nodes: [
                  {
                    id: 'hdl-kt',
                    type: 'handler',
                    label: 'Kế toán lập lệnh chuyển khoản',
                    approver_role: 'admin',
                    approver_id: founderUserId,
                  },
                  {
                    id: 'wh-vat',
                    type: 'webhook',
                    label: 'Bắn Webhook Kế toán ERP',
                    event_name: 'expense.vat_disbursement',
                    webhook_url: LOCAL_WEBHOOK_URL,
                  },
                ],
              },
              {
                id: 'br-vat-no',
                name: 'Không VAT (Nhánh mặc định)',
                priority: 2,
                is_default: true,
                nodes: [
                  {
                    id: 'hdl-hr',
                    type: 'handler',
                    label: 'Hành chính chi tiền mặt',
                    approver_role: 'admin',
                    approver_id: founderUserId,
                  },
                  {
                    id: 'cc-finance',
                    type: 'cc',
                    label: 'CC Bộ phận tài chính',
                    cc_user_ids: [founderUserId],
                  },
                ],
              },
            ],
          },
        ],
      },
      settings: {
        dedup_mode: 'none',
        allow_revoke: true,
        quick_approval: true,
      },
    });
    assert.equal(goodWf.status, 201);
    mindMapWorkflowId = goodWf.data.id;
    assert.equal(goodWf.data.group_name, 'Tài chính');
    assert.equal(goodWf.data.graph_summary.branchCount, 2);
    assert.equal(goodWf.data.graph_summary.webhookCount, 1);
  });

  await step('Branch 1 (VAT) dispatches real branch webhook & routes to KT handler', async () => {
    const reqVat = await memberClient.post('/api/approvals/request', {
      workflow_id: mindMapWorkflowId,
      title: 'Thanh toán Cloud server tháng 12 (VAT)',
      amount_vnd: 12000000,
      custom_fields: { has_vat: 'Có xuất VAT' },
    });
    assert.equal(reqVat.status, 201);
    assert.deepEqual(reqVat.data.matched_branches, ['Có xuất VAT']);
    assert.equal(reqVat.data.triggered_webhooks.length, 1);
    assert.equal(reqVat.data.steps.length, 2);
    assert.equal(reqVat.data.steps[0].step_name, 'Giám đốc duyệt chi');
    assert.equal(reqVat.data.steps[1].step_name, 'Kế toán lập lệnh chuyển khoản');
    assert.equal(reqVat.data.steps[1].node_type, 'handler');
    assert.equal(reqVat.data.steps[1].branch_name, 'Có xuất VAT');

    // Give async fire-and-forget webhook fetch a moment to arrive at local test receiver
    for (let i = 0; i < 20 && receivedWebhooks.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(receivedWebhooks.length, 1);
    assert.equal(receivedWebhooks[0].event, 'expense.vat_disbursement');
    assert.equal(receivedWebhooks[0].branch, 'Có xuất VAT');
  });

  await step('Branch 2 (Default) skips webhook, routes default branch & dedup_mode="all" deduplicates repeated approvers', async () => {
    const reqNoVat = await memberClient.post('/api/approvals/request', {
      workflow_id: mindMapWorkflowId,
      title: 'Mua văn phòng phẩm lẻ (Không VAT)',
      amount_vnd: 850000,
      custom_fields: { has_vat: 'Không VAT' },
    });
    assert.equal(reqNoVat.status, 201);
    assert.deepEqual(reqNoVat.data.matched_branches, ['Không VAT (Nhánh mặc định)']);
    assert.equal(reqNoVat.data.triggered_webhooks.length, 0);
    assert.equal(reqNoVat.data.steps.length, 2);
    assert.equal(reqNoVat.data.steps[1].step_name, 'Hành chính chi tiền mặt');

    // Update template to enable dedup_mode: 'all' -> founderUserId appears twice (ap-director & hdl-hr) so collapses to 1 step
    const currentRes = await founderClient.get('/api/workflows/templates');
    const targetWf = currentRes.data.find((w) => w.id === mindMapWorkflowId);
    const upd = await founderClient.put(`/api/workflows/templates/${mindMapWorkflowId}`, {
      ...targetWf,
      settings: { ...(targetWf.settings || {}), dedup_mode: 'all' },
    });
    assert.equal(upd.status, 200);

    const reqDedup = await memberClient.post('/api/approvals/request', {
      workflow_id: mindMapWorkflowId,
      title: 'Kiểm thử chống duyệt trùng người',
      amount_vnd: 500000,
      custom_fields: { has_vat: 'Không VAT' },
    });
    assert.equal(reqDedup.status, 201);
    assert.equal(reqDedup.data.steps.length, 1, 'dedup_mode=all must collapse duplicate approver steps into 1');
  });

  console.log(`\nPASS R17: ${passed} checks passed.\n`);
} finally {
  serverProc.kill();
  webhookServer.close();
  await new Promise((r) => setTimeout(r, 400));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
