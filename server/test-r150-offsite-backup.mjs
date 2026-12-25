import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createS3Store } from './utils/s3Store.mjs';
import { listOffsiteSnapshots, localKeyFiles, offsiteBackupStatus, restoreOffsiteBackup, runOffsiteBackup } from './utils/offsiteBackup.mjs';

const TEST_PORT = 4597;
const S3_PORT = 4598;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-offsite-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');
const RESTORE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-offsite-restore-'));
const KEY = crypto.randomBytes(32);
const SECRET_TEXT = 'Bien ban hop HDQT tuyet mat 2027';

// In-memory S3: path-style bucket, ListObjectsV2, and a check that every request is signed.
const objects = new Map();
const requests = [];
function startS3() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, `http://127.0.0.1:${S3_PORT}`);
      const auth = String(req.headers.authorization || '');
      const signedOk =
        /^AWS4-HMAC-SHA256 Credential=AKTEST\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[a-f0-9]{64}$/.test(auth) &&
        req.headers['x-amz-content-sha256'] === crypto.createHash('sha256').update(body).digest('hex');
      requests.push({ method: req.method, path: url.pathname, signedOk });
      if (!signedOk) {
        res.writeHead(403);
        return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>');
      }
      const [, bucket, ...rest] = url.pathname.split('/');
      assert.equal(bucket, 'ekoflow-backup');
      const key = rest.map(decodeURIComponent).join('/');
      if (req.method === 'PUT') {
        objects.set(key, body);
        res.writeHead(200);
        return res.end();
      }
      if (req.method === 'GET' && !key) {
        const prefix = url.searchParams.get('prefix') || '';
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`);
      }
      if (!objects.has(key)) {
        res.writeHead(404);
        return res.end('<Error><Code>NoSuchKey</Code></Error>');
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        return res.end();
      }
      res.writeHead(200);
      res.end(req.method === 'HEAD' ? undefined : objects.get(key));
    });
  });
  return new Promise((resolve) => server.listen(S3_PORT, '127.0.0.1', () => resolve(server)));
}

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

async function uploadCloudFile(token, name, text) {
  const bytes = Buffer.from(text);
  const h = crypto.createHash('sha256').update(bytes).digest('hex');
  const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const init = await fetch(`${BASE}/api/cloud/uploads/init`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ name, mime_type: 'text/plain', size_bytes: bytes.length, chunk_hashes: [h], folder_id: 'fld-root' }),
  }).then((r) => r.json());
  if (!init.receivedIndices.includes(0)) {
    await fetch(`${BASE}/api/cloud/uploads/${init.sessionId}/chunk/0`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'X-Chunk-Hash': h },
      body: bytes,
    });
  }
  const done = await fetch(`${BASE}/api/cloud/uploads/${init.sessionId}/complete`, { method: 'POST', headers: hdr, body: JSON.stringify({}) });
  assert.equal(done.status, 201);
  return h;
}

async function run() {
  process.env.EKOFLOW_BACKUP_S3_ALLOW_HTTP = '1';
  const s3 = await startS3();
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: { ...process.env, PORT: String(TEST_PORT), EKOFLOW_DATA_ROOT: TMP_ROOT, EKOFLOW_DB_PATH: TMP_DB, EKOFLOW_DISABLE_RATE_LIMIT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'minhanh@ekotech.io.vn', password: '123456' }),
    }).then((r) => r.json());
    const chunkHash = await uploadCloudFile(login.token, 'bien-ban.txt', SECRET_TEXT);
    fs.mkdirSync(path.join(TMP_ROOT, 'uploads', 'avatars'), { recursive: true });
    fs.writeFileSync(path.join(TMP_ROOT, 'uploads', 'avatars', 'a.png'), SECRET_TEXT);

    const store = createS3Store({
      endpoint: `http://127.0.0.1:${S3_PORT}`,
      bucket: 'ekoflow-backup',
      region: 'auto',
      prefix: 'prod',
      accessKeyId: 'AKTEST',
      secretAccessKey: 'secret',
    });
    const db = new DatabaseSync(TMP_DB);
    const chunkFile = path.join(TMP_ROOT, 'cloud-store', 'chunks', chunkHash.slice(0, 2), `${chunkHash}.chunk`);

    let first;
    await step('a backup sends the database, Drive chunks and uploads, all encrypted', async () => {
      first = await runOffsiteBackup({ db, dataRoot: TMP_ROOT, store, key: KEY, now: new Date('2026-12-21T19:30:00Z'), keyFiles: localKeyFiles(TMP_ROOT, {}) });
      assert.equal(first.ok, true);
      assert.ok(first.chunks_uploaded >= 1);
      assert.ok(first.uploads_uploaded >= 1);
      assert.ok(objects.has(`prod/chunks/${chunkHash.slice(0, 2)}/${chunkHash}.enc`));
      assert.ok(objects.has('prod/uploads/avatars/a.png.enc'));
      assert.ok(objects.has('prod/snapshots/daily/2026-12-22/ekoflow.db.gz.enc'));
      assert.ok(objects.has('prod/keys/vault-master.key.enc'));
      for (const blob of objects.values()) {
        assert.ok(!blob.includes(Buffer.from(SECRET_TEXT)));
        assert.ok(!blob.includes(Buffer.from('minhanh@ekotech.io.vn')));
      }
      assert.ok(requests.every((r) => r.signedOk));
    });

    await step('the next run only sends what changed', async () => {
      const second = await runOffsiteBackup({ db, dataRoot: TMP_ROOT, store, key: KEY, now: new Date('2026-12-22T19:30:00Z') });
      assert.equal(second.chunks_uploaded, 0);
      assert.equal(second.uploads_uploaded, 0);
      fs.writeFileSync(path.join(TMP_ROOT, 'uploads', 'avatars', 'b.png'), 'new');
      const third = await runOffsiteBackup({ db, dataRoot: TMP_ROOT, store, key: KEY, now: new Date('2026-12-23T19:30:00Z') });
      assert.equal(third.uploads_uploaded, 1);
    });

    await step('Sunday runs also keep a weekly copy and old dailies are pruned', async () => {
      for (let d = 24; d <= 31; d++) {
        await runOffsiteBackup({ db, dataRoot: TMP_ROOT, store, key: KEY, now: new Date(`2026-12-${d}T01:00:00Z`) });
      }
      const snaps = await listOffsiteSnapshots(store);
      const daily = snaps.filter((s) => s.kind === 'daily');
      assert.equal(daily.length, 7);
      assert.equal(daily[daily.length - 1].date, '2026-12-25');
      assert.ok(snaps.some((s) => s.kind === 'weekly' && s.date === '2026-12-27'));
      const status = offsiteBackupStatus(db, { EKOFLOW_BACKUP_S3_ENDPOINT: 'https://x', EKOFLOW_BACKUP_S3_BUCKET: 'b' });
      assert.equal(status.configured, true);
      assert.equal(status.encryption_key_set, false);
      assert.equal(status.last_run.status, 'ok');
    });

    await step('restore checks the snapshot first and then rebuilds the data folder', async () => {
      const dry = await restoreOffsiteBackup({ store, key: KEY });
      assert.equal(dry.applied, false);
      assert.equal(dry.date, '2026-12-31');
      assert.ok(dry.chunks >= 1);
      const targetDb = path.join(RESTORE_ROOT, 'data', 'ekoflow.db');
      const done = await restoreOffsiteBackup({ store, key: KEY, targetDbPath: targetDb, targetDataRoot: RESTORE_ROOT, apply: true });
      assert.equal(done.applied, true);
      const restored = new DatabaseSync(targetDb, { readOnly: true });
      assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.ok(restored.prepare("SELECT 1 FROM users WHERE email = 'minhanh@ekotech.io.vn'").get());
      restored.close();
      const restoredChunk = path.join(RESTORE_ROOT, 'cloud-store', 'chunks', chunkHash.slice(0, 2), `${chunkHash}.chunk`);
      assert.deepEqual(fs.readFileSync(restoredChunk), fs.readFileSync(chunkFile));
      assert.equal(fs.readFileSync(path.join(RESTORE_ROOT, 'uploads', 'avatars', 'a.png'), 'utf8'), SECRET_TEXT);
    });

    await step('a wrong key cannot read the backup', async () => {
      await assert.rejects(() => restoreOffsiteBackup({ store, key: crypto.randomBytes(32) }), /giải mã/);
    });

    db.close();
    console.log('\nALL R150 OFFSITE BACKUP CHECKS PASSED!');
  } finally {
    proc.kill();
    s3.close();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    fs.rmSync(RESTORE_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
