import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  countUnseenMissedCalls,
  ensureCallInvitesTable,
  finalizeMissedCalls,
  listCallHistory,
  markCallAnswered,
  markCallDeclined,
  markMissedCallsSeen,
  recordCallInvite,
} from './utils/callInvites.mjs';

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


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  console.log('\n=== R35 Missed calls + call history ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r35-calls-'));
  let serverProc = null;

  try {
    await test('Unit: invites go ringing -> answered/declined/missed, outgoing calls group per call', async () => {
      const db = new DatabaseSync(':memory:');
      db.exec(`CREATE TABLE huddles (id TEXT PRIMARY KEY, active INTEGER, started_at TEXT, ended_at TEXT, duration_text TEXT);
               CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, avatar_initials TEXT, avatar_color TEXT);`);
      ensureCallInvitesTable(db);
      ensureCallInvitesTable(db);
      for (const [id, name] of [['a', 'An'], ['b', 'Binh'], ['c', 'Chi']]) db.prepare('INSERT INTO users VALUES (?,?,?,?)').run(id, name, name[0], '#000');
      const t0 = Date.now();
      const iso = (ms) => new Date(ms).toISOString();
      db.prepare('INSERT INTO huddles VALUES (?,?,?,?,?)').run('h1', 1, iso(t0), null, '');
      recordCallInvite(db, { huddleId: 'h1', title: 'Goi nhom', callerId: 'a', calleeId: 'b', now: iso(t0) });
      recordCallInvite(db, { huddleId: 'h1', title: 'Goi nhom', callerId: 'a', calleeId: 'c', now: iso(t0) });
      recordCallInvite(db, { huddleId: 'h1', title: 'Goi nhom', callerId: 'a', calleeId: 'c', now: iso(t0 + 1) });
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM call_invites').get().c, 2, 'ringing twice must not duplicate');
      assert.equal(markCallAnswered(db, 'h1', 'b'), 1);
      assert.equal(markCallAnswered(db, 'h1', 'b'), 0);
      assert.equal(finalizeMissedCalls(db, { nowMs: t0 + 10_000 }).length, 0, 'still ringing inside 45s');
      const missed = finalizeMissedCalls(db, { nowMs: t0 + 46_000 });
      assert.equal(missed.length, 1);
      assert.equal(missed[0].callee_id, 'c');

      const outA = listCallHistory(db, 'a');
      assert.equal(outA.length, 1);
      assert.equal(outA[0].direction, 'outgoing');
      assert.equal(outA[0].status, 'answered');
      assert.equal(outA[0].peers.length, 2);
      const inC = listCallHistory(db, 'c');
      assert.equal(inC[0].direction, 'incoming');
      assert.equal(inC[0].status, 'missed');
      assert.equal(inC[0].peer.name, 'An');
      assert.equal(countUnseenMissedCalls(db, 'c'), 1);
      assert.equal(markMissedCallsSeen(db, 'c'), 1);
      assert.equal(countUnseenMissedCalls(db, 'c'), 0);

      db.prepare('INSERT INTO huddles VALUES (?,?,?,?,?)').run('h2', 0, iso(t0), iso(t0 + 5), '');
      recordCallInvite(db, { huddleId: 'h2', callerId: 'b', calleeId: 'a', now: iso(t0) });
      assert.equal(markCallDeclined(db, 'h2', 'a'), 1);
      assert.equal(listCallHistory(db, 'b')[0].status, 'declined');
      recordCallInvite(db, { huddleId: 'h2', callerId: 'b', calleeId: 'c', now: iso(Date.now()) });
      assert.equal(finalizeMissedCalls(db).length, 1, 'ringing for a finished call becomes missed at once');
      db.close();
    });

    const APP_PORT = 3991;
    const OPS_PORT = 3992;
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
        EKOFLOW_PLATFORM_OPS_KEY: 'r35-calls-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    serverProc.stdout.on('data', (d) => { if (process.env.R35_DEBUG) process.stdout.write(d); });
    await waitForHealth(serverProc, APP_BASE);

    const login = async (email) => {
      const c = makeClient(APP_BASE);
      const r = await c.req('POST', '/api/auth/login', { email, password: '123456' });
      assert.equal(r.status, 200, `login ${email} failed: ${r.text} ${serverErr}`);
      c.setToken(r.data.token);
      return c;
    };
    const caller = await login('minhanh@ekotech.io.vn');
    const callee = await login('ducminh@ekotech.io.vn');

    const startCall = async (title) => {
      const r = await caller.req('POST', '/api/huddles/start', { channel_id: 'ch-general', title, participant_ids: ['u-ducminh'] });
      assert.ok(r.status === 200 || r.status === 201, r.text);
      return r.data.id || r.data.huddle?.id;
    };
    const findIn = async (client, id) => {
      const r = await client.req('GET', '/api/calls/history');
      assert.equal(r.status, 200, r.text);
      return r.data.items.find((i) => i.huddle_id === id);
    };

    await test('Declined call shows as declined for both sides', async () => {
      const id = await startCall('Goi hoi bao gia');
      assert.ok(id, 'start must return the call id');
      assert.equal((await findIn(callee, id)).status, 'ringing');
      const dec = await callee.req('POST', `/api/huddles/${id}/decline`);
      assert.equal(dec.status, 200, dec.text);
      const mine = await findIn(callee, id);
      assert.equal(mine.direction, 'incoming');
      assert.equal(mine.status, 'declined');
      assert.equal(mine.peer.id, 'u-minhanh');
      const theirs = await findIn(caller, id);
      assert.equal(theirs.direction, 'outgoing');
      assert.equal(theirs.status, 'declined');
      assert.equal(theirs.peer.id, 'u-ducminh');
      await caller.req('POST', `/api/huddles/${id}/leave`);
    });

    await test('Caller hangs up before an answer: callee gets a missed call, a notification and a badge count', async () => {
      const id = await startCall('Goi chot lich quay');
      const before = await callee.req('GET', '/api/calls/missed-count');
      assert.equal(before.status, 200, before.text);
      const left = await caller.req('POST', `/api/huddles/${id}/leave`);
      assert.equal(left.status, 200, left.text);
      const after = await callee.req('GET', '/api/calls/missed-count');
      assert.equal(after.data.missed_unseen, before.data.missed_unseen + 1);
      const row = await findIn(callee, id);
      assert.equal(row.status, 'missed');
      assert.equal(row.seen, false);
      const dbConn = new DatabaseSync(dbPath, { readOnly: true });
      const notif = dbConn
        .prepare("SELECT title FROM notifications WHERE user_id = 'u-ducminh' AND target_id = ? AND type = 'call' AND title LIKE ?")
        .get(id, 'Cuộc gọi nhỡ%');
      dbConn.close();
      assert.ok(notif, 'missed-call notification must be created');
      const seen = await callee.req('POST', '/api/calls/missed/seen');
      assert.equal(seen.status, 200);
      assert.equal((await callee.req('GET', '/api/calls/missed-count')).data.missed_unseen, 0);
      assert.equal((await findIn(callee, id)).seen, true);
    });

    await test('Answered call stays answered after everyone hangs up', async () => {
      const id = await startCall('Goi duyet kich ban');
      const join = await callee.req('POST', `/api/huddles/${id}/join`);
      assert.equal(join.status, 200, join.text);
      assert.equal((await findIn(callee, id)).status, 'answered');
      await callee.req('POST', `/api/huddles/${id}/leave`);
      await caller.req('POST', `/api/huddles/${id}/leave`);
      assert.equal((await findIn(callee, id)).status, 'answered');
      assert.equal((await findIn(caller, id)).status, 'answered');
    });

    await test('A call that rings for more than 45 seconds becomes missed on its own', async () => {
      const id = await startCall('Goi khong ai nghe');
      const dbConn = new DatabaseSync(dbPath);
      dbConn.prepare('UPDATE call_invites SET created_at = ? WHERE huddle_id = ?').run(new Date(Date.now() - 60_000).toISOString(), id);
      dbConn.close();
      let status = 'ringing';
      for (let i = 0; i < 24 && status === 'ringing'; i++) {
        await sleep(500);
        status = (await findIn(callee, id))?.status;
      }
      assert.equal(status, 'missed');
      await caller.req('POST', `/api/huddles/${id}/leave`);
    });

    await test('History needs sign-in and shows only your own calls', async () => {
      assert.equal((await makeClient(APP_BASE).req('GET', '/api/calls/history')).status, 401);
      assert.equal((await makeClient(APP_BASE).req('GET', '/api/calls/missed-count')).status, 401);
      const other = await login('thaovy@ekotech.io.vn');
      const hist = await other.req('GET', '/api/calls/history');
      assert.equal(hist.status, 200);
      assert.equal(hist.data.items.filter((i) => String(i.title || '').startsWith('Goi ')).length, 0);
      const bad = await caller.req('POST', '/api/huddles/does-not-exist/decline');
      assert.ok(bad.status === 404 || bad.status === 400, `decline of unknown call: ${bad.status}`);
    });
  } finally {
    await stopProc(serverProc);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== R35 Call history Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
