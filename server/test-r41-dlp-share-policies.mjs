import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  console.log('\n=== R41 Admin DLP switches and link revoke on cloud sharing ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r41-dlp-'));
  let serverProc = null;
  try {
    const APP_PORT = 3943;
    const OPS_PORT = 3944;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r41-dlp-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: path.join(dataDir, 'ekoflow-v2.db'),
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });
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
    const guest = await loginAs('koc.linh@ekotech.io.vn');
    const anon = makeClient(APP_BASE);
    const setPolicies = async (policies) => {
      const r = await admin.req('PATCH', '/api/admin/organization', { policies });
      assert.equal(r.status, 200, r.text);
    };

    const made = await admin.req('POST', '/api/cloud/files/create-text', { name: 'brief-r41.md', content: '# Brief R41', visibility: 'guest' });
    assert.ok([200, 201].includes(made.status), made.text);
    const fileId = made.data.file?.id || made.data.id;
    assert.ok(fileId, made.text);
    const oldShare = await admin.req('POST', `/api/cloud/files/${fileId}/share`, { expires_hours: 24 });
    assert.equal(oldShare.status, 201, oldShare.text);

    await test('Block guest download: guests get 403, staff still download', async () => {
      const before = await guest.req('GET', `/api/cloud/files/${fileId}/content`);
      assert.equal(before.status, 200, before.text);
      await setPolicies({ dlp_block_guest_download: true });
      const blocked = await guest.req('GET', `/api/cloud/files/${fileId}/content`);
      assert.equal(blocked.status, 403, blocked.text);
      const staff = await admin.req('GET', `/api/cloud/files/${fileId}/content`);
      assert.equal(staff.status, 200, staff.text);
      await setPolicies({ dlp_block_guest_download: false });
      const after = await guest.req('GET', `/api/cloud/files/${fileId}/content`);
      assert.equal(after.status, 200, after.text);
    });

    await test('Require share password: links without a password are refused', async () => {
      await setPolicies({ dlp_require_share_password: true });
      const noPass = await admin.req('POST', `/api/cloud/files/${fileId}/share`, { expires_hours: 24 });
      assert.equal(noPass.status, 400, noPass.text);
      const withPass = await admin.req('POST', `/api/cloud/files/${fileId}/share`, { password: 'DlpSecret2026', expires_hours: 24 });
      assert.equal(withPass.status, 201, withPass.text);
      assert.equal(withPass.data.has_password, true);
      await setPolicies({ dlp_require_share_password: false });
    });

    await test('Disable external sharing: no new links, and existing links stop working until it is turned back on', async () => {
      const token = oldShare.data.token;
      const open = await anon.req('GET', `/api/share/${token}`);
      assert.equal(open.status, 200, open.text);
      await setPolicies({ dlp_external_share_disabled: true });
      const create = await admin.req('POST', `/api/cloud/files/${fileId}/share`, { password: 'x1' });
      assert.equal(create.status, 403, create.text);
      const meta = await anon.req('GET', `/api/share/${token}`);
      assert.equal(meta.status, 403, meta.text);
      const dl = await anon.req('POST', `/api/share/${token}/download`, {});
      assert.equal(dl.status, 403, dl.text);
      await setPolicies({ dlp_external_share_disabled: false });
      const back = await anon.req('POST', `/api/share/${token}/download`, {});
      assert.equal(back.status, 200, back.text);
    });
    await test('Revoke: the owner lists the file links and revokes one; it stops working at once', async () => {
      const made2 = await admin.req('POST', `/api/cloud/files/${fileId}/share`, { expires_hours: 24 });
      assert.equal(made2.status, 201, made2.text);
      const list = await admin.req('GET', `/api/cloud/files/${fileId}/shares`);
      assert.equal(list.status, 200, list.text);
      assert.ok(list.data.shares.some((x) => x.token === made2.data.token), 'new link is listed');
      assert.equal(list.data.shares[0].file_name, 'brief-r41.md');
      const outsiderList = await guest.req('GET', `/api/cloud/files/${fileId}/shares`);
      assert.ok([403, 404].includes(outsiderList.status), outsiderList.text);
      const guestRevoke = await guest.req('DELETE', `/api/cloud/shares/${made2.data.token}`);
      assert.ok([403, 404].includes(guestRevoke.status), guestRevoke.text);
      const ok = await admin.req('DELETE', `/api/cloud/shares/${made2.data.token}`);
      assert.equal(ok.status, 200, ok.text);
      const gone = await anon.req('GET', `/api/share/${made2.data.token}`);
      assert.equal(gone.status, 404, gone.text);
      const org = await admin.req('GET', '/api/cloud/shares');
      assert.equal(org.status, 200, org.text);
      assert.ok(!org.data.shares.some((x) => x.token === made2.data.token));
      assert.ok(org.data.shares.some((x) => x.token === oldShare.data.token), 'admin sees other live links');
      const member = await loginAs('ducminh@ekotech.io.vn');
      const memberOrg = await member.req('GET', '/api/cloud/shares');
      assert.equal(memberOrg.status, 403, memberOrg.text);
    });
  } finally {
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log(`\nR41: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
