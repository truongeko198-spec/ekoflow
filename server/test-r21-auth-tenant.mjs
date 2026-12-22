import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT_MAIN = 3897;
const OPS_PORT_MAIN = 3898;
const PORT_DEMO = 3899;
const OPS_PORT_DEMO = 3900;

const BASE = `http://127.0.0.1:${PORT_MAIN}`;
const WS_BASE = `ws://127.0.0.1:${PORT_MAIN}`;
const BASE_DEMO = `http://127.0.0.1:${PORT_DEMO}`;

const TMP_ROOT_1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r21-main-'));
const TMP_DB_1 = path.join(TMP_ROOT_1, 'data', 'ekoflow-v2.db');
const TMP_ROOT_2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r21-demo-'));
const TMP_DB_2 = path.join(TMP_ROOT_2, 'data', 'ekoflow-v2.db');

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

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const events = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        events.push(msg);
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        events,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 2500, label = 'WS event') => {
          const hit = events.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`Timed out waiting for ${label}; got types: ${JSON.stringify(events.map((e) => e.type))}`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        clearEvents: () => {
          events.length = 0;
        },
      });
    });
    ws.on('error', reject);
  });
}

function spawnServer({ port, opsPort, dataRoot, dbPath, extraEnv = {} }) {
  const env = { ...process.env };
  delete env.EKOFLOW_DEMO;
  delete env.GOOGLE_CLIENT_ID;
  const proc = spawn('node', ['server/index.mjs'], {
    cwd: path.resolve('.'),
    env: {
      ...env,
      PORT: String(port),
      EKOFLOW_OPS_PORT: String(opsPort),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_DATA_ROOT: dataRoot,
      EKOFLOW_DB_PATH: dbPath,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  return proc;
}

const serverProc = spawnServer({
  port: PORT_MAIN,
  opsPort: OPS_PORT_MAIN,
  dataRoot: TMP_ROOT_1,
  dbPath: TMP_DB_1,
});
let demoProc = null;

try {
  await waitForHealth(BASE);
  console.log('\nR21 Security Hardening: Auth, Multi-Tenant Isolation, ACL & Scoped Broadcast');

  const anon = makeClient(BASE);

  await step('Auth: demo-switch disabled by default (/api/auth/providers demo:false, POST /demo-switch -> 403)', async () => {
    const health = await anon.get('/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.data, { ok: true, service: 'ekoflow-v2' });
    const providers = await anon.get('/api/auth/providers');
    assert.equal(providers.status, 200);
    assert.equal(providers.data.demo, false);

    const sw = await anon.post('/api/auth/demo-switch', { user_id: 'u-thaovy' });
    assert.equal(sw.status, 403);
  });

  await step('Auth: Google login without id_token / GOOGLE_CLIENT_ID -> 400 (no sandbox email bypass)', async () => {
    const g1 = await anon.post('/api/auth/google', { email: 'minhanh@ekotech.io.vn' });
    assert.equal(g1.status, 400);
    assert.equal(g1.data.token, undefined);
  });

  await step('Auth: With EKOFLOW_DEMO=1, /api/auth/providers demo:true, non-admin switch allowed, admin switch -> 403', async () => {
    demoProc = spawnServer({
      port: PORT_DEMO,
      opsPort: OPS_PORT_DEMO,
      dataRoot: TMP_ROOT_2,
      dbPath: TMP_DB_2,
      extraEnv: { EKOFLOW_DEMO: '1' },
    });
    await waitForHealth(BASE_DEMO);
    const demoAnon = makeClient(BASE_DEMO);
    const providers = await demoAnon.get('/api/auth/providers');
    assert.equal(providers.status, 200);
    assert.equal(providers.data.demo, true);

    const adminSwitch = await demoAnon.post('/api/auth/demo-switch', { user_id: 'u-minhanh' });
    assert.equal(adminSwitch.status, 403);

    const memberSwitch = await demoAnon.post('/api/auth/demo-switch', { user_id: 'u-ducminh' });
    assert.equal(memberSwitch.status, 200);
    assert.ok(memberSwitch.data.token);

    try {
      demoProc.kill();
    } catch {}
    demoProc = null;
  });

  // Login Org A users (Founder Admin A, Member A2, Guest A) + Register Org B Founder
  const loginA1 = await anon.post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
  assert.equal(loginA1.status, 200);
  const userA = makeClient(BASE, loginA1.data.token);

  const loginA2 = await anon.post('/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
  assert.equal(loginA2.status, 200);
  const userA2 = makeClient(BASE, loginA2.data.token);
  const userA2Id = loginA2.data.user.id;

  const loginGuestA = await anon.post('/api/auth/login', { email: 'koc.linh@ekotech.io.vn', password: '123456' });
  assert.equal(loginGuestA.status, 200);
  const guestA = makeClient(BASE, loginGuestA.data.token);

  const regB = await anon.post('/api/auth/register', {
    name: 'Founder Beta',
    email: 'founder@beta-r21.io',
    password: 'Password123',
    company_name: 'Beta Org R21',
  });
  assert.equal(regB.status, 201);
  const userB = makeClient(BASE, regB.data.token);

  let fileAId;
  let shareToken;

  await step('Cloud Drive: User B cannot see A files/tokens in /overview or access/mutate/share by file id -> 404; non-owner A2 -> 403/hidden token', async () => {
    const created = await userA.post('/api/cloud/files/create-text', {
      name: 'r21-secret-org-a.txt',
      content: 'Org A confidential document content',
      mime_type: 'text/plain',
    });
    assert.equal(created.status, 201);
    fileAId = created.data.file.id;

    const shared = await userA.post(`/api/cloud/files/${fileAId}/share`, {
      password: 'CorrectSharePassword',
      expires_hours: 24,
    });
    assert.equal(shared.status, 201);
    shareToken = shared.data.token;

    const ovB = await userB.get('/api/cloud/overview');
    assert.equal(ovB.status, 200);
    assert.equal(ovB.data.files.some((f) => f.id === fileAId), false);
    assert.equal(ovB.data.shares.some((s) => s.token === shareToken), false);

    // Same-org non-owner A2 cannot see share token
    const ovA2 = await userA2.get('/api/cloud/overview');
    assert.equal(ovA2.status, 200);
    assert.equal(ovA2.data.shares.some((s) => s.token === shareToken), false);

    // Cross-org access/mutation -> 404
    assert.equal((await userB.get(`/api/cloud/files/${fileAId}/versions`)).status, 404);
    assert.equal((await userB.post(`/api/cloud/files/${fileAId}/save-text`, { content: 'hacked' })).status, 404);
    assert.equal((await userB.patch(`/api/cloud/files/${fileAId}`, { name: 'hacked.txt' })).status, 404);
    assert.equal((await userB.del(`/api/cloud/files/${fileAId}`)).status, 404);
    assert.equal((await userB.post(`/api/cloud/files/${fileAId}/share`, { password: '123' })).status, 404);

    // Non-owner member A2 -> 403 on write/delete/share
    assert.equal((await userA2.post(`/api/cloud/files/${fileAId}/save-text`, { content: 'a2 edit' })).status, 403);
    assert.equal((await userA2.patch(`/api/cloud/files/${fileAId}`, { name: 'a2.txt' })).status, 403);
    assert.equal((await userA2.del(`/api/cloud/files/${fileAId}`)).status, 403);
    assert.equal((await userA2.post(`/api/cloud/files/${fileAId}/share`, { password: '123' })).status, 403);
  });

  await step('Cloud Share: 5 wrong passwords -> 429 rate limit, and trashed file share -> 404', async () => {
    for (let i = 0; i < 5; i++) {
      const attempt = await anon.post(`/api/share/${shareToken}/download`, { password: `wrong-${i}` });
      assert.equal(attempt.status, 401);
    }
    const locked = await anon.post(`/api/share/${shareToken}/download`, { password: 'CorrectSharePassword' });
    assert.equal(locked.status, 429);

    // Trash file A and verify GET/POST /api/share/:token* return 404
    const trashed = await userA.patch(`/api/cloud/files/${fileAId}`, { trashed: true });
    assert.equal(trashed.status, 200);
    assert.equal((await anon.get(`/api/share/${shareToken}`)).status, 404);
    assert.equal((await anon.post(`/api/share/${shareToken}/download`, { password: 'CorrectSharePassword' })).status, 404);
  });

  let privDocId;
  let orgDocId;
  let sheetAId;
  let baseTableAId;
  let baseRecAId;

  await step('Docs/Sheets/Base & Yjs: cross-org -> 404, private/default-org ACL -> 403, soft delete + restore, guest blocked', async () => {
    const pDoc = await userA.post('/api/docs', {
      title: 'Secret Private Doc R21',
      emoji: '🔒',
      visibility: 'private',
      blocks: [{ id: 'b1', type: 'paragraph', content: 'R21_PRIVATE_DOC_KEYWORD top secret' }],
    });
    assert.equal(pDoc.status, 201);
    privDocId = pDoc.data.id;

    const oDoc = await userA.post('/api/docs', {
      title: 'Org ReadOnly Default Doc R21',
      emoji: '📄',
      visibility: 'org',
      blocks: [{ id: 'b2', type: 'paragraph', content: 'Initial org view body' }],
    });
    assert.equal(oDoc.status, 201);
    assert.equal(oDoc.data.org_access, 'view');
    orgDocId = oDoc.data.id;

    const sRes = await userA.post('/api/sheets', { title: 'Sheet Org A R21' });
    assert.equal(sRes.status, 201);
    sheetAId = sRes.data.id;

    const tRes = await userA.post('/api/base/tables', { name: 'Base Org A R21', fields: [{ name: 'Title', type: 'text' }] });
    assert.equal(tRes.status, 201);
    baseTableAId = tRes.data.id;

    const rRes = await userA.post(`/api/base/tables/${baseTableAId}/records`, { values: { Title: 'Secret Base Row A' } });
    assert.equal(rRes.status, 201);
    baseRecAId = rRes.data.id;

    // Cross-org User B -> 404 everywhere
    assert.equal((await userB.patch(`/api/docs/${privDocId}`, { title: 'hijack' })).status, 404);
    assert.equal((await userB.del(`/api/docs/${orgDocId}`)).status, 404);
    assert.equal((await userB.get(`/api/sheets/${sheetAId}`)).status, 404);
    assert.equal((await userB.patch(`/api/sheets/${sheetAId}`, { title: 'hijack' })).status, 404);
    assert.equal((await userB.del(`/api/sheets/${sheetAId}`)).status, 404);
    assert.equal((await userB.get(`/api/base/tables/${baseTableAId}/records`)).status, 404);
    assert.equal((await userB.post(`/api/base/tables/${baseTableAId}/records`, { values: { Title: 'x' } })).status, 404);
    assert.equal((await userB.patch(`/api/base/records/${baseRecAId}`, { values: { Title: 'x' } })).status, 404);
    assert.equal((await userB.del(`/api/base/records/${baseRecAId}`)).status, 404);

    // Same-org Member A2 without permission -> 403 on private doc, default org doc edit, delete doc
    assert.equal((await userA2.patch(`/api/docs/${privDocId}`, { title: 'a2' })).status, 403);
    assert.equal((await userA2.patch(`/api/docs/${orgDocId}`, { title: 'a2' })).status, 403);
    assert.equal((await userA2.del(`/api/docs/${orgDocId}`)).status, 403);

    // Guest blocked from creating/modifying Sheets & Base
    assert.equal((await guestA.post('/api/sheets', { title: 'Guest Sheet' })).status, 403);
    assert.equal((await guestA.patch(`/api/sheets/${sheetAId}`, { title: 'Guest Edit' })).status, 403);
    assert.equal((await guestA.post('/api/base/tables', { name: 'Guest Base' })).status, 403);
    assert.equal((await guestA.post(`/api/base/tables/${baseTableAId}/records`, { values: { Title: 'Guest Row' } })).status, 403);

    // Soft-delete and restore by owner A
    const delDoc = await userA.del(`/api/docs/${orgDocId}`);
    assert.equal(delDoc.status, 200);
    assert.equal((await userA.get('/api/docs')).data.some((d) => d.id === orgDocId), false);
    assert.equal((await userA.get(`/api/docs/${orgDocId}/revisions`)).status, 404);

    const restDoc = await userA.post(`/api/docs/${orgDocId}/restore`, {});
    assert.equal(restDoc.status, 200);
    assert.equal((await userA.get('/api/docs')).data.some((d) => d.id === orgDocId), true);

    // Yjs WS room auth check (collab:join)
    const wsB = await connectWs(userB.token);
    const wsA2 = await connectWs(userA2.token);
    try {
      wsB.clearEvents();
      wsB.send('collab:join', { roomType: 'doc', entityId: orgDocId });
      const d1 = await wsB.waitFor((m) => m.type === 'collab:denied' && m.payload?.roomType === 'doc' && m.payload?.entityId === orgDocId);
      assert.equal(d1.payload.entityId, orgDocId);

      wsB.clearEvents();
      wsB.send('collab:join', { roomType: 'sheet', entityId: sheetAId });
      const d2 = await wsB.waitFor((m) => m.type === 'collab:denied' && m.payload?.roomType === 'sheet' && m.payload?.entityId === sheetAId);
      assert.equal(d2.payload.entityId, sheetAId);

      wsB.clearEvents();
      wsB.send('collab:join', { roomType: 'base', entityId: baseTableAId });
      const d3 = await wsB.waitFor((m) => m.type === 'collab:denied' && m.payload?.roomType === 'base' && m.payload?.entityId === baseTableAId);
      assert.equal(d3.payload.entityId, baseTableAId);

      wsA2.clearEvents();
      wsA2.send('collab:join', { roomType: 'doc', entityId: privDocId });
      const d4 = await wsA2.waitFor((m) => m.type === 'collab:denied' && m.payload?.roomType === 'doc' && m.payload?.entityId === privDocId);
      assert.equal(d4.payload.entityId, privDocId);

      wsA2.clearEvents();
      wsA2.send('collab:join', { roomType: 'sheet', entityId: 'does-not-exist' });
      const d5 = await wsA2.waitFor((m) => m.type === 'collab:denied' && m.payload?.roomType === 'sheet' && m.payload?.entityId === 'does-not-exist');
      assert.equal(d5.payload.entityId, 'does-not-exist');
    } finally {
      wsB.ws.close();
      wsA2.ws.close();
    }
  });

  await step('Search ACL: private channel messages and private docs hidden from non-member in /search & /search/unified', async () => {
    const chRes = await userA.post('/api/channels', {
      name: 'Secret Executive Channel R21',
      visibility: 'private',
      member_ids: [loginA1.data.user.id],
    });
    assert.equal(chRes.status, 201);
    const privChId = chRes.data.id;

    const msgRes = await userA.post(`/api/channels/${privChId}/messages`, {
      content: 'Confidential message R21_SECRET_CHANNEL_TOKEN do not leak',
    });
    assert.equal(msgRes.status, 201);

    // Confirm userA sees both
    const sA = await userA.get('/api/search?q=R21_SECRET_CHANNEL_TOKEN');
    assert.equal(sA.status, 200);
    assert.ok(sA.data.messages.some((m) => String(m.content).includes('R21_SECRET_CHANNEL_TOKEN')));

    // Confirm non-member userA2 sees ZERO in both /api/search and /api/search/unified
    const sA2Msg = await userA2.get('/api/search?q=R21_SECRET_CHANNEL_TOKEN');
    assert.equal(sA2Msg.status, 200);
    assert.equal(sA2Msg.data.messages.length, 0);

    const suA2Msg = await userA2.get('/api/search/unified?q=R21_SECRET_CHANNEL_TOKEN');
    assert.equal(suA2Msg.status, 200);
    assert.equal(suA2Msg.data.results.some((r) => r.type === 'message'), false);

    const sA2Doc = await userA2.get('/api/search?q=R21_PRIVATE_DOC_KEYWORD');
    assert.equal(sA2Doc.status, 200);
    assert.equal(sA2Doc.data.docs.length, 0);

    const suA2Doc = await userA2.get('/api/search/unified?q=Secret%20Private%20Doc%20R21');
    assert.equal(suA2Doc.status, 200);
    assert.equal(suA2Doc.data.results.some((r) => r.id === privDocId), false);
    assert.notEqual(userA2Id, loginA1.data.user.id);
  });

  await step('WebSocket Isolation: Org B never receives Org A doc:*/base:updated/moments:updated/lingo:updated; doc:* sends metadata only', async () => {
    const wsB = await connectWs(userB.token);
    const wsA2 = await connectWs(userA2.token);
    try {
      wsB.clearEvents();
      wsA2.clearEvents();

      // Trigger private doc update (A2 should NOT receive doc:updated, B should NOT receive anything)
      assert.equal((await userA.patch(`/api/docs/${privDocId}`, { title: 'Secret Private Doc Updated R21' })).status, 200);
      // Trigger org doc update (A2 SHOULD receive doc:updated metadata WITHOUT blocks, B should NOT receive anything)
      assert.equal((await userA.patch(`/api/docs/${orgDocId}`, {
        title: 'Org Doc Updated R21',
        blocks: [{ id: 'bx', type: 'paragraph', content: 'Updated blocks' }],
      })).status, 200);
      // Trigger Base, Moments, Lingo updates in Org A
      assert.equal((await userA.post(`/api/base/tables/${baseTableAId}/records`, { values: { Title: 'Broadcast Row R21' } })).status, 201);
      assert.equal((await userA.post('/api/lark-power/moments', { content: 'Moments broadcast isolation R21' })).status, 201);
      assert.equal((await userA.post('/api/lark-power/lingo', { term: 'R21Lingo', definition: 'Tenant scoped lingo test' })).status, 201);

      const a2OrgDocEvt = await wsA2.waitFor((m) => m.type === 'doc:updated' && m.payload?.id === orgDocId, 2500, 'doc:updated');
      assert.equal(a2OrgDocEvt.payload.title, 'Org Doc Updated R21');
      assert.equal(a2OrgDocEvt.payload.blocks, undefined, 'doc:updated broadcast must send metadata only (no blocks)');
      assert.equal(a2OrgDocEvt.payload.blocks_json, undefined);

      await wsA2.waitFor((m) => m.type === 'base:updated', 2500, 'base:updated');
      await wsA2.waitFor((m) => m.type === 'moments:updated', 2500, 'moments:updated');
      await wsA2.waitFor((m) => m.type === 'lingo:updated', 2500, 'lingo:updated');

      // Give WS delivery a small window then verify strict negatives
      await new Promise((r) => setTimeout(r, 300));

      assert.equal(
        wsA2.events.some((m) => m.type.startsWith('doc:') && m.payload?.id === privDocId),
        false,
        'Member without access must not receive private doc:* events',
      );

      const leakedToB = wsB.events.filter((m) =>
        ['doc:created', 'doc:updated', 'doc:deleted', 'base:updated', 'moments:updated', 'lingo:updated'].includes(m.type),
      );
      assert.equal(leakedToB.length, 0, `Org B leaked events: ${JSON.stringify(leakedToB)}`);
    } finally {
      wsB.ws.close();
      wsA2.ws.close();
    }
  });

  console.log(`\nALL R21 CHECKS PASSED (${passed}/${passed})\n`);
} finally {
  try {
    serverProc.kill();
  } catch {}
  try {
    if (demoProc) demoProc.kill();
  } catch {}
  await new Promise((r) => setTimeout(r, 250));
  fs.rmSync(TMP_ROOT_1, { recursive: true, force: true });
  fs.rmSync(TMP_ROOT_2, { recursive: true, force: true });
}
