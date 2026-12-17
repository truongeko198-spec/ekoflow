import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createNotification } from './routes/enterprise.mjs';
import { buildPushPayload, runNotificationSchedulerTick } from './pushEngine.mjs';
import { runScheduledOkrReminders } from './utils/guards.mjs';
import { buildOtpEmailTemplate } from './utils/pilotMailer.mjs';

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = 3988;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r30a-${Date.now()}.db`);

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
      EKOFLOW_NODE_ID: 'r30a-test',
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
    async req(method, urlPath, body, extraHeaders = {}) {
      const headers = { ...extraHeaders };
      if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      if (token && !headers.Authorization) headers['Authorization'] = `Bearer ${token}`;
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
    console.error(`FAIL: ${name}\n`, err);
  }
}

const serverChild = spawnServer();

try {
  await waitForHealth(serverChild);

  const admin = makeClient();
  await login(admin, 'minhanh@ekotech.io.vn');

  const ducminh = makeClient();
  await login(ducminh, 'ducminh@ekotech.io.vn');

  // ==================== A1. Legacy User locale = NULL defaults to 'vi' ====================
  await test('A1. Legacy user with locale = NULL defaults to "vi" in login, /api/auth/me and /api/bootstrap', async () => {
    const dbCheck = new DatabaseSync(TMP_DB);
    dbCheck.prepare('UPDATE users SET locale = NULL, locale_explicit = 0 WHERE id = ?').run('u-thaovy');
    dbCheck.close();

    const thaovy = makeClient();
    const loginUser = await login(thaovy, 'thaovy@ekotech.io.vn');
    assert.equal(loginUser.locale, 'vi');
    assert.equal(loginUser.locale_explicit, false);

    const meRes = await thaovy.req('GET', '/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.locale, 'vi');

    const bootRes = await thaovy.req('GET', '/api/bootstrap');
    assert.equal(bootRes.status, 200);
    assert.equal(bootRes.data.auth?.user?.locale, 'vi');
    assert.equal(bootRes.data.organization?.default_locale, 'vi');
  });

  // ==================== A2. PATCH /api/users/me/locale validation & persistence ====================
  await test('A2. PATCH /api/users/me/locale validates vi|en|zh (400 on invalid, 401 unauth) and persists across login/me/bootstrap', async () => {
    const anon = makeClient();
    const unauthRes = await anon.req('PATCH', '/api/users/me/locale', { locale: 'en' });
    assert.equal(unauthRes.status, 401);

    for (const bad of ['fr', '', 'vi-VN', 'en-US', 123]) {
      const badRes = await ducminh.req('PATCH', '/api/users/me/locale', { locale: bad });
      assert.equal(badRes.status, 400, `Expected 400 for invalid locale "${bad}"`);
    }

    const okZh = await ducminh.req('PATCH', '/api/users/me/locale', { locale: 'zh' });
    assert.equal(okZh.status, 200);
    assert.equal(okZh.data.locale, 'zh');
    assert.equal(okZh.data.user.locale, 'zh');
    assert.equal(okZh.data.user.locale_explicit, true);

    const meZh = await ducminh.req('GET', '/api/auth/me');
    assert.equal(meZh.status, 200);
    assert.equal(meZh.data.user.locale, 'zh');

    const okEn = await ducminh.req('PATCH', '/api/users/me/locale', { locale: 'en' });
    assert.equal(okEn.status, 200);
    assert.equal(okEn.data.user.locale, 'en');

    const bootEn = await ducminh.req('GET', '/api/bootstrap');
    assert.equal(bootEn.status, 200);
    assert.equal(bootEn.data.auth?.user?.locale, 'en');

    const reloginClient = makeClient();
    const reloginUser = await login(reloginClient, 'ducminh@ekotech.io.vn');
    assert.equal(reloginUser.locale, 'en');
  });

  // ==================== A3. Org default_locale applies to non-explicit users only ====================
  await test('A3. Admin org default_locale applies to non-explicit users while explicit user keeps personal choice', async () => {
    const memberDeny = await ducminh.req('PATCH', '/api/admin/organization', { default_locale: 'zh' });
    assert.equal(memberDeny.status, 403);

    const invalidOrgLoc = await admin.req('PATCH', '/api/admin/organization', { default_locale: 'jp' });
    assert.equal(invalidOrgLoc.status, 400);

    const okOrgLoc = await admin.req('PATCH', '/api/admin/organization', { default_locale: 'zh' });
    assert.equal(okOrgLoc.status, 200);
    assert.equal(okOrgLoc.data.default_locale, 'zh');

    // Non-explicit user (thaovy) inherits org default_locale = 'zh'
    const thaovy = makeClient();
    const thaovyLogin = await login(thaovy, 'thaovy@ekotech.io.vn');
    assert.equal(thaovyLogin.locale, 'zh');

    const thaovyMe = await thaovy.req('GET', '/api/auth/me');
    assert.equal(thaovyMe.status, 200);
    assert.equal(thaovyMe.data.user.locale, 'zh');

    const thaovyBoot = await thaovy.req('GET', '/api/bootstrap');
    assert.equal(thaovyBoot.status, 200);
    assert.equal(thaovyBoot.data.auth?.user?.locale, 'zh');
    assert.equal(thaovyBoot.data.organization?.default_locale, 'zh');

    // Explicit user (ducminh -> 'en') keeps 'en'
    const dmMe = await ducminh.req('GET', '/api/auth/me');
    assert.equal(dmMe.status, 200);
    assert.equal(dmMe.data.user.locale, 'en');
  });

  // ==================== A4. i18n-check, R30A target files clean, and zero hardcoded 'vi-VN' ====================
  await test('A4. tools/i18n-check.mjs passes, 22 R30A target files have 0 VI UI lines, and no hardcoded vi-VN remains', async () => {
    const out = execFileSync(process.execPath, [path.join(ROOT_DIR, 'tools', 'i18n-check.mjs')], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    assert.ok(out.includes('(a) Key parity errors: 0'), out);
    assert.ok(out.includes('(b) Missing code keys: 0'), out);
    assert.ok(out.includes('(c) Interpolation mismatches: 0'), out);

    // Confirm none of the 22 R30A target files have remaining non-allowlisted VI UI lines
    const r30aTargets = [
      'App.tsx',
      'components/AppShell.tsx',
      'components/CommandPalette.tsx',
      'components/LoginView.tsx',
      'components/NotificationToastStack.tsx',
      'components/ui/EmptyState.tsx',
      'components/ui/ConfirmDialog.tsx',
      'components/ProfilePopover.tsx',
      'views/MailView.tsx',
      'views/admin/WorkflowDesignerModal.tsx',
      'views/ChatView.tsx',
      'views/TasksView.tsx',
      'views/ApprovalsView.tsx',
      'views/SheetView.tsx',
      'views/docs/DocEditorCanvas.tsx',
      'views/CalendarView.tsx',
      'views/GoalsView.tsx',
      'views/BaseView.tsx',
      'views/admin/AttendanceGroupWizard.tsx',
      'views/admin/AdminPlatformOpsSection.tsx',
      'views/AttendanceView.tsx',
      'views/admin/AdminOrgSections.tsx',
    ];
    for (const rel of r30aTargets) {
      assert.ok(!out.includes(`  ${rel}\n`), `Target file still has remaining VI lines: ${rel}\n${out}`);
    }

    // Confirm no hardcoded 'vi-VN' remains outside fmt.ts / localeState.ts / sheetFormula.test.ts
    const srcRoot = path.join(ROOT_DIR, 'client', 'src');
    const offenders = [];
    function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === 'locales') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(ent.name)) {
          const rel = path.relative(srcRoot, full).replace(/\\/g, '/');
          if (['utils/fmt.ts', 'i18n/localeState.ts', 'utils/sheetFormula.test.ts'].includes(rel)) continue;
          const txt = fs.readFileSync(full, 'utf8');
          if (txt.includes("'vi-VN'") || txt.includes('"vi-VN"')) {
            offenders.push(rel);
          }
        }
      }
    }
    walk(srcRoot);
    assert.deepEqual(offenders, [], `Found hardcoded vi-VN in: ${offenders.join(', ')}`);
  });

  // ==================== C1. API error codes & localized errors by caller locale ====================
  await test('C1. Same API errors return stable code and localized error across vi, en, and zh', async () => {
    const cases = [
      { loc: 'vi', invalidLocText: 'Ngôn ngữ', permSub: 'quyền' },
      { loc: 'en', invalidLocText: 'Unsupported language', permSub: 'permission' },
      { loc: 'zh', invalidLocText: '不支持的语言', permSub: '权限' },
    ];
    for (const c of cases) {
      const setLoc = await ducminh.req('PATCH', '/api/users/me/locale', { locale: c.loc });
      assert.equal(setLoc.status, 200);

      const badLoc = await ducminh.req('PATCH', '/api/users/me/locale', { locale: 'de' });
      assert.equal(badLoc.status, 400);
      assert.equal(badLoc.data.code, 'INVALID_LOCALE');
      assert.ok(String(badLoc.data.error || '').includes(c.invalidLocText), `${c.loc}: ${JSON.stringify(badLoc.data)}`);

      const denyAdmin = await ducminh.req('GET', '/api/admin/overview');
      assert.equal(denyAdmin.status, 403);
      assert.equal(denyAdmin.data.code, 'PERMISSION_DENIED');
      assert.ok(String(denyAdmin.data.error || '').includes(c.permSub), `${c.loc}: ${JSON.stringify(denyAdmin.data)}`);

      const missingTask = await ducminh.req('PATCH', '/api/tasks/non-existent-task-r30c', { title: 'x' });
      assert.equal(missingTask.status, 404);
      assert.equal(missingTask.data.code, 'ERR_NOT_FOUND');
      assert.ok(missingTask.data.error && typeof missingTask.data.error === 'string');
    }
  });

  // ==================== C2. Accept-Language for unauthenticated requests ====================
  await test('C2. Unauthenticated Accept-Language translates error and emits stable code', async () => {
    const anon = makeClient();
    const unauthEn = await anon.req('GET', '/api/bootstrap', undefined, { 'Accept-Language': 'fr-FR, en-US;q=0.9' });
    assert.equal(unauthEn.status, 401);
    assert.equal(unauthEn.data.code, 'AUTH_REQUIRED');
    assert.ok(unauthEn.data.error.includes('Authentication required'), JSON.stringify(unauthEn.data));

    const badLoginZh = await anon.req(
      'POST',
      '/api/auth/login',
      { email: 'minhanh@ekotech.io.vn', password: 'wrong-password-r30c' },
      { 'Accept-Language': 'zh-CN,zh;q=0.9' },
    );
    assert.equal(badLoginZh.status, 401);
    assert.equal(badLoginZh.data.code, 'AUTH_INVALID_CREDENTIALS');
    assert.ok(badLoginZh.data.error.includes('邮箱或密码不正确'), JSON.stringify(badLoginZh.data));

    const badLoginVi = await anon.req(
      'POST',
      '/api/auth/login',
      { email: 'minhanh@ekotech.io.vn', password: 'wrong-password-r30c' },
      { 'Accept-Language': 'vi-VN' },
    );
    assert.equal(badLoginVi.status, 401);
    assert.equal(badLoginVi.data.code, 'AUTH_INVALID_CREDENTIALS');
    assert.ok(badLoginVi.data.error.includes('Email hoặc mật khẩu'), JSON.stringify(badLoginVi.data));
  });

  // ==================== C3. Recipient-localized notifications & OKR/Task/Calendar reminders ====================
  await test('C3. Notifications, OKR reminders, and task/calendar scheduler deliver in each recipient locale', async () => {
    // Ensure ducminh = en, thaovy = zh, linhchi = legacy NULL (vi)
    await ducminh.req('PATCH', '/api/users/me/locale', { locale: 'en' });
    const thaovyClient = makeClient();
    await login(thaovyClient, 'thaovy@ekotech.io.vn');
    await thaovyClient.req('PATCH', '/api/users/me/locale', { locale: 'zh' });

    const dbConn = new DatabaseSync(TMP_DB);
    try {
      dbConn.prepare('UPDATE users SET locale = NULL, locale_explicit = 0 WHERE id = ?').run('u-linhchi');
      dbConn
        .prepare("UPDATE organizations SET default_locale = 'vi' WHERE id = 'org-ekotech'")
        .run();

      // Multi-recipient OKR check-in reminder fan-out
      const staleIso = new Date(Date.now() - 15 * 86400_000).toISOString();
      dbConn
        .prepare(
          'INSERT INTO okrs (id, org_id, objective, owner_dept, quarter, owner_id, status, updated_at, last_reminder_at) VALUES (?,?,?,?,?,?,?,?,?)',
        )
        .run('okr-r30c-en', 'org-ekotech', 'Ship Global UI', 'Design', 'Q4 2026', 'u-ducminh', 'on_track', staleIso, null);
      dbConn
        .prepare(
          'INSERT INTO okrs (id, org_id, objective, owner_dept, quarter, owner_id, status, updated_at, last_reminder_at) VALUES (?,?,?,?,?,?,?,?,?)',
        )
        .run('okr-r30c-zh', 'org-ekotech', 'Expand APAC Growth', 'Growth', 'Q4 2026', 'u-thaovy', 'on_track', staleIso, null);

      const okrRes = runScheduledOkrReminders({
        db: dbConn,
        broadcast: null,
        createNotification,
        orgId: 'org-ekotech',
        daysThreshold: 7,
      });
      assert.ok(okrRes.reminded_count >= 2, JSON.stringify(okrRes));

      const enNtf = dbConn
        .prepare("SELECT title, body FROM notifications WHERE user_id = 'u-ducminh' AND target_id = 'okr-r30c-en' ORDER BY created_at DESC LIMIT 1")
        .get();
      const zhNtf = dbConn
        .prepare("SELECT title, body FROM notifications WHERE user_id = 'u-thaovy' AND target_id = 'okr-r30c-zh' ORDER BY created_at DESC LIMIT 1")
        .get();
      assert.ok(enNtf.title.includes('Weekly OKR check-in reminder'), JSON.stringify(enNtf));
      assert.ok(zhNtf.title.includes('本周 OKR 打卡提醒'), JSON.stringify(zhNtf));

      // Overdue task + upcoming calendar multi-recipient reminder tick
      const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
      dbConn
        .prepare(
          'INSERT INTO tasks (id, org_id, title, description, status, priority, assignee_id, due_date, tags_json, subtasks_json, position, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run('tsk-r30c-en', 'org-ekotech', 'Audit Export', '', 'todo', 'medium', 'u-ducminh', yesterday, '[]', '[]', 0, staleIso);
      dbConn
        .prepare(
          'INSERT INTO tasks (id, org_id, title, description, status, priority, assignee_id, due_date, tags_json, subtasks_json, position, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        )
        .run('tsk-r30c-vi', 'org-ekotech', 'Đối soát nội bộ', '', 'todo', 'medium', 'u-linhchi', yesterday, '[]', '[]', 0, staleIso);

      const tickRes = runNotificationSchedulerTick(dbConn, null, createNotification, new Date());
      assert.ok(tickRes.overdue_notified >= 2, JSON.stringify(tickRes));

      const enTaskNtf = dbConn
        .prepare("SELECT title FROM notifications WHERE user_id = 'u-ducminh' AND target_id = 'tsk-r30c-en' LIMIT 1")
        .get();
      const viTaskNtf = dbConn
        .prepare("SELECT title FROM notifications WHERE user_id = 'u-linhchi' AND target_id = 'tsk-r30c-vi' LIMIT 1")
        .get();
      assert.ok(enTaskNtf.title.startsWith('Task overdue:'), JSON.stringify(enTaskNtf));
      assert.ok(viTaskNtf.title.startsWith('Trễ hạn công việc:'), JSON.stringify(viTaskNtf));
    } finally {
      dbConn.close();
    }
  });

  // ==================== C4. Push notification payloads follow recipient locale ====================
  await test('C4. buildPushPayload localizes push title/body by recipient locale', async () => {
    const dbConn = new DatabaseSync(TMP_DB);
    try {
      const pEn = buildPushPayload(dbConn, 'u-ducminh', { urgent: true });
      const pZh = buildPushPayload(dbConn, 'u-thaovy', { urgent: true });
      const pVi = buildPushPayload(dbConn, 'u-linhchi', { urgent: true });
      assert.equal(pEn.locale, 'en');
      assert.ok(pEn.title.startsWith('[Urgent]'), JSON.stringify(pEn));
      assert.equal(pZh.locale, 'zh');
      assert.ok(pZh.title.startsWith('[紧急]'), JSON.stringify(pZh));
      assert.equal(pVi.locale, 'vi');
      assert.ok(pVi.title.startsWith('[Khẩn]'), JSON.stringify(pVi));
    } finally {
      dbConn.close();
    }
  });

  // ==================== C5. EkoBot replies in caller locale ====================
  await test('C5. EkoBot replies in caller locale (vi/en/zh)', async () => {
    await ducminh.req('PATCH', '/api/users/me/locale', { locale: 'en' });
    const postEn = await ducminh.req('POST', '/api/channels/ch-general/messages', { content: '@bot help' });
    assert.equal(postEn.status, 201);

    const thaovyClient = makeClient();
    await login(thaovyClient, 'thaovy@ekotech.io.vn');
    await thaovyClient.req('PATCH', '/api/users/me/locale', { locale: 'zh' });
    const postZh = await thaovyClient.req('POST', '/api/channels/ch-general/messages', { content: '@bot help' });
    assert.equal(postZh.status, 201);

    let msgs = [];
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const listRes = await ducminh.req('GET', '/api/channels/ch-general/messages?limit=30');
      assert.equal(listRes.status, 200);
      msgs = Array.isArray(listRes.data) ? listRes.data : listRes.data?.messages || [];
      if (msgs.some((m) => String(m.content || '').includes('@EkoBot Command Guide')) &&
          msgs.some((m) => String(m.content || '').includes('@EkoBot 指令指南'))) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(msgs.some((m) => String(m.content || '').includes('@EkoBot Command Guide')), 'Expected EN EkoBot reply');
    assert.ok(msgs.some((m) => String(m.content || '').includes('@EkoBot 指令指南')), 'Expected ZH EkoBot reply');
  });

  // ==================== C6. OTP email templates render vi/en/zh ====================
  await test('C6. buildOtpEmailTemplate supports vi, en, and zh', async () => {
    const mailVi = buildOtpEmailTemplate({ code: '654321', locale: 'vi' });
    const mailEn = buildOtpEmailTemplate({ code: '654321', locale: 'en' });
    const mailZh = buildOtpEmailTemplate({ code: '654321', locale: 'zh' });
    assert.ok(mailVi.subject.includes('Mã xác nhận'));
    assert.ok(mailEn.subject.includes('verification code'));
    assert.ok(mailZh.subject.includes('验证码'));
  });

  // ==================== C7. Desktop tray & notifications i18n ====================
  await test('C7. desktop/desktopI18n.cjs & desktop/main.cjs localize tray menu and rebuild on set-locale', async () => {
    const desktopI18n = require(path.join(ROOT_DIR, 'desktop', 'desktopI18n.cjs'));
    assert.equal(desktopI18n.tDesktop('vi', 'tray.openApp'), 'Mở EkoFlow');
    assert.equal(desktopI18n.tDesktop('en', 'tray.openApp'), 'Open EkoFlow');
    assert.equal(desktopI18n.tDesktop('zh', 'tray.openApp'), '打开 EkoFlow');
    assert.ok(desktopI18n.tDesktop('en', 'tray.unmuteWithTime', { time: '14:30' }).includes('14:30'));
    assert.ok(desktopI18n.tDesktop('zh', 'updates.available', { latestVersion: '3.2.0', currentVersion: '3.1.0' }).includes('3.2.0'));

    const preloadSrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'preload.cjs'), 'utf8');
    assert.ok(preloadSrc.includes('desktop:set-locale'), 'preload.cjs must expose desktop:set-locale');
    const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'main.cjs'), 'utf8');
    assert.ok(mainSrc.includes("handleTrusted('desktop:set-locale'"), 'main.cjs must handle desktop:set-locale');
    assert.ok(mainSrc.includes('rebuildTrayMenu()'), 'main.cjs must rebuildTrayMenu on locale change');
  });

  console.log(`\nR30 Lượt A+C Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await stopServer(serverChild);
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(TMP_DB + suffix)) fs.unlinkSync(TMP_DB + suffix);
    } catch {}
  }
}
