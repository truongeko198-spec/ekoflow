import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 3968;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r4-mail-${Date.now()}.db`);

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
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}`);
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
    const admin = await login('minhanh@ekotech.io.vn');
    const bootstrapRes = await admin.http.get('/api/bootstrap');
    assert.equal(bootstrapRes.status, 200);

    const peers = (bootstrapRes.data.users || []).filter(
      (u) => u.id !== admin.user.id && u.id !== 'u-ekobot' && u.active !== 0 && u.email
    );
    assert.ok(peers.length >= 2, 'Expected at least 2 active colleagues');
    const peer1 = await login(peers[0].email);
    const peer2 = await login(peers[1].email);

    let customFolderId = '';
    let draftedId = '';
    let scheduledId = '';

    await step('1. GET /api/mail/identities returns self identity', async () => {
      const res = await admin.http.get('/api/mail/identities');
      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.data.identities), 'identities should be an array');
      const selfIdentity = res.data.identities.find((item) => item.id === 'self');
      assert.ok(selfIdentity, 'self identity missing');
      assert.equal(selfIdentity.email, admin.user.email);
    });

    await step('2. Custom Mail Folders CRUD + email assignment + folder=custom:<id> filtering + delete keeps email', async () => {
      const createFolder = await admin.http.post('/api/mail/folders', { name: 'Hóa đơn R4' });
      assert.equal(createFolder.status, 201);
      assert.ok(createFolder.data?.id, 'folder id missing');
      customFolderId = createFolder.data.id;

      const renameFolder = await admin.http.patch(`/api/mail/folders/${customFolderId}`, {
        name: 'Hóa đơn 2026',
      });
      assert.equal(renameFolder.status, 200);
      assert.equal(renameFolder.data?.name, 'Hóa đơn 2026');

      const listFolders = await admin.http.get('/api/mail/folders');
      assert.equal(listFolders.status, 200);
      assert.ok(listFolders.data.folders.some((f) => f.id === customFolderId && f.name === 'Hóa đơn 2026'));

      const draftRes = await admin.http.post('/api/mail', {
        subject: 'R4 Custom Folder Invoice',
        body: 'Invoice attached internally',
        body_html: '<p>Invoice attached internally</p>',
        to_emails: [peer1.user.email],
        folder: 'drafts',
        custom_folder_id: customFolderId,
        priority: 'high',
      });
      assert.equal(draftRes.status, 201);
      draftedId = draftRes.data.id;
      assert.equal(draftRes.data.custom_folder_id, customFolderId);

      const folderList = await admin.http.get(`/api/mail?folder=custom:${encodeURIComponent(customFolderId)}`);
      assert.equal(folderList.status, 200);
      assert.ok(
        folderList.data.emails.some((m) => m.id === draftedId),
        'Expected drafted email in custom folder view'
      );
      assert.ok((folderList.data.counts?.custom?.[customFolderId] || 0) >= 1, 'Expected custom folder count >= 1');

      const delFolder = await admin.http.del(`/api/mail/folders/${customFolderId}`);
      assert.equal(delFolder.status, 200);

      const draftsAfter = await admin.http.get('/api/mail?folder=drafts');
      assert.equal(draftsAfter.status, 200);
      const preserved = draftsAfter.data.emails.find((m) => m.id === draftedId);
      assert.ok(preserved, 'Deleting folder must preserve the email itself');
      assert.equal(preserved.custom_folder_id, null);
    });

    await step('3. separate_send isolates recipient copies in peer inboxes', async () => {
      const uniqueSubj = `R4 Separate Send ${Date.now()}`;
      const res = await admin.http.post('/api/mail', {
        subject: uniqueSubj,
        body: 'Private 1-to-1 copy',
        body_html: '<p>Private 1-to-1 copy</p>',
        to_emails: [peer1.user.email, peer2.user.email],
        separate_send: true,
        read_receipt: true,
        priority: 'high',
      });
      assert.equal(res.status, 201);
      assert.equal(Boolean(res.data.separate_send), true);
      assert.equal(Boolean(res.data.read_receipt), true);

      const p1Inbox = await peer1.http.get('/api/mail?folder=inbox');
      assert.equal(p1Inbox.status, 200);
      const p1Mail = p1Inbox.data.emails.find((m) => m.subject === uniqueSubj);
      assert.ok(p1Mail, 'Expected email in peer1 inbox');
      assert.deepEqual(p1Mail.to_emails, [peer1.user.email]);

      const p2Inbox = await peer2.http.get('/api/mail?folder=inbox');
      assert.equal(p2Inbox.status, 200);
      const p2Mail = p2Inbox.data.emails.find((m) => m.subject === uniqueSubj);
      assert.ok(p2Mail, 'Expected email in peer2 inbox');
      assert.deepEqual(p2Mail.to_emails, [peer2.user.email]);
    });

    await step('4. Scheduled send queues in scheduled folder and send-now dispatches immediately', async () => {
      const futureIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
      const subj = `R4 Scheduled Mail ${Date.now()}`;
      const createRes = await admin.http.post('/api/mail', {
        subject: subj,
        body: 'Scheduled report',
        body_html: '<p>Scheduled report</p>',
        to_emails: [peer1.user.email],
        scheduled_at: futureIso,
      });
      assert.equal(createRes.status, 201);
      scheduledId = createRes.data.id;
      assert.equal(createRes.data.folder, 'scheduled');
      assert.ok(createRes.data.scheduled_at, 'scheduled_at should be set');

      const schedView = await admin.http.get('/api/mail?folder=scheduled');
      assert.equal(schedView.status, 200);
      assert.ok(schedView.data.emails.some((m) => m.id === scheduledId));
      assert.ok((schedView.data.counts?.scheduled || 0) >= 1);

      const peerBefore = await peer1.http.get('/api/mail?folder=inbox');
      assert.ok(!peerBefore.data.emails.some((m) => m.subject === subj), 'Scheduled email must not deliver early');

      const sendNowRes = await admin.http.post(`/api/mail/${scheduledId}/send-now`, {});
      assert.equal(sendNowRes.status, 200);
      assert.equal(sendNowRes.data.folder, 'sent');
      assert.equal(sendNowRes.data.scheduled_at, null);

      const peerAfter = await peer1.http.get('/api/mail?folder=inbox');
      assert.ok(peerAfter.data.emails.some((m) => m.subject === subj), 'send-now must deliver to peer inbox');
    });

    await step('5. Spam folder + list filters (unread, flagged, high)', async () => {
      const flagPatch = await peer1.http.patch(
        `/api/mail/${(await peer1.http.get('/api/mail?folder=inbox')).data.emails[0].id}`,
        { is_starred: true }
      );
      assert.equal(flagPatch.status, 200);

      const flaggedList = await peer1.http.get('/api/mail?folder=inbox&filter=flagged');
      assert.equal(flaggedList.status, 200);
      assert.ok(flaggedList.data.emails.length >= 1 && flaggedList.data.emails.every((m) => m.is_starred));

      const highList = await peer1.http.get('/api/mail?folder=inbox&filter=high');
      assert.equal(highList.status, 200);
      assert.ok(highList.data.emails.length >= 1 && highList.data.emails.every((m) => m.priority === 'high'));

      const unreadList = await peer1.http.get('/api/mail?folder=inbox&filter=unread');
      assert.equal(unreadList.status, 200);
      assert.ok(unreadList.data.emails.length >= 1 && unreadList.data.emails.every((m) => !m.is_read));

      const targetId = peer1.user ? highList.data.emails[0].id : '';
      const spamRes = await peer1.http.patch(`/api/mail/${targetId}`, { folder: 'spam' });
      assert.equal(spamRes.status, 200);
      assert.equal(spamRes.data.folder, 'spam');

      const spamList = await peer1.http.get('/api/mail?folder=spam');
      assert.equal(spamList.status, 200);
      assert.ok(spamList.data.emails.some((m) => m.id === targetId));
      assert.ok((spamList.data.counts?.spam || 0) >= 1);
    });

    console.log(`\nPASS: test-r4-lark-mail-pro (${passed}/5 steps passed)\n`);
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
