import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3856;
const BASE = `http://localhost:${TEST_PORT}`;

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function loginAs(email) {
  return fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  }).then((r) => r.json());
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-chat-power-'));
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: path.join(tmpDir, 'ekoflow.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await loginAs('minhanh@ekotech.io.vn');
    const hdr = { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' };

    // 1. Verify competitor brand cleanup in seeded bootstrap data (Docs & Mails)
    const boot = await fetch(`${BASE}/api/bootstrap`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    const mails = await fetch(`${BASE}/api/mails`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json()).catch(() => []);
    for (const d of boot.docs || []) {
      assert.ok(!/lark|notion/i.test(d.title), `Unexpected competitor name in doc title: ${d.title}`);
      assert.ok(!/lark\s*(base|sheet|calendar)|notion/i.test(JSON.stringify(d.blocks)), `Unexpected competitor name in doc blocks: ${d.id}`);
    }
    for (const m of mails || []) {
      assert.ok(!/lark\s*(base|sheet)|notion/i.test(`${m.subject} ${m.body_text}`), `Unexpected competitor name in mail: ${m.id}`);
    }

    // 2. Scheduled Send CRUD + Send Now
    const futureAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const schedRes = await fetch(`${BASE}/api/channels/ch-general/scheduled`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ content: 'Hẹn giờ QA **EkoChat**', send_at: futureAt }),
    });
    assert.equal(schedRes.status, 201);
    const sched = await schedRes.json();
    assert.equal(sched.status, 'pending');

    const listRes = await fetch(`${BASE}/api/channels/ch-general/scheduled`, { headers: hdr });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.ok(list.some((s) => s.id === sched.id), 'Scheduled item must appear in pending list');

    const nowRes = await fetch(`${BASE}/api/scheduled/${sched.id}/send-now`, { method: 'POST', headers: hdr });
    assert.equal(nowRes.status, 201);
    const dispatched = await nowRes.json();
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.message?.content, 'Hẹn giờ QA **EkoChat**');

    // Also test cancel flow
    const cancelItem = await fetch(`${BASE}/api/channels/ch-general/scheduled`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ content: 'Cancel me', send_at: futureAt }),
    }).then((r) => r.json());
    const delRes = await fetch(`${BASE}/api/scheduled/${cancelItem.id}`, { method: 'DELETE', headers: hdr });
    assert.equal(delRes.status, 200);

    // 3. Translate: no AI key -> clear error, never a fake "[EN] text" translation
    const noKey = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ text: 'xin chào gửi báo cáo họp', target_lang: 'en' }),
    });
    assert.equal(noKey.status, 503);
    assert.equal((await noKey.json()).code, 'AI_NOT_CONFIGURED');

    // Admin turns on dictionary mode -> labelled, approximate phrase swap (vi <-> en only)
    const dictOn = await fetch(`${BASE}/api/admin/org-config/ai`, {
      method: 'PUT',
      headers: hdr,
      body: JSON.stringify({ dictionary_mode: true }),
    });
    assert.equal(dictOn.status, 200);
    const viEn = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ text: 'xin chào gửi báo cáo họp', target_lang: 'en' }),
    }).then((r) => r.json());
    assert.equal(viEn.target_lang, 'en');
    assert.equal(viEn.source, 'dictionary');
    assert.equal(viEn.approximate, true);
    assert.ok(viEn.translated.toLowerCase().includes('hello') || viEn.translated.toLowerCase().includes('report'));

    const enVi = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ text: 'hello check task report', target_lang: 'vi' }),
    }).then((r) => r.json());
    assert.equal(enVi.target_lang, 'vi');
    assert.ok(enVi.translated.length > 0);

    const noMatch = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ text: 'zzqx plorb', target_lang: 'en' }),
    });
    assert.equal(noMatch.status, 422);
    assert.equal((await noMatch.json()).code, 'TRANSLATE_NO_MATCH');
    await fetch(`${BASE}/api/admin/org-config/ai`, { method: 'PUT', headers: hdr, body: JSON.stringify({ dictionary_mode: false }) });

    // 4. Sticker, Contact & Event Card Persistence
    const stickerRes = await fetch(`${BASE}/api/channels/ch-general/messages`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        content: '[Sticker: DONE!]',
        card_type: 'sticker',
        card_payload: { text: 'DONE!', bg: '#10B981' },
      }),
    });
    assert.equal(stickerRes.status, 201);
    const stickerMsg = await stickerRes.json();
    assert.equal(stickerMsg.card_type, 'sticker');
    assert.equal(stickerMsg.card_payload.text, 'DONE!');

    const contactRes = await fetch(`${BASE}/api/channels/ch-general/messages`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        content: '📇 Thẻ liên hệ: Minh Anh',
        card_type: 'contact',
        card_payload: { userId: admin.user.id, name: admin.user.name, email: admin.user.email },
      }),
    });
    assert.equal(contactRes.status, 201);
    assert.equal((await contactRes.json()).card_type, 'contact');

    console.log('ALL CHAT POWER & EKO BRAND CLEANUP TESTS PASSED!');
  } finally {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill('SIGTERM'); } catch { resolve(); }
    });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
