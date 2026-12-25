import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as Y from 'yjs';
import { exportDocToDocxBuffer, importDocxBufferToBlocks } from './utils/docDocx.mjs';
import { extractBlocksFromYdoc, populateYdocFromBlocks } from './utils/docYjs.mjs';
import { blocksToMarkdown, buildPrintableDocHtml } from '../client/src/utils/docExport.ts';

const TEST_PORT = 3942;
const OPS_PORT = 3943;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r41-doc-'));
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
  throw new Error('R41 test server failed to become healthy');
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
  return async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, ok: r.ok, json, text };
  };
}

async function login(email, password = '123456') {
  const r = await makeClient()('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.text}`);
  return { token: r.json.token, user: r.json.user };
}

console.log('=== R41 Doc Inline Rich Text & DOCX Roundtrip Tests ===');

await step('1. Unit: DOCX export + import roundtrip preserves bold, italic, underline, code & hyperlink', async () => {
  const richDoc = {
    title: 'EkoDocs Rich Text Spec',
    blocks: [
      {
        id: 'b1',
        type: 'h2',
        text: 'Mục tiêu chính Q4',
        runs: [
          { text: 'Mục tiêu ' },
          { text: 'chính', bold: true, color: '#DC2626' },
          { text: ' Q4' },
        ],
      },
      {
        id: 'b2',
        type: 'p',
        text: 'Xem tài liệu tại EkoFlow Portal ngay.',
        runs: [
          { text: 'Xem ' },
          { text: 'tài liệu', bold: true, italic: true },
          { text: ' tại ' },
          { text: 'EkoFlow Portal', href: 'https://ekotech.io.vn/portal' },
          { text: ' ' },
          { text: 'ngay', underline: true, strike: true },
          { text: '.' },
        ],
      },
    ],
  };

  const docxBuf = await exportDocToDocxBuffer({ doc: richDoc });
  assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.length > 500);

  const imported = await importDocxBufferToBlocks({ buffer: docxBuf, filename: 'rich.docx' });
  const pBlock = imported.blocks.find((b) => b.type === 'p' && b.text.includes('EkoFlow Portal'));
  assert.ok(pBlock, 'Imported paragraph block should exist');
  assert.ok(Array.isArray(pBlock.runs) && pBlock.runs.length >= 4, 'Imported paragraph should retain inline runs');
  assert.ok(pBlock.runs.some((r) => r.bold && r.italic && r.text.includes('tài liệu')));
  assert.ok(pBlock.runs.some((r) => r.href?.startsWith('https://ekotech.io.vn/portal') && r.text.includes('EkoFlow Portal')));
  assert.ok(pBlock.runs.some((r) => r.underline && r.strike && r.text.includes('ngay')));
});

await step('2. Unit: docYjs preserves matching runs and strips stale runs after plain-text mutation', async () => {
  const ydoc = new Y.Doc();
  populateYdocFromBlocks(ydoc, [
    {
      id: 'b-rich',
      type: 'p',
      text: 'Hello World',
      runs: [{ text: 'Hello ' }, { text: 'World', bold: true }],
    },
  ]);

  const extracted1 = extractBlocksFromYdoc(ydoc);
  assert.equal(extracted1[0].runs.length, 2);
  assert.equal(extracted1[0].runs[1].bold, true);

  // Mutate Y.Text independently without updating JSON metadata
  const yt = ydoc.getMap('blockTexts').get('b-rich');
  yt.insert(yt.length, '!');
  const extracted2 = extractBlocksFromYdoc(ydoc);
  assert.equal(extracted2[0].text, 'Hello World!');
  assert.equal(extracted2[0].runs, undefined, 'Stale runs should be cleared when Y.Text diverges');
});

await step('3. Unit: docExport Markdown and Printable HTML preserve inline marks safely', async () => {
  const blocks = [
    {
      id: 'b1',
      type: 'p',
      text: 'Báo cáo <urgent> tại trang chủ',
      runs: [
        { text: 'Báo cáo ', bold: true },
        { text: '<urgent>', color: '#DC2626', href: 'https://ekoflow.vn' },
        { text: ' tại trang chủ' },
      ],
    },
  ];
  const md = blocksToMarkdown('Rich Doc', blocks);
  assert.ok(md.includes('**Báo cáo **[<urgent>](https://ekoflow.vn/) tại trang chủ'));
  const html = buildPrintableDocHtml('Rich Doc', blocks);
  assert.ok(html.includes('<strong>Báo cáo </strong>'));
  assert.ok(html.includes('href="https://ekoflow.vn/"'));
  assert.ok(!html.includes('<urgent>'));
});

let proc;
try {
  proc = spawnServer();
  await waitForHealth();

  const owner = await login('minhanh@ekotech.io.vn');
  const member = await login('ducminh@ekotech.io.vn');
  const ownerApi = makeClient(owner.token);
  const memberApi = makeClient(member.token);

  let docId = null;

  await step('4. HTTP: Create & PATCH Doc with inline runs persists and reloads cleanly', async () => {
    const res = await ownerApi('POST', '/api/docs', {
      title: 'R41 Rich Doc',
      visibility: 'org',
      blocks: [
        {
          id: 'r1',
          type: 'p',
          text: 'Chữ đậm và link quan trọng',
          runs: [
            { text: 'Chữ ' },
            { text: 'đậm', bold: true, color: '#0052FF' },
            { text: ' và ' },
            { text: 'link quan trọng', href: 'https://ekotech.io.vn', underline: true },
          ],
        },
      ],
    });
    assert.equal(res.status, 201, res.text);
    docId = res.json.id;

    const patchRes = await ownerApi('PATCH', `/api/docs/${docId}`, {
      blocks: [
        ...res.json.blocks,
        {
          id: 'r2',
          type: 'bullet',
          text: 'Mục gạch chân nghiêng',
          runs: [{ text: 'Mục ' }, { text: 'gạch chân nghiêng', italic: true, underline: true }],
        },
      ],
    });
    assert.equal(patchRes.status, 200, patchRes.text);

    const listRes = await memberApi('GET', '/api/docs');
    assert.equal(listRes.status, 200);
    const loadedDoc = (Array.isArray(listRes.json) ? listRes.json : []).find((d) => d.id === docId);
    assert.ok(loadedDoc, 'Loaded doc should appear in GET /api/docs');
    assert.equal(loadedDoc.blocks.length, 2);
    assert.equal(loadedDoc.blocks[0].runs[1].bold, true);
    assert.equal(loadedDoc.blocks[0].runs[1].color, '#0052FF');
    assert.equal(loadedDoc.blocks[1].runs[1].italic, true);
    assert.equal(loadedDoc.blocks[1].runs[1].underline, true);
  });

  await step('5. HTTP: GET /api/docs/:id/export/docx and POST /api/docs/import/docx roundtrip inline runs', async () => {
    const exp = await fetch(`${BASE}/api/docs/${docId}/export/docx`, {
      headers: { Authorization: `Bearer ${member.token}` },
    });
    assert.equal(exp.status, 200);
    const docxBuf = Buffer.from(await exp.arrayBuffer());
    assert.ok(docxBuf.length > 500);

    const fd = new FormData();
    fd.append('file', new Blob([docxBuf], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'r41-roundtrip.docx');
    const imp = await fetch(`${BASE}/api/docs/import/docx`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
      body: fd,
    });
    assert.equal(imp.status, 201);
    const created = await imp.json();
    const impBlock = created.blocks.find((b) => b.text.includes('link quan trọng'));
    assert.ok(impBlock, 'Imported doc should contain exported paragraph');
    assert.ok(impBlock.runs?.some((r) => r.bold && r.text.includes('đậm')));
    assert.ok(impBlock.runs?.some((r) => r.href?.includes('ekotech.io.vn')));
  });

  await step('6. HTTP: Cross-org isolation blocks other org from reading/exporting rich doc', async () => {
    const ext = await makeClient()('POST', '/api/auth/register', {
      email: 'r41outsider@other.vn',
      password: 'Password123!',
      name: 'R41 Outsider',
      orgName: 'Other Org',
    });
    assert.equal(ext.status, 201);
    const extToken = ext.json.token;

    const rList = await makeClient(extToken)('GET', '/api/docs');
    assert.equal(rList.status, 200);
    assert.equal((Array.isArray(rList.json) ? rList.json : []).some((d) => d.id === docId), false);
    const rExp = await fetch(`${BASE}/api/docs/${docId}/export/docx`, {
      headers: { Authorization: `Bearer ${extToken}` },
    });
    assert.equal(rExp.status, 404);
  });

  console.log(`\nALL R41 TESTS PASSED (${passed}/${passed})`);
} finally {
  await stopServer(proc);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
