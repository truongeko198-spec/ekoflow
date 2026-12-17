import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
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
  console.log('\n=== R43 Sheet trash, size limits and storage quota for sheets and docs ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r43-trash-'));
  let serverProc = null;
  try {
    const APP_PORT = 3947;
    const OPS_PORT = 3948;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    const dbPath = path.join(dataDir, 'ekoflow-v2.db');
    fs.mkdirSync(dataDir, { recursive: true });
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r43-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        EKOFLOW_SHEET_MAX_BYTES: '40000',
        EKOFLOW_SHEET_MAX_TABS: '5',
        EKOFLOW_SHEET_MAX_CELLS: '1000',
        EKOFLOW_DOC_MAX_BYTES: '40000',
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
    const other = await loginAs('linhchi@ekotech.io.vn');
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const tabs = [{ id: 't1', name: 'Sổ', cells: { A1: { v: 'Dữ liệu' } } }];
    const inList = async (c, id) => ((await c.req('GET', '/api/sheets')).data || []).some((s) => s.id === id);
    const inTrash = async (c, id) => ((await c.req('GET', '/api/sheets?trashed=1')).data || []).some((s) => s.id === id);

    await test('Deleting a sheet moves it to the trash, and the owner can restore it', async () => {
      const created = await owner.req('POST', '/api/sheets', { title: 'R43 thùng rác', tabs });
      assert.equal(created.status, 201, created.text);
      const id = created.data.id;
      const del = await owner.req('DELETE', `/api/sheets/${id}`);
      assert.equal(del.status, 200, del.text);
      assert.equal(del.data.purge_after_days, 30);
      assert.equal(await inList(owner, id), false, 'trashed sheet leaves the list');
      assert.equal((await owner.req('GET', `/api/sheets/${id}`)).status, 404, 'trashed sheet cannot be opened');
      assert.equal((await owner.req('PATCH', `/api/sheets/${id}`, { title: 'x' })).status, 404, 'trashed sheet cannot be edited');
      assert.equal(await inTrash(owner, id), true, 'owner sees it in the trash');
      assert.equal(await inTrash(other, id), false, 'other members do not see it in the trash');
      assert.equal((await other.req('POST', `/api/sheets/${id}/restore`)).status, 403);
      const restored = await owner.req('POST', `/api/sheets/${id}/restore`);
      assert.equal(restored.status, 200, restored.text);
      assert.equal(await inList(owner, id), true);
      const opened = await owner.req('GET', `/api/sheets/${id}`);
      assert.equal(opened.status, 200);
      assert.equal(opened.data.tabs[0].cells.A1.v, 'Dữ liệu', 'content survives the trash');
    });

    await test('Delete forever needs the trash first, then removes snapshots and live data', async () => {
      const created = await owner.req('POST', '/api/sheets', { title: 'R43 xóa hẳn', tabs });
      const id = created.data.id;
      const early = await owner.req('DELETE', `/api/sheets/${id}?permanent=1`);
      assert.equal(early.status, 409, 'cannot skip the trash');
      assert.equal((await owner.req('DELETE', `/api/sheets/${id}`)).status, 200);
      const gone = await admin.req('DELETE', `/api/sheets/${id}?permanent=1`);
      assert.equal(gone.status, 200, gone.text);
      assert.equal(await inTrash(owner, id), false);
      const rawDb = new DatabaseSync(dbPath);
      try {
        assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM spreadsheets WHERE id = ?').get(id).c, 0);
        assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM sheet_snapshots WHERE sheet_id = ?').get(id).c, 0);
        assert.equal(rawDb.prepare("SELECT COUNT(*) AS c FROM collab_yjs_states WHERE entity_id = ? AND room_type = 'sheet'").get(id).c, 0);
      } finally {
        rawDb.close();
      }
    });

    await test('Sheets older than 30 days in the trash are removed for good', async () => {
      const created = await owner.req('POST', '/api/sheets', { title: 'R43 quá hạn', tabs });
      const id = created.data.id;
      assert.equal((await owner.req('DELETE', `/api/sheets/${id}`)).status, 200);
      const rawDb = new DatabaseSync(dbPath);
      try {
        rawDb.prepare('UPDATE spreadsheets SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 86400000).toISOString(), id);
      } finally {
        rawDb.close();
      }
      assert.equal((await owner.req('POST', `/api/sheets/${id}/restore`)).status, 410);
      const another = await owner.req('POST', '/api/sheets', { title: 'R43 kích dọn', tabs });
      assert.equal((await owner.req('DELETE', `/api/sheets/${another.data.id}`)).status, 200);
      const check = new DatabaseSync(dbPath);
      try {
        assert.equal(check.prepare('SELECT COUNT(*) AS c FROM spreadsheets WHERE id = ?').get(id).c, 0, 'expired sheet purged');
        assert.equal(check.prepare('SELECT COUNT(*) AS c FROM sheet_snapshots WHERE sheet_id = ?').get(id).c, 0);
      } finally {
        check.close();
      }
    });

    await test('Oversized sheets and docs are refused with a clear message', async () => {
      const manyTabs = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, cells: {} }));
      const r1 = await owner.req('POST', '/api/sheets', { title: 'R43 nhiều tab', tabs: manyTabs });
      assert.equal(r1.status, 413, r1.text);
      assert.equal(r1.data.code, 'SHEET_TOO_MANY_TABS');
      const cells = {};
      for (let i = 1; i <= 1100; i++) cells[`A${i}`] = { v: i };
      const r2 = await owner.req('POST', '/api/sheets', { title: 'R43 nhiều ô', tabs: [{ id: 't1', name: 'T', cells }] });
      assert.equal(r2.status, 413);
      assert.equal(r2.data.code, 'SHEET_TOO_MANY_CELLS');
      const big = 'x'.repeat(50000);
      const ok = await owner.req('POST', '/api/sheets', { title: 'R43 vừa', tabs });
      const r3 = await owner.req('PATCH', `/api/sheets/${ok.data.id}`, { tabs: [{ id: 't1', name: 'T', cells: { A1: { v: big } } }] });
      assert.equal(r3.status, 413);
      assert.equal(r3.data.code, 'SHEET_TOO_LARGE');
      assert.equal((await owner.req('GET', `/api/sheets/${ok.data.id}`)).data.tabs[0].cells.A1.v, 'Dữ liệu', 'refused save changes nothing');
      const doc = await owner.req('POST', '/api/docs', { title: 'R43 doc', blocks: [{ id: 'b1', type: 'p', text: big }] });
      assert.equal(doc.status, 413, doc.text);
      assert.equal(doc.data.code, 'DOC_TOO_LARGE');
      const smallDoc = await owner.req('POST', '/api/docs', { title: 'R43 doc nhỏ', blocks: [{ id: 'b1', type: 'p', text: 'ok' }] });
      assert.equal(smallDoc.status, 201, smallDoc.text);
      const docPatch = await owner.req('PATCH', `/api/docs/${smallDoc.data.id}`, { blocks: [{ id: 'b1', type: 'p', text: big }] });
      assert.equal(docPatch.status, 413);
    });

    await test('Sheet and doc content counts toward the company storage quota', async () => {
      const rawDb = new DatabaseSync(dbPath);
      try {
        rawDb.prepare("UPDATE organizations SET storage_quota_bytes = 1 WHERE id = 'org-ekotech'").run();
      } finally {
        rawDb.close();
      }
      const r = await owner.req('POST', '/api/sheets', { title: 'R43 hết dung lượng', tabs });
      assert.equal(r.status, 413, r.text);
      assert.equal(r.data.code, 'STORAGE_QUOTA_EXCEEDED');
      const d = await owner.req('POST', '/api/docs', { title: 'R43 doc hết dung lượng', blocks: [{ id: 'b1', type: 'p', text: 'hi' }] });
      assert.equal(d.status, 413);
      assert.equal(d.data.code, 'STORAGE_QUOTA_EXCEEDED');
      const ok = (await owner.req('GET', '/api/sheets')).data[0];
      const shrink = await owner.req('PATCH', `/api/sheets/${ok.id}`, { tabs: [{ id: 't1', name: 'T', cells: {} }] });
      assert.equal(shrink.status, 200, 'saves that make content smaller still work when over quota');
    });
  } finally {
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log(`\nR43: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
