import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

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

  console.log(`\nR30 Lượt A Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await stopServer(serverChild);
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(TMP_DB + suffix)) fs.unlinkSync(TMP_DB + suffix);
    } catch {}
  }
}
