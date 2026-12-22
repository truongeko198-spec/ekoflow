import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import * as Y from 'yjs';

const TEST_PORT = 3930;
const OPS_PORT = 3931;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r27-docs-'));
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
  throw new Error('R27 test server failed to become healthy');
}

function spawnServer() {
  return spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(OPS_PORT),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopServer(proc) {
  if (!proc) return;
  try {
    proc.kill('SIGTERM');
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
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
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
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
  const r = await makeClient().post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return { client: makeClient(r.data.token), user: r.data.user, token: r.data.token };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}`, { headers: { Authorization: `Bearer ${token}` } });
    const msgs = [];
    const waiters = [];
    ws.on('message', (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      msgs.push(msg);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w.pred(msg)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(msg);
        }
      }
    });
    ws.on('open', () => {
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 4500) => {
          const hit = msgs.find(pred);
          if (hit) {
            msgs.splice(msgs.indexOf(hit), 1);
            return Promise.resolve(hit);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((x) => x.pred === pred);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error(`WS timeout after ${timeoutMs}ms waiting for event`));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, reject: rej, timer });
          });
        },
        close: () =>
          new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', () => res());
            ws.close();
          }),
      });
    });
    ws.on('error', reject);
  });
}

function syncYjsClient(wsConn, entityId, roomType = 'doc') {
  const ydoc = new Y.Doc();
  let resetEpoch = 1;
  return {
    ydoc,
    getResetEpoch: () => resetEpoch,
    setResetEpoch: (e) => { resetEpoch = e; },
    async join() {
      wsConn.send('collab:join', { roomType, entityId });
      const syncMsg = await wsConn.waitFor((m) => m.type === 'collab:sync' && m.payload?.entityId === entityId);
      resetEpoch = Number(syncMsg.payload.resetEpoch || 1);
      if (syncMsg.payload.updateB64) {
        Y.applyUpdate(ydoc, new Uint8Array(Buffer.from(syncMsg.payload.updateB64, 'base64')), 'remote');
      }
      return syncMsg;
    },
    pushUpdate(fn) {
      const updates = [];
      const handler = (u) => updates.push(u);
      ydoc.on('update', handler);
      ydoc.transact(fn, 'local');
      ydoc.off('update', handler);
      for (const u of updates) {
        wsConn.send('collab:update', {
          roomType,
          entityId,
          resetEpoch,
          updateB64: Buffer.from(u).toString('base64'),
        });
      }
    },
  };
}

async function run() {
  console.log('[R27 Phần A — Docs] Starting isolated test server...');
  const proc = spawnServer();
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const ducminh = await login('ducminh@ekotech.io.vn');
    const thaovy = await login('thaovy@ekotech.io.vn');

    await step('D1. Two concurrent Yjs clients edit same doc without losing chars & debounced projection updates docs.blocks_json', async () => {
      const created = await admin.client.post('/api/docs', {
        title: 'Tài liệu cộng tác R27',
        org_access: 'edit',
        blocks: [
          { id: 'b-top', type: 'h1', text: 'Tiêu đề chính' },
          { id: 'b-shared', type: 'p', text: 'Khởi đầu' },
        ],
      });
      assert.equal(created.status, 201);
      const docId = created.data.id;

      const ws1 = await connectWs(admin.token);
      const ws2 = await connectWs(ducminh.token);
      try {
        const c1 = syncYjsClient(ws1, docId);
        const c2 = syncYjsClient(ws2, docId);
        await Promise.all([c1.join(), c2.join()]);

        // Concurrent edits on separate blocks AND same shared Y.Text without losing characters
        c1.pushUpdate(() => {
          const yt = c1.ydoc.getMap('blockTexts').get('b-shared');
          yt.insert(yt.length, ' [AdminA]');
          const nb = new Y.Text();
          nb.insert(0, 'Khối của Minh Anh');
          c1.ydoc.getMap('blockTexts').set('b-c1', nb);
          c1.ydoc.getMap('blocks').set('b-c1', JSON.stringify({ id: 'b-c1', type: 'p', text: 'Khối của Minh Anh' }));
          c1.ydoc.getArray('order').push(['b-c1']);
        });

        c2.pushUpdate(() => {
          const yt = c2.ydoc.getMap('blockTexts').get('b-shared');
          yt.insert(0, '[DucMinh] ');
          const nb = new Y.Text();
          nb.insert(0, 'Khối của Đức Minh');
          c2.ydoc.getMap('blockTexts').set('b-c2', nb);
          c2.ydoc.getMap('blocks').set('b-c2', JSON.stringify({ id: 'b-c2', type: 'p', text: 'Khối của Đức Minh' }));
          c2.ydoc.getArray('order').push(['b-c2']);
        });

        const updOn1 = await ws1.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === docId);
        Y.applyUpdate(c1.ydoc, new Uint8Array(Buffer.from(updOn1.payload.updateB64, 'base64')), 'remote');
        const updOn2 = await ws2.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === docId);
        Y.applyUpdate(c2.ydoc, new Uint8Array(Buffer.from(updOn2.payload.updateB64, 'base64')), 'remote');

        const text1 = c1.ydoc.getMap('blockTexts').get('b-shared').toString();
        const text2 = c2.ydoc.getMap('blockTexts').get('b-shared').toString();
        assert.equal(text1, text2);
        assert.ok(text1.includes('[DucMinh]'), `Missing DucMinh text: ${text1}`);
        assert.ok(text1.includes('[AdminA]'), `Missing AdminA text: ${text1}`);
        assert.ok(text1.includes('Khởi đầu'), `Missing original text: ${text1}`);

        // Wait for 2s debounced projection + collab:saved event
        const savedEv = await ws1.waitFor((m) => m.type === 'collab:saved' && m.payload?.entityId === docId, 4500);
        assert.ok(savedEv.payload.savedAt);

        const docsAfter = (await admin.client.get('/api/docs')).data;
        const found = docsAfter.find((d) => d.id === docId);
        assert.ok(found, 'Projected doc must appear in GET /api/docs');
        const sharedBlk = found.blocks.find((b) => b.id === 'b-shared');
        assert.ok(sharedBlk && sharedBlk.text.includes('[DucMinh]') && sharedBlk.text.includes('[AdminA]'));
        assert.ok(found.blocks.some((b) => b.id === 'b-c1'));
        assert.ok(found.blocks.some((b) => b.id === 'b-c2'));
      } finally {
        await ws1.close();
        await ws2.close();
      }
    });

    await step('D2. Legacy doc without collab_yjs_states auto-migrates to Yjs on join with zero text loss', async () => {
      const legacyId = `doc-legacy-r27`;
      const legacyBlocks = [
        { id: 'leg-h1', type: 'h1', text: 'Tài liệu cũ trước R27' },
        { id: 'leg-p1', type: 'p', text: 'Nội dung quan trọng cần giữ nguyên 100%.' },
      ];
      const rawDb = new DatabaseSync(TMP_DB);
      const now = new Date().toISOString();
      rawDb
        .prepare(
          `INSERT INTO docs (id, org_id, title, emoji, category, cover_gradient, blocks_json, author_id, visibility, org_access, updated_at, created_at, doc_type, folder, tags_json, pinned, cloud_files_json, current_version, full_width, show_cover, location_space, starred, last_opened_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          legacyId,
          'org-ekotech',
          'Legacy Doc R27',
          '📄',
          'SOP',
          '',
          JSON.stringify(legacyBlocks),
          admin.user.id,
          'org',
          'edit',
          now,
          now,
          'wiki',
          'SOP',
          '[]',
          0,
          '[]',
          1,
          0,
          0,
          'wiki',
          0,
          now,
        );
      rawDb.prepare('DELETE FROM collab_yjs_states WHERE entity_id = ?').run(legacyId);
      rawDb.close();

      const ws = await connectWs(admin.token);
      try {
        const client = syncYjsClient(ws, legacyId);
        await client.join();
        assert.equal(client.ydoc.getMap('blockTexts').get('leg-h1').toString(), 'Tài liệu cũ trước R27');
        assert.equal(
          client.ydoc.getMap('blockTexts').get('leg-p1').toString(),
          'Nội dung quan trọng cần giữ nguyên 100%.',
        );
        const docsList = (await admin.client.get('/api/docs')).data;
        assert.ok(docsList.some((d) => d.id === legacyId && d.title === 'Legacy Doc R27'));
      } finally {
        await ws.close();
      }
    });

    await step('D3. Revision restore & template apply reset Yjs room (stale epoch rejected, fresh join sees restored content)', async () => {
      const created = await admin.client.post('/api/docs', {
        title: 'Bản gốc V1',
        org_access: 'edit',
        blocks: [{ id: 'b1', type: 'p', text: 'Nội dung nguyên bản V1' }],
      });
      const docId = created.data.id;

      // Get V1 revision
      const revsV1 = (await admin.client.get(`/api/docs/${docId}/revisions`)).data;
      const rev1 = revsV1[0];
      assert.ok(rev1);

      // Update to V2 via REST
      await admin.client.patch(`/api/docs/${docId}`, {
        title: 'Bản nháp V2 đã sửa',
        blocks: [{ id: 'b1', type: 'p', text: 'Nội dung V2 bị hỏng cần quay lại V1' }],
      });

      // Open WS connection holding V2 state + stale epoch
      const wsActive = await connectWs(admin.token);
      try {
        const activeClient = syncYjsClient(wsActive, docId);
        await activeClient.join();
        const oldEpoch = activeClient.getResetEpoch();
        assert.equal(activeClient.ydoc.getMap('blockTexts').get('b1').toString(), 'Nội dung V2 bị hỏng cần quay lại V1');

        // Restore V1 via REST while WS peer is connected
        const restRes = await admin.client.post(`/api/docs/${docId}/revisions/${rev1.id}/restore`, {});
        assert.equal(restRes.status, 200);
        assert.equal(restRes.data.doc.title, 'Bản gốc V1');
        assert.equal(restRes.data.doc.blocks[0].text, 'Nội dung nguyên bản V1');

        // Connected peer receives collab:reset with higher resetEpoch
        const resetEv = await wsActive.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === docId);
        assert.ok(resetEv.payload.resetEpoch > oldEpoch, 'resetEpoch must increment after restore');
        assert.equal(resetEv.payload.blocks[0].text, 'Nội dung nguyên bản V1');

        // Simulate stale client sending update using oldEpoch -> server rejects and bounces collab:reset back!
        const staleDoc = new Y.Doc();
        Y.applyUpdate(staleDoc, new Uint8Array(Buffer.from(Y.encodeStateAsUpdate(activeClient.ydoc))));
        wsActive.send('collab:update', {
          roomType: 'doc',
          entityId: docId,
          resetEpoch: oldEpoch,
          updateB64: Buffer.from(Y.encodeStateAsUpdate(staleDoc)).toString('base64'),
        });
        const bouncedReset = await wsActive.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === docId);
        assert.equal(bouncedReset.payload.blocks[0].text, 'Nội dung nguyên bản V1');

        // Fresh joining peer still sees V1 (never overwritten by stale V2!)
        const wsFresh = await connectWs(ducminh.token);
        try {
          const freshClient = syncYjsClient(wsFresh, docId);
          await freshClient.join();
          assert.equal(freshClient.ydoc.getMap('blockTexts').get('b1').toString(), 'Nội dung nguyên bản V1');

          // Also test apply-template resets Yjs atomically
          const tplRes = await admin.client.post(`/api/docs/${docId}/apply-template`, {
            title: 'Biên bản họp mẫu mới',
            template_label: 'Biên bản họp',
            blocks: [{ id: 'tpl-1', type: 'h1', text: 'Chương trình họp tuần' }],
          });
          assert.equal(tplRes.status, 200);
          const tplReset = await wsFresh.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === docId);
          assert.equal(tplReset.payload.title, 'Biên bản họp mẫu mới');
          assert.equal(tplReset.payload.blocks[0].text, 'Chương trình họp tuần');
        } finally {
          await wsFresh.close();
        }
      } finally {
        await wsActive.close();
      }
    });

    await step('D4. Anchored doc comments with @mentions + WS doc:comment + direct doc mention notifications', async () => {
      const created = await admin.client.post('/api/docs', {
        title: 'Kế hoạch Ra mắt R27',
        org_access: 'edit',
        blocks: [{ id: 'b-cmt-1', type: 'p', text: 'Ngân sách truyền thông dự kiến 150 triệu đồng.' }],
      });
      const docId = created.data.id;

      const wsListen = await connectWs(thaovy.token);
      try {
        const cmtRes = await ducminh.client.post(`/api/docs/${docId}/comments`, {
          block_id: 'b-cmt-1',
          anchor_text: '150 triệu đồng',
          anchor_start: 28,
          anchor_end: 42,
          content: '@Thảo Vy kiểm tra giúp con số ngân sách này',
          mentions: [thaovy.user.id],
        });
        assert.equal(cmtRes.status, 201);
        assert.equal(cmtRes.data.anchor_text, '150 triệu đồng');
        assert.equal(cmtRes.data.anchor_start, 28);
        assert.equal(cmtRes.data.anchor_end, 42);
        assert.deepEqual(cmtRes.data.mentions, [thaovy.user.id]);

        const wsEv = await wsListen.waitFor((m) => m.type === 'doc:comment' && m.payload?.id === cmtRes.data.id);
        assert.equal(wsEv.payload.block_id, 'b-cmt-1');

        // Reply validation & threaded reply
        assert.equal(
          (await ducminh.client.post(`/api/docs/${docId}/comments`, { content: 'Bad parent', parent_comment_id: 'no-such' })).status,
          400,
        );
        const replyRes = await thaovy.client.post(`/api/docs/${docId}/comments`, {
          block_id: 'b-cmt-1',
          parent_comment_id: cmtRes.data.id,
          content: 'Đã xác nhận đúng 150 triệu nhé!',
        });
        assert.equal(replyRes.status, 201);
        assert.equal(replyRes.data.parent_comment_id, cmtRes.data.id);

        // Mention directly inside doc editor
        const menRes = await admin.client.post(`/api/docs/${docId}/mention`, {
          user_ids: [thaovy.user.id],
          block_id: 'b-cmt-1',
          excerpt: 'Ngân sách truyền thông dự kiến 150 triệu',
        });
        assert.equal(menRes.status, 200);
        assert.equal(menRes.data.notified_count, 1);

        // Thao Vy received notifications pointing to notes + docId#blockId
        const notifsRes = await thaovy.client.get('/api/notifications');
        const notifList = Array.isArray(notifsRes.data) ? notifsRes.data : notifsRes.data?.notifications || [];
        assert.ok(
          notifList.some((n) => n.type === 'mention' && n.target_tab === 'notes' && n.target_id === `${docId}#b-cmt-1`),
          'Mentioned user must receive notification pointing directly to docId#blockId',
        );
      } finally {
        await wsListen.close();
      }
    });

    await step('D5. DOCX export & import round-trips heading, bullet/number lists, table & image', async () => {
      const tinyPngDataUrl =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const docRes = await admin.client.post('/api/docs', {
        title: 'Quy trình Kiểm thử Word R27',
        blocks: [
          { id: 'd1', type: 'h1', text: 'Phần Một: Tổng quan' },
          { id: 'd2', type: 'bullet', text: 'Gạch đầu dòng thứ nhất' },
          { id: 'd3', type: 'number', text: 'Bước thực hiện số 1' },
          { id: 'd4', type: 'table', text: '', rows: [['Hạng mục', 'KPI'], ['Doanh thu', '500M']] },
          { id: 'd5', type: 'image', text: 'Ảnh minh họa', imageUrl: tinyPngDataUrl },
        ],
      });
      assert.equal(docRes.status, 201);
      const docId = docRes.data.id;

      // Export .docx binary
      const expRes = await fetch(`${BASE}/api/docs/${docId}/export/docx`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(expRes.status, 200);
      assert.ok(
        (expRes.headers.get('content-type') || '').includes('wordprocessingml.document'),
        'Must serve official DOCX MIME type',
      );
      const docxBuf = Buffer.from(await expRes.arrayBuffer());
      assert.equal(docxBuf.subarray(0, 2).toString(), 'PK', 'Exported DOCX must be valid ZIP OOXML');
      assert.ok(docxBuf.length > 1500);

      // Import .docx back into EkoDocs via multipart/form-data
      const form = new FormData();
      form.append('file', new Blob([docxBuf], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'quy-trinh-r27.docx');
      const impRes = await fetch(`${BASE}/api/docs/import/docx`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
        body: form,
      });
      assert.equal(impRes.status, 201);
      const imported = await impRes.json();
      assert.ok(imported.id);
      const blocks = imported.blocks || [];
      assert.ok(blocks.some((b) => b.type === 'h1' && b.text.includes('Phần Một: Tổng quan')), 'Must keep Heading 1');
      assert.ok(blocks.some((b) => b.type === 'bullet' && b.text.includes('Gạch đầu dòng thứ nhất')), 'Must keep bullet list');
      assert.ok(blocks.some((b) => b.type === 'number' && b.text.includes('Bước thực hiện số 1')), 'Must keep numbered list');
      const tbl = blocks.find((b) => b.type === 'table');
      assert.ok(tbl && tbl.rows.length >= 2 && tbl.rows[0][0] === 'Hạng mục' && tbl.rows[1][1] === '500M', 'Must keep table');
      assert.ok(blocks.some((b) => b.type === 'image' && String(b.imageUrl || '').startsWith('data:image/')), 'Must keep embedded image');
    });

    await step('S1. PATCH /api/sheets/:id enforces expected_version and returns 409 on stale version', async () => {
      const created = await admin.client.post('/api/sheets', {
        title: 'Sheet Khoá Phiên Bản R27',
        org_access: 'edit',
        locale: 'vi',
        tabs: [
          {
            id: 'tab-1',
            name: 'Doanh thu',
            cells: { A1: { v: 'Sản phẩm' }, B1: { v: '100' } },
          },
        ],
      });
      assert.equal(created.status, 201);
      const sheetId = created.data.id;
      assert.equal(created.data.version, 1);

      const okPatch = await admin.client.patch(`/api/sheets/${sheetId}`, {
        title: 'Sheet V2 Hợp Lệ',
        expected_version: 1,
        tabs_meta: [{ id: 'tab-1', name: 'Doanh thu Q1' }],
      });
      assert.equal(okPatch.status, 200);
      assert.equal(okPatch.data.version, 2);

      const stalePatch = await ducminh.client.patch(`/api/sheets/${sheetId}`, {
        title: 'Bị từ chối vì version cũ',
        expected_version: 1,
      });
      assert.equal(stalePatch.status, 409, `Expected 409 conflict, got ${stalePatch.status}`);
      assert.equal(stalePatch.data.current_version, 2);
      assert.equal(stalePatch.data.latest?.title, 'Sheet V2 Hợp Lệ');
    });

    await step('S2. Metadata-only PATCH (tabs_meta + locale) updates tab metadata without wiping cells', async () => {
      const created = await admin.client.post('/api/sheets', {
        title: 'Sheet Metadata Only',
        org_access: 'edit',
        locale: 'vi',
        tabs: [
          {
            id: 'tab-main',
            name: 'Trang 1',
            cells: {
              A1: { v: 'Giá trị gốc' },
              B1: { v: '1,5' },
              C1: { v: '=B1*2' },
            },
          },
        ],
      });
      assert.equal(created.status, 201);
      const sheetId = created.data.id;

      const metaRes = await admin.client.patch(`/api/sheets/${sheetId}`, {
        title: 'Sheet Metadata Updated',
        locale: 'en',
        expected_version: created.data.version,
        tabs_meta: [
          { id: 'tab-main', name: 'Summary', colWidths: { A: 200 }, frozenRows: 1 },
          { id: 'tab-extra', name: 'Notes' },
        ],
      });
      assert.equal(metaRes.status, 200);
      assert.equal(metaRes.data.locale, 'en');
      assert.equal(metaRes.data.tabs.length, 2);
      assert.equal(metaRes.data.tabs[0].name, 'Summary');
      assert.equal(metaRes.data.tabs[0].colWidths?.A, 200);
      assert.equal(metaRes.data.tabs[0].frozenRows, 1);
      assert.equal(metaRes.data.tabs[0].cells.A1?.v, 'Giá trị gốc');
      assert.equal(metaRes.data.tabs[0].cells.C1?.v, '=B1*2');
    });

    await step('S3. Two concurrent Yjs sheet clients edit cells simultaneously without overwriting each other', async () => {
      const created = await admin.client.post('/api/sheets', {
        title: 'Sheet Cộng Tác Yjs R27',
        org_access: 'edit',
        tabs: [
          {
            id: 'tab-1',
            name: 'Sheet 1',
            cells: { A1: { v: 'Header' } },
          },
        ],
      });
      assert.equal(created.status, 201);
      const sheetId = created.data.id;

      const ws1 = await connectWs(admin.token);
      const ws2 = await connectWs(ducminh.token);
      try {
        const c1 = syncYjsClient(ws1, sheetId, 'sheet');
        const c2 = syncYjsClient(ws2, sheetId, 'sheet');
        await Promise.all([c1.join(), c2.join()]);

        c1.pushUpdate(() => {
          c1.ydoc.getMap('cells').set('tab-1:B2', JSON.stringify({ v: 'AdminVal' }));
        });
        c2.pushUpdate(() => {
          c2.ydoc.getMap('cells').set('tab-1:C3', JSON.stringify({ v: 'DucMinhVal' }));
        });

        const upd1 = await ws1.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === sheetId);
        Y.applyUpdate(c1.ydoc, new Uint8Array(Buffer.from(upd1.payload.updateB64, 'base64')), 'remote');
        const upd2 = await ws2.waitFor((m) => m.type === 'collab:update' && m.payload?.entityId === sheetId);
        Y.applyUpdate(c2.ydoc, new Uint8Array(Buffer.from(upd2.payload.updateB64, 'base64')), 'remote');

        assert.equal(JSON.parse(c1.ydoc.getMap('cells').get('tab-1:B2')).v, 'AdminVal');
        assert.equal(JSON.parse(c1.ydoc.getMap('cells').get('tab-1:C3')).v, 'DucMinhVal');
        assert.equal(JSON.parse(c2.ydoc.getMap('cells').get('tab-1:B2')).v, 'AdminVal');
        assert.equal(JSON.parse(c2.ydoc.getMap('cells').get('tab-1:C3')).v, 'DucMinhVal');

        const savedEv = await ws1.waitFor((m) => m.type === 'collab:saved' && m.payload?.entityId === sheetId, 4500);
        assert.ok(savedEv.payload.savedAt);

        const loaded = await admin.client.get(`/api/sheets/${sheetId}`);
        assert.equal(loaded.status, 200);
        assert.equal(loaded.data.tabs[0].cells.A1?.v, 'Header');
        assert.equal(loaded.data.tabs[0].cells.B2?.v, 'AdminVal');
        assert.equal(loaded.data.tabs[0].cells.C3?.v, 'DucMinhVal');
      } finally {
        await ws1.close();
        await ws2.close();
      }
    });

    await step('S4. Sheet 10-minute auto-snapshot & snapshot restore resets Yjs room cleanly', async () => {
      const created = await admin.client.post('/api/sheets', {
        title: 'Sheet Snapshot R27',
        org_access: 'edit',
        tabs: [
          {
            id: 'tab-1',
            name: 'Bản gốc',
            cells: { A1: { v: 'Con số chuẩn 100' } },
          },
        ],
      });
      assert.equal(created.status, 201);
      const sheetId = created.data.id;

      const initSnaps = (await admin.client.get(`/api/sheets/${sheetId}/snapshots`)).data;
      assert.ok(Array.isArray(initSnaps) && initSnaps.length >= 1, 'Initial snapshot must exist');

      const manualSnap = await admin.client.post(`/api/sheets/${sheetId}/snapshots`, { summary: 'Mốc chuẩn trước khi sửa' });
      assert.equal(manualSnap.status, 201);

      // Backdate latest snapshot by 11 minutes so next Yjs persistence creates an automatic 10-min snapshot
      const rawDb = new DatabaseSync(TMP_DB);
      const oldTs = new Date(Date.now() - 11 * 60_000).toISOString();
      rawDb.prepare('UPDATE sheet_snapshots SET created_at = ? WHERE sheet_id = ?').run(oldTs, sheetId);
      rawDb.close();

      const wsActive = await connectWs(admin.token);
      try {
        const activeClient = syncYjsClient(wsActive, sheetId, 'sheet');
        await activeClient.join();

        activeClient.pushUpdate(() => {
          activeClient.ydoc.getMap('cells').set('tab-1:D5', JSON.stringify({ v: 'Giá trị sai cần khôi phục' }));
        });
        await wsActive.waitFor((m) => m.type === 'collab:saved' && m.payload?.entityId === sheetId, 4500);

        const snapsAfterEdit = (await admin.client.get(`/api/sheets/${sheetId}/snapshots`)).data;
        assert.ok(snapsAfterEdit.length >= 3, `Expected auto-snapshot after >=10min, got ${snapsAfterEdit.length}`);
        assert.ok(snapsAfterEdit.some((s) => s.summary.includes('10 phút')), 'Auto-snapshot summary should note 10-minute interval');

        const oldEpoch = activeClient.getResetEpoch();
        const restoreRes = await admin.client.post(`/api/sheets/${sheetId}/snapshots/${manualSnap.data.id}/restore`, {});
        assert.equal(restoreRes.status, 200);
        assert.equal(restoreRes.data.sheet.tabs[0].cells.A1?.v, 'Con số chuẩn 100');
        assert.equal(restoreRes.data.sheet.tabs[0].cells.D5, undefined);

        const resetEv = await wsActive.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === sheetId);
        assert.ok(resetEv.payload.resetEpoch > oldEpoch, 'Sheet Yjs resetEpoch must increment on snapshot restore');

        // Stale Yjs update with oldEpoch is rejected & bounced
        wsActive.send('collab:update', {
          roomType: 'sheet',
          entityId: sheetId,
          resetEpoch: oldEpoch,
          updateB64: Buffer.from(Y.encodeStateAsUpdate(activeClient.ydoc)).toString('base64'),
        });
        const bounced = await wsActive.waitFor((m) => m.type === 'collab:reset' && m.payload?.entityId === sheetId);
        assert.equal(bounced.payload.tabs[0].cells.D5, undefined);

        // Fresh GET confirms restored data stayed intact
        const afterGet = await admin.client.get(`/api/sheets/${sheetId}`);
        assert.equal(afterGet.status, 200);
        assert.equal(afterGet.data.tabs[0].cells.A1?.v, 'Con số chuẩn 100');
        assert.equal(afterGet.data.tabs[0].cells.D5, undefined);
      } finally {
        await wsActive.close();
      }
    });

    console.log(`\n[R27 Phần A+B — Docs & Sheets] ALL ${passed}/9 SYNC & ENGINE TEST SUITES PASSED!`);
  } catch (err) {
    console.error('\n[R27 Phần A+B — Docs & Sheets] FAILED:', err);
    if (stderr) console.error('Server stderr:\n', stderr);
    process.exitCode = 1;
  } finally {
    await stopServer(proc);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
}

run();
