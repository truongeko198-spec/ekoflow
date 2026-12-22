import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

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




function connectWs(base, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const msgs = [];
    ws.on('message', (raw) => {
      try { msgs.push(JSON.parse(raw.toString())); } catch {}
    });
    ws.on('open', () => resolve({ ws, msgs, close: () => ws.close() }));
    ws.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sheetEvents = (c, id) => c.msgs.filter((m) => String(m.type || '').startsWith('sheet:') && m.payload?.id === id);

async function run() {
  console.log('\n=== R40 Sheet change events reach only people who can open the sheet ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r40-sheet-'));
  let serverProc = null;
  const sockets = [];
  try {
    const APP_PORT = 3941;
    const OPS_PORT = 3942;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const WS_BASE = `ws://127.0.0.1:${APP_PORT}`;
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
        EKOFLOW_PLATFORM_OPS_KEY: 'r40-sheet-ops-key',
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
      c.token = r.data.token;
      c.user = r.data.user;
      return c;
    };
    const owner = await loginAs('ducminh@ekotech.io.vn');
    const outsider = await loginAs('linhchi@ekotech.io.vn');
    const ownerWs = await connectWs(WS_BASE, owner.token);
    sockets.push(ownerWs);
    const outsiderWs = await connectWs(WS_BASE, outsider.token);
    sockets.push(outsiderWs);
    await sleep(300);

    await test('Private sheet: create, edit and delete events never reach a colleague without access', async () => {
      const created = await owner.req('POST', '/api/sheets', {
        title: 'Lương R40 bí mật',
        visibility: 'private',
        tabs: [{ id: 't1', name: 'Lương', cells: { A1: { v: 'Lương CEO' }, B1: { v: '999999999' } } }],
      });
      assert.equal(created.status, 201, created.text);
      const id = created.data.id;
      const patched = await owner.req('PATCH', `/api/sheets/${id}`, {
        tabs: [{ id: 't1', name: 'Lương', cells: { A1: { v: 'Lương CEO' }, B1: { v: '888888888' } } }],
      });
      assert.equal(patched.status, 200, patched.text);
      await sleep(400);
      const del = await owner.req('DELETE', `/api/sheets/${id}`);
      assert.equal(del.status, 200, del.text);
      await sleep(400);
      assert.equal(sheetEvents(outsiderWs, id).length, 0, `outsider got ${JSON.stringify(sheetEvents(outsiderWs, id))}`);
      const raw = JSON.stringify(outsiderWs.msgs);
      assert.ok(!raw.includes('888888888') && !raw.includes('999999999'), 'no cell values leak to outsider');
      assert.ok(sheetEvents(ownerWs, id).length >= 2, 'owner still hears about own sheet');
    });

    await test('Org-wide sheet: colleagues hear about the change but the event carries no cell contents', async () => {
      const created = await owner.req('POST', '/api/sheets', {
        title: 'KPI chung R40',
        visibility: 'org',
        tabs: [{ id: 't1', name: 'KPI', cells: { A1: { v: 'Doanh thu' }, B1: { v: '777777777' } } }],
      });
      assert.equal(created.status, 201, created.text);
      const id = created.data.id;
      await sleep(400);
      const evs = sheetEvents(outsiderWs, id);
      assert.ok(evs.length >= 1, 'colleague is told the list changed');
      for (const ev of evs) {
        assert.equal(ev.payload.tabs, undefined);
        assert.equal(ev.payload.tabs_json, undefined);
      }
      assert.ok(!JSON.stringify(outsiderWs.msgs).includes('777777777'), 'cell values are not broadcast');
      const list = await outsider.req('GET', '/api/sheets');
      assert.equal(list.status, 200, list.text);
    });
  } finally {
    for (const s of sockets) { try { s.close(); } catch {} }
    await stopProc(serverProc);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log(`\nR40: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
