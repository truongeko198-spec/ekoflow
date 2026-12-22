import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import * as Y from 'yjs';

const TEST_PORT = 3893;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r13-engine-'));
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

function makeClient(token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, headers: r.headers, data };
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

async function login(email, password = '123456') {
  const r = await makeClient().post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  assert.ok(r.data.token);
  return { user: r.data.user, client: makeClient(r.data.token), token: r.data.token };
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
        waitFor: (pred, timeoutMs = 4000) => {
          const existingIdx = inbox.findIndex(pred);
          if (existingIdx >= 0) {
            return Promise.resolve(inbox.splice(existingIdx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((x) => x.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error(`WS timeout waiting for matching message (${timeoutMs}ms)`));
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth();
    const org1Admin = await login('minhanh@ekotech.io.vn');
    const org1Member = await login('giahuy@ekotech.io.vn');
    const org2User = await login('ducminh@ekotech.io.vn');

    await step('Provision 2nd isolated org via POST /api/orgs for multi-tenant isolation checks', async () => {
      const r = await org2User.client.post('/api/orgs', { name: 'Alpha Beta R13 Tenant', plan: 'Startup' });
      assert.equal(r.status, 201, `Create org failed: ${JSON.stringify(r.data)}`);
      assert.ok(r.data.organization?.id && r.data.organization.id !== 'org-ekotech');
    });

    let testChannelId = '';
    await step('FTS5 Vietnamese diacritic-insensitive search matches /api/search & /api/search/unified without leakage', async () => {
      const chRes = await org1Admin.client.post('/api/channels', {
        name: 'R13 FTS5 Engine',
        visibility: 'public',
      });
      assert.equal(chRes.status, 201);
      testChannelId = chRes.data.id;

      const msgRes = await org1Admin.client.post(`/api/channels/${testChannelId}/messages`, {
        content: 'Báo cáo chấm công ca sáng và quy trình duyệt chi tháng 12 đã hoàn tất',
      });
      assert.equal(msgRes.status, 201);

      const docRes = await org1Admin.client.post('/api/docs', {
        title: 'Hướng dẫn phê duyệt tạm ứng công tác phí',
        blocks: [{ id: 'b-r13', type: 'p', text: 'Nhân viên gửi đề xuất trước khi đi công tác' }],
      });
      assert.equal(docRes.status, 201);

      const taskRes = await org1Admin.client.post('/api/tasks', {
        title: 'Kiểm tra báo cáo ngân sách quý IV',
        description: 'Đối chiếu hóa đơn vận hành và hạ tầng máy chủ',
      });
      assert.equal(taskRes.status, 201);

      // Diacritic-free Vietnamese queries via FTS5 unicode61 remove_diacritics 2
      const sMsg = await org1Admin.client.get('/api/search?q=' + encodeURIComponent('cham cong duyet chi'));
      assert.equal(sMsg.status, 200);
      assert.ok(
        sMsg.data.messages.some((m) => m.id === msgRes.data.id),
        'Expected FTS5 /api/search to find accented message from diacritic-free query',
      );

      const sDoc = await org1Admin.client.get('/api/search?q=' + encodeURIComponent('phe duyet tam ung'));
      assert.equal(sDoc.status, 200);
      assert.ok(
        sDoc.data.docs.some((d) => d.id === docRes.data.id),
        'Expected FTS5 /api/search to find accented doc from diacritic-free query',
      );

      const uSearch = await org1Admin.client.get('/api/search/unified?q=' + encodeURIComponent('ngan sach'));
      assert.equal(uSearch.status, 200);
      assert.ok(
        Array.isArray(uSearch.data.results) && uSearch.data.results.some((r) => r.type === 'task' && r.id === taskRes.data.id),
        'Expected FTS5 /api/search/unified to find accented task from diacritic-free query',
      );

      // Cross-org isolation check: Org 2 must NOT see Org 1 FTS5 results
      const leakSearch = await org2User.client.get('/api/search?q=' + encodeURIComponent('cham cong duyet chi'));
      assert.equal(leakSearch.status, 200);
      assert.equal(leakSearch.data.messages.some((m) => m.id === msgRes.data.id), false);

      const leakUnified = await org2User.client.get('/api/search/unified?q=' + encodeURIComponent('ngan sach'));
      assert.equal(leakUnified.status, 200);
      assert.equal(leakUnified.data.results.some((r) => r.id === taskRes.data.id), false);
    });

    await step('Chat cursor pagination returns chronological windows with X-Has-More & X-Next-Cursor', async () => {
      const pCh = await org1Admin.client.post('/api/channels', {
        name: 'R13 Cursor Paging',
        visibility: 'public',
      });
      assert.equal(pCh.status, 201);
      const pid = pCh.data.id;

      const sentIds = [];
      for (let i = 1; i <= 5; i++) {
        const mr = await org1Admin.client.post(`/api/channels/${pid}/messages`, {
          content: `Cursor-Msg-${i}`,
        });
        assert.equal(mr.status, 201);
        sentIds.push(mr.data.id);
        await new Promise((r) => setTimeout(r, 8));
      }

      const page1 = await org1Admin.client.get(`/api/channels/${pid}/messages?limit=2`);
      assert.equal(page1.status, 200);
      assert.equal(page1.data.length, 2);
      assert.equal(page1.headers.get('x-has-more'), 'true');
      const cur1 = page1.headers.get('x-next-cursor');
      assert.ok(cur1);
      assert.deepEqual(
        page1.data.map((m) => m.content),
        ['Cursor-Msg-4', 'Cursor-Msg-5'],
      );

      const page2 = await org1Admin.client.get(`/api/channels/${pid}/messages?limit=2&before=${encodeURIComponent(cur1)}`);
      assert.equal(page2.status, 200);
      assert.equal(page2.data.length, 2);
      assert.equal(page2.headers.get('x-has-more'), 'true');
      const cur2 = page2.headers.get('x-next-cursor');
      assert.deepEqual(
        page2.data.map((m) => m.content),
        ['Cursor-Msg-2', 'Cursor-Msg-3'],
      );

      const page3 = await org1Admin.client.get(`/api/channels/${pid}/messages?limit=2&before=${encodeURIComponent(cur2)}`);
      assert.equal(page3.status, 200);
      // Includes initial system creation message + Cursor-Msg-1 (2 total, no more older)
      assert.equal(page3.headers.get('x-has-more'), 'false');
      assert.ok(page3.data.some((m) => m.content === 'Cursor-Msg-1'));
      const seen = new Set([...page1.data, ...page2.data, ...page3.data].map((m) => m.id));
      assert.equal(seen.size, page1.data.length + page2.data.length + page3.data.length);
    });

    await step('WebSocket Yjs CRDT collab syncs document updates & awareness within org and isolates cross-org', async () => {
      const wsA = await connectWs(org1Admin.token);
      const wsB = await connectWs(org1Member.token);
      const wsOrg2 = await connectWs(org2User.token);

      try {
        const docCreated = await org1Admin.client.post('/api/docs', {
          title: 'R13 Collab Sync Doc',
          visibility: 'org',
          org_access: 'edit',
          blocks: [{ id: 'b-init', type: 'p', text: 'Collab init' }],
        });
        assert.equal(docCreated.status, 201);
        const docId = docCreated.data.id;
        await org1Admin.client.put(`/api/docs/${docId}/permissions`, { visibility: 'org', org_access: 'edit' });
        const ydocA = new Y.Doc();
        const ydocB = new Y.Doc();

        wsA.send('collab:join', { roomType: 'doc', entityId: docId });
        const syncA = await wsA.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === docId);
        Y.applyUpdate(ydocA, new Uint8Array(Buffer.from(syncA.payload.updateB64, 'base64')));

        wsB.send('collab:join', { roomType: 'doc', entityId: docId });
        const syncB = await wsB.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === docId);
        Y.applyUpdate(ydocB, new Uint8Array(Buffer.from(syncB.payload.updateB64, 'base64')));

        // R21: Org 2 joining Org 1's doc must receive collab:denied (strict tenant ACL)
        wsOrg2.send('collab:join', { roomType: 'doc', entityId: docId });
        const deniedOrg2 = await wsOrg2.waitFor((m) => m.type === 'collab:denied' && m.payload?.entityId === docId);
        assert.equal(deniedOrg2.payload.entityId, docId);

        wsB.drain();
        wsOrg2.drain();

        // Mutate Y.Doc on client A and send incremental update
        let sentB64 = '';
        ydocA.on('update', (update) => {
          sentB64 = Buffer.from(update).toString('base64');
        });
        const blocksA = ydocA.getMap('blocks');
        const orderA = ydocA.getArray('order');
        ydocA.transact(() => {
          blocksA.set('blk-1', { id: 'blk-1', type: 'p', text: 'Đồng bộ CRDT thời gian thực OK' });
          orderA.push(['blk-1']);
        });
        assert.ok(sentB64);
        wsA.send('collab:update', { roomType: 'doc', entityId: docId, updateB64: sentB64 });

        const bUpdate = await wsB.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === docId);
        Y.applyUpdate(ydocB, new Uint8Array(Buffer.from(bUpdate.payload.updateB64, 'base64')));
        assert.equal(ydocB.getMap('blocks').get('blk-1')?.text, 'Đồng bộ CRDT thời gian thực OK');
        // R27 seeds Yjs from initial doc blocks ('b-init') before 'blk-1' is appended
        assert.deepEqual(ydocB.getArray('order').toArray(), ['b-init', 'blk-1']);

        // Awareness propagation in Org 1
        wsA.send('collab:awareness', { roomType: 'doc', entityId: docId, activeId: 'blk-1', activeLabel: 'Đoạn 1' });
        const awareMsg = await wsB.waitFor(
          (m) =>
            m.type === 'collab:peers' &&
            m.payload?.entityId === docId &&
            m.payload.peers.some((p) => p.activeId === 'blk-1'),
        );
        assert.ok(awareMsg.payload.peers.some((p) => p.activeLabel === 'Đoạn 1'));

        // Verify Org 2 did NOT receive Org 1's update or awareness
        let leakedToOrg2 = false;
        try {
          await wsOrg2.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === docId, 350);
          leakedToOrg2 = true;
        } catch {
          leakedToOrg2 = false;
        }
        assert.equal(leakedToOrg2, false, 'Yjs CRDT updates must not leak across org boundaries');

        ydocA.destroy();
        ydocB.destroy();
      } finally {
        await wsA.close();
        await wsB.close();
        await wsOrg2.close();
      }
    });

    await step('Encrypted TURN / LiveKit SFU admin API encrypts at rest, masks GET admin, and serves org-scoped /api/rtc/config', async () => {
      // Non-admin member cannot read or write /api/admin/rtc-config
      const deniedGet = await org1Member.client.get('/api/admin/rtc-config');
      assert.equal(deniedGet.status, 403);
      const deniedPut = await org1Member.client.put('/api/admin/rtc-config', {
        turn_url: 'turns:evil.example.com:5349',
      });
      assert.equal(deniedPut.status, 403);

      // Invalid URL format rejected
      const badUrl = await org1Admin.client.put('/api/admin/rtc-config', {
        turn_url: 'http://invalid-turn-scheme',
      });
      assert.equal(badUrl.status, 400);

      // Admin saves valid TURN + LiveKit SFU config
      const saveRes = await org1Admin.client.put('/api/admin/rtc-config', {
        turn_url: 'turns:turn.ekotech.io.vn:5349?transport=tcp',
        turn_user: 'ekotech-rtc',
        turn_pass: 'SuperSecretTurnPass#2026',
        livekit_url: 'wss://sfu.ekotech.io.vn',
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.data.ok, true);
      assert.equal(saveRes.data.has_turn_pass, true);
      assert.equal(saveRes.data.turn_pass, undefined, 'PUT response must never leak raw turn_pass');

      const adminRead = await org1Admin.client.get('/api/admin/rtc-config');
      assert.equal(adminRead.status, 200);
      assert.equal(adminRead.data.turn_url, 'turns:turn.ekotech.io.vn:5349?transport=tcp');
      assert.equal(adminRead.data.turn_user, 'ekotech-rtc');
      assert.equal(adminRead.data.has_turn_pass, true);
      assert.equal(adminRead.data.livekit_url, 'wss://sfu.ekotech.io.vn');
      assert.equal(adminRead.data.turn_pass, undefined, 'GET /api/admin/rtc-config must mask turn_pass');

      // Verify encrypted ciphertext in SQLite bot_settings
      const verifyDb = new DatabaseSync(TMP_DB, { readOnly: true });
      const row = verifyDb
        .prepare("SELECT value FROM bot_settings WHERE key = 'org-ekotech:rtc_turn_pass'")
        .get();
      verifyDb.close();
      assert.ok(row?.value && String(row.value).startsWith('ekov1:'), 'TURN credential must be encrypted with ekov1: in SQLite');
      assert.equal(String(row.value).includes('SuperSecretTurnPass'), false);

      // Member in Org 1 receives TURN server & SFU URL in /api/rtc/config
      const rtcMember = await org1Member.client.get('/api/rtc/config');
      assert.equal(rtcMember.status, 200);
      assert.equal(rtcMember.data.sfu_url, 'wss://sfu.ekotech.io.vn');
      const turnEntry = rtcMember.data.iceServers.find((s) => s.urls === 'turns:turn.ekotech.io.vn:5349?transport=tcp');
      assert.ok(turnEntry);
      assert.equal(turnEntry.username, 'ekotech-rtc');
      assert.equal(turnEntry.credential, 'SuperSecretTurnPass#2026');

      // Org 2 does NOT inherit Org 1 TURN credentials
      const rtcOrg2 = await org2User.client.get('/api/rtc/config');
      assert.equal(rtcOrg2.status, 200);
      assert.equal(
        rtcOrg2.data.iceServers.some((s) => s.urls === 'turns:turn.ekotech.io.vn:5349?transport=tcp'),
        false,
        'Org 2 must not receive Org 1 TURN config',
      );
      assert.equal(rtcOrg2.data.sfu_url, '');
    });

    console.log(`\nALL ${passed} R13 LARK ENGINE TESTS PASSED!`);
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
