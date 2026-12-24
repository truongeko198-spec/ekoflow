import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 4596;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-wiki-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

async function step(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const as = async (email) => {
      const login = await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: '123456' }),
      }).then((r) => r.json());
      const call = (method, url, body) =>
        fetch(`${BASE}/api${url}`, {
          method,
          headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        }).then(async (r) => ({ status: r.status, data: await r.json() }));
      return { user: login.user, call };
    };
    const thaovy = await as('thaovy@ekotech.io.vn');
    const giahuy = await as('giahuy@ekotech.io.vn');
    const ducminh = await as('ducminh@ekotech.io.vn');
    const admin = await as('minhanh@ekotech.io.vn');

    let spaceId = '';
    let rootId = '';
    let childId = '';
    await step('a member creates a private space and becomes its admin', async () => {
      const created = await thaovy.call('POST', '/wiki/spaces', { name: 'Sổ tay Marketing', visibility: 'private' });
      assert.equal(created.status, 201);
      assert.equal(created.data.my_role, 'admin');
      spaceId = created.data.id;
      assert.equal((await giahuy.call('GET', `/wiki/spaces/${spaceId}`)).status, 404);
      const listed = await giahuy.call('GET', '/wiki/spaces');
      assert.ok(!listed.data.spaces.some((s) => s.id === spaceId));
    });

    await step('pages form a tree and become the home page', async () => {
      const root = await thaovy.call('POST', `/wiki/spaces/${spaceId}/pages`, { title: 'Quy trình' });
      assert.equal(root.status, 201);
      rootId = root.data.id;
      const child = await thaovy.call('POST', `/wiki/spaces/${spaceId}/pages`, { title: 'Đăng bài', parent_id: rootId });
      childId = child.data.id;
      const tree = await thaovy.call('GET', `/wiki/spaces/${spaceId}/pages`);
      assert.equal(tree.data.space.home_page_id, rootId);
      assert.equal(tree.data.pages.find((p) => p.id === childId).parent_id, rootId);
    });

    await step('space roles decide who can read and edit pages', async () => {
      const viewerBefore = await giahuy.call('GET', `/docs/${rootId}/access`);
      assert.ok(viewerBefore.status === 403 || viewerBefore.status === 404);
      const add = await thaovy.call('PUT', `/wiki/spaces/${spaceId}/members`, { subject_type: 'user', subject_id: giahuy.user.id, role: 'view' });
      assert.equal(add.status, 200);
      assert.equal((await giahuy.call('GET', `/docs/${rootId}/access`)).status, 200);
      const edit = await giahuy.call('PATCH', `/docs/${rootId}`, { title: 'Sửa trộm' });
      assert.ok(edit.status === 403 || edit.status === 404, String(edit.status));
      assert.equal((await giahuy.call('POST', `/wiki/spaces/${spaceId}/pages`, { title: 'X' })).status, 403);
      await thaovy.call('PUT', `/wiki/spaces/${spaceId}/members`, { subject_type: 'user', subject_id: giahuy.user.id, role: 'edit' });
      assert.equal((await giahuy.call('PATCH', `/docs/${rootId}`, { title: 'Quy trình chung' })).status, 200);
      assert.equal((await giahuy.call('PUT', `/wiki/spaces/${spaceId}/members`, { subject_type: 'user', subject_id: ducminh.user.id, role: 'view' })).status, 403);
    });

    await step('a restricted page closes its whole subtree to ordinary members', async () => {
      const r = await thaovy.call('PUT', `/docs/${rootId}/permissions`, { visibility: 'private' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const tree = await giahuy.call('GET', `/wiki/spaces/${spaceId}/pages`);
      assert.equal(tree.data.pages.length, 0);
      const child = await giahuy.call('GET', `/docs/${childId}/access`);
      assert.ok(child.status === 403 || child.status === 404);
      await thaovy.call('PUT', `/docs/${rootId}/permissions`, { visibility: 'org' });
      assert.equal((await giahuy.call('GET', `/docs/${childId}/access`)).status, 200);
    });

    await step('company admins only read private spaces unless they are members', async () => {
      assert.equal((await admin.call('GET', `/docs/${rootId}/access`)).status, 200);
      const edit = await admin.call('PATCH', `/docs/${rootId}`, { title: 'Admin sửa' });
      assert.ok(edit.status === 403 || edit.status === 404);
    });

    await step('pages cannot be moved under themselves or across spaces without rights', async () => {
      const cycle = await thaovy.call('POST', `/wiki/pages/${rootId}/move`, { parent_id: childId });
      assert.equal(cycle.status, 400);
      const other = await ducminh.call('POST', '/wiki/spaces', { name: 'Kỹ thuật' });
      const blocked = await thaovy.call('POST', `/wiki/pages/${rootId}/move`, { space_id: other.data.id });
      assert.equal(blocked.status, 403);
      await ducminh.call('PUT', `/wiki/spaces/${other.data.id}/members`, { subject_type: 'user', subject_id: thaovy.user.id, role: 'edit' });
      const moved = await thaovy.call('POST', `/wiki/pages/${rootId}/move`, { space_id: other.data.id });
      assert.equal(moved.status, 200);
      assert.equal(moved.data.moved, 2);
      const tree = await ducminh.call('GET', `/wiki/spaces/${other.data.id}/pages`);
      assert.deepEqual(tree.data.pages.map((p) => p.id).sort(), [childId, rootId].sort());
      const crossParent = await thaovy.call('PATCH', `/docs/${childId}`, { parent_id: null });
      assert.equal(crossParent.status, 200);
    });

    await step('the last admin stays and non-empty spaces are kept', async () => {
      const last = await thaovy.call('PUT', `/wiki/spaces/${spaceId}/members`, { subject_type: 'user', subject_id: thaovy.user.id, role: 'view' });
      assert.equal(last.status, 400);
      assert.equal(last.data.code, 'WIKI_LAST_ADMIN');
      await thaovy.call('POST', `/wiki/spaces/${spaceId}/pages`, { title: 'Còn lại' });
      assert.equal((await thaovy.call('DELETE', `/wiki/spaces/${spaceId}`)).status, 409);
    });

    console.log('\nALL R149 WIKI SPACE CHECKS PASSED!');
  } finally {
    proc.kill();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
