import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3867;
const OPS_PORT = 3868;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r19-hero-'));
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

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

function makeClient(baseUrl, token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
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

serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  await waitForHealth(OPS_BASE);
  console.log('\nR19 Plug-and-Play Infra, Cross-Module Knowledge Graph, Pulse 5-in-1 & Meeting-to-Action Suite');

  const anon = makeClient(BASE);
  let founderA;
  let founderB;
  let founderBId;
  let opsClient;
  let founderAId;
  let orgADocId;

  await step('Plug-and-Play Infra Readiness (/api/health/ready & Ops backup control) pre-warmed on boot', async () => {
    const anonReady = await anon.get('/api/health/ready');
    assert.equal(anonReady.status, 200);
    assert.deepEqual(anonReady.data, { ok: true, status: 'ready' });

    const adminLogin = await anon.post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(adminLogin.status, 200);
    const ready = await makeClient(BASE, adminLogin.data.token).get('/api/health/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.data.ok, true);
    assert.equal(ready.data.checks.sqlite_wal.ready, true);
    assert.equal(ready.data.checks.fts5_vietnamese_search.ready, true);
    assert.equal(ready.data.checks.web_push_vapid.ready, true);
    assert.equal(ready.data.checks.auto_backup_7d.ready, true);

    const opsLogin = await makeClient(OPS_BASE).post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    opsClient = makeClient(OPS_BASE, opsLogin.data.token);

    const infraOps = await opsClient.get('/api/platform/infra-readiness');
    assert.equal(infraOps.status, 200);
    assert.ok(infraOps.data.checks.auto_backup_7d.count >= 1);

    const backupNow = await opsClient.post('/api/platform/infra-backup-now', {});
    assert.equal(backupNow.status, 200);
    assert.equal(backupNow.data.ok, true);
    assert.ok(backupNow.data.backup.fileName.startsWith('manual-'));
    assert.ok(fs.existsSync(backupNow.data.backup.path));
  });

  await step('Enriched Startup OS Starter Kit provisions Mind-Map workflows, Base+Reminder, Wiki, Sheet & Graph Links on signup', async () => {
    const regA = await anon.post('/api/auth/register', {
      name: 'Founder Alpha',
      email: 'founder@alpha-os.io',
      password: 'Password123',
      company_name: 'Alpha OS Startup',
    });
    assert.equal(regA.status, 201);
    founderA = makeClient(BASE, regA.data.token);
    founderAId = regA.data.user.id;

    // End-user port must block platform infra backup endpoint
    const blocked = await founderA.post('/api/platform/infra-backup-now', {});
    assert.equal(blocked.status, 404);

    const bootA = await founderA.get('/api/bootstrap');
    assert.equal(bootA.status, 200);
    assert.ok(bootA.data.docs.some((d) => String(d.title).includes('Cẩm nang Vận hành')));
    assert.ok(bootA.data.baseTables.some((b) => String(b.name).includes('Hợp đồng & Thu tiền')));
    assert.ok(bootA.data.spreadsheets.some((s) => String(s.title).includes('Ngân sách')));
    orgADocId = bootA.data.docs[0].id;

    const wfRes = await founderA.get('/api/workflows/templates?all=1');
    assert.equal(wfRes.status, 200);
    const expWf = wfRes.data.find((w) => w.type === 'expense');
    assert.ok(expWf?.process_graph?.nodes?.length >= 2);

    const graphRes = await founderA.get('/api/links/graph');
    assert.equal(graphRes.status, 200);
    assert.ok(graphRes.data.nodes.length >= 2);
    assert.ok(graphRes.data.edges.length >= 1);
    const baseNode = graphRes.data.nodes.find((n) => n.type === 'base_record');
    assert.ok(baseNode && String(baseNode.title).includes('Hợp đồng & Thu tiền:'), 'Base record node must show real title');
  });

  await step('Cross-org IDOR guard blocks linking another startup entities & Workflow auto-creates bidirectional links', async () => {
    const regB = await anon.post('/api/auth/register', {
      name: 'Founder Beta',
      email: 'founder@beta-os.io',
      password: 'Password123',
      company_name: 'Beta OS Startup',
    });
    assert.equal(regB.status, 201);
    founderB = makeClient(BASE, regB.data.token);
    founderBId = regB.data.user.id;

    const bootB = await founderB.get('/api/bootstrap');
    const orgBDocId = bootB.data.docs[0].id;

    // Org B tries to link to Org A doc -> must fail 404
    const idorAttempt = await founderB.post('/api/links', {
      source_type: 'doc',
      source_id: orgBDocId,
      target_type: 'doc',
      target_id: orgADocId,
      label: 'Cross-tenant sneak',
    });
    assert.equal(idorAttempt.status, 404);

    // Org A creates a workflow that creates a Task immediately on submit -> auto-linked to approval
    const resRes = await founderA.get('/api/workflows/automation-resources');
    const tblId = resRes.data.base_tables[0].id;
    const tblCol = resRes.data.base_tables[0].fields[0].id;
    const wfCreate = await founderA.post('/api/workflows/templates', {
      name: 'Auto-Link Approval Flow',
      type: 'purchase',
      process_graph: {
        version: 1,
        nodes: [
          { id: 'ap-1', type: 'approver', label: 'Duyệt', approver_role: 'admin', approver_id: founderAId },
          {
            id: 'au-t1',
            type: 'action_task',
            label: 'Tạo việc liên kết',
            trigger_timing: 'on_submit',
            task_title: 'Triển khai mua {{title}}',
            assignee_id: founderAId,
          },
          {
            id: 'au-b1',
            type: 'action_base',
            label: 'Lưu bảng liên kết',
            trigger_timing: 'on_submit',
            table_id: tblId,
            field_mapping: { [tblCol]: '{{title}}' },
          },
        ],
      },
    });
    assert.equal(wfCreate.status, 201);

    const reqRes = await founderA.post('/api/approvals/request', {
      workflow_id: wfCreate.data.id,
      title: 'Mua màn hình 4K thiết kế',
      amount_vnd: 9500000,
    });
    assert.equal(reqRes.status, 201);

    const backlinks = await founderA.get(`/api/links/backlinks?type=approval&id=${reqRes.data.approval.id}`);
    assert.equal(backlinks.status, 200);
    assert.ok(backlinks.data.links.some((l) => l.entity_type === 'task'));
    assert.ok(backlinks.data.links.some((l) => l.entity_type === 'base_record' && String(l.title).includes('Mua màn hình 4K')));
  });

  await step('Pulse Hero: 5-in-1 Project Bundle Launcher, Command Center & Deduplicated Nudge Bottlenecks', async () => {
    const launch = await founderA.post('/api/pulse/launch-project-bundle', {
      name: 'Chiến dịch Ra mắt Q1',
      description: 'Đồng bộ Kênh, Tài liệu SOP, EkoBase và Công việc',
    });
    assert.equal(launch.status, 201);
    assert.equal(launch.data.links_created, 3);
    assert.ok(launch.data.channel?.id);
    assert.ok(launch.data.base_table?.id);
    assert.ok(launch.data.doc?.id);
    assert.ok(launch.data.task?.id);

    const cc = await founderA.get('/api/pulse/command-center');
    assert.equal(cc.status, 200);
    assert.ok(cc.data.metrics.total_entity_links >= 5);
    assert.ok(cc.data.bottlenecks.stalled_approvals.length >= 1);
    assert.ok(cc.data.graph.nodes.length >= 4);

    const nudge1 = await founderA.post('/api/pulse/nudge-bottlenecks', {});
    assert.equal(nudge1.status, 200);
    assert.ok(nudge1.data.nudged_count >= 1);

    // Immediate second nudge must deduplicate within 12h window
    const nudge2 = await founderA.post('/api/pulse/nudge-bottlenecks', {});
    assert.equal(nudge2.status, 200);
    assert.equal(nudge2.data.nudged_count, 0);
  });

  await step('Meeting-to-Action Engine converts huddle notes into linked Tasks & Minutes Doc', async () => {
    const bootA = await founderA.get('/api/bootstrap');
    const chId = bootA.data.channels[0].id;
    const huddleRes = await founderA.post('/api/huddles/start', {
      title: 'Họp chốt OKR Quý 1',
      channel_id: chId,
    });
    assert.equal(huddleRes.status, 201);
    const huddleId = huddleRes.data.huddle?.id || huddleRes.data.id;

    const saveNotes = await founderA.put(`/api/huddles/${huddleId}/notes`, {
      notes_md: '# Họp chốt OKR Quý 1\n- [ ] Chốt ngân sách Ads tháng 1\n- [ ] Hoàn thiện landing page mới',
    });
    assert.equal(saveNotes.status, 200);

    const extract = await founderA.post(`/api/huddles/${huddleId}/extract-actions`, { post_to_channel: true });
    assert.equal(extract.status, 201);
    assert.equal(extract.data.created_tasks.length, 2);
    assert.ok(extract.data.minutes_doc_id);
    assert.equal(extract.data.links_created, 2);

    const docLinks = await founderA.get(`/api/links/backlinks?type=doc&id=${extract.data.minutes_doc_id}`);
    assert.equal(docLinks.status, 200);
    assert.equal(docLinks.data.links.length, 2);
  });

  await step('Cross-org member_ids & assignee_id sanitization in Pulse Bundle and Huddle Extract Actions', async () => {
    const launchCross = await founderA.post('/api/pulse/launch-project-bundle', {
      name: 'Sanitized Bundle',
      member_ids: [founderBId, 'non-existent-user'],
    });
    assert.equal(launchCross.status, 201);
    const chB = await founderB.get(`/api/channels/${launchCross.data.channel.id}/messages`);
    assert.ok([403, 404].includes(chB.status), 'Cross-org user must not be added to project bundle channel');

    const bootA2 = await founderA.get('/api/bootstrap');
    const h2Res = await founderA.post('/api/huddles/start', {
      title: 'Họp kiểm tra Assignee Isolation',
      channel_id: bootA2.data.channels[0].id,
    });
    assert.equal(h2Res.status, 201);
    const h2Id = h2Res.data.huddle?.id || h2Res.data.id;

    const extCross = await founderA.post(`/api/huddles/${h2Id}/extract-actions`, {
      items: [{ title: 'Check isolation task', assignee_id: founderBId }],
    });
    assert.equal(extCross.status, 201);
    assert.equal(extCross.data.created_tasks.length, 1);
    assert.equal(extCross.data.created_tasks[0].assignee_id, founderAId, 'Foreign assignee_id must fall back to actor within same org');
  });

  console.log(`\nPASS R19: ${passed} checks passed.\n`);
} finally {
  serverProc.kill();
  await new Promise((r) => setTimeout(r, 400));
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
