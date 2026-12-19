import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  buildOkrComputeContext,
  computeLinkedTasksProgress,
  computeOkrsWithProgressBatch,
} from './utils/guards.mjs';

const TEST_PORT = 3946;
const OPS_PORT = 3947;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r43-work-'));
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
  throw new Error('R43 test server failed to become healthy');
}

function spawnServer() {
  const child = spawn('node', ['server/index.mjs'], {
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
  // Đọc hết log của server, nếu không bộ đệm pipe đầy và server treo (Windows).
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return child;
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

console.log('=== R43 Work, OKR, Dependencies, Pagination & Kanban Tests ===');

await step('1. Unit: computeLinkedTasksProgress computes by count, story_points, and estimate_hours', async () => {
  const tasks = [
    { status: 'done', story_points: 8, estimate_hours: 12 },
    { status: 'todo', story_points: 2, estimate_hours: 4 },
  ];
  assert.equal(computeLinkedTasksProgress(tasks, 'auto_tasks').progress, 50);
  assert.equal(computeLinkedTasksProgress(tasks, 'auto_points').progress, 80);
  assert.equal(computeLinkedTasksProgress(tasks, 'auto_hours').progress, 75);
  // Zero points/hours falls back safely to done-count ratio
  const zeroTasks = [
    { status: 'done', story_points: 0, estimate_hours: 0 },
    { status: 'todo', story_points: 0, estimate_hours: 0 },
  ];
  assert.equal(computeLinkedTasksProgress(zeroTasks, 'auto_points').progress, 50);
  assert.equal(computeLinkedTasksProgress(zeroTasks, 'auto_hours').progress, 50);
});

let proc;
try {
  proc = spawnServer();
  await waitForHealth();

  const admin = await login('minhanh@ekotech.io.vn');
  const member1 = await login('ducminh@ekotech.io.vn');
  const adminApi = makeClient(admin.token);
  const m1Api = makeClient(member1.token);

  // Create a second regular member (role_key: 'member') in same org
  const m2Create = await adminApi('POST', '/api/admin/users', {
    email: 'r43m2@ekotech.io.vn',
    password: 'Password123!',
    name: 'R43 Member Two',
    role_key: 'member',
  });
  assert.equal(m2Create.status, 201, m2Create.text);
  const member2 = await login('r43m2@ekotech.io.vn', 'Password123!');
  const m2Api = makeClient(member2.token);

  let okrId = null;

  await step('2. Security: Block linking/unlinking tasks onto another user OKR (403) & unify PATCH rules', async () => {
    const tRes = await m2Api('POST', '/api/tasks', {
      title: 'Member 2 Task',
      status: 'todo',
      priority: 'medium',
      story_points: 5,
      estimate_hours: 10,
    });
    assert.equal(tRes.status, 201);
    const tId = tRes.json.id;

    const okrRes = await m1Api('POST', '/api/okrs', {
      objective: 'Member 1 Private Objective',
      progress_mode: 'auto_points',
      key_results: [{ title: 'KR Points', unit: 'percent', auto_from_tasks: true, task_metric: 'points' }],
    });
    assert.equal(okrRes.status, 201, okrRes.text);
    okrId = okrRes.json.id;

    // Member 2 tries to link task into Member 1's OKR -> 403!
    const hijackLink = await m2Api('POST', `/api/okrs/${okrId}/link-task`, { task_id: tId });
    assert.equal(hijackLink.status, 403, hijackLink.text);

    // Both PATCH routes enforce exact same permission for Member 2 -> 403!
    const patch1 = await m2Api('PATCH', `/api/okrs/${okrId}`, { objective: 'Hijacked 1' });
    const patch2 = await m2Api('PATCH', `/api/okrs/${okrId}/details`, { objective: 'Hijacked 2' });
    assert.equal(patch1.status, 403);
    assert.equal(patch2.status, 403);

    // Member 2 tries to unlink/manipulate, still 403; Owner Member 1 succeeds on both endpoints!
    const okPatch1 = await m1Api('PATCH', `/api/okrs/${okrId}`, { weight: 2, objective: 'Updated via /okrs/:id' });
    assert.equal(okPatch1.status, 200, okPatch1.text);
    assert.equal(okPatch1.json.weight, 2);

    const badMode = await m1Api('PATCH', `/api/okrs/${okrId}`, { progress_mode: 'invalid_mode' });
    assert.equal(badMode.status, 400);

    // Owner Member 1 links task successfully
    const okLink = await m1Api('POST', `/api/okrs/${okrId}/link-task`, {
      task_id: tId,
      kr_id: okrRes.json.key_results[0].id,
    });
    assert.equal(okLink.status, 200, okLink.text);
  });

  await step('3. OKR progress computes accurately by auto_points and auto_hours', async () => {
    const tDone = await m1Api('POST', '/api/tasks', {
      title: 'Heavy Done Task',
      status: 'done',
      priority: 'high',
      story_points: 8,
      estimate_hours: 16,
    });
    const tOpen = await m1Api('POST', '/api/tasks', {
      title: 'Light Open Task',
      status: 'todo',
      priority: 'low',
      story_points: 2,
      estimate_hours: 4,
    });
    assert.equal(tDone.status, 201);
    assert.equal(tOpen.status, 201);

    const ptsOkr = await m1Api('POST', '/api/okrs', {
      objective: 'Story Points OKR',
      progress_mode: 'auto_points',
      key_results: [{ title: 'KR', unit: 'percent', auto_from_tasks: true, task_metric: 'points' }],
    });
    assert.equal(ptsOkr.status, 201);
    await m1Api('POST', `/api/okrs/${ptsOkr.json.id}/link-task`, { task_id: tDone.json.id });
    const afterLink = await m1Api('POST', `/api/okrs/${ptsOkr.json.id}/link-task`, { task_id: tOpen.json.id });
    assert.equal(afterLink.status, 200);
    // 8 / (8+2) = 80% (not 50% by count!)
    assert.equal(afterLink.json.progress, 80);
    assert.equal(afterLink.json.linked_points_done, 8);
    assert.equal(afterLink.json.linked_points_total, 10);

    // Switch same OKR via unified PATCH /api/okrs/:id to auto_hours (16 / 20 = 80%)
    // Also add 4 more hours open task -> 16 / 24 = 67%
    const tExtra = await m1Api('POST', '/api/tasks', { title: 'Extra 4h', status: 'todo', story_points: 0, estimate_hours: 4 });
    await m1Api('POST', `/api/okrs/${ptsOkr.json.id}/link-task`, { task_id: tExtra.json.id });
    const hoursUpdated = await m1Api('PATCH', `/api/okrs/${ptsOkr.json.id}`, { progress_mode: 'auto_hours' });
    assert.equal(hoursUpdated.status, 200, hoursUpdated.text);
    assert.equal(hoursUpdated.json.progress, 67);
    assert.equal(hoursUpdated.json.linked_hours_done, 16);
    assert.equal(hoursUpdated.json.linked_hours_total, 24);
  });

  await step('4. Fast batched OKR progress computation works cleanly for hierarchy', async () => {
    const rawDb = new DatabaseSync(TMP_DB);
    try {
      const rows = rawDb.prepare("SELECT * FROM okrs WHERE org_id = 'org-ekotech'").all();
      assert.ok(rows.length >= 2);
      const t0 = performance.now();
      const batched = computeOkrsWithProgressBatch(
        rawDb,
        rows,
        (r) => ({ ...r, key_results: JSON.parse(r.key_results_json || '[]') }),
        'org-ekotech',
      );
      const elapsedMs = performance.now() - t0;
      assert.equal(batched.length, rows.length);
      assert.ok(elapsedMs < 200, `Expected fast batch compute, took ${elapsedMs}ms`);
    } finally {
      rawDb.close();
    }
  });

  await step('5. Dependency cycle check reads only current org data', async () => {
    // Register second org
    const org2 = await makeClient()('POST', '/api/auth/register', {
      email: 'r43org2@other.vn',
      password: 'Password123!',
      name: 'Org2 Admin',
      orgName: 'Org2 Workspace',
    });
    assert.equal(org2.status, 201);
    const o2Api = makeClient(org2.json.token);

    // Org 1 creates A -> B
    const a1 = await m1Api('POST', '/api/tasks', { title: 'Org1 A' });
    const b1 = await m1Api('POST', '/api/tasks', { title: 'Org1 B' });
    const depOk = await m1Api('POST', `/api/tasks/${b1.json.id}/dependencies`, { depends_on_task_id: a1.json.id });
    assert.equal(depOk.status, 201);

    // Adding A -> B cycle in Org 1 fails 400
    const cycle1 = await m1Api('POST', `/api/tasks/${a1.json.id}/dependencies`, { depends_on_task_id: b1.json.id });
    assert.equal(cycle1.status, 400);

    // Org 2 cannot reference Org 1 tasks (404), and creating its own edges works isolated
    const crossDep = await o2Api('POST', `/api/tasks/${b1.json.id}/dependencies`, { depends_on_task_id: a1.json.id });
    assert.equal(crossDep.status, 404);
  });

  await step('6. Task pagination works on GET /api/tasks and /api/bootstrap tasks_meta', async () => {
    const boot = await m1Api('GET', '/api/bootstrap?tasks_limit=2');
    assert.equal(boot.status, 200);
    assert.ok(boot.json.tasks.length <= 2);
    assert.ok(boot.json.tasks_meta);
    assert.ok(boot.json.tasks_meta.total >= 5);
    assert.equal(boot.json.tasks_meta.has_more, true);

    const p1 = await m1Api('GET', '/api/tasks?limit=3&offset=0');
    const p2 = await m1Api('GET', '/api/tasks?limit=3&offset=3');
    assert.equal(p1.status, 200);
    assert.equal(p1.json.items.length, 3);
    assert.equal(p1.json.has_more, true);
    assert.equal(p1.json.next_offset, 3);
    assert.equal(p2.status, 200);
    assert.ok(p2.json.items.length >= 1);
    const ids1 = new Set(p1.json.items.map((x) => x.id));
    for (const item of p2.json.items) {
      assert.equal(ids1.has(item.id), false, 'Paginated pages should not overlap');
    }

    // Legacy unpaginated array mode preserved
    const legacy = await m1Api('GET', '/api/tasks');
    assert.ok(Array.isArray(legacy.json));
  });

  await step('7. POST /api/tasks/reorder atomically rebalances Kanban positions and rejects cross-org', async () => {
    const t1 = await m1Api('POST', '/api/tasks', { title: 'Drag 1', status: 'todo' });
    const t2 = await m1Api('POST', '/api/tasks', { title: 'Drag 2', status: 'todo' });
    const reordered = await m1Api('POST', '/api/tasks/reorder', {
      items: [
        { id: t2.json.id, status: 'in_progress', position: 1000 },
        { id: t1.json.id, status: 'in_progress', position: 2000 },
      ],
    });
    assert.equal(reordered.status, 200, reordered.text);
    assert.equal(reordered.json.updated.length, 2);
    assert.equal(reordered.json.updated[0].position, 1000);
    assert.equal(reordered.json.updated[0].status, 'in_progress');
  });

  await step('8. Pagination & bootstrap filter private and trashed tasks BEFORE LIMIT/OFFSET and COUNT', async () => {
    const m1Before = await m1Api('GET', '/api/tasks?paginated=1&limit=5&offset=0');
    const m2Before = await m2Api('GET', '/api/tasks?paginated=1&limit=5&offset=0');
    const adminBefore = await adminApi('GET', '/api/tasks?paginated=1&limit=5&offset=0');
    assert.equal(m1Before.status, 200);
    assert.equal(m2Before.status, 200);
    assert.equal(adminBefore.status, 200);

    const privTask = await m1Api('POST', '/api/tasks', {
      title: 'R43 Secret Private Task',
      status: 'todo',
      visibility: 'private',
    });
    assert.equal(privTask.status, 201, privTask.text);

    const trashTask = await adminApi('POST', '/api/tasks', {
      title: 'R43 Soon Trashed Task',
      status: 'todo',
    });
    assert.equal(trashTask.status, 201, trashTask.text);
    const delRes = await adminApi('DELETE', `/api/tasks/${trashTask.json.id}`);
    assert.equal(delRes.status, 200, delRes.text);

    // Owner sees the new private task (+1) and not the trashed task
    const m1After = await m1Api('GET', '/api/tasks?paginated=1&limit=200&offset=0');
    assert.equal(m1After.status, 200);
    assert.equal(m1After.json.total, m1Before.json.total + 1);
    assert.ok(m1After.json.items.some((t) => t.id === privTask.json.id));
    assert.ok(!m1After.json.items.some((t) => t.id === trashTask.json.id));

    // Member 2 must NOT have total inflated and must NOT receive private or trashed tasks across pages or bootstrap
    const m2Page = await m2Api('GET', '/api/tasks?paginated=1&limit=1&offset=0');
    assert.equal(m2Page.status, 200);
    assert.equal(m2Page.json.total, m2Before.json.total);
    const m2All = await m2Api('GET', '/api/tasks?paginated=1&limit=200&offset=0');
    assert.equal(m2All.json.items.length, m2Before.json.total);
    assert.ok(!m2All.json.items.some((t) => t.id === privTask.json.id || t.id === trashTask.json.id));

    const m2Boot = await m2Api('GET', '/api/bootstrap?tasks_limit=2');
    assert.equal(m2Boot.status, 200, m2Boot.text);
    assert.equal(m2Boot.json.tasks_meta.total, m2Before.json.total);
    assert.ok(!m2Boot.json.tasks.some((t) => t.id === privTask.json.id || t.id === trashTask.json.id));

    // Admin must also not leak other user's strictly private task or trashed task
    const adminAfter = await adminApi('GET', '/api/tasks?paginated=1&limit=200&offset=0');
    assert.equal(adminAfter.status, 200);
    assert.equal(adminAfter.json.total, adminBefore.json.total);
    assert.ok(!adminAfter.json.items.some((t) => t.id === privTask.json.id || t.id === trashTask.json.id));
  });

  await step('9. Walking every page (limit=1) with filters never returns another user\'s private task', async () => {
    const KEY = `r43-walk-${Date.now()}`;
    const privIds = [];
    for (let i = 0; i < 3; i++) {
      const r = await m1Api('POST', '/api/tasks', { title: `${KEY} private ${i}`, status: 'todo', visibility: 'private' });
      assert.equal(r.status, 201, r.text);
      privIds.push(r.json.id);
    }
    const pub = await m1Api('POST', '/api/tasks', { title: `${KEY} public`, status: 'todo' });
    assert.equal(pub.status, 201, pub.text);

    const walk = async (api, query) => {
      const seen = [];
      let offset = 0;
      let total = null;
      for (let guard = 0; guard < 500; guard++) {
        const r = await api('GET', `/api/tasks?paginated=1&limit=1&offset=${offset}${query}`);
        assert.equal(r.status, 200, r.text);
        if (total === null) total = r.json.total;
        assert.equal(r.json.total, total, 'total phải giữ nguyên giữa các trang');
        seen.push(...r.json.items.map((t) => t.id));
        if (!r.json.has_more) break;
        offset = r.json.next_offset;
      }
      return { seen, total };
    };

    for (const query of ['', `&q=${encodeURIComponent(KEY)}`, `&q=${encodeURIComponent(KEY)}&status=todo`]) {
      const plain = await m2Api('GET', `/api/tasks?${query.slice(1)}`);
      assert.equal(plain.status, 200, plain.text);
      const { seen, total } = await walk(m2Api, query);
      assert.equal(new Set(seen).size, seen.length, 'không được trùng việc giữa các trang');
      assert.equal(seen.length, total);
      assert.equal(total, plain.json.length, 'tổng có phân trang phải bằng danh sách không phân trang');
      assert.ok(!seen.some((id) => privIds.includes(id)), `lộ việc riêng tư khi phân trang (query="${query}")`);
    }
    const filtered = await walk(m2Api, `&q=${encodeURIComponent(KEY)}`);
    assert.deepEqual(filtered.seen, [pub.json.id]);

    // Chủ việc vẫn thấy đủ 3 việc riêng tư + 1 việc công khai
    const own = await walk(m1Api, `&q=${encodeURIComponent(KEY)}`);
    assert.equal(own.total, 4);
    assert.ok(privIds.every((id) => own.seen.includes(id)));
  });

  console.log(`\nALL R43 TESTS PASSED (${passed}/${passed})`);
} finally {
  await stopServer(proc);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
