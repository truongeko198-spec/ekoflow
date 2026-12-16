import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3852;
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-test-phase2-'));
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
    const manager = await loginAs('giahuy@ekotech.io.vn');
    const member = await loginAs('ducminh@ekotech.io.vn');

    const hdr = (tok) => ({ Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' });

    // 1. Create Private Group with only Minh Anh + Đức Minh (Gia Huy is NOT a member)
    const privateGroup = await fetch(`${BASE}/api/channels`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({
        name: 'Nhóm Kín Test Phase 2',
        description: 'Thử nghiệm thêm & xóa thành viên',
        visibility: 'private',
        member_ids: ['u-ducminh'],
      }),
    }).then((r) => r.json());
    assert.equal(privateGroup.visibility, 'private');
    assert.equal(privateGroup.member_count, 2);

    // Non-member Gia Huy gets 403
    const denied = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, { headers: hdr(manager.token) });
    assert.equal(denied.status, 403);

    // 2. Add Gia Huy to Private Group -> immediately gets 200 + system message posted
    const afterAdd = await fetch(`${BASE}/api/channels/${privateGroup.id}/members`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ user_ids: ['u-giahuy'] }),
    }).then((r) => r.json());
    assert.equal(afterAdd.member_count, 3);

    const allowedMsgs = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, { headers: hdr(manager.token) });
    assert.equal(allowedMsgs.status, 200);
    const msgList = await allowedMsgs.json();
    assert.ok(msgList.some((m) => m.msg_type === 'system' && m.content.includes('Gia Huy')));

    // 3. Promote Gia Huy to admin, then remove Đức Minh -> Đức Minh gets 403
    await fetch(`${BASE}/api/channels/${privateGroup.id}/members/u-giahuy`, {
      method: 'PATCH',
      headers: hdr(admin.token),
      body: JSON.stringify({ member_role: 'admin' }),
    });
    await fetch(`${BASE}/api/channels/${privateGroup.id}/members/u-ducminh`, {
      method: 'DELETE',
      headers: hdr(admin.token),
    });
    const removedAccess = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, { headers: hdr(member.token) });
    assert.equal(removedAccess.status, 403);

    // 4. Create 1-1 DM idempotently
    const dm1 = await fetch(`${BASE}/api/channels/dm`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ target_user_id: 'u-linhchi' }),
    }).then((r) => r.json());
    const dm2 = await fetch(`${BASE}/api/channels/dm`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ target_user_id: 'u-linhchi' }),
    }).then((r) => r.json());
    assert.equal(dm1.id, dm2.id);

    // 5. Urgent Buzz + Thread Reply + Edit + Recall + Forward + Saved Messages + Read Receipts
    const rootMsg = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ content: 'Tin nhắn gốc cần thảo luận', is_urgent: true, mentions: ['all'] }),
    }).then((r) => r.json());
    assert.equal(rootMsg.is_urgent, true);

    const threadReply = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, {
      method: 'POST',
      headers: hdr(manager.token),
      body: JSON.stringify({ content: 'Trả lời trong Thread!', thread_root_id: rootMsg.id }),
    }).then((r) => r.json());
    assert.equal(threadReply.thread_root_id, rootMsg.id);

    const threadData = await fetch(`${BASE}/api/messages/${rootMsg.id}/thread`, { headers: hdr(admin.token) }).then((r) => r.json());
    assert.equal(threadData.replies.length, 1);

    // Mark read by Gia Huy & verify Read Receipts
    await fetch(`${BASE}/api/channels/${privateGroup.id}/mark-read`, { method: 'POST', headers: hdr(manager.token) });
    const reads = await fetch(`${BASE}/api/messages/${rootMsg.id}/reads`, { headers: hdr(admin.token) }).then((r) => r.json());
    assert.ok(reads.read_users.some((u) => u.id === 'u-giahuy'));

    // Bookmark (Saved Messages)
    const togSave = await fetch(`${BASE}/api/saved-messages/${rootMsg.id}/toggle`, { method: 'POST', headers: hdr(admin.token) }).then((r) => r.json());
    assert.equal(togSave.saved, true);
    const savedList = await fetch(`${BASE}/api/saved-messages`, { headers: hdr(admin.token) }).then((r) => r.json());
    assert.ok(savedList.some((m) => m.id === rootMsg.id));

    // Edit & Forward & Recall
    const edited = await fetch(`${BASE}/api/messages/${rootMsg.id}`, {
      method: 'PATCH',
      headers: hdr(admin.token),
      body: JSON.stringify({ content: 'Tin nhắn gốc đã chỉnh sửa' }),
    }).then((r) => r.json());
    assert.ok(edited.edited_at);

    const fwd = await fetch(`${BASE}/api/messages/${rootMsg.id}/forward`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ target_channel_ids: [dm1.id] }),
    }).then((r) => r.json());
    assert.equal(fwd.forwarded.length, 1);
    assert.equal(fwd.forwarded[0].forwarded_from.senderName, 'Minh Anh');

    const recalled = await fetch(`${BASE}/api/messages/${rootMsg.id}/recall`, {
      method: 'POST',
      headers: hdr(admin.token),
    }).then((r) => r.json());
    assert.equal(recalled.recalled, true);

    // 6. @EkoBot Actionable Commands
    await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ content: '@bot tạo task Kiểm tra Phase 2 tự động' }),
    });
    await new Promise((r) => setTimeout(r, 350));
    const afterBot = await fetch(`${BASE}/api/channels/${privateGroup.id}/messages`, { headers: hdr(admin.token) }).then((r) => r.json());
    assert.ok(afterBot.some((m) => m.sender_id === 'u-ekobot' && m.card_type === 'bot'));

    const allTasks = await fetch(`${BASE}/api/tasks`, { headers: hdr(admin.token) }).then((r) => r.json());
    const botTask = allTasks.find((t) => t.title === 'Kiểm tra Phase 2 tự động');
    assert.ok(botTask);
    await fetch(`${BASE}/api/tasks/${botTask.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    console.log('ALL PHASE 2 BIZ CHAT, GROUP MEMBERS, THREAD, READS & EKOBOT TESTS PASSED');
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
