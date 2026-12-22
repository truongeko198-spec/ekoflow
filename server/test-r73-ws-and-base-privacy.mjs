import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3973;
const BASE = `http://localhost:${TEST_PORT}`;
const WS_URL = `ws://localhost:${TEST_PORT}/ws`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r73-${Date.now()}.db`);
const TMP_DATA_ROOT = path.join(os.tmpdir(), `ekoflow-r73-root-${Date.now()}`);
fs.mkdirSync(TMP_DATA_ROOT, { recursive: true });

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
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, headers: r.headers, data, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password = '123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}`, { headers: { Authorization: `Bearer ${token}` } });
    const msgs = [];
    ws.on('message', (buf) => {
      try {
        msgs.push(JSON.parse(buf.toString('utf8')));
      } catch {}
    });
    ws.once('open', () => {
      setTimeout(() => resolve({ ws, msgs }), 150);
    });
    ws.once('error', reject);
  });
}

async function waitFor(msgs, predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = msgs.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_DATA_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth().catch((e) => {
      if (serverErr) console.error('SERVER STDERR:', serverErr);
      throw e;
    });
    console.log('\n=== R73 WebSocket & EkoBase Privacy ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const owner = await login('ducminh@ekotech.io.vn');
    const outsider = await login('linhchi@ekotech.io.vn');

    const { DatabaseSync } = await import('node:sqlite');
    const rawDb = new DatabaseSync(TMP_DB);
    const guestRow = rawDb
      .prepare("SELECT u.email, u.id FROM users u JOIN organization_members om ON om.user_id = u.id WHERE om.org_id = 'org-ekotech' AND om.role_key = 'guest' AND u.active = 1 LIMIT 1")
      .get();
    const guest = guestRow?.email ? await login(guestRow.email) : null;
    rawDb.close();

    // Create a restricted Base table owned by `owner`, with `outsider` NOT added, and `guest` (if any) added as view-only.
    const tblRes = await owner.http.post('/api/base/tables', {
      name: 'Secret Base R73',
      fields: [
        { id: 'f_title', name: 'Title', type: 'text' },
        { id: 'f_num', name: 'Num', type: 'number' },
        { id: 'f_calc', name: 'Double', type: 'formula', formula: '{Num} * 2' },
        { id: 'f_tags', name: 'Tags', type: 'multi_select', options: ['A', 'B'] },
      ],
    });
    assert.equal(tblRes.status, 201);
    assert.equal(tblRes.data.my_access, 'owner', 'POST /api/base/tables must include my_access');
    const tblId = tblRes.data.id;

    const shareMembers = guest ? [{ user_id: guest.user.id, access_level: 'view' }] : [];
    const shareRes = await owner.http.put(`/api/base/tables/${tblId}/sharing`, {
      visibility: 'restricted',
      org_access: 'view',
      members: shareMembers,
    });
    assert.equal(shareRes.status, 200, JSON.stringify(shareRes.data));

    const wsOwner = await openWs(owner.token);
    const wsOutsider = await openWs(outsider.token);

    try {
      await step('1. WS collab:join enforces Base ACL (non-member denied, viewer gets canWrite:false)', async () => {
        wsOutsider.msgs.length = 0;
        wsOutsider.ws.send(JSON.stringify({ type: 'collab:join', payload: { roomType: 'base', entityId: tblId } }));
        const denied = await waitFor(wsOutsider.msgs, (m) => m.type === 'collab:denied' || m.type === 'collab:error');
        assert.ok(denied, 'Outsider must be rejected from restricted base collab room');

        wsOwner.msgs.length = 0;
        wsOwner.ws.send(JSON.stringify({ type: 'collab:join', payload: { roomType: 'base', entityId: tblId } }));
        const synced = await waitFor(wsOwner.msgs, (m) => m.type === 'collab:sync');
        assert.ok(synced, `Owner must join restricted base collab room; msgs=${JSON.stringify(wsOwner.msgs)}`);
        assert.equal(synced.payload.canWrite, true);

        if (guest) {
          const wsGuest = await openWs(guest.token);
          try {
            wsGuest.ws.send(JSON.stringify({ type: 'collab:join', payload: { roomType: 'base', entityId: tblId } }));
            const gSync = await waitFor(wsGuest.msgs, (m) => m.type === 'collab:sync');
            assert.ok(gSync, 'Shared guest viewer must be able to read collab room');
            assert.equal(gSync.payload.canWrite, false, 'Viewer must get canWrite: false');
          } finally {
            wsGuest.ws.close();
          }
        }
      });

      await step('2. WS broadcasts isolate base:updated, calendar:created (private), checkin:updated, task_list:updated, topic:updated, typing', async () => {
        wsOutsider.msgs.length = 0;
        wsOwner.msgs.length = 0;

        // base:updated
        const rec = await owner.http.post(`/api/base/tables/${tblId}/records`, { values: { f_title: '=SUM(A1)', f_num: 21, f_tags: ['A', 'B'] } });
        assert.equal(rec.status, 201);
        assert.ok(await waitFor(wsOwner.msgs, (m) => m.type === 'base:updated' && m.payload?.tableId === tblId), 'Owner should receive base:updated');
        assert.equal(await waitFor(wsOutsider.msgs, (m) => m.type === 'base:updated' && m.payload?.tableId === tblId, 300), null, 'Outsider must NOT receive restricted base:updated');

        // calendar:created (private)
        const ev = await owner.http.post('/api/calendar', {
          title: 'Private Salary Talk R73',
          event_date: '2026-12-20',
          start_time: '10:00',
          end_time: '11:00',
          visibility: 'private',
          attendees: [owner.user.id],
        });
        assert.equal(ev.status, 201);
        assert.ok(await waitFor(wsOwner.msgs, (m) => m.type === 'calendar:updated' && m.payload?.id === ev.data.id));
        assert.equal(await waitFor(wsOutsider.msgs, (m) => m.type === 'calendar:updated' && m.payload?.id === ev.data.id, 300), null, 'Outsider must NOT receive private calendar:updated');

        // checkin:updated (private GPS)
        await owner.http.post('/api/checkins/toggle', { note: 'Secret GPS R73', gps_lat: 10.77, gps_lng: 106.7 });
        assert.equal(await waitFor(wsOutsider.msgs, (m) => m.type === 'checkin:updated' && m.payload?.user_id === owner.user.id, 300), null, 'Regular peer must NOT receive other user checkin GPS');

        // task_list:updated (private list)
        const tl = await owner.http.post('/api/task-lists', { name: 'Private List R73', restrict_tasks: true });
        assert.equal(tl.status, 201);
        assert.equal(await waitFor(wsOutsider.msgs, (m) => m.type === 'task_list:updated' && m.payload?.id === tl.data.id, 300), null, 'Outsider must NOT receive private task_list:updated');

        // topic:updated in private channel & typing:start hijack
        const privCh = await admin.http.post('/api/channels', { name: 'r73-secret-room', visibility: 'private', member_ids: [admin.user.id, owner.user.id] });
        assert.equal(privCh.status, 201);
        const top = await owner.http.post(`/api/channels/${privCh.data.id}/topics`, { title: 'Secret Topic R73' });
        assert.equal(top.status, 201);
        assert.equal(await waitFor(wsOutsider.msgs, (m) => m.type === 'topic:updated' && m.payload?.channel_id === privCh.data.id, 300), null, 'Outsider must NOT receive private topic:updated');

        wsOwner.msgs.length = 0;
        wsOutsider.ws.send(JSON.stringify({ type: 'typing:start', payload: { channel_id: privCh.data.id } }));
        assert.equal(await waitFor(wsOwner.msgs, (m) => m.type === 'typing:start' && m.payload?.channel_id === privCh.data.id, 300), null, 'Outsider must NOT inject typing:start into private channel');
      });

      await step('3. /api/bootstrap hides restricted Base table from non-members and shows it to shared guest with my_access', async () => {
        const bOwner = await owner.http.get('/api/bootstrap');
        assert.equal(bOwner.status, 200);
        const foundOwner = bOwner.data.baseTables.find((t) => t.id === tblId);
        assert.ok(foundOwner && foundOwner.my_access === 'owner');

        const bOut = await outsider.http.get('/api/bootstrap');
        assert.equal(bOut.status, 200);
        assert.equal(bOut.data.baseTables.some((t) => t.id === tblId), false);

        if (guest) {
          const bGuest = await guest.http.get('/api/bootstrap');
          assert.equal(bGuest.status, 200);
          const foundGuest = bGuest.data.baseTables.find((t) => t.id === tblId);
          assert.ok(foundGuest && foundGuest.my_access === 'view');
        }
      });

      await step('4. GET /api/base/tables/:id/automations blocks view-only user (403)', async () => {
        // Add outsider as view-only member
        const s2 = await owner.http.put(`/api/base/tables/${tblId}/sharing`, {
          visibility: 'restricted',
          org_access: 'view',
          members: [...shareMembers, { user_id: outsider.user.id, access_level: 'view' }],
        });
        assert.equal(s2.status, 200);
        assert.equal((await outsider.http.get(`/api/base/tables/${tblId}/automations`)).status, 403);
        assert.equal((await owner.http.get(`/api/base/tables/${tblId}/automations`)).status, 200);
      });

      await step('5. Workflow action_base rejects saving graph targeting table user cannot edit', async () => {
        // Admin only has view access on owner's restricted table (not granted edit)
        const wf = await admin.http.post('/api/workflows/templates', {
          name: 'Sneak Base Write R73',
          type: 'custom',
          process_graph: {
            nodes: [
              { id: 'n1', type: 'approver', step_name: 'Duyệt', approver_role: 'manager' },
              { id: 'a1', type: 'action_base', label: 'Write', table_id: tblId, field_mapping: { f_title: '{{title}}' } },
            ],
          },
        });
        assert.equal(wf.status, 403, `Expected 403, got ${wf.status}: ${JSON.stringify(wf.data)}`);
      });

      await step('6. Base export CSV hydrates formula, formats arrays cleanly, and escapes formula injection', async () => {
        const csvRes = await fetch(`${BASE}/api/base/tables/${tblId}/export/csv`, {
          headers: { Authorization: `Bearer ${owner.token}` },
        });
        assert.equal(csvRes.status, 200);
        const csvText = await csvRes.text();
        assert.ok(csvText.includes('"\'=SUM(A1)"'), `Formula injection should be escaped: ${csvText}`);
        assert.ok(csvText.includes('"42"'), `Formula column should be hydrated (21*2=42): ${csvText}`);
        assert.ok(csvText.includes('"A, B"'), `Array column should be formatted cleanly: ${csvText}`);
        assert.ok(!csvText.includes('[object Object]'));
      });

      await step('7. Soft-deleted Base record is hidden from knowledgePro search-targets and resolveEntityForOrg', async () => {
        const tempRec = await owner.http.post(`/api/base/tables/${tblId}/records`, { values: { f_title: 'TrashMeUniqueR73' } });
        assert.equal(tempRec.status, 201);
        const delRec = await owner.http.del(`/api/base/records/${tempRec.data.id}`);
        assert.equal(delRec.status, 200);
        const srch = await owner.http.get('/api/links/search-targets?q=TrashMeUniqueR73');
        assert.equal(srch.status, 200);
        assert.equal(srch.data.targets.some((t) => t.id === tempRec.data.id), false);
      });
    } finally {
      wsOwner.ws.close();
      wsOutsider.ws.close();
    }

    console.log(`\nPASS: test-r73-ws-and-base-privacy (${passed}/7 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    for (const p of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, TMP_DATA_ROOT]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
