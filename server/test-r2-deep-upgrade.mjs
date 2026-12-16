import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  blocksToMarkdown,
  buildPrintableDocHtml,
  computeDocStats,
  extractDocHeadings,
} from '../client/src/utils/docExport.ts';

const TEST_PORT = 3966;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r2-deep-${Date.now()}.db`);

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
    return { ok: r.ok, status: r.status, data: json, headers: r.headers, rawText: text };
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
  await step('1. EkoDocs Pro Export: headings, word stats, Markdown & XSS-safe printable HTML', () => {
    const title = 'Kế hoạch Vận hành <script>alert(1)</script>';
    const blocks = [
      { id: 'h-1', type: 'h1', text: 'Tổng quan chiến lược' },
      { id: 'p-1', type: 'p', text: 'Mục tiêu tăng trưởng quý IV tại thị trường Việt Nam.' },
      { id: 'h-2', type: 'h2', text: 'Ngân sách chi tiết' },
      { id: 't-1', type: 'todo', text: 'Phê duyệt ngân sách quảng cáo', checked: true },
      { id: 'tbl-1', type: 'table', rows: [['Hạng mục', 'Chi phí'], ['Marketing', '50,000,000']] },
    ];

    const headings = extractDocHeadings(blocks);
    assert.equal(headings.length, 2);
    assert.deepEqual(headings[0], { id: 'h-1', level: 1, text: 'Tổng quan chiến lược' });
    assert.deepEqual(headings[1], { id: 'h-2', level: 2, text: 'Ngân sách chi tiết' });

    const stats = computeDocStats(title, blocks);
    assert.ok(stats.words >= 20, `Expected >=20 words, got ${stats.words}`);
    assert.ok(stats.readingMinutes >= 1);

    const md = blocksToMarkdown('Chiến lược Q4', blocks);
    assert.ok(md.includes('# Chiến lược Q4'));
    assert.ok(md.includes('## Ngân sách chi tiết'));
    assert.ok(md.includes('- [x] Phê duyệt ngân sách quảng cáo'));
    assert.ok(md.includes('| Marketing | 50,000,000 |'));

    const html = buildPrintableDocHtml(title, blocks, 'Minh Anh');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Printable HTML must escape <script>');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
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

    await step('2. EkoBase Pro: CSV Bulk Import (quoted fields/numbers/checkbox) & Record Duplicate', async () => {
      const tbl = await admin.http.post('/api/base/tables', {
        name: 'CRM Đối tác R2',
        fields: [
          { id: 'f_name', name: 'Tên đối tác', type: 'text', width: 200 },
          { id: 'f_budget', name: 'Ngân sách', type: 'currency_vnd', width: 150 },
          { id: 'f_vip', name: 'Ưu tiên', type: 'checkbox', width: 100 },
        ],
      });
      assert.ok(tbl.ok, `Table create failed: ${tbl.status}`);
      const tableId = tbl.data.id;

      const csvText = [
        '\uFEFF"Tên đối tác","Ngân sách","Ưu tiên"',
        '"Công ty Á Châu, JSC","125,000,000","Có"',
        '"Đối tác Miền Nam","45000000","Không"',
      ].join('\n');

      const imp = await admin.http.post(`/api/base/tables/${tableId}/import-csv`, { csvText });
      assert.equal(imp.status, 201, `Import CSV failed: ${imp.status} ${JSON.stringify(imp.data)}`);
      assert.equal(imp.data.imported, 2);
      assert.equal(imp.data.records[0].values.f_name, 'Công ty Á Châu, JSC');
      assert.equal(imp.data.records[0].values.f_budget, 125000000);
      assert.equal(imp.data.records[0].values.f_vip, true);
      assert.equal(imp.data.records[1].values.f_vip, false);

      const srcId = imp.data.records[0].id;
      const dup = await admin.http.post(`/api/base/tables/${tableId}/records/${srcId}/duplicate`, {});
      assert.equal(dup.status, 201, `Duplicate failed: ${dup.status}`);
      assert.equal(dup.data.values.f_name, 'Công ty Á Châu, JSC (Bản sao)');
      assert.equal(dup.data.values.f_budget, 125000000);
    });

    await step('3. EkoDrive: Rename, Move Folder, Soft-Trash -> Restore, and Empty Trash', async () => {
      const fld = await admin.http.post('/api/cloud/folders', { name: 'Kho R2 Test' });
      assert.ok(fld.ok, `Folder create failed: ${fld.status}`);

      const f1 = await admin.http.post('/api/cloud/files/create-text', {
        name: 'r2-file-a.md',
        folder_id: 'fld-root',
        content: 'File A content',
        mime_type: 'text/markdown',
      });
      assert.ok(f1.ok, `Create file 1 failed: ${f1.status}`);
      const f1Id = f1.data.file?.id || f1.data.id;

      const f2 = await admin.http.post('/api/cloud/files/create-text', {
        name: 'r2-file-b.md',
        folder_id: 'fld-root',
        content: 'File B content',
        mime_type: 'text/markdown',
      });
      assert.ok(f2.ok, `Create file 2 failed: ${f2.status}`);
      const f2Id = f2.data.file?.id || f2.data.id;

      const renamed = await admin.http.patch(`/api/cloud/files/${f1Id}`, {
        name: 'r2-file-a-renamed.md',
        folder_id: fld.data.id,
      });
      assert.ok(renamed.ok);
      assert.equal(renamed.data.name, 'r2-file-a-renamed.md');
      assert.equal(renamed.data.folder_id, fld.data.id);

      const trashed = await admin.http.patch(`/api/cloud/files/${f1Id}`, { trashed: true });
      assert.equal(trashed.data.trashed, true);
      const restored = await admin.http.patch(`/api/cloud/files/${f1Id}`, { trashed: false });
      assert.equal(restored.data.trashed, false);

      await admin.http.patch(`/api/cloud/files/${f2Id}`, { trashed: true });
      const emptied = await admin.http.del('/api/cloud/trash');
      assert.ok(emptied.ok, `Empty trash failed: ${emptied.status}`);
      assert.ok(emptied.data.deleted_count >= 1);

      const ov = await admin.http.get('/api/cloud/overview');
      const allIds = new Set((ov.data.files || []).map((x) => x.id));
      assert.ok(allIds.has(f1Id), 'Restored file must survive empty trash');
      assert.ok(!allIds.has(f2Id), 'Trashed file must be permanently deleted');
    });

    await step('4. EkoCalendar: RFC 5545 .ics export returns VCALENDAR & VEVENT', async () => {
      const title = `Họp Đồng bộ iCal ${Date.now()}`;
      const ev = await admin.http.post('/api/calendar', {
        title,
        event_date: '2026-12-05',
        start_time: '10:00',
        end_time: '11:30',
        room_or_link: 'Phòng VIP Hà Nội',
      });
      assert.ok(ev.ok, `Event create failed: ${ev.status}`);

      const ics = await admin.http.get('/api/calendar/export.ics');
      assert.equal(ics.status, 200);
      assert.ok(String(ics.headers.get('content-type') || '').includes('text/calendar'));
      assert.ok(ics.rawText.includes('BEGIN:VCALENDAR'));
      assert.ok(ics.rawText.includes('BEGIN:VEVENT'));
      assert.ok(ics.rawText.includes(`SUMMARY:${title}`));
      assert.ok(ics.rawText.includes('END:VCALENDAR'));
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

  console.log(`\nPASS: test-r2-deep-upgrade (${passed} checks)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
