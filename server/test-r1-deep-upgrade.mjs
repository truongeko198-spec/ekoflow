import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  COLS,
  ROWS,
  evaluateCell,
  shiftFormulaRefs,
} from '../client/src/utils/sheetFormula.ts';

const TEST_PORT = 3965;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r1-deep-${Date.now()}.db`);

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
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    return { ok: r.ok, status: r.status, data: json };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b),
    patch: (u, b) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
  await step('1. EkoSheet Pro Engine: A-GR (200) x 5000 bounds, Z60 eval & shiftFormulaRefs', () => {
    assert.equal(COLS.length, 200);
    assert.equal(COLS[25], 'Z');
    assert.equal(COLS[26], 'AA');
    assert.equal(COLS[199], 'GR');
    assert.equal(ROWS, 5000);
    assert.equal(shiftFormulaRefs('=Y59+$A$1', 1, 1), '=Z60+$A$1');
    assert.equal(shiftFormulaRefs('=Z60', 1, 0), '=AA60');
    assert.equal(shiftFormulaRefs('=GR5000', 1, 0), '=#REF!');
    assert.equal(shiftFormulaRefs('=GR5000', 0, 1), '=#REF!');

    const cells = {
      A1: { v: 'Nhóm' },
      B1: { v: 'Giá trị' },
      A2: { v: 'Đạt' },
      B2: { v: '100' },
      A3: { v: 'Chưa đạt' },
      B3: { v: '40' },
      A4: { v: 'Đạt' },
      B4: { v: '250' },
      Z59: { v: '50' },
      Z60: { v: '=Z59*2' },
      C1: { v: '=SUMIF(A2:A4,"Đạt",B2:B4)' },
      C2: { v: '=COUNTIF(B2:B4,">50")' },
      C3: { v: '=IFERROR(10/0,"An toàn")' },
      C4: { v: '=IFERROR(VLOOKUP("Không có",A1:B4,2),99)' },
      C5: { v: '=LEFT("EkoFlowPro",7)' },
      C6: { v: '=RIGHT("EkoFlowPro",3)' },
      C7: { v: '=MID("EkoFlowPro",4,4)' },
      C8: { v: '=TRIM("  Xin   chào  EkoTech  ")' },
      C9: { v: '=TODAY()' },
      C10: { v: '=NOW()' },
    };

    assert.equal(evaluateCell('Z60', cells), 100);
    assert.equal(evaluateCell('C1', cells), 350);
    assert.equal(evaluateCell('C2', cells), 2);
    assert.equal(evaluateCell('C3', cells), 'An toàn');
    assert.equal(evaluateCell('C4', cells), 99);
    assert.equal(evaluateCell('C5', cells), 'EkoFlow');
    assert.equal(evaluateCell('C6', cells), 'Pro');
    assert.equal(evaluateCell('C7', cells), 'Flow');
    assert.equal(evaluateCell('C8', cells), 'Xin chào EkoTech');
    assert.match(String(evaluateCell('C9', cells)), /^\d{4}-\d{2}-\d{2}$/);
    assert.match(String(evaluateCell('C10', cells)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');

    await step('2. Deep Unified Search across Doc body, Task desc, Email body, Sheet Z55 & Base record', async () => {
      const marker = `r1token${Date.now()}`;

      const taskRes = await admin.http.post('/api/tasks', {
        title: 'Task R1 Search',
        description: `Chi tiết nhiệm vụ chứa ${marker}_task`,
      });
      assert.ok(taskRes.ok, `Task create failed: ${taskRes.status}`);

      const docRes = await admin.http.post('/api/docs', {
        title: 'SOP R1 Deep Body',
        blocks: [{ id: 'b1', type: 'p', text: `Nội dung tài liệu có ${marker}_doc` }],
      });
      assert.ok(docRes.ok, `Doc create failed: ${docRes.status}`);

      const mailRes = await admin.http.post('/api/mail', {
        to_emails: [admin.user.email],
        subject: 'Mail R1 Deep Search',
        body: `Nội dung email chứa ${marker}_mail`,
        folder: 'sent',
      });
      assert.ok(mailRes.ok, `Mail create failed: ${mailRes.status}`);

      const sheetRes = await admin.http.post('/api/sheets', {
        title: 'Sheet R1 Z55 Search',
        tabs: [
          {
            id: 't1',
            name: 'Kế hoạch Q4',
            cells: { Z55: { v: `CellData_${marker}_sheet` } },
          },
        ],
      });
      assert.ok(sheetRes.ok, `Sheet create failed: ${sheetRes.status}`);

      const baseRes = await admin.http.post('/api/base/tables', {
        name: 'Base R1 Table',
        fields: [{ id: 'f_note', name: 'Ghi chú', type: 'text', width: 200 }],
      });
      assert.ok(baseRes.ok, `Base create failed: ${baseRes.status}`);
      const recRes = await admin.http.post(`/api/base/tables/${baseRes.data.id}/records`, {
        values: { f_note: `Record_${marker}_base` },
      });
      assert.ok(recRes.ok, `Base record create failed: ${recRes.status}`);

      const uniAll = await admin.http.get(`/api/search/unified?q=${encodeURIComponent(marker)}`);
      assert.ok(uniAll.ok, `Unified search failed: ${uniAll.status}`);
      const types = new Set((uniAll.data.results || []).map((r) => r.type));
      assert.ok(types.has('task'), 'Missing task match by description');
      assert.ok(types.has('doc'), 'Missing doc match by blocks_json');
      assert.ok(types.has('email'), 'Missing email match by body');
      assert.ok(types.has('sheet'), 'Missing sheet match by Z55 cell');
      assert.ok(types.has('base'), 'Missing base match by record values');

      const sheetOnly = await admin.http.get(`/api/search/unified?q=${encodeURIComponent(`${marker}_sheet`)}&type=sheet`);
      assert.ok(sheetOnly.ok);
      assert.equal(sheetOnly.data.results.length, 1);
      assert.ok(sheetOnly.data.results[0].subtitle.includes('Z55'));

      const emailOnly = await admin.http.get(`/api/search/unified?q=${encodeURIComponent(`${marker}_mail`)}&type=email`);
      assert.ok(emailOnly.ok);
      assert.ok(emailOnly.data.results.length >= 1);

      const baseOnly = await admin.http.get(`/api/search/unified?q=${encodeURIComponent(`${marker}_base`)}&type=base`);
      assert.ok(baseOnly.ok);
      assert.equal(baseOnly.data.results.length, 1);

      const leg = await admin.http.get(`/api/search?q=${encodeURIComponent(marker)}`);
      assert.ok(leg.ok);
      assert.ok(leg.data.tasks.length >= 1);
      assert.ok(leg.data.docs.length >= 1);
      assert.ok(leg.data.emails.length >= 1);
      assert.ok(leg.data.spreadsheets.length >= 1);
      assert.ok(leg.data.baseTables.length >= 1);
    });

    await step('3. EkoVault Snapshot Backup -> Inspect decrypted table counts -> Delete backup & file', async () => {
      const mk = await admin.http.post('/api/admin/vault/backup', {});
      assert.ok(mk.ok, `Create backup failed: ${mk.status}`);
      const backupId = mk.data.backup?.id;
      assert.ok(backupId, 'Backup ID missing');

      const insp = await admin.http.post(`/api/admin/vault/backups/${encodeURIComponent(backupId)}/inspect`, {});
      assert.ok(insp.ok, `Inspect failed: ${insp.status}`);
      assert.equal(insp.data.integrity, 'ok');
      assert.ok(insp.data.counts.users >= 1, 'Expected >=1 user inside inspected backup');
      assert.ok(insp.data.counts.docs >= 1, 'Expected >=1 doc inside inspected backup');

      const del = await admin.http.del(`/api/admin/vault/backups/${encodeURIComponent(backupId)}`);
      assert.ok(del.ok, `Delete backup failed: ${del.status}`);

      const list = await admin.http.get('/api/admin/vault/backups');
      assert.ok(list.ok);
      assert.ok(!(list.data.backups || []).some((b) => b.id === backupId), 'Deleted backup must not remain in list');
    });

    await step('4. EkoMail Cross-Folder Thread Timeline & Draft-to-Send cleanup', async () => {
      const boot = await admin.http.get('/api/bootstrap');
      assert.ok(boot.ok);
      const colleague = (boot.data.users || []).find((u) => u.id !== admin.user.id && u.id !== 'u-ekobot' && u.active !== 0 && u.email);
      assert.ok(colleague, 'Expected another active user');
      const peer = await login(colleague.email);

      const draft = await admin.http.post('/api/mail', {
        to_emails: [peer.user.email],
        subject: 'Nháp hợp đồng Q4',
        body: 'Bản nháp đầu tiên',
        folder: 'drafts',
      });
      assert.ok(draft.ok);
      const draftId = draft.data.id;

      const sent = await admin.http.post('/api/mail', {
        to_emails: [peer.user.email],
        subject: 'Nháp hợp đồng Q4',
        body: 'Phiên bản chính thức gửi đối tác nội bộ',
        folder: 'sent',
        draft_id: draftId,
      });
      assert.ok(sent.ok);
      const threadId = sent.data.thread_id;

      const draftsAfter = await admin.http.get('/api/mail?folder=drafts');
      assert.ok(!(draftsAfter.data.emails || []).some((e) => e.id === draftId), 'Sent draft must be removed from drafts folder');

      const peerReply = await peer.http.post('/api/mail', {
        to_emails: [admin.user.email],
        subject: 'Re: Nháp hợp đồng Q4',
        body: 'Đã nhận và đồng ý phương án.',
        folder: 'sent',
        thread_id: threadId,
      });
      assert.ok(peerReply.ok);

      const thr = await admin.http.get(`/api/mail/threads/${encodeURIComponent(threadId)}`);
      assert.ok(thr.ok, `Thread fetch failed: ${thr.status}`);
      const folders = (thr.data.messages || []).map((m) => m.folder);
      assert.ok(thr.data.messages.length >= 2, `Expected >=2 messages in cross-folder thread, got ${thr.data.messages.length}`);
      assert.ok(folders.includes('sent') && folders.includes('inbox'), `Expected sent & inbox in thread, got ${folders.join(',')}`);
    });
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }
  }

  console.log(`\nPASS: test-r1-deep-upgrade (${passed} checks)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
