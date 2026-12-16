import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}:`, err?.stack || err);
  }
}


function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: resp.status, data, text };
    },
  };
}

async function waitForHealth(proc, baseUrl) {
  for (let i = 0; i < 75; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', () => resolve());
    try {
      proc.kill('SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
      resolve();
    }, 2000);
  });
}



async function run() {
  console.log('\n=== R38 Private-channel access for meeting summaries and approval cards ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r38-auto-'));
  let serverProc = null;
  try {
    const APP_PORT = 3997;
    const OPS_PORT = 3998;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'ekoflow-v2.db');
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r38-auto-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    serverProc.stdout.on('data', () => {});
    await waitForHealth(serverProc, APP_BASE);

    const loginAs = async (email, password = '123456') => {
      const c = makeClient(APP_BASE);
      const r = await c.req('POST', '/api/auth/login', { email, password });
      assert.equal(r.status, 200, `login ${email}: ${r.text} ${serverErr}`);
      c.setToken(r.data.token);
      c.user = r.data.user;
      return c;
    };
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const member = await loginAs('ducminh@ekotech.io.vn');
    const countMsgs = (channelId) => {
      const c = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return c.prepare('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?').get(channelId).n;
      } finally {
        c.close();
      }
    };

    const priv = await admin.req('POST', '/api/channels', { name: 'Ban giam doc R38', visibility: 'private', member_ids: [] });
    assert.ok([200, 201].includes(priv.status), priv.text);
    const privId = priv.data.id || priv.data.channel?.id;
    assert.ok(privId, priv.text);

    await test('Meetings: someone outside a private channel cannot end its meeting or post into it', async () => {
      const start = await admin.req('POST', '/api/huddles/start', { channel_id: privId, title: 'Hop kin R38' });
      assert.ok([200, 201].includes(start.status), start.text);
      const huddleId = start.data.id || start.data.huddle?.id;
      assert.ok(huddleId, start.text);
      const before = countMsgs(privId);
      const endByMember = await member.req('POST', `/api/huddles/${huddleId}/end`, { post_summary: true });
      assert.ok([403, 404].includes(endByMember.status), `member end: ${endByMember.status} ${endByMember.text}`);
      const extractByMember = await member.req('POST', `/api/huddles/${huddleId}/extract-actions`, { items: [{ title: 'Lén tạo việc' }] });
      assert.ok([403, 404].includes(extractByMember.status), `member extract: ${extractByMember.status} ${extractByMember.text}`);
      assert.equal(countMsgs(privId), before);
      const endByAdmin = await admin.req('POST', `/api/huddles/${huddleId}/end`, { post_summary: true });
      assert.equal(endByAdmin.status, 200, endByAdmin.text);
    });

    await test('Approvals: a request does not post its card into a private channel the requester is not in', async () => {
      const wf = await admin.req('POST', '/api/approvals/workflows', {
        name: 'Mua đồ R38',
        type: 'purchase',
        steps: [{ name: 'Quản lý duyệt', approver_role: 'admin' }],
      });
      const body = { title: 'Mua bàn phím R38', channel_id: privId };
      if (wf.data?.id) body.workflow_id = wf.data.id;
      const before = countMsgs(privId);
      const r = await member.req('POST', '/api/approvals/request', body);
      assert.equal(r.status, 201, r.text);
      assert.equal(countMsgs(privId), before, 'no approval card in a channel the requester cannot see');
    });
  } finally {
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log(`\nR38: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
