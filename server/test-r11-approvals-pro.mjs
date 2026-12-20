import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3976;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r11-approvals-${Date.now()}.db`);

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
  throw new Error('Test server failed to start');
}

function client(token) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const manager = await login('giahuy@ekotech.io.vn');
    const member = await login('thaovy@ekotech.io.vn');
    const hr = await login('linhchi@ekotech.io.vn');

    let flowApprovalId = '';
    let withdrawApprovalId = '';

    await step('1. Multi-step request with cc_user_ids + cloud_files hydrates cc_users & notifies CC', async () => {
      const quote = await member.http.post('/api/cloud/files/create-text', {
        name: 'baogia-koc.pdf',
        mime_type: 'application/pdf',
        content: 'Bao gia KOC',
        visibility: 'team',
      });
      assert.equal(quote.status, 201);
      const reqRes = await member.http.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Thanh toán sự kiện KOC 15M',
        amount_vnd: 15000000,
        reason: 'Tổ chức Mega Live',
        custom_fields: { cost_center: 'MKT-LIVE', payment_method: 'Chuyển khoản công ty' },
        cc_user_ids: [hr.user.id],
        cloud_files: [{ id: quote.data.file.id, name: 'renamed-by-client.pdf', size: 120000 }],
      });
      assert.equal(reqRes.status, 201);
      flowApprovalId = reqRes.data.approval.id;
      assert.equal(reqRes.data.approval.cc_user_ids.length, 1);
      assert.equal(reqRes.data.approval.cc_users[0].id, hr.user.id);
      assert.equal(reqRes.data.approval.cloud_files[0].name, 'baogia-koc.pdf');

      const notifs = await hr.http.get('/api/notifications');
      assert.equal(notifs.status, 200);
      assert.ok(
        notifs.data.notifications.some(
          (n) => n.target_id === flowApprovalId && String(n.title).includes('Bạn được CC trên phiếu'),
        ),
      );
    });

    await step('2. Step Transfer blocks unauthorized/requester & lets transferee approve step cleanly', async () => {
      // Member (requester) cannot transfer step
      const unauth = await member.http.post(`/api/approvals/${flowApprovalId}/transfer`, {
        to_user_id: hr.user.id,
      });
      assert.equal(unauth.status, 403);

      // Manager transfers step 1 to HR (Linh Chi); cannot transfer to requester
      const badSelf = await manager.http.post(`/api/approvals/${flowApprovalId}/transfer`, {
        to_user_id: member.user.id,
      });
      assert.equal(badSelf.status, 400);

      const tr = await manager.http.post(`/api/approvals/${flowApprovalId}/transfer`, {
        to_user_id: hr.user.id,
        comment: 'Nhờ HR kiểm tra chứng từ giúp',
      });
      assert.equal(tr.status, 200);
      assert.equal(tr.data.steps[0].approver_id, hr.user.id);
      assert.ok(tr.data.comments.some((c) => c.content.includes('Chuyển bước duyệt')));

      // Transferee HR approves Step 1 -> advances to Step 2
      const dec1 = await hr.http.post(`/api/approvals/${flowApprovalId}/step-decide`, {
        decision: 'approved',
        comment: 'Chứng từ đầy đủ',
      });
      assert.equal(dec1.status, 200);
      assert.equal(dec1.data.approval.current_step, 2);

      // Admin approves Step 2 -> completes
      const dec2 = await admin.http.post(`/api/approvals/${flowApprovalId}/step-decide`, {
        decision: 'approved',
        comment: 'Đã duyệt chi',
      });
      assert.equal(dec2.status, 200);
      assert.equal(dec2.data.approval.status, 'approved');
    });

    await step('3. Withdraw blocks non-requester (403), sets withdrawn status & blocks further decisions', async () => {
      const req2 = await member.http.post('/api/approvals/request', {
        workflow_id: 'wf-expense-tier',
        title: 'Đề xuất tạm ứng cần thu hồi',
        amount_vnd: 2500000,
        custom_fields: { cost_center: 'OPS-01', payment_method: 'Tạm ứng cá nhân' },
      });
      assert.equal(req2.status, 201);
      withdrawApprovalId = req2.data.approval.id;

      // Non-requester cannot withdraw
      const blocked = await manager.http.post(`/api/approvals/${withdrawApprovalId}/withdraw`, {});
      assert.equal(blocked.status, 403);

      // Requester withdraws
      const wd = await member.http.post(`/api/approvals/${withdrawApprovalId}/withdraw`, {});
      assert.equal(wd.status, 200);
      assert.equal(wd.data.approval.status, 'withdrawn');
      assert.ok(wd.data.steps.every((s) => s.status === 'skipped'));

      // Further decisions blocked (409)
      const after = await manager.http.post(`/api/approvals/${withdrawApprovalId}/step-decide`, {
        decision: 'approved',
      });
      assert.equal(after.status, 409);
    });

    console.log(`\nPASS: test-r11-approvals-pro (${passed}/3 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_DB, { force: true });
      fs.rmSync(`${TMP_DB}-wal`, { force: true });
      fs.rmSync(`${TMP_DB}-shm`, { force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
