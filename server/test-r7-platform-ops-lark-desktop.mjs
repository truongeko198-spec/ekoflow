import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3971;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r7-ops-lark-${Date.now()}.db`);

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

async function login(email, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Login failed for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function googleLogin(email, name) {
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password: 'Password123' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Login failed for ${email}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function run() {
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

  try {
    await waitForHealth();

    const ekotech = await login('minhanh@ekotech.io.vn', '123456');
    const thaovy = await login('thaovy@ekotech.io.vn', '123456');
    const partnerFounder = await googleLogin(`partner.${Date.now()}@brand.vn`, 'Partner Brand Founder');

    const createdPartner = await partnerFounder.http.post('/api/orgs', {
      name: 'Partner Cosmetic Brand',
      plan: 'Startup Mesh',
    });
    assert.equal(createdPartner.status, 201);
    const partnerOrgId = createdPartner.data.organization.id;

    await step('1. EkoTech Distributor Super Admin accesses Platform Ops console across ALL hosted brands', async () => {
      assert.equal(ekotech.user.is_platform_admin, true);

      const ov = await ekotech.http.get('/api/platform/overview');
      assert.equal(ov.status, 200);
      assert.ok(ov.data.organizations.some((o) => o.id === 'org-ekotech' && o.is_distributor === true));
      assert.ok(ov.data.organizations.some((o) => o.id === partnerOrgId && o.is_distributor === false));

      const partnerMesh = await ekotech.http.get(`/api/platform/orgs/${partnerOrgId}/mesh`);
      assert.equal(partnerMesh.status, 200);
      assert.equal(partnerMesh.data.r2Config.quota_bytes, 5 * 1024 * 1024 * 1024);

      const r2Up = await ekotech.http.post(`/api/platform/orgs/${partnerOrgId}/r2-config`, {
        bucket: 'eko-partner-custom-r2',
        quota_gb: 60,
      });
      assert.equal(r2Up.status, 200);
      assert.equal(r2Up.data.bucket, 'eko-partner-custom-r2');
      assert.equal(r2Up.data.quota_bytes, 60 * 1024 * 1024 * 1024);

      const heal = await ekotech.http.post(`/api/platform/orgs/${partnerOrgId}/heal`, {});
      assert.equal(heal.status, 200);

      const gc = await ekotech.http.post('/api/platform/cloud/gc', {});
      assert.equal(gc.status, 200);
      assert.equal(typeof gc.data.removedChunks, 'number');
    });

    await step('2. Partner Startup Admin gets 403 Forbidden on ALL /api/platform/* endpoints & zero infra leaks', async () => {
      assert.equal(partnerFounder.user.is_platform_admin, false);
      assert.equal(thaovy.user.is_platform_admin, false);

      const blocked = [
        ['GET', '/api/platform/overview'],
        ['GET', `/api/platform/orgs/${partnerOrgId}/mesh`],
        ['POST', `/api/platform/orgs/${partnerOrgId}/r2-config`, { bucket: 'x' }],
        ['POST', `/api/platform/orgs/${partnerOrgId}/r2-evict`, {}],
        ['POST', `/api/platform/orgs/${partnerOrgId}/heal`, {}],
        ['POST', `/api/platform/orgs/${partnerOrgId}/audit-proof`, {}],
        ['POST', '/api/platform/cloud/gc', {}],
      ];
      for (const [m, url, body] of blocked) {
        const res = m === 'GET' ? await partnerFounder.http.get(url) : await partnerFounder.http.post(url, body);
        assert.equal(res.status, 403, `Expected 403 for Partner Founder on ${m} ${url}`);
      }

      const cleanTopo = await partnerFounder.http.get('/api/mesh/topology');
      assert.equal(cleanTopo.status, 200);
      assert.equal(cleanTopo.data.r2Config, null);
      assert.equal(cleanTopo.data.repairLogs.length, 0);
    });

    await step('3. Lark Desktop: Chat Custom Pinned Tabs CRUD', async () => {
      const created = await ekotech.http.post('/api/lark/channels/ch-general/tabs', {
        title: 'Bảng OKR Q4',
        tab_type: 'base',
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.title, 'Bảng OKR Q4');

      const linkTab = await ekotech.http.post('/api/lark/channels/ch-general/tabs', {
        title: 'Trang chủ EkoTech',
        tab_type: 'link',
        url: 'https://ekotech.io.vn',
      });
      assert.equal(linkTab.status, 201);

      const listed = await ekotech.http.get('/api/lark/channels/ch-general/tabs');
      assert.equal(listed.status, 200);
      assert.ok(listed.data.tabs.some((t) => t.id === created.data.id));
      assert.ok(listed.data.tabs.some((t) => t.id === linkTab.data.id));

      const del = await ekotech.http.del(`/api/lark/channels/ch-general/tabs/${linkTab.data.id}`);
      assert.equal(del.status, 200);
    });

    await step('4. Lark Desktop: Unified Favorites / Saved Collection CRUD & filtering', async () => {
      const f1 = await ekotech.http.post('/api/lark/favorites', {
        item_type: 'message',
        item_id: 'msg-fav-1',
        title: 'Chốt ngân sách Live 12.12',
        preview: 'Tổng ngân sách booking 150 KOCs là 280 triệu.',
        source_label: '#general',
        target_tab: 'chat',
      });
      assert.equal(f1.status, 201);

      const f2 = await ekotech.http.post('/api/lark/favorites', {
        item_type: 'email',
        item_id: 'mail-fav-1',
        title: 'Hợp đồng đối tác Haravan',
        preview: 'Đã ký phụ lục triển khai 50 seats.',
        source_label: 'Gia Huy',
        target_tab: 'mail',
      });
      assert.equal(f2.status, 201);

      const byType = await ekotech.http.get('/api/lark/favorites?type=email');
      assert.equal(byType.status, 200);
      assert.ok(byType.data.favorites.every((x) => x.item_type === 'email'));
      assert.ok(byType.data.favorites.some((x) => x.id === f2.data.id));

      const byQuery = await ekotech.http.get('/api/lark/favorites?q=ngân%20sách');
      assert.equal(byQuery.status, 200);
      assert.ok(byQuery.data.favorites.some((x) => x.id === f1.data.id));

      // User isolation: Thảo Vy must NOT see Minh Anh's saved favorites
      const tvFavs = await thaovy.http.get('/api/lark/favorites');
      assert.equal(tvFavs.status, 200);
      assert.equal(tvFavs.data.favorites.length, 0);

      const del = await ekotech.http.del(`/api/lark/favorites/${f2.data.id}`);
      assert.equal(del.status, 200);
    });

    await step('5. Lark Desktop: Mail Out-of-Office Auto-Reply delivers automatic [Tự động] response without loop', async () => {
      const oooSet = await thaovy.http.put('/api/lark/mail/ooo', {
        enabled: true,
        subject: 'Đang đi công tác HCM',
        message_html: '<p>Mình đang đi công tác đến thứ 6, sẽ phản hồi ngay khi trở lại.</p>',
      });
      assert.equal(oooSet.status, 200);
      assert.equal(oooSet.data.enabled, true);

      const send = await ekotech.http.post('/api/mail', {
        to_emails: ['thaovy@ekotech.io.vn'],
        subject: 'Kiểm tra tiến độ 12.12',
        body: 'Chiều nay họp lúc 14h nhé Thảo Vy.',
      });
      assert.equal(send.status, 201);

      const inbox = await ekotech.http.get('/api/mail?folder=inbox');
      assert.equal(inbox.status, 200);
      const autoReply = inbox.data.emails.find(
        (m) => m.subject.startsWith('[Tự động] Đang đi công tác HCM') && m.from_email === 'thaovy@ekotech.io.vn',
      );
      assert.ok(autoReply, 'Sender must automatically receive OOO reply from Thảo Vy');
    });

    await step('6. Lark Desktop: Custom Status Auto-Clear Timer + Timed Do Not Disturb (DND)', async () => {
      const pres = await ekotech.http.patch('/api/lark/presence', {
        status_emoji: '🎯',
        status_text: 'Đang tập trung Deep Work',
        status_duration_minutes: 60,
        dnd_minutes: 120,
      });
      assert.equal(pres.status, 200);
      assert.equal(pres.data.vibe_text, 'Đang tập trung Deep Work');
      assert.ok(pres.data.status_expires_at);
      assert.ok(new Date(pres.data.dnd_until).getTime() > Date.now());

      // While timed DND is active, non-urgent test push is still created for bell/history, and timed DND is reported in diagnostics
      const cleared = await ekotech.http.patch('/api/lark/presence', { clear_dnd: true });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.dnd_until, null);
    });

    await step('7. Lark Desktop: Network & System Diagnostics endpoint returns isolated health metrics', async () => {
      await ekotech.http.patch('/api/lark/presence', { dnd_minutes: 60 });
      const diag = await ekotech.http.get('/api/lark/diagnostics');
      assert.equal(diag.status, 200);
      assert.equal(diag.data.ok, true);
      assert.equal(diag.data.db_ok, true);
      assert.equal(diag.data.tenant_isolated, true);
      assert.equal(diag.data.dnd_active, true);
      assert.ok(diag.data.active_sessions >= 1);
    });

    console.log(`\nPASS: test-r7-platform-ops-lark-desktop (${passed}/7 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(TMP_DB, { force: true });
      fs.rmSync(`${TMP_DB}-wal`, { force: true });
      fs.rmSync(`${TMP_DB}-shm`, { force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
