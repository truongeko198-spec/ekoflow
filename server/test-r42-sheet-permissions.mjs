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
  console.log('\n=== R42 Share a spreadsheet with specific people or departments ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r42-sheetperm-'));
  let serverProc = null;
  try {
    const APP_PORT = 3945;
    const OPS_PORT = 3946;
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
        EKOFLOW_PLATFORM_OPS_KEY: 'r42-ops-key',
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
    const owner = await loginAs('ducminh@ekotech.io.vn');
    const linhchi = await loginAs('linhchi@ekotech.io.vn');
    const giahuy = await loginAs('giahuy@ekotech.io.vn');
    const tabs = [{ id: 't1', name: 'Lương', cells: { A1: { v: 'Bí mật' } } }];
    const canOpen = async (c, id) => (await c.req('GET', `/api/sheets/${id}`)).status === 200;
    const inList = async (c, id) => ((await c.req('GET', '/api/sheets')).data || []).some((s) => s.id === id);

    const created = await owner.req('POST', '/api/sheets', { title: 'Bảng lương R42', visibility: 'restricted', tabs });
    assert.equal(created.status, 201, created.text);
    const id = created.data.id;

    await test('Restricted sheet: only listed people can open it, at the level given', async () => {
      assert.equal(await canOpen(linhchi, id), false);
      assert.equal(await inList(linhchi, id), false);
      const put = await owner.req('PUT', `/api/sheets/${id}/permissions`, {
        entries: [{ subject_type: 'user', subject_id: linhchi.user.id, access_level: 'view' }],
      });
      assert.equal(put.status, 200, put.text);
      assert.equal(put.data.entries.length, 1);
      assert.equal(await canOpen(linhchi, id), true);
      assert.equal(await inList(linhchi, id), true);
      assert.equal(await canOpen(giahuy, id), false, 'someone not listed still cannot open it');
      const edit = await linhchi.req('PATCH', `/api/sheets/${id}`, { title: 'Sửa lén' });
      assert.equal(edit.status, 403, 'view-only cannot edit');
      await owner.req('PUT', `/api/sheets/${id}/permissions`, {
        entries: [{ subject_type: 'user', subject_id: linhchi.user.id, access_level: 'edit' }],
      });
      const edit2 = await linhchi.req('PATCH', `/api/sheets/${id}`, { title: 'Bảng lương R42 (đã sửa)' });
      assert.equal(edit2.status, 200, edit2.text);
    });

    await test('Department grant covers everyone in that department', async () => {
      const me = await giahuy.req('GET', '/api/auth/me');
      const deptId = me.data?.user?.department_id || me.data?.department_id || giahuy.user.department_id;
      assert.ok(deptId, `need department_id for giahuy: ${me.text}`);
      const put = await owner.req('PUT', `/api/sheets/${id}/permissions`, {
        entries: [{ subject_type: 'department', subject_id: deptId, access_level: 'view' }],
      });
      assert.equal(put.status, 200, put.text);
      assert.equal(await canOpen(giahuy, id), true);
      assert.equal(await canOpen(linhchi, id), false, 'removed user loses access');
    });

    await test('Only the owner or an admin can change access; bad input is refused', async () => {
      const notOwner = await giahuy.req('PUT', `/api/sheets/${id}/permissions`, { visibility: 'org' });
      assert.equal(notOwner.status, 403, notOwner.text);
      const bad = await owner.req('PUT', `/api/sheets/${id}/permissions`, { entries: [{ subject_type: 'user', subject_id: linhchi.user.id, access_level: 'owner' }] });
      assert.equal(bad.status, 400, bad.text);
      const outsider = await owner.req('PUT', `/api/sheets/${id}/permissions`, { entries: [{ subject_type: 'user', subject_id: 'u-not-in-org', access_level: 'view' }] });
      assert.equal(outsider.status, 400, outsider.text);
      const read = await giahuy.req('GET', `/api/sheets/${id}/permissions`);
      assert.equal(read.status, 200, read.text);
      assert.equal(read.data.can_manage, false);
      const toOrg = await owner.req('PUT', `/api/sheets/${id}/permissions`, { visibility: 'org', org_access: 'view' });
      assert.equal(toOrg.status, 200, toOrg.text);
      assert.equal(await canOpen(linhchi, id), true, 'org visibility opens it to everyone');
    });

    await test('Deleting the sheet removes its grants', async () => {
      const del = await owner.req('DELETE', `/api/sheets/${id}`);
      assert.equal(del.status, 200, del.text);
      const perms = await owner.req('GET', `/api/sheets/${id}/permissions`);
      assert.equal(perms.status, 404);
    });
  } finally {
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log(`\nR42: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
