import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3972;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r72-${Date.now()}.db`);
const TMP_DATA_ROOT = path.join(os.tmpdir(), `ekoflow-r72-root-${Date.now()}`);
const TMP_UPLOADS = path.join(TMP_DATA_ROOT, 'uploads');

fs.mkdirSync(TMP_UPLOADS, { recursive: true });

// Minimal valid 1x1 PNG
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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
  const call = async (method, url, body, extraHeaders = {}) => {
    const isRaw = Buffer.isBuffer(body);
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        ...(isRaw ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, headers: r.headers, data, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}, h = {}) => call('PUT', u, b, h),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

async function login(email, password = '123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function registerOrgUser(name, email, orgName) {
  const r = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'Password123!', org_name: orgName }),
  });
  const data = await r.json();
  assert.ok(data.token, `Expected token for ${email}: ${JSON.stringify(data)}`);
  return { http: client(data.token), token: data.token, user: data.user };
}

async function countDocxMedia(token, docId) {
  const r = await fetch(`${BASE}/api/docs/${docId}/export/docx`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  const zip = await JSZip.loadAsync(buf);
  return Object.keys(zip.files).filter((k) => k.startsWith('word/media/'));
}

async function uploadCloudBytes(http, { name, mime_type, bytes, visibility = 'team', folder_id = 'fld-root' }) {
  const h = sha256(bytes);
  const init = await http.post('/api/cloud/uploads/init', {
    name,
    mime_type,
    size_bytes: bytes.length,
    chunk_hashes: [h],
    folder_id,
  });
  assert.ok(init.status === 200 || init.status === 201, JSON.stringify(init.data));
  if (!init.data.receivedIndices.includes(0)) {
    const put = await http.put(`/api/cloud/uploads/${init.data.sessionId}/chunk/0`, bytes, {
      'Content-Type': 'application/octet-stream',
      'X-Chunk-Hash': h,
    });
    assert.equal(put.status, 200, JSON.stringify(put.data));
  }
  const done = await http.post(`/api/cloud/uploads/${init.data.sessionId}/complete`, { visibility });
  assert.equal(done.status, 201, JSON.stringify(done.data));
  return done.data.file;
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_DATA_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth().catch((e) => {
      if (serverErr) console.error('SERVER STDERR:', serverErr);
      throw e;
    });
    console.log('\n=== R72 Cloud / DOCX / Mail ACL & Stored XSS ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');
    const otherOrg = await registerOrgUser('Org B Admin', 'orgb-r72@example.com', 'Org B R72');

    // Find or ensure a guest user inside org-ekotech
    const { DatabaseSync } = await import('node:sqlite');
    const rawDb = new DatabaseSync(TMP_DB);
    const guestRow = rawDb.prepare("SELECT u.email, u.id FROM users u JOIN organization_members om ON om.user_id = u.id WHERE om.org_id = 'org-ekotech' AND om.role_key = 'guest' AND u.active = 1 LIMIT 1").get();
    let guest;
    if (guestRow?.email) {
      guest = await login(guestRow.email);
    }
    rawDb.close();

    // Seed private cloud image (owned by admin), accessible cloud image (owned by member), and private DM upload
    const privateImg = await uploadCloudBytes(admin.http, {
      name: 'admin-secret.png',
      mime_type: 'image/png',
      bytes: PNG_1X1,
      visibility: 'private',
    });
    const ownImg = await uploadCloudBytes(member.http, {
      name: 'member-ok.png',
      mime_type: 'image/png',
      bytes: PNG_1X1,
      visibility: 'private',
    });
    const orgBChunk = Buffer.from('ORG-B-UNIQUE-SECRET-CHUNK-R72-XYZ-999');
    const orgBFile = await uploadCloudBytes(otherOrg.http, {
      name: 'orgb-secret.txt',
      mime_type: 'text/plain',
      bytes: orgBChunk,
      visibility: 'private',
    });

    await step('1. DOCX export blocks private/cross-org Cloud image and private /uploads/ image, keeps allowed image', async () => {
      // Write a fake /uploads/ file owned by admin in a private DM channel
      const uploadName = `r72-dm-secret-${Date.now()}.png`;
      fs.writeFileSync(path.join(TMP_UPLOADS, uploadName), PNG_1X1);
      const dbWrite = new DatabaseSync(TMP_DB);
      try {
        dbWrite
          .prepare('INSERT INTO files (id, org_id, original_name, stored_name, mime_type, size_bytes, url, uploader_id, channel_id, in_cloud, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run('file-r72-priv', 'org-ekotech', 'secret.png', uploadName, 'image/png', PNG_1X1.length, `/uploads/${uploadName}`, admin.user.id, 'ch-r72-nonmember', 0, new Date().toISOString());
      } finally {
        dbWrite.close();
      }

      const evilDoc = await member.http.post('/api/docs', {
        title: 'Evil Export Doc',
        visibility: 'private',
        blocks: [
          { id: 'b1', type: 'image', fileId: privateImg.id },
          { id: 'b2', type: 'image', fileId: orgBFile.id },
          { id: 'b3', type: 'image', imageUrl: `/uploads/${uploadName}` },
        ],
      });
      assert.equal(evilDoc.status, 201);
      const evilMedia = await countDocxMedia(member.token, evilDoc.data.id);
      assert.equal(evilMedia.length, 0, `Expected 0 leaked images, got ${evilMedia.join(',')}`);

      const okDoc = await member.http.post('/api/docs', {
        title: 'Allowed Export Doc',
        visibility: 'private',
        blocks: [{ id: 'b1', type: 'image', fileId: ownImg.id }],
      });
      assert.equal(okDoc.status, 201);
      const okMedia = await countDocxMedia(member.token, okDoc.data.id);
      assert.equal(okMedia.length, 1, 'Expected allowed own image to be embedded');
    });

    await step('2. POST /api/mail blocks unauthorized/cross-org/trashed cloud_files and buildCloudAttachments skips them', async () => {
      const r1 = await member.http.post('/api/mail', {
        to_emails: ['outside@example.com'],
        subject: 'Try steal private cloud',
        body: 'test',
        cloud_files: [{ id: privateImg.id, name: 'steal.png' }],
      });
      assert.equal(r1.status, 403);

      const r2 = await member.http.post('/api/mail', {
        to_emails: ['outside@example.com'],
        subject: 'Try steal org B cloud',
        body: 'test',
        cloud_files: [{ id: orgBFile.id, name: 'steal.txt' }],
      });
      assert.equal(r2.status, 403);

      // Direct unit check on buildCloudAttachments
      process.env.EKOFLOW_DB_PATH = TMP_DB;
      process.env.EKOFLOW_DATA_ROOT = TMP_DATA_ROOT;
      const { buildCloudAttachments } = await import('./mailGateway.mjs');
      const dbRead = new DatabaseSync(TMP_DB);
      try {
        const skipped = buildCloudAttachments(dbRead, [{ id: privateImg.id }, { id: orgBFile.id }], {
          orgId: 'org-ekotech',
          senderUser: { ...member.user, active_org_id: 'org-ekotech' },
        });
        assert.equal(skipped.length, 0);
        const kept = buildCloudAttachments(dbRead, [{ id: ownImg.id }], {
          orgId: 'org-ekotech',
          senderUser: { ...member.user, active_org_id: 'org-ekotech' },
        });
        assert.equal(kept.length, 1);
      } finally {
        dbRead.close();
      }
    });

    await step('3. Cloud content prevents stored XSS (html/svg) and hides trashed files from non-editors', async () => {
      const htmlFile = await admin.http.post('/api/cloud/files/create-text', {
        name: 'xss.html',
        mime_type: 'text/html',
        content: '<script>alert(1)</script>',
        visibility: 'team',
      });
      assert.equal(htmlFile.status, 201);
      const rHtml = await fetch(`${BASE}/api/cloud/files/${htmlFile.data.file.id}/content`, {
        headers: { Authorization: `Bearer ${member.token}` },
      });
      assert.equal(rHtml.status, 200);
      assert.equal(rHtml.headers.get('x-content-type-options'), 'nosniff');
      assert.match(rHtml.headers.get('content-disposition') || '', /^attachment;/i);
      assert.match(rHtml.headers.get('content-security-policy') || '', /sandbox/i);

      const svgFile = await admin.http.post('/api/cloud/files/create-text', {
        name: 'xss.svg',
        mime_type: 'image/svg+xml',
        content: '<svg onload=alert(1)/>',
        visibility: 'team',
      });
      assert.equal(svgFile.status, 201);
      const rSvg = await fetch(`${BASE}/api/cloud/files/${svgFile.data.file.id}/content`, {
        headers: { Authorization: `Bearer ${member.token}` },
      });
      assert.equal(rSvg.status, 200);
      assert.equal(rSvg.headers.get('x-content-type-options'), 'nosniff');
      assert.match(rSvg.headers.get('content-disposition') || '', /^attachment;/i);
      assert.match(rSvg.headers.get('content-security-policy') || '', /sandbox/i);

      // Trash svgFile -> member (view-only) should get 404 for content & versions
      await admin.http.patch(`/api/cloud/files/${svgFile.data.file.id}`, { trashed: true });
      const rTrashedContent = await member.http.get(`/api/cloud/files/${svgFile.data.file.id}/content`);
      assert.equal(rTrashedContent.status, 404);
      const rTrashedVersions = await member.http.get(`/api/cloud/files/${svgFile.data.file.id}/versions`);
      assert.equal(rTrashedVersions.status, 404);
    });

    await step('4. Upload session ownership enforced and cross-org chunk oracle blocked', async () => {
      const h = sha256(Buffer.from('session-owner-test'));
      const init = await admin.http.post('/api/cloud/uploads/init', {
        name: 'owned.txt',
        mime_type: 'text/plain',
        size_bytes: 18,
        chunk_hashes: [h],
      });
      assert.ok(init.status === 200 || init.status === 201);
      const sid = init.data.sessionId;
      assert.equal((await member.http.get(`/api/cloud/uploads/${sid}`)).status, 403);
      assert.equal(
        (await member.http.put(`/api/cloud/uploads/${sid}/chunk/0`, Buffer.from('session-owner-test'), { 'Content-Type': 'application/octet-stream', 'X-Chunk-Hash': h })).status,
        403,
      );
      assert.equal((await member.http.post(`/api/cloud/uploads/${sid}/complete`, {})).status, 403);

      // Cross-org chunk oracle: org A probes org B's chunk hash
      const oracleInit = await member.http.post('/api/cloud/uploads/init', {
        name: 'probe.txt',
        mime_type: 'text/plain',
        size_bytes: orgBChunk.length,
        chunk_hashes: [sha256(orgBChunk)],
      });
      assert.ok(oracleInit.status === 200 || oracleInit.status === 201);
      assert.equal(oracleInit.data.receivedIndices.length, 0, 'Must not reveal chunks from other orgs');
    });

    await step('5. Folder ACL enforced on create/move/upload and trash purge restricted to admin', async () => {
      const privFld = await admin.http.post('/api/cloud/folders', { name: 'Admin Private Folder', visibility: 'private' });
      assert.equal(privFld.status, 201);
      const privFldId = privFld.data.id;

      assert.equal((await member.http.post('/api/cloud/folders', { name: 'Sneak Sub', parent_id: privFldId })).status, 403);
      assert.equal((await member.http.post('/api/cloud/files/create-text', { name: 'sneak.txt', folder_id: privFldId, content: 'x' })).status, 403);
      assert.equal((await member.http.post('/api/cloud/uploads/init', { name: 'sneak.bin', folder_id: privFldId, size_bytes: 1, chunk_hashes: [sha256(Buffer.from('x'))] })).status, 403);
      assert.equal((await member.http.patch(`/api/cloud/files/${ownImg.id}`, { folder_id: privFldId })).status, 403);
      assert.equal((await member.http.post('/api/cloud/trash/purge-expired', {})).status, 403);
      assert.equal((await admin.http.post('/api/cloud/trash/purge-expired', {})).status, 200);
    });

    await step('6. DLP block_guest_download enforced on /uploads and DOCX export', async () => {
      if (!guest) {
        console.log('    (skipping guest check: no seeded guest in org-ekotech)');
        return;
      }
      const dbWrite = new DatabaseSync(TMP_DB);
      try {
        const orgRow = dbWrite.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get();
        const policies = orgRow?.policies_json ? JSON.parse(orgRow.policies_json) : {};
        policies.dlp_block_guest_download = true;
        dbWrite.prepare("UPDATE organizations SET policies_json = ? WHERE id = 'org-ekotech'").run(JSON.stringify(policies));
      } finally {
        dbWrite.close();
      }
      const guestDoc = await admin.http.post('/api/docs', { title: 'Guest Readable Doc', visibility: 'org', blocks: [{ id: 'b1', type: 'p', text: 'hi' }] });
      assert.equal((await guest.http.get(`/api/docs/${guestDoc.data.id}/export/docx`)).status, 403);

      const uName = `r72-dlp-${Date.now()}.png`;
      fs.writeFileSync(path.join(TMP_UPLOADS, uName), PNG_1X1);
      assert.equal((await guest.http.get(`/uploads/${uName}`)).status, 403);
    });

    await step('7. Permission endpoints reject cross-org users and DELETE /links blocks unrelated user', async () => {
      const mDoc = await admin.http.post('/api/docs', { title: 'Perm Doc R72', visibility: 'private' });
      const badDocPerm = await admin.http.put(`/api/docs/${mDoc.data.id}/permissions`, {
        entries: [{ subject_type: 'user', subject_id: otherOrg.user.id, access_level: 'view' }],
      });
      assert.equal(badDocPerm.status, 400);

      const badCloudPerm = await admin.http.post(`/api/cloud/files/${privateImg.id}/permissions`, {
        target_type: 'user',
        target_id: otherOrg.user.id,
        permission: 'view',
      });
      assert.equal(badCloudPerm.status, 400);

      const docA = await admin.http.post('/api/docs', { title: 'Priv A', visibility: 'private' });
      const docB = await admin.http.post('/api/docs', { title: 'Priv B', visibility: 'private' });
      const lnk = await admin.http.post('/api/links', {
        source_type: 'doc',
        source_id: docA.data.id,
        target_type: 'doc',
        target_id: docB.data.id,
        label: 'secret link',
      });
      assert.equal(lnk.status, 201);
      assert.equal((await member.http.del(`/api/links/${lnk.data.id}`)).status, 403);
      assert.equal((await admin.http.del(`/api/links/${lnk.data.id}`)).status, 200);
    });

    console.log(`\nPASS: test-r72-cloud-docx-mail-acl-xss (${passed}/7 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    for (const p of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, TMP_DATA_ROOT]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
