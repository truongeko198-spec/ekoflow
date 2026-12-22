import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const TEST_PORT = 3894;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r14-multistartup-'));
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
  throw new Error('Test server failed to start');
}

function makeClient(token = null, extraHeaders = {}) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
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

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else {
          inbox.push(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 3000) => {
          const existingIdx = inbox.findIndex(pred);
          if (existingIdx >= 0) {
            return Promise.resolve(inbox.splice(existingIdx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((x) => x.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`WS timeout (${timeoutMs}ms)`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, reject: rej, timer });
          });
        },
        drain: () => {
          inbox.length = 0;
        },
        close: () =>
          new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', res);
            ws.close();
          }),
      });
    });
    ws.on('error', reject);
  });
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_PLATFORM_OPS_KEY: 'r14-test-ops-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth();

    // Login Platform Operator
    const opsLogin = await makeClient().post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    const opsClient = makeClient(opsLogin.data.token, { 'x-platform-ops-key': 'r14-test-ops-key' });

    let founderA, founderB, orgAId, orgBId;

    await step('Self-serve Startup signup provisions full Starter Kit with allow_demo_switch=false', async () => {
      const regA = await makeClient().post('/api/auth/register', {
        name: 'Founder Alpha',
        email: 'founder@alpha-startup.vn',
        password: 'password123',
        company_name: 'Alpha AI Startup',
      });
      assert.equal(regA.status, 201, `Reg A failed: ${JSON.stringify(regA.data)}`);
      founderA = { token: regA.data.token, user: regA.data.user, client: makeClient(regA.data.token) };
      orgAId = regA.data.user.active_org_id;
      assert.ok(orgAId && orgAId !== 'org-ekotech');

      const regB = await makeClient().post('/api/auth/register', {
        name: 'Founder Beta',
        email: 'founder@beta-startup.vn',
        password: 'password123',
        company_name: 'Beta Commerce Startup',
      });
      assert.equal(regB.status, 201);
      founderB = { token: regB.data.token, user: regB.data.user, client: makeClient(regB.data.token) };
      orgBId = regB.data.user.active_org_id;
      assert.notEqual(orgAId, orgBId);

      const bootA = await founderA.client.get('/api/bootstrap');
      assert.equal(bootA.status, 200);
      assert.equal(bootA.data.organization.policies.allow_demo_switch, false);
      assert.ok(bootA.data.departments.length >= 1, 'Starter Kit must include department');
      assert.ok(bootA.data.channels.some((c) => c.name === 'chung' && c.org_id === orgAId), 'Starter Kit must include #chung');
      assert.equal(bootA.data.users.filter((u) => u.id !== 'u-ekobot').length, 1, 'Startup A sees only its own users');

      const shiftsA = await founderA.client.get('/api/attendance/shifts');
      assert.equal(shiftsA.status, 200);
      const shiftListA = Array.isArray(shiftsA.data) ? shiftsA.data : shiftsA.data?.shifts || [];
      assert.ok(shiftListA.length >= 1, 'Starter Kit must include default work shift');
    });

    await step('Org-scoped channels, docs, RBAC role overrides, Gemini key, and WS broadcasts stay strictly isolated', async () => {
      const chA = await founderA.client.post('/api/channels', { name: 'Alpha Engineering', visibility: 'public' });
      assert.equal(chA.status, 201);
      assert.equal(chA.data.org_id, orgAId);

      // Must be readable by Startup A immediately (previously failed 403 when org_id was missing!)
      const msgA = await founderA.client.post(`/api/channels/${chA.data.id}/messages`, {
        content: 'Tin nhắn nội bộ riêng của Alpha Startup',
      });
      assert.equal(msgA.status, 201);

      const docA = await founderA.client.post('/api/docs', {
        title: 'Chiến lược sản phẩm Alpha',
        blocks: [{ id: 'b1', type: 'p', text: 'Tài liệu mật Alpha' }],
      });
      assert.equal(docA.status, 201);
      assert.equal(docA.data.org_id, orgAId);

      // Startup A sets own Gemini key & modifies member role permissions
      const botSet = await founderA.client.patch('/api/bot/settings', { gemini_api_key: 'AIza-alpha-key-test' });
      assert.equal(botSet.status, 200);
      assert.equal(botSet.data.has_gemini_key, true);

      const rolePatch = await founderA.client.patch('/api/admin/roles/member', {
        permissions: ['chat:write', 'cloud:read'],
      });
      assert.equal(rolePatch.status, 200);

      // Startup B must NOT see Startup A channels, docs, Gemini key, or role override!
      const chListB = await founderB.client.get('/api/channels');
      assert.equal(chListB.data.some((c) => c.id === chA.data.id), false);

      const botGetB = await founderB.client.get('/api/bot/settings');
      assert.equal(botGetB.data.has_gemini_key, false, 'Gemini key must not leak across organizations');

      const adminOvB = await founderB.client.get('/api/admin/overview');
      const memberRoleB = adminOvB.data.roles.find((r) => r.role_key === 'member');
      assert.ok(memberRoleB.permissions.includes('task:write'), 'Org A RBAC update must NOT overwrite Org B role permissions');

      // WS broadcast isolation check
      const wsA = await connectWs(founderA.token);
      const wsB = await connectWs(founderB.token);
      try {
        wsA.drain();
        wsB.drain();
        const chA2 = await founderA.client.post('/api/channels', { name: 'Alpha WS Check', visibility: 'public' });
        assert.equal(chA2.status, 201);

        const evA = await wsA.waitFor((m) => m.type === 'channel:created' && m.payload?.id === chA2.data.id);
        assert.equal(evA.payload.id, chA2.data.id);

        let leakedB = false;
        try {
          await wsB.waitFor((m) => m.type === 'channel:created' && m.payload?.id === chA2.data.id, 350);
          leakedB = true;
        } catch {
          leakedB = false;
        }
        assert.equal(leakedB, false, 'WebSocket channel:created broadcast must not leak to Startup B');
      } finally {
        await wsA.close();
        await wsB.close();
      }
    });

    await step('Huddles enforce max 5 participants, max 45 minutes expiry, and cross-org 404 isolation', async () => {
      // Create 5 teammates inside Startup A (so total 6 users in Startup A)
      const teammates = [];
      for (let i = 1; i <= 5; i++) {
        const uRes = await founderA.client.post('/api/admin/users', {
          name: `Alpha Member ${i}`,
          email: `m${i}@alpha-startup.vn`,
          password: 'password123',
          role_key: 'member',
        });
        assert.equal(uRes.status, 201);
        const lRes = await makeClient().post('/api/auth/login', {
          email: `m${i}@alpha-startup.vn`,
          password: 'password123',
        });
        assert.equal(lRes.status, 200);
        teammates.push({ token: lRes.data.token, client: makeClient(lRes.data.token) });
      }

      const startRes = await founderA.client.post('/api/huddles/start', { title: 'Họp Sprint Alpha' });
      assert.equal(startRes.status, 201);
      const hid = startRes.data.id;
      assert.equal(startRes.data.max_participants, 5);
      assert.equal(startRes.data.max_duration_minutes, 45);
      assert.ok(startRes.data.expires_at);
      const diffMin = (new Date(startRes.data.expires_at).getTime() - new Date(startRes.data.started_at).getTime()) / 60000;
      assert.ok(diffMin >= 44 && diffMin <= 46, `Expected 45m expiry window, got ${diffMin}`);

      // Users 2..5 join OK
      for (let i = 0; i < 4; i++) {
        const jr = await teammates[i].client.post(`/api/huddles/${hid}/join`, {});
        assert.equal(jr.status, 200, `User ${i + 2} should join`);
      }

      // User 6 blocked at 5/5 cap!
      const blocked6 = await teammates[4].client.post(`/api/huddles/${hid}/join`, {});
      assert.equal(blocked6.status, 403);

      // Startup B gets 404 on Startup A huddle
      const leakHud = await founderB.client.get(`/api/huddles/${hid}`);
      assert.equal(leakHud.status, 404);

      // WS rtc:join 6th socket gets rtc:room-full
      const sockets = [await connectWs(founderA.token)];
      for (let i = 0; i < 4; i++) sockets.push(await connectWs(teammates[i].token));
      const ws6 = await connectWs(teammates[4].token);
      try {
        for (const s of sockets) {
          s.send('rtc:join', { huddleId: hid });
          await s.waitFor((m) => m.type === 'rtc:peers' && m.payload?.huddleId === hid);
        }
        ws6.send('rtc:join', { huddleId: hid });
        const fullMsg = await ws6.waitFor((m) => m.type === 'rtc:room-full' && m.payload?.huddleId === hid);
        assert.equal(fullMsg.payload.maxParticipants, 5);
      } finally {
        await ws6.close();
        for (const s of sockets) await s.close();
      }

      // Force expire huddle to test 60-minute expiration enforcement
      const expDb = new DatabaseSync(TMP_DB);
      expDb.prepare('UPDATE huddles SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 5000).toISOString(), hid);
      expDb.close();

      const afterExp = await founderA.client.post(`/api/huddles/${hid}/join`, {});
      assert.equal(afterExp.status, 410);
    });

    await step('EkoTech Ops console handles consented diagnostics, FTS rebuild, lifecycle, slimmed 404s & backup', async () => {
      // Removed direct password reset & bulk org export endpoints return 404
      const deniedReset = await opsClient.post(`/api/platform/orgs/${orgAId}/reset-admin-password`, {});
      assert.equal(deniedReset.status, 404);
      const removedExport = await opsClient.get(`/api/platform/orgs/${orgAId}/export`);
      assert.equal(removedExport.status, 404);

      // Diagnostics blocked without active tenant consent
      const lockedDiag = await opsClient.get(`/api/platform/orgs/${orgAId}/diagnostics`);
      assert.equal(lockedDiag.status, 403);
      assert.equal(lockedDiag.data.code, 'SUPPORT_ACCESS_REQUIRED');

      // Startup A creates support ticket with temporary access consent (default 2h)
      const tktRes = await founderA.client.post('/api/support/tickets', {
        category: 'mail',
        title: 'Cần hỗ trợ cấu hình đồng bộ Mail Startup',
        description: 'Kiểm tra log kết nối IMAP giúp bên mình',
        grant_support_access: true,
      });
      assert.equal(tktRes.status, 201);
      const tktId = tktRes.data.ticket.id;
      assert.ok(tktRes.data.support_access_until);

      const diag = await opsClient.get(`/api/platform/orgs/${orgAId}/diagnostics`);
      assert.equal(diag.status, 200);
      assert.equal(diag.data.support_access_active, true);
      assert.equal(diag.data.open_tickets_count, 1);

      // Rebuild FTS5
      const ftsRes = await opsClient.post(`/api/platform/orgs/${orgAId}/rebuild-fts`, {});
      assert.equal(ftsRes.status, 200);

      // Resolve support ticket
      const resolveRes = await opsClient.patch(`/api/platform/support-tickets/${tktId}`, {
        status: 'resolved',
        resolution_note: 'Đã kiểm tra và xử lý xong cho Alpha AI Startup.',
      });
      assert.equal(resolveRes.status, 200);
      assert.equal(resolveRes.data.status, 'resolved');

      // Suspend & Reactivate lifecycle check
      const susp = await opsClient.patch(`/api/platform/orgs/${orgAId}/lifecycle`, {
        status: 'suspended',
        max_users: 20,
        support_notice: 'Tạm bảo trì dữ liệu 5 phút',
      });
      assert.equal(susp.status, 200);
      assert.equal(susp.data.status, 'suspended');

      const blockedWhenSusp = await founderA.client.get('/api/channels');
      assert.equal(blockedWhenSusp.status, 403);

      const react = await opsClient.patch(`/api/platform/orgs/${orgAId}/lifecycle`, {
        status: 'active',
        support_notice: '',
      });
      assert.equal(react.status, 200);
      const okAfterReact = await founderA.client.get('/api/channels');
      assert.equal(okAfterReact.status, 200);

      // Hot SQLite VACUUM INTO backup
      const bkp = await opsClient.post('/api/platform/backup/now', {});
      assert.equal(bkp.status, 200);
      assert.ok(bkp.data.size_bytes > 0);
      assert.equal(fs.existsSync(bkp.data.path), true);
    });

    await step('Real device shard agent pulls encrypted shard, verifies SHA-256, ACKs, and triggers R2 eviction', async () => {
      const nodeRes = await founderB.client.post('/api/mesh/nodes/register', {
        device_name: 'Beta Founder Laptop',
        platform: 'desktop',
        allocated_gb: 32,
        endpoint_hint: 'electron-local-disk',
      });
      assert.equal(nodeRes.status, 201);
      const nodeId = nodeRes.data.id;

      const sampleBuf = Buffer.from('Beta Startup Encrypted Vault Document Payload #2026', 'utf8');
      const upRes = await founderB.client.post('/api/mesh/encrypt-upload', {
        file_name: 'beta-secret-plan.txt',
        mime_type: 'text/plain',
        content_base64: sampleBuf.toString('base64'),
      });
      assert.equal(upRes.status, 201);

      const pend = await founderB.client.get(`/api/mesh/nodes/${nodeId}/pending-shards`);
      assert.equal(pend.status, 200);
      assert.ok(pend.data.pending.length >= 1, 'Expected at least 1 pending shard assigned to founder device node');

      for (const s of pend.data.pending) {
        const payResp = await fetch(`${BASE}/api/mesh/nodes/${nodeId}/shards/${s.shard_id}/payload`, {
          headers: { Authorization: `Bearer ${founderB.token}` },
        });
        assert.equal(payResp.status, 200);
        const arrBuf = Buffer.from(await payResp.arrayBuffer());
        const actualSha = crypto.createHash('sha256').update(arrBuf).digest('hex');
        assert.equal(actualSha, s.sha256, 'Downloaded shard bytes must match manifest SHA-256');

        const ackRes = await founderB.client.post(`/api/mesh/nodes/${nodeId}/shards/${s.shard_id}/ack`, {
          sha256: actualSha,
          size_bytes: arrBuf.length,
        });
        assert.equal(ackRes.status, 200);
        assert.equal(ackRes.data.device_pinned, true);

        const reup = await founderB.client.post(`/api/mesh/nodes/${nodeId}/shards/${s.shard_id}/upload`, {
          sha256: actualSha,
          content_base64: arrBuf.toString('base64'),
        });
        assert.equal(reup.status, 200);
      }

      const pendAfter = await founderB.client.get(`/api/mesh/nodes/${nodeId}/pending-shards`);
      assert.equal(pendAfter.data.total_pending, 0, 'All shards on node must be device_pinned after ACK');
    });

    console.log(`\nALL ${passed} R14 MULTI-STARTUP, 5-USER/60M MEETING & MESH TESTS PASSED!`);
  } catch (err) {
    if (serverErr.trim()) {
      console.error('Server stderr:\n', serverErr);
    }
    throw err;
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
