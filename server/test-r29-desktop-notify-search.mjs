import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3984;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r29a-${Date.now()}.db`);

let passed = 0;
let failed = 0;

function spawnServer() {
  return spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      EKOFLOW_OPS_PORT: String(PORT + 1),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_PUBLIC_FORM_RATE_LIMIT: '3',
      EKOFLOW_NODE_ID: 'r29-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(child, timeoutMs = 30000) {
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString(); });
  child.stderr.on('data', (c) => { logs += c.toString(); });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}. logs:\n${logs}`);
    }
    try {
      const r = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not start cleanly within ${timeoutMs}ms. logs:\n${logs}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

function makeClient() {
  let token = '';
  return {
    setToken(t) { token = t; },
    async req(method, urlPath, body) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${BASE_URL}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, headers: res.headers, data, raw: text };
    },
  };
}

async function login(client, email, password = '123456') {
  const r = await client.req('POST', '/api/auth/login', { email, password });
  assert.equal(r.status, 200, `Login ${email} failed: ${JSON.stringify(r.data)}`);
  client.setToken(r.data.token);
  return r.data.user;
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
  }
}

let serverChild;
let legacyFileId = '';
let otherOrgEmail = 'ngoai-org@other.vn';

try {
  // Boot #1: seed schema + create a real legacy Drive file via API before DB adjustments
  const initChild = spawnServer();
  await waitForHealth(initChild);

  const bootAdmin = makeClient();
  const minhanhUser = await login(bootAdmin, 'minhanh@ekotech.io.vn');
  const legacyRes = await bootAdmin.req('POST', '/api/cloud/files/create-text', {
    name: 'legacy-tai-lieu-cu.md',
    folder_id: 'fld-root',
    content: '# Tài liệu Drive cũ\nDữ liệu trước nâng cấp R29.',
    mime_type: 'text/markdown',
  });
  assert.equal(legacyRes.status, 201, `Legacy file create failed: ${JSON.stringify(legacyRes.data)}`);
  legacyFileId = legacyRes.data.file.id;
  await stopServer(initChild);

  // Inject secondary org user + legacy columns state + notifications test rows
  const seedDb = new DatabaseSync(TMP_DB);
  const nowIso = new Date().toISOString();
  seedDb.prepare("UPDATE cloud_files SET trashed_at = NULL WHERE id = ?").run(legacyFileId);

  // Seed legacy Base table + record + legacy trigger.type='field_changed' automation before Boot #2 migration
  seedDb.prepare(
    "INSERT INTO base_tables (id, org_id, name, icon, description, fields_json, owner_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(
    'tbl-legacy-r29', 'org-ekotech', 'Bảng Legacy R29', 'table', 'Dữ liệu cũ trước R29',
    JSON.stringify([
      { id: 'f_title', name: 'Tiêu đề', type: 'text' },
      { id: 'f_status', name: 'Trạng thái', type: 'single_select', options: ['Mới', 'Xong'] },
      { id: 'f_note', name: 'Ghi chú', type: 'text' },
    ]),
    minhanhUser.id, nowIso,
  );
  seedDb.prepare(
    "INSERT INTO base_records (id, table_id, values_json, position, auto_number, created_by, updated_at, created_at) VALUES (?,?,?,?,NULL,?,?,?)",
  ).run(
    'rec-legacy-r29', 'tbl-legacy-r29',
    JSON.stringify({ f_title: 'Đơn hàng cũ 001', f_status: 'Mới', f_note: 'Ban đầu' }),
    0, minhanhUser.id, nowIso, nowIso,
  );
  seedDb.prepare(
    "INSERT INTO base_automations (id, table_id, name, enabled, trigger_json, action_json, created_at) VALUES (?,?,?,?,?,?,?)",
  ).run(
    'aut-legacy-r29', 'tbl-legacy-r29', 'Nhắc khi Trạng thái đổi', 1,
    JSON.stringify({ type: 'field_changed', field_id: 'f_status' }),
    JSON.stringify({ type: 'send_chat', channel_id: 'ch-general', template: 'Legacy {{record_title}} -> {{f_status}}' }),
    nowIso,
  );

  // Create second org + user using the same password_hash as minhanh
  const adminRow = seedDb.prepare('SELECT password_hash FROM users WHERE id = ?').get(minhanhUser.id);
  seedDb.prepare(
    "INSERT OR IGNORE INTO organizations (id, name, org_code, plan, updated_at) VALUES (?,?,?,?,?)",
  ).run('org-rival', 'Rival Corp', 'RIVAL-CORP', 'Standard F3', nowIso);
  seedDb.prepare(
    "INSERT INTO users (id, email, password_hash, role_key, name, role, department, active_org_id, avatar_initials, avatar_color, status, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    'u-rival-1', otherOrgEmail, adminRow.password_hash, 'member',
    'Người Ngoài Org', 'Member', 'Bảo mật', 'org-rival', 'NO', '#DC2626', 'online', 1,
  );
  seedDb.prepare(
    "INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)",
  ).run('org-rival', 'u-rival-1', 'member', nowIso);
  seedDb.prepare(
    "INSERT INTO cloud_folders (id, org_id, name, parent_id, owner_id, visibility, created_at) VALUES (?,?,?,?,?,?,?)",
  ).run('fld-rival-root', 'org-rival', 'Rival Root', null, 'u-rival-1', 'workspace', nowIso);
  seedDb.prepare(
    "INSERT INTO docs (id, org_id, title, blocks_json, author_id, updated_at, created_at) VALUES (?,?,?,?,?,?,?)",
  ).run(
    'doc-rival-secret', 'org-rival', 'Kế hoạch độc quyền RivalDocXYZ',
    JSON.stringify([{ id: 'b1', type: 'paragraph', content: 'Từ khóa bí mật RivalDocXYZ chỉ org-rival thấy.' }]),
    'u-rival-1', nowIso, nowIso,
  );
  seedDb.prepare(
    "INSERT INTO tasks (id, org_id, title, description, status, priority, assignee_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(
    'tsk-rival-secret', 'org-rival', 'Nhiệm vụ bí mật RivalTaskXYZ', 'Không được lộ sang org-ekotech',
    'todo', 'high', 'u-rival-1', nowIso,
  );

  // Seed diverse notifications for ducminh (6+ items for pagination, filter, target_type, snooze wakeup)
  const dmUser = seedDb.prepare("SELECT id, department FROM users WHERE email = 'ducminh@ekotech.io.vn'").get();
  assert.ok(dmUser, 'ducminh user must exist');
  const notifSpecs = [
    { id: 'ntf-r29-1', type: 'mention', target_tab: 'chat', target_type: 'message', target_id: 'msg-x', title: '@Đức Minh ơi kiểm tra tin nhắn', meta: { channel_id: 'ch-general', message_id: 'msg-x' }, offsetMs: -1000 },
    { id: 'ntf-r29-2', type: 'task', target_tab: 'tasks', target_type: 'task', target_id: 'tsk-x', title: 'Nhiệm vụ được giao cho bạn', meta: { task_id: 'tsk-x' }, offsetMs: -2000 },
    { id: 'ntf-r29-3', type: 'doc', target_tab: 'notes', target_type: 'doc', target_id: 'doc-x', title: 'Bình luận mới trong tài liệu', meta: { doc_id: 'doc-x', block_id: 'blk-2' }, offsetMs: -3000 },
    { id: 'ntf-r29-4', type: 'approval', target_tab: 'approvals', target_type: 'approval', target_id: 'ap-x', title: 'Đơn cần bạn phê duyệt', meta: { approval_id: 'ap-x' }, offsetMs: -4000 },
    { id: 'ntf-r29-5', type: 'calendar', target_tab: 'calendar', target_type: 'event', target_id: 'ev-x', title: 'Lời mời họp lịch mới', meta: { event_id: 'ev-x' }, offsetMs: -5000 },
    { id: 'ntf-r29-6', type: 'mail', target_tab: 'mail', target_type: 'email', target_id: 'em-x', title: 'Email quan trọng mới', meta: { email_id: 'em-x' }, offsetMs: -6000 },
    { id: 'ntf-r29-7', type: 'cloud', target_tab: 'cloud', target_type: 'file', target_id: legacyFileId, title: 'Tệp Drive được chia sẻ', meta: { file_id: legacyFileId }, offsetMs: -7000 },
  ];
  for (const ns of notifSpecs) {
    seedDb.prepare(
      "INSERT INTO notifications (id, org_id, user_id, type, title, body, target_tab, target_type, target_id, meta_json, is_read, urgent, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,0,0,?)",
    ).run(
      ns.id, 'org-ekotech', dmUser.id, ns.type, ns.title, 'Nội dung test R29',
      ns.target_tab, ns.target_type, ns.target_id, JSON.stringify(ns.meta),
      new Date(Date.now() + ns.offsetMs).toISOString(),
    );
  }
  seedDb.close();

  // Boot #2: Start upgraded server
  serverChild = spawnServer();
  await waitForHealth(serverChild);

  const admin = makeClient();
  const ducminh = makeClient();
  const thaovy = makeClient();
  const rival = makeClient();
  const adminUser = await login(admin, 'minhanh@ekotech.io.vn');
  const ducminhUser = await login(ducminh, 'ducminh@ekotech.io.vn');
  const thaovyUser = await login(thaovy, 'thaovy@ekotech.io.vn');
  await login(rival, otherOrgEmail);

  // ==================== N1. Notifications ====================
  await test('N1. Notification target_type, pagination, filters (module/unread/mentions), toggle read/unread & snooze', async () => {
    const p1 = await ducminh.req('GET', '/api/notifications?limit=3&offset=0');
    assert.equal(p1.status, 200);
    assert.equal(p1.data.notifications.length, 3);
    assert.equal(p1.data.has_more, true);
    assert.ok(p1.data.total >= 7);

    const p2 = await ducminh.req('GET', '/api/notifications?limit=3&offset=3');
    assert.equal(p2.status, 200);
    assert.equal(p2.data.notifications.length, 3);
    const ids1 = new Set(p1.data.notifications.map((n) => n.id));
    assert.ok(p2.data.notifications.every((n) => !ids1.has(n.id)), 'Page 2 should not duplicate page 1');

    // Verify all 7 target_types exist cleanly
    const allN = await ducminh.req('GET', '/api/notifications?limit=50');
    const types = new Set(allN.data.notifications.map((n) => n.target_type));
    for (const expectedType of ['message', 'task', 'doc', 'approval', 'event', 'email', 'file']) {
      assert.ok(types.has(expectedType), `Missing target_type=${expectedType}`);
    }

    // Filter by module=docs & mentions=1
    const docFilter = await ducminh.req('GET', '/api/notifications?module=docs');
    assert.ok(docFilter.data.notifications.some((n) => n.id === 'ntf-r29-3'));
    assert.ok(docFilter.data.notifications.every((n) => n.target_tab === 'notes' || n.type === 'docs'));

    const mentionFilter = await ducminh.req('GET', '/api/notifications?mentions=1');
    assert.ok(mentionFilter.data.notifications.some((n) => n.id === 'ntf-r29-1'));
    assert.ok(mentionFilter.data.notifications.every((n) => n.type === 'mention'));

    // Toggle read -> unread -> read
    const markRead = await ducminh.req('PATCH', '/api/notifications/ntf-r29-2/read', { is_read: true });
    assert.equal(markRead.status, 200);
    assert.equal(markRead.data.is_read, true);

    const unreadOnly = await ducminh.req('GET', '/api/notifications?unread=1&limit=50');
    assert.ok(!unreadOnly.data.notifications.some((n) => n.id === 'ntf-r29-2'));

    const markUnread = await ducminh.req('PATCH', '/api/notifications/ntf-r29-2/read', { is_read: false });
    assert.equal(markUnread.status, 200);
    assert.equal(markUnread.data.is_read, false);

    // Snooze future 1h -> disappears from active list
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const snoozeRes = await ducminh.req('PATCH', '/api/notifications/ntf-r29-4/snooze', { snoozed_until: futureIso });
    assert.equal(snoozeRes.status, 200);
    const activeAfterSnooze = await ducminh.req('GET', '/api/notifications?limit=50');
    assert.ok(!activeAfterSnooze.data.notifications.some((n) => n.id === 'ntf-r29-4'), 'Snoozed notification must be hidden');

    // Backdate snooze to past via SQLite and verify auto-wakeup to unread
    const db2 = new DatabaseSync(TMP_DB);
    db2.prepare('UPDATE notifications SET snoozed_until = ? WHERE id = ?').run(new Date(Date.now() - 5000).toISOString(), 'ntf-r29-4');
    db2.close();

    const activeAfterWake = await ducminh.req('GET', '/api/notifications?limit=50');
    const woken = activeAfterWake.data.notifications.find((n) => n.id === 'ntf-r29-4');
    assert.ok(woken, 'Expired snooze should wake up into active list');
    assert.equal(woken.is_read, false, 'Woken notification should become unread');
  });

  // ==================== S1. Global Search ====================
  await test('S1. Ctrl+K Global Search covers Calendar, Approvals, OKRs, Moments, Lingo, Contacts & Base Records with Vietnamese folding', async () => {
    // Seed 1 item per module with distinct searchable Vietnamese text including đ/Đ
    const calRes = await admin.req('POST', '/api/calendar', {
      title: 'Họp Đồng Khởi R29Event',
      description: 'Kiểm thử tìm kiếm lịch trình',
      event_date: '2026-12-20',
      start_time: '09:00',
      end_time: '10:00',
      event_type: 'meeting',
      visibility: 'public',
    });
    assert.equal(calRes.status, 201, `Calendar create failed: ${JSON.stringify(calRes.data)}`);

    const apRes = await admin.req('POST', '/api/approvals', {
      type: 'expense',
      title: 'Đề xuất ngân sách Đồng Khởi R29Approval',
      amount_vnd: 5000000,
      reason: 'Kiểm thử tìm kiếm đơn duyệt',
    });
    assert.equal(apRes.status, 201, `Approval create failed: ${JSON.stringify(apRes.data)}`);

    const okrRes = await admin.req('POST', '/api/okrs', {
      objective: 'Mục tiêu Đồng Khởi R29OKR',
      owner_dept: 'Kỹ thuật',
      key_results: [{ id: 'kr-1', title: 'Đạt 100% tìm kiếm', start_value: 0, target_value: 100, current_value: 50, unit: '%' }],
    });
    assert.equal(okrRes.status, 201, `OKR create failed: ${JSON.stringify(okrRes.data)}`);

    const momRes = await admin.req('POST', '/api/lark-power/moments', {
      category: 'culture',
      content: 'Chúc mừng dự án Đồng Khởi R29Moment lên sóng!',
    });
    assert.equal(momRes.status, 201, `Moment create failed: ${JSON.stringify(momRes.data)}`);

    const lngRes = await admin.req('POST', '/api/lark-power/lingo', {
      term: 'Đồng Khởi R29Lingo',
      category: 'Vận hành',
      definition: 'Thuật ngữ kiểm thử tìm kiếm toàn cục R29.',
    });
    assert.equal(lngRes.status, 201, `Lingo create failed: ${JSON.stringify(lngRes.data)}`);

    const tblRes = await admin.req('POST', '/api/base/tables', { name: 'Bảng R29 Test' });
    assert.equal(tblRes.status, 201);
    const recRes = await admin.req('POST', `/api/base/tables/${tblRes.data.id}/records`, {
      values: { f_title: 'Hợp đồng Đồng Khởi R29BaseRec', f_status: 'Mới' },
    });
    assert.equal(recRes.status, 201);

    // Search unaccented "dong khoi" via /api/search/unified
    const uAll = await admin.req('GET', `/api/search/unified?q=${encodeURIComponent('dong khoi')}&type=all`);
    assert.equal(uAll.status, 200);
    const hitTypes = new Set(uAll.data.results.map((r) => r.type));
    for (const t of ['event', 'approval', 'okr', 'moment', 'lingo', 'base']) {
      assert.ok(hitTypes.has(t), `Unified search "dong khoi" missing type "${t}". Got: ${Array.from(hitTypes).join(',')}`);
    }
    assert.ok(
      uAll.data.results.some((r) => r.type === 'base' && r.record_id === recRes.data.id),
      'Unified search should return matching Base record',
    );

    // Contacts search
    const pSearch = await admin.req('GET', `/api/search/unified?q=${encodeURIComponent('Đức Minh')}&type=person`);
    assert.equal(pSearch.status, 200);
    assert.ok(pSearch.data.results.some((r) => r.type === 'person' && r.id === ducminhUser.id));

    // Legacy /api/search keeps backward-compatible keys + results array
    const leg = await admin.req('GET', `/api/search?q=${encodeURIComponent('R29OKR')}`);
    assert.equal(leg.status, 200);
    assert.ok(Array.isArray(leg.data.results));
    assert.ok(Array.isArray(leg.data.okrs) && leg.data.okrs.length >= 1);
  });

  // ==================== S2. Multi-org & ACL Isolation in Search ====================
  await test('S2. Global search strictly enforces org_id and resource ACL isolation', async () => {
    // 1. Cross-org doc/task NEVER leaks to ekotech user
    const leakDoc = await admin.req('GET', '/api/search/unified?q=RivalDocXYZ');
    assert.equal(leakDoc.status, 200, `Search failed: ${JSON.stringify(leakDoc.data)}`);
    assert.equal(leakDoc.data.results.length, 0, 'Cross-org doc leaked in search');
    const leakTask = await admin.req('GET', '/api/search/unified?q=RivalTaskXYZ');
    assert.equal(leakTask.status, 200);
    assert.equal(leakTask.data.results.length, 0, 'Cross-org task leaked in search');

    // 2. Rival user cannot see ekotech results
    const crossFromRival = await rival.req('GET', '/api/search/unified?q=R29OKR');
    assert.equal(crossFromRival.status, 200);
    assert.equal(crossFromRival.data.results.length, 0, 'org-ekotech OKR leaked to org-rival');

    // 3. Private Doc & Private Channel Message & Private Event do not leak to ducminh
    const privDoc = await admin.req('POST', '/api/docs', {
      title: 'Tài liệu riêng tư CEOPrivDocXYZ',
      visibility: 'private',
      blocks: [{ id: 'p1', type: 'paragraph', content: 'Secret CEOPrivDocXYZ content' }],
    });
    assert.equal(privDoc.status, 201);

    const privCh = await admin.req('POST', '/api/channels', {
      name: 'Kênh mật CEO',
      type: 'channel',
      visibility: 'private',
      member_ids: [adminUser.id],
    });
    assert.equal(privCh.status, 201);
    const privMsg = await admin.req('POST', `/api/channels/${privCh.data.id}/messages`, {
      content: 'Tin nhắn bí mật PrivateChMsgXYZ',
    });
    assert.equal(privMsg.status, 201);

    const privEv = await admin.req('POST', '/api/calendar', {
      title: 'Lịch riêng tư CEOPrivEvXYZ',
      event_date: '2026-12-22',
      start_time: '14:00',
      end_time: '15:00',
      visibility: 'private',
    });
    assert.equal(privEv.status, 201);

    const dmDocSearch = await ducminh.req('GET', '/api/search/unified?q=CEOPrivDocXYZ');
    assert.equal(dmDocSearch.data.results.length, 0, 'Private doc must not leak to non-member');
    const dmMsgSearch = await ducminh.req('GET', '/api/search/unified?q=PrivateChMsgXYZ');
    assert.equal(dmMsgSearch.data.results.length, 0, 'Private channel message must not leak to non-member');
    const dmEvSearch = await ducminh.req('GET', '/api/search/unified?q=CEOPrivEvXYZ');
    assert.equal(dmEvSearch.data.results.length, 0, 'Private calendar event must not leak to non-participant');
  });

  // ==================== D1. Drive Legacy + Nested Folders + Cycle Guard ====================
  await test('D1. Legacy Drive file opens & nested folders (create/rename/move/cycle 400/delete soft-trashes files)', async () => {
    // Legacy file opens cleanly
    const legacyContent = await admin.req('GET', `/api/cloud/files/${legacyFileId}/content`);
    assert.equal(legacyContent.status, 200);
    assert.ok(String(legacyContent.data).includes('Tài liệu Drive cũ'));

    // Create 3-level nested folders: L1 -> L2 -> L3
    const f1 = await admin.req('POST', '/api/cloud/folders', { name: 'Dự án R29', parent_id: 'fld-root' });
    assert.equal(f1.status, 201);
    const f2 = await admin.req('POST', '/api/cloud/folders', { name: 'Tài liệu kỹ thuật', parent_id: f1.data.id });
    assert.equal(f2.status, 201);
    const f3 = await admin.req('POST', '/api/cloud/folders', { name: 'Bản vẽ 2026', parent_id: f2.data.id });
    assert.equal(f3.status, 201);

    // Cycle check: moving L1 under L3 must return 400
    const cycleRes = await admin.req('PATCH', `/api/cloud/folders/${f1.data.id}`, { parent_id: f3.data.id });
    assert.equal(cycleRes.status, 400, 'Moving parent folder into descendant must be rejected with 400');

    // Rename L3 & move L3 directly under L1
    const renRes = await admin.req('PATCH', `/api/cloud/folders/${f3.data.id}`, {
      name: 'Bản vẽ chính thức',
      parent_id: f1.data.id,
    });
    assert.equal(renRes.status, 200);
    assert.equal(renRes.data.name, 'Bản vẽ chính thức');
    assert.equal(renRes.data.parent_id, f1.data.id);

    // Create file inside L3, move to L2 via PATCH, then delete L2 -> file must be soft-trashed (not destroyed)
    const fileInL3 = await admin.req('POST', '/api/cloud/files/create-text', {
      name: 'spec-nested.md',
      folder_id: f3.data.id,
      content: 'Nested file body',
      mime_type: 'text/markdown',
    });
    assert.equal(fileInL3.status, 201);

    const movedToL2 = await admin.req('PATCH', `/api/cloud/files/${fileInL3.data.file.id}`, { folder_id: f2.data.id });
    assert.equal(movedToL2.status, 200);
    assert.equal(movedToL2.data.folder_id, f2.data.id);

    const delL2 = await admin.req('DELETE', `/api/cloud/folders/${f2.data.id}`);
    assert.equal(delL2.status, 200);

    const ovAfter = await admin.req('GET', '/api/cloud/overview');
    const trashedFile = ovAfter.data.files.find((f) => f.id === fileInL3.data.file.id);
    assert.ok(trashedFile && trashedFile.trashed === true, 'Deleting folder must soft-trash its files rather than deleting chunks');
    assert.ok(trashedFile.trashed_at, 'Soft-trashed file must stamp trashed_at');
  });

  // ==================== D2. Drive User & Department ACL ====================
  await test('D2. Drive user & department ACL (view vs edit) enforced on overview, content, edit, delete & search', async () => {
    const secretFile = await admin.req('POST', '/api/cloud/files/create-text', {
      name: 'tai-lieu-mat-ACLSecretFileXYZ.md',
      folder_id: 'fld-root',
      content: 'Nội dung bí mật Drive ACLSecretFileXYZ',
      mime_type: 'text/markdown',
    });
    assert.equal(secretFile.status, 201);
    const sfId = secretFile.data.file.id;

    // Set visibility = 'restricted'
    const visRes = await admin.req('PATCH', `/api/cloud/files/${sfId}`, { visibility: 'restricted' });
    assert.equal(visRes.status, 200);
    assert.equal(visRes.data.visibility, 'restricted');

    // Non-owner ducminh cannot see it in overview, content, or search
    const dmOv1 = await ducminh.req('GET', '/api/cloud/overview');
    assert.ok(!dmOv1.data.files.some((f) => f.id === sfId), 'Restricted file hidden from unprivileged user');
    const dmRaw1 = await ducminh.req('GET', `/api/cloud/files/${sfId}/content`);
    assert.equal(dmRaw1.status, 403);
    const dmSearch1 = await ducminh.req('GET', '/api/search/unified?q=ACLSecretFileXYZ');
    assert.equal(dmSearch1.data.results.length, 0);

    // Grant ducminh 'view' permission
    const grantView = await admin.req('POST', `/api/cloud/files/${sfId}/permissions`, {
      target_type: 'user',
      target_id: ducminhUser.id,
      permission: 'view',
    });
    assert.equal(grantView.status, 201);

    // Now ducminh can view content, see in overview with access_level='view', and find in search, BUT cannot edit or delete
    const dmOv2 = await ducminh.req('GET', '/api/cloud/overview');
    const dmFile2 = dmOv2.data.files.find((f) => f.id === sfId);
    assert.ok(dmFile2 && dmFile2.access_level === 'view');
    const dmRaw2 = await ducminh.req('GET', `/api/cloud/files/${sfId}/content`);
    assert.equal(dmRaw2.status, 200);
    const dmSearch2 = await ducminh.req('GET', '/api/search/unified?q=ACLSecretFileXYZ');
    assert.ok(dmSearch2.data.results.some((r) => r.type === 'file' && r.id === sfId));

    const dmEditDeny = await ducminh.req('POST', `/api/cloud/files/${sfId}/save-text`, {
      content: 'Unauthorized edit',
      change_note: 'Fail',
    });
    assert.equal(dmEditDeny.status, 403, 'View-only grant must reject save-text with 403');
    const dmDelDeny = await ducminh.req('DELETE', `/api/cloud/files/${sfId}`);
    assert.equal(dmDelDeny.status, 403, 'View-only grant must reject delete with 403');

    // Grant thaovy's department 'edit' permission -> thaovy can edit!
    assert.ok(thaovyUser.department, 'thaovy must have a department');
    const grantDept = await admin.req('POST', `/api/cloud/files/${sfId}/permissions`, {
      target_type: 'department',
      target_id: thaovyUser.department,
      permission: 'edit',
    });
    assert.equal(grantDept.status, 201);

    const tvEdit = await thaovy.req('POST', `/api/cloud/files/${sfId}/save-text`, {
      content: 'Edited by department member OK',
      change_note: 'Dept edit OK',
    });
    assert.equal(tvEdit.status, 200);
    assert.equal(tvEdit.data.file.current_version_num, 2);
  });

  // ==================== D3. Trash Restore All & 30-day Purge ====================
  await test('D3. Drive Trash restore-all and 30-day auto-purge permanently delete expired items while keeping recent ones', async () => {
    const fKeep = await admin.req('POST', '/api/cloud/files/create-text', {
      name: 'trash-recent-keep.md',
      folder_id: 'fld-root',
      content: 'Keep until restore all',
      mime_type: 'text/markdown',
    });
    assert.equal(fKeep.status, 201);

    // Trash recent file and test restore-all first
    await admin.req('PATCH', `/api/cloud/files/${fKeep.data.file.id}`, { trashed: true });
    const restoreAll = await admin.req('POST', '/api/cloud/trash/restore-all', {});
    assert.equal(restoreAll.status, 200);
    assert.ok(restoreAll.data.restored_count >= 1);

    const ovAfterRestore = await admin.req('GET', '/api/cloud/overview');
    const restoredItem = ovAfterRestore.data.files.find((f) => f.id === fKeep.data.file.id);
    assert.ok(restoredItem && restoredItem.trashed === false, 'restore-all must restore trashed files');

    // Create one file trashed today + one backdated 31 days ago
    const fExpired = await admin.req('POST', '/api/cloud/files/create-text', {
      name: 'trash-expired-31d.md',
      folder_id: 'fld-root',
      content: 'Should auto purge after 30 days',
      mime_type: 'text/markdown',
    });
    assert.equal(fExpired.status, 201);
    await admin.req('PATCH', `/api/cloud/files/${fKeep.data.file.id}`, { trashed: true });
    await admin.req('PATCH', `/api/cloud/files/${fExpired.data.file.id}`, { trashed: true });

    const db3 = new DatabaseSync(TMP_DB);
    const old31dIso = new Date(Date.now() - 31 * 86_400_000).toISOString();
    db3.prepare('UPDATE cloud_files SET trashed_at = ? WHERE id = ?').run(old31dIso, fExpired.data.file.id);
    db3.close();

    // Overview (lazy 30-day purge) must remove expired file while keeping recent trashed file
    const ovPurge = await admin.req('GET', '/api/cloud/overview');
    assert.equal(ovPurge.status, 200);
    assert.ok(!ovPurge.data.files.some((f) => f.id === fExpired.data.file.id), '31-day trashed file must be purged');
    const stillTrashed = ovPurge.data.files.find((f) => f.id === fKeep.data.file.id);
    assert.ok(stillTrashed && stillTrashed.trashed === true, 'Recent trashed file must remain');
    assert.ok(stillTrashed.trash_days_left >= 29 && stillTrashed.trash_days_left <= 30);
  });

  // ==================== B1. Base Legacy Migration & Field-Changed Automation ====================
  await test('B1. Legacy Base records preserved + legacy trigger.type/send_chat automation migrated & fires on field change', async () => {
    const recRes = await admin.req('GET', '/api/base/tables/tbl-legacy-r29/records');
    assert.equal(recRes.status, 200);
    const legRec = recRes.data.records.find((r) => r.id === 'rec-legacy-r29');
    assert.ok(legRec, 'Legacy Base record must be preserved');
    assert.equal(legRec.values.f_title, 'Đơn hàng cũ 001');
    assert.equal(legRec.auto_number, 1, 'Legacy Base record should be backfilled with auto_number=1');

    const autosRes = await admin.req('GET', '/api/base/tables/tbl-legacy-r29/automations');
    assert.equal(autosRes.status, 200);
    const legAuto = autosRes.data.find((a) => a.id === 'aut-legacy-r29');
    assert.ok(legAuto, 'Legacy automation must exist');
    assert.equal(legAuto.trigger.event, 'field_changed', 'Legacy trigger.type must migrate to trigger.event');
    assert.equal(legAuto.action.type, 'chat_message', 'Legacy action.type send_chat must migrate to chat_message');

    // Patching an UNWATCHED field (f_note) must NOT fire f_status field_changed automation
    const patchNote = await admin.req('PATCH', '/api/base/records/rec-legacy-r29', { values: { f_note: 'Đổi ghi chú thôi' } });
    assert.equal(patchNote.status, 200);
    const logsAfterNote = await admin.req('GET', '/api/base/tables/tbl-legacy-r29/automation-logs');
    assert.equal(logsAfterNote.data.length, 0, 'Unwatched field change must not trigger field_changed rule');

    // Patching the WATCHED field (f_status) MUST fire automation and log chat_message execution
    const patchStatus = await admin.req('PATCH', '/api/base/records/rec-legacy-r29', { values: { f_status: 'Xong' } });
    assert.equal(patchStatus.status, 200);
    const logsAfterStatus = await admin.req('GET', '/api/base/tables/tbl-legacy-r29/automation-logs');
    assert.equal(logsAfterStatus.data.length, 1, 'Watched field change must trigger automation');
    assert.ok(logsAfterStatus.data[0].detail.steps_executed.includes('chat_message'));
  });

  // ==================== B2. Base Lookup, Rollup, Formula, Auto-Number & System Fields ====================
  await test('B2. Base Lookup, Rollup (sum/avg/count), Formula (IF/#DIV/0!), Auto-Number & System fields compute accurately', async () => {
    const itemsTbl = await admin.req('POST', '/api/base/tables', {
      name: 'Hạng mục chi phí',
      fields: [
        { id: 'f_name', name: 'Tên hạng mục', type: 'text' },
        { id: 'f_cost', name: 'Chi phí', type: 'number' },
      ],
    });
    assert.equal(itemsTbl.status, 201);
    const itemA = await admin.req('POST', `/api/base/tables/${itemsTbl.data.id}/records`, { values: { f_name: 'Thiết bị A', f_cost: 100 } });
    const itemB = await admin.req('POST', `/api/base/tables/${itemsTbl.data.id}/records`, { values: { f_name: 'Thiết bị B', f_cost: 250 } });

    const parentTbl = await admin.req('POST', '/api/base/tables', {
      name: 'Dự án tổng hợp',
      fields: [
        { id: 'f_proj', name: 'Dự án', type: 'text' },
        { id: 'f_code', name: 'Mã', type: 'auto_number', config: { prefix: 'DA' } },
        { id: 'f_items', name: 'Hạng mục', type: 'link_record', linkedTableId: itemsTbl.data.id },
        { id: 'f_lookup', name: 'Tên kéo về', type: 'lookup', config: { link_field_id: 'f_items', target_table_id: itemsTbl.data.id, target_field_id: 'f_name' } },
        { id: 'f_sum', name: 'Tổng chi', type: 'rollup', config: { link_field_id: 'f_items', target_table_id: itemsTbl.data.id, target_field_id: 'f_cost', agg: 'sum' } },
        { id: 'f_avg', name: 'TB chi', type: 'rollup', config: { link_field_id: 'f_items', target_table_id: itemsTbl.data.id, target_field_id: 'f_cost', agg: 'avg' } },
        { id: 'f_cnt', name: 'Số mục', type: 'rollup', config: { link_field_id: 'f_items', target_table_id: itemsTbl.data.id, target_field_id: 'f_cost', agg: 'count' } },
        { id: 'f_tax', name: 'VAT 10%', type: 'formula', config: { expression: 'ROUND({Tổng chi} * 1.1, 2)' } },
        { id: 'f_tier', name: 'Phân loại', type: 'formula', config: { expression: 'IF({Tổng chi} > 300, "Lớn", "Nhỏ")' } },
        { id: 'f_div0', name: 'Lỗi chia 0', type: 'formula', config: { expression: '{Tổng chi} / 0' } },
        { id: 'f_creator', name: 'Người tạo', type: 'created_by' },
        { id: 'f_created', name: 'Ngày tạo', type: 'created_at' },
      ],
    });
    assert.equal(parentTbl.status, 201);

    const pRec = await admin.req('POST', `/api/base/tables/${parentTbl.data.id}/records`, {
      values: { f_proj: 'Alpha Base', f_items: [itemA.data.id, itemB.data.id] },
    });
    assert.equal(pRec.status, 201);

    const fetched = await admin.req('GET', `/api/base/tables/${parentTbl.data.id}/records`);
    assert.equal(fetched.status, 200);
    const row = fetched.data.records.find((r) => r.id === pRec.data.id);
    assert.ok(row);
    assert.equal(row.values.f_code, 'DA-001');
    assert.equal(row.values.f_lookup, 'Thiết bị A, Thiết bị B');
    assert.equal(row.values.f_sum, 350);
    assert.equal(row.values.f_avg, 175);
    assert.equal(row.values.f_cnt, 2);
    assert.equal(row.values.f_tax, 385);
    assert.equal(row.values.f_tier, 'Lớn');
    assert.equal(row.values.f_div0, '#DIV/0!');
    assert.equal(row.values.f_creator, adminUser.id);
    assert.ok(row.values.f_created);
  });

  // ==================== B3. Base Record History, Soft-Delete Trash, Restore & 409 Lock ====================
  await test('B3. Base record history, soft-delete trash/restore, search exclusion & expected_version 409', async () => {
    const tbl = await admin.req('POST', '/api/base/tables', { name: 'Bảng TrashHistory R29' });
    assert.equal(tbl.status, 201);

    // Optimistic lock 409 check on table PATCH
    const v1 = tbl.data.version || 1;
    const okPatch = await admin.req('PATCH', `/api/base/tables/${tbl.data.id}`, {
      fields: tbl.data.fields,
      expected_version: v1,
    });
    assert.equal(okPatch.status, 200);
    const stalePatch = await admin.req('PATCH', `/api/base/tables/${tbl.data.id}`, {
      fields: tbl.data.fields,
      expected_version: v1,
    });
    assert.equal(stalePatch.status, 409, 'Stale expected_version on PATCH /base/tables/:id must return 409');

    // Create + Update + Soft-Delete + Restore + Check History
    const created = await admin.req('POST', `/api/base/tables/${tbl.data.id}/records`, {
      values: { f_title: 'Bản ghi SoftTrashXYZ' },
    });
    assert.equal(created.status, 201);
    const rid = created.data.id;

    await admin.req('PATCH', `/api/base/records/${rid}`, { values: { f_title: 'Bản ghi SoftTrashXYZ v2' } });
    const delRes = await admin.req('DELETE', `/api/base/records/${rid}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.trashed, true);

    // Excluded from active list & search while present in trash
    const listActive = await admin.req('GET', `/api/base/tables/${tbl.data.id}/records`);
    assert.ok(!listActive.data.records.some((r) => r.id === rid));
    const trashList = await admin.req('GET', `/api/base/tables/${tbl.data.id}/trash`);
    assert.ok(trashList.data.records.some((r) => r.id === rid));
    const searchTrashed = await admin.req('GET', '/api/search/unified?q=SoftTrashXYZ');
    assert.equal(searchTrashed.data.results.length, 0, 'Soft-deleted Base record must not appear in Ctrl+K search');

    // Restore brings record back & records history actions
    const restoreRes = await admin.req('POST', `/api/base/records/${rid}/restore`, {});
    assert.equal(restoreRes.status, 200);
    const listRestored = await admin.req('GET', `/api/base/tables/${tbl.data.id}/records`);
    assert.ok(listRestored.data.records.some((r) => r.id === rid));

    const histRes = await admin.req('GET', `/api/base/records/${rid}/history`);
    assert.equal(histRes.status, 200);
    const actions = histRes.data.history.map((h) => h.action);
    assert.ok(actions.includes('create') && actions.includes('update') && actions.includes('trash') && actions.includes('restore'));
  });

  // ==================== B4. Public Base Form (No Auth + Honeypot + Rate Limit 429) ====================
  await test('B4. Public Base Form works without auth, fires automation, rejects honeypot & rate limits with 429', async () => {
    const tbl = await admin.req('POST', '/api/base/tables', { name: 'Bảng Tuyển Dụng Public' });
    assert.equal(tbl.status, 201);
    await admin.req('POST', `/api/base/tables/${tbl.data.id}/automations`, {
      name: 'Thông báo khi nhận Form công khai',
      enabled: true,
      trigger: { event: 'record_created' },
      action: { type: 'chat_message', channel_id: 'ch-general', template: 'Ứng viên mới: {{record_title}}' },
    });

    const pubCreate = await admin.req('POST', `/api/base/tables/${tbl.data.id}/public-forms`, {
      title: 'Đăng ký ứng tuyển R29',
      field_ids: ['f_title'],
    });
    assert.equal(pubCreate.status, 201);
    const formToken = pubCreate.data.token;

    // Unauthenticated client (no Bearer token)
    const anon = makeClient();
    const getForm = await anon.req('GET', `/api/public/base-forms/${formToken}`);
    assert.equal(getForm.status, 200);
    assert.equal(getForm.data.fields.length, 1);
    assert.equal(getForm.data.fields[0].id, 'f_title');

    // Honeypot triggered -> 400
    const hpRes = await anon.req('POST', `/api/public/base-forms/${formToken}/submit`, {
      values: { f_title: 'Spam Bot' },
      _hp: 'http://spam.bot',
    });
    assert.equal(hpRes.status, 400);

    // 3 valid submits succeed (EKOFLOW_PUBLIC_FORM_RATE_LIMIT=3) -> 4th returns 429
    const s1 = await anon.req('POST', `/api/public/base-forms/${formToken}/submit`, { values: { f_title: 'Ứng viên A' } });
    assert.equal(s1.status, 201);
    assert.equal(s1.data.auto_number, 1);
    const s2 = await anon.req('POST', `/api/public/base-forms/${formToken}/submit`, { values: { f_title: 'Ứng viên B' } });
    assert.equal(s2.status, 201);
    const s3 = await anon.req('POST', `/api/public/base-forms/${formToken}/submit`, { values: { f_title: 'Ứng viên C' } });
    assert.equal(s3.status, 201);
    const s4 = await anon.req('POST', `/api/public/base-forms/${formToken}/submit`, { values: { f_title: 'Ứng viên D' } });
    assert.equal(s4.status, 429, 'Exceeding public form IP rate limit must return 429');

    // Verify automation fired for public submit & record stored
    const logs = await admin.req('GET', `/api/base/tables/${tbl.data.id}/automation-logs`);
    assert.ok(logs.data.length >= 1, 'Public form submit must fire record_created automation');

    // Disabling public form hides it (404)
    await admin.req('PATCH', `/api/base/public-forms/${formToken}`, { enabled: false });
    const afterDisable = await anon.req('GET', `/api/public/base-forms/${formToken}`);
    assert.equal(afterDisable.status, 404);
  });

  // ==================== B5. Moments Edit + Image Attachment & Lingo Edit ====================
  await test('B5. Moments PATCH edit & image attachment + Lingo PATCH edit persist with ACL', async () => {
    const momCreate = await admin.req('POST', '/api/lark-power/moments', {
      category: 'culture',
      content: 'Bài Moments ban đầu R29',
      image_url: '/uploads/sample-r29.png',
    });
    assert.equal(momCreate.status, 201);
    assert.equal(momCreate.data.image_url, '/uploads/sample-r29.png');

    // Non-author cannot edit
    const denyEdit = await ducminh.req('PATCH', `/api/lark-power/moments/${momCreate.data.id}`, {
      content: 'Sửa trái phép',
    });
    assert.equal(denyEdit.status, 403);

    const momEdit = await admin.req('PATCH', `/api/lark-power/moments/${momCreate.data.id}`, {
      content: 'Bài Moments đã chỉnh sửa R29',
      image_url: '/uploads/updated-r29.png',
    });
    assert.equal(momEdit.status, 200);
    assert.equal(momEdit.data.content, 'Bài Moments đã chỉnh sửa R29');
    assert.equal(momEdit.data.image_url, '/uploads/updated-r29.png');

    const lngCreate = await admin.req('POST', '/api/lark-power/lingo', {
      term: 'EkoBaseR29',
      category: 'Sản phẩm',
      definition: 'Định nghĩa ban đầu',
    });
    assert.equal(lngCreate.status, 201);
    const lngPatch = await admin.req('PATCH', `/api/lark-power/lingo/${lngCreate.data.id}`, {
      definition: 'Định nghĩa đã cập nhật R29',
    });
    assert.equal(lngPatch.status, 200);
    assert.equal(lngPatch.data.definition, 'Định nghĩa đã cập nhật R29');
  });

  // ==================== C1. Desktop Helpers: Deep Link, Security URLs & Taskbar Badge ====================
  await test('C1. Desktop helpers parse ekoflow:// deep links, enforce URL security & render 16x16 taskbar badge', async () => {
    const helpers = require('../desktop/desktopHelpers.cjs');
    assert.equal(helpers.isAllowedExternalUrl('https://ekotech.io.vn/docs'), true);
    assert.equal(helpers.isAllowedExternalUrl('mailto:ceo@ekotech.io.vn'), true);
    assert.equal(helpers.isAllowedExternalUrl('http://evil.example.com'), false);
    assert.equal(helpers.isAllowedExternalUrl('file:///C:/Windows/System32/calc.exe'), false);
    assert.equal(helpers.isAllowedExternalUrl('javascript:alert(1)'), false);

    assert.equal(helpers.isLocalAppUrl('http://127.0.0.1:3848/index.html', 3848), true);
    assert.equal(helpers.isLocalAppUrl('http://127.0.0.1:9999/index.html', 3848), false);
    assert.equal(helpers.isLocalAppUrl('https://attacker.com', 3848), false);

    const extracted = helpers.extractDeepLinkFromArgv(['EkoFlow.exe', '--flag', 'ekoflow://chat/ch-general/msg-9']);
    assert.equal(extracted, 'ekoflow://chat/ch-general/msg-9');

    const chatLink = helpers.parseDeepLink('ekoflow://chat/ch-general#msg-42');
    assert.deepEqual(chatLink?.target_tab, 'chat');
    assert.deepEqual(chatLink?.target_type, 'message');
    assert.deepEqual(chatLink?.channel_id, 'ch-general');
    assert.deepEqual(chatLink?.meta?.message_id, 'msg-42');

    const docLink = helpers.parseDeepLink('ekoflow://docs/doc-12#blk-5');
    assert.equal(docLink?.target_tab, 'notes');
    assert.equal(docLink?.target_type, 'doc');
    assert.equal(docLink?.target_id, 'doc-12#blk-5');

    assert.equal(helpers.parseDeepLink('ekoflow://tasks/tsk-77')?.target_type, 'task');
    assert.equal(helpers.parseDeepLink('ekoflow://approvals/app-9')?.target_type, 'approval');
    assert.equal(helpers.parseDeepLink('ekoflow://calendar/evt-3')?.target_type, 'event');
    assert.equal(helpers.parseDeepLink('ekoflow://mail/em-5')?.target_type, 'email');
    assert.equal(helpers.parseDeepLink('ekoflow://cloud/f-8')?.target_type, 'file');

    const emptyBadge = helpers.createBadgeBitmapData(0);
    assert.equal(emptyBadge.buffer.length, 16 * 16 * 4);
    assert.equal(emptyBadge.buffer.every((b) => b === 0), true);

    const activeBadge = helpers.createBadgeBitmapData(12);
    assert.equal(activeBadge.buffer.length, 16 * 16 * 4);
    assert.equal(activeBadge.buffer.some((b) => b !== 0), true);
  });

  // ==================== C2. Desktop Main & Preload Syntax + Security/Tray/AutoStart Checks ====================
  await test('C2. Desktop main.cjs & preload.cjs pass syntax check and wire tray mute, sandbox, deep-link & badge', async () => {
    const rootDir = path.resolve(__dirname, '..');
    for (const rel of ['desktop/main.cjs', 'desktop/preload.cjs', 'desktop/ops-main.cjs', 'desktop/desktopHelpers.cjs', 'desktop/desktopI18n.cjs']) {
      execFileSync(process.execPath, ['--check', path.join(rootDir, rel)]);
    }
    const mainSrc = fs.readFileSync(path.join(rootDir, 'desktop/main.cjs'), 'utf8');
    assert.ok(mainSrc.includes('sandbox: true'));
    assert.ok(mainSrc.includes('contextIsolation: true'));
    assert.ok(mainSrc.includes('nodeIntegration: false'));
    assert.ok(mainSrc.includes("'will-navigate'"));
    assert.ok(mainSrc.includes("setAsDefaultProtocolClient('ekoflow'"));
    assert.ok(mainSrc.includes('setLoginItemSettings'));
    assert.ok(mainSrc.includes('setOverlayIcon'));
    assert.ok(mainSrc.includes('flashFrame'));
    const desktopI18nSrc = fs.readFileSync(path.join(rootDir, 'desktop/desktopI18n.cjs'), 'utf8');
    assert.ok(mainSrc.includes('tray.muteOneHour') && desktopI18nSrc.includes('Tắt thông báo 1 giờ'));
    assert.ok(mainSrc.includes('ev.preventDefault();') && mainSrc.includes('mainWindow.hide();'));

    const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop/preload.cjs'), 'utf8');
    assert.ok(preloadSrc.includes('setBadgeCount'));
    assert.ok(preloadSrc.includes('setLoginItem'));
    assert.ok(preloadSrc.includes('onDeepLink'));
    assert.ok(preloadSrc.includes('desktop:show-notification'));
  });

  // ==================== C3. Release Version 3.1.0 Consistency ====================
  await test('C3. Version 3.1.0 is bumped across root, client, server & /api/health', async () => {
    const rootDir = path.resolve(__dirname, '..');
    for (const rel of ['package.json', 'client/package.json', 'server/package.json']) {
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, rel), 'utf8'));
      assert.equal(pkg.version, '3.1.0', `${rel} must be 3.1.0`);
    }
    const health = await admin.req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.version, '3.1.0');
  });

  console.log(`\nR29 Phần A + B + C Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await stopServer(serverChild);
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(TMP_DB + suffix)) fs.unlinkSync(TMP_DB + suffix);
    } catch {}
  }
}
