import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_PORT = 3853;
const BASE = `http://localhost:${TEST_PORT}`;
const TEST_DB = path.join(os.tmpdir(), `ekoflow-phase3-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.sqlite`);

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
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DB_PATH: TEST_DB },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();

    const admin = await loginAs('minhanh@ekotech.io.vn');
    const manager = await loginAs('giahuy@ekotech.io.vn');
    const hr = await loginAs('linhchi@ekotech.io.vn');
    const member = await loginAs('ducminh@ekotech.io.vn');
    const hdr = (tok) => ({ Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' });

    // 1. Bootstrap projects & docs types
    const boot = await fetch(`${BASE}/api/bootstrap`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.ok(Array.isArray(boot.projects) && boot.projects.length >= 3, 'Expected >= 3 projects');
    assert.ok(boot.docs.some((d) => d.doc_type === 'note'), 'Expected Quick Note in seeded docs');
    assert.ok(boot.docs.some((d) => (d.doc_type || 'wiki') === 'wiki'), 'Expected Wiki doc in seeded docs');

    // 2. Projects & Tasks Pro (Timer + Manual Log + Comment + CSV)
    const projRes = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ name: 'Phase3 QA Board', code: 'QA3', color: '#0052FF' }),
    });
    assert.equal(projRes.status, 201);
    const project = await projRes.json();

    const taskRes = await fetch(`${BASE}/api/tasks`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({
        title: 'Task Phase 3 AutoTest',
        project_id: project.id,
        priority: 'high',
        due_date: '2026-11-29',
        estimate_hours: 3,
      }),
    });
    assert.equal(taskRes.status, 201);
    const task = await taskRes.json();
    assert.equal(task.project_id, project.id);

    // Start & stop timer
    const tStart = await fetch(`${BASE}/api/tasks/${task.id}/timer/toggle`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ note: 'Test session' }),
    }).then((r) => r.json());
    assert.equal(tStart.action, 'started');
    assert.ok(tStart.task.active_timer, 'Timer should be active');

    const tStop = await fetch(`${BASE}/api/tasks/${task.id}/timer/toggle`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert.equal(tStop.action, 'stopped');
    assert.ok(tStop.task.actual_minutes >= 1, 'Expected >= 1 actual_minutes after stopping timer');

    // Manual time log & comment
    const mLog = await fetch(`${BASE}/api/tasks/${task.id}/time-logs`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({ duration_minutes: 45, note: 'Code review' }),
    }).then((r) => r.json());
    assert.ok(mLog.task.actual_minutes >= 46);

    const cmt = await fetch(`${BASE}/api/tasks/${task.id}/comments`, {
      method: 'POST',
      headers: hdr(member.token),
      body: JSON.stringify({ content: 'Bình luận kiểm thử Phase 3' }),
    });
    assert.equal(cmt.status, 201);

    const details = await fetch(`${BASE}/api/tasks/${task.id}/details`, { headers: hdr(admin.token) }).then((r) => r.json());
    assert.equal(details.comments.length, 1);
    assert.equal(details.timeLogs.length, 2);

    const taskCsvRes = await fetch(`${BASE}/api/tasks/export/csv`, { headers: { Authorization: `Bearer ${admin.token}` } });
    assert.equal(taskCsvRes.status, 200);
    const taskCsvText = await taskCsvRes.text();
    assert.ok(taskCsvText.includes('Task Phase 3 AutoTest'), 'Tasks CSV should contain created task');

    // Cleanup test task
    await fetch(`${BASE}/api/tasks/${task.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    // 3. Attendance Timesheet RBAC & Payroll CSV
    const mgrSheet = await fetch(`${BASE}/api/attendance/timesheet?month=2026-11`, {
      headers: { Authorization: `Bearer ${manager.token}` },
    }).then((r) => r.json());
    assert.equal(mgrSheet.canViewAll, true);
    assert.ok(mgrSheet.rows.length >= 5, 'Manager/Admin should see >= 5 staff rows');
    assert.equal(mgrSheet.days.length, 30);

    const memSheet = await fetch(`${BASE}/api/attendance/timesheet?month=2026-11`, {
      headers: { Authorization: `Bearer ${member.token}` },
    }).then((r) => r.json());
    assert.equal(memSheet.canViewAll, false);
    assert.equal(memSheet.rows.length, 1, 'Member MUST only see own row in timesheet');
    assert.equal(memSheet.rows[0].user.id, 'u-ducminh');

    const memCsvText = await fetch(`${BASE}/api/attendance/export/csv?month=2026-11`, {
      headers: { Authorization: `Bearer ${member.token}` },
    }).then((r) => r.text());
    const memCsvLines = memCsvText.trim().split(/\r?\n/);
    assert.equal(memCsvLines.length, 2, 'Member payroll CSV must have header + 1 row only');

    // 4. Approval -> Timesheet Auto-Sync (unified 2-step leave workflow on working day)
    const appRes = await fetch(`${BASE}/api/approvals`, {
      method: 'POST',
      headers: hdr(member.token),
      body: JSON.stringify({
        type: 'leave',
        title: 'Nghỉ phép kiểm thử Phase 3',
        date_range: '2026-11-27',
        reason: 'Việc gia đình',
        channel_id: '',
      }),
    });
    assert.equal(appRes.status, 201);
    const createdApp = await appRes.json();

    const decRes = await fetch(`${BASE}/api/approvals/${createdApp.id}/decide`, {
      method: 'PATCH',
      headers: hdr(manager.token),
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(decRes.status, 200);

    const decStep2 = await fetch(`${BASE}/api/approvals/${createdApp.id}/decide`, {
      method: 'PATCH',
      headers: hdr(hr.token),
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(decStep2.status, 200);

    const memSheetAfter = await fetch(`${BASE}/api/attendance/timesheet?month=2026-11`, {
      headers: { Authorization: `Bearer ${member.token}` },
    }).then((r) => r.json());
    assert.equal(memSheetAfter.rows[0].cells['2026-11-27']?.status, 'leave', 'Approved leave must sync into timesheet cell');
    assert.ok(memSheetAfter.rows[0].summary.leaveDays >= 1);

    // 5. Notes & Wiki Pro: Revisions & Restore
    const noteRes = await fetch(`${BASE}/api/docs`, {
      method: 'POST',
      headers: hdr(admin.token),
      body: JSON.stringify({
        title: 'Ghi chú gốc v1',
        doc_type: 'note',
        folder: 'QA Notes',
        tags: ['test', 'phase3'],
        blocks: [{ id: 'b1', type: 'todo', text: 'Checklist gốc v1', checked: false }],
      }),
    });
    assert.equal(noteRes.status, 201);
    const note = await noteRes.json();
    assert.equal(note.current_version, 1);

    const patchRes = await fetch(`${BASE}/api/docs/${note.id}`, {
      method: 'PATCH',
      headers: hdr(admin.token),
      body: JSON.stringify({
        title: 'Ghi chú đã sửa v2',
        blocks: [{ id: 'b1', type: 'todo', text: 'Checklist sửa v2', checked: true }],
      }),
    }).then((r) => r.json());
    assert.equal(patchRes.current_version, 2);

    const revs = await fetch(`${BASE}/api/docs/${note.id}/revisions`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((r) => r.json());
    assert.equal(revs.length, 2);
    const revV1 = revs.find((r) => r.version_num === 1);
    assert.ok(revV1);

    const restored = await fetch(`${BASE}/api/docs/${note.id}/revisions/${revV1.id}/restore`, {
      method: 'POST',
      headers: hdr(admin.token),
    }).then((r) => r.json());
    assert.equal(restored.doc.title, 'Ghi chú gốc v1');
    assert.equal(restored.doc.current_version, 3);

    // Cleanup test note
    await fetch(`${BASE}/api/docs/${note.id}`, { method: 'DELETE', headers: hdr(admin.token) });

    console.log('✅ Phase 3 Automated API Tests PASSED (Projects, Timer, CSV, Attendance Matrix RBAC, Approval->Timesheet Sync, Notes Revisions)');
  } finally {
    proc.kill();
    await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    for (const f of [TEST_DB, `${TEST_DB}-wal`, `${TEST_DB}-shm`]) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
  }
}

run().catch((err) => {
  console.error('❌ Phase 3 Test FAILED:', err);
  process.exit(1);
});
