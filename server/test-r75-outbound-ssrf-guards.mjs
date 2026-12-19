import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_PORT = 3975;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r75-${Date.now()}.db`);
const TMP_DATA_ROOT = path.join(os.tmpdir(), `ekoflow-r75-root-${Date.now()}`);
fs.mkdirSync(TMP_DATA_ROOT, { recursive: true });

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

async function waitForHealth(getErr) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server failed to start. stderr=${getErr()}`);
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
    return { status: r.status, data, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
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

async function run() {
  let internalHits = 0;
  const httpTrap = http.createServer((_req, res) => {
    internalHits += 1;
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((r) => httpTrap.listen(0, '127.0.0.1', r));
  const httpTrapPort = httpTrap.address().port;

  let tcpHits = 0;
  const tcpTrap = net.createServer((socket) => {
    tcpHits += 1;
    socket.write('220 trap-smtp\r\n');
    socket.end();
  });
  await new Promise((r) => tcpTrap.listen(0, '127.0.0.1', r));
  const tcpTrapPort = tcpTrap.address().port;

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DATA_ROOT: TMP_DATA_ROOT,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      // Intentionally do NOT set EKOFLOW_ALLOW_PRIVATE_WEBHOOKS or EKOFLOW_ALLOW_PRIVATE_MAIL_HOST
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  proc.stderr.on('data', (d) => {
    serverErr += d.toString();
  });

  try {
    await waitForHealth(() => serverErr);
    console.log('\n=== R75 Outbound SSRF Guards ===');

    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('1. Web Push subscribe rejects internal/non-HTTPS endpoints and dispatchWebPush blocks stored internal endpoint', async () => {
      const badEndpoints = [
        `http://127.0.0.1:${httpTrapPort}/push`,
        'https://localhost/push',
        'http://169.254.169.254/latest/meta-data/',
        'https://10.0.0.5/push',
        'http://fcm.googleapis.com/fcm/send/abc',
      ];
      for (const ep of badEndpoints) {
        const res = await member.http.post('/api/push/subscribe', {
          endpoint: ep,
          keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
        });
        assert.equal(res.status, 400, `Expected 400 for ${ep}, got ${res.status}`);
      }

      // Simulate legacy/pre-existing internal endpoint in DB and ensure dispatchWebPush does NOT connect
      const { DatabaseSync } = await import('node:sqlite');
      process.env.EKOFLOW_DB_PATH = TMP_DB;
      process.env.EKOFLOW_DATA_ROOT = TMP_DATA_ROOT;
      const { dispatchWebPush } = await import('./pushEngine.mjs');
      const d = new DatabaseSync(TMP_DB);
      try {
        d.prepare(
          'INSERT INTO push_subscriptions (id, org_id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?,?)',
        ).run(
          'psub-r75-trap',
          'org-ekotech',
          member.user.id,
          `http://127.0.0.1:${httpTrapPort}/ssrf`,
          'BLAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          'AAAAAAAAAAAAAAAAAAAAAA',
          new Date().toISOString(),
        );
        internalHits = 0;
        await dispatchWebPush(d, member.user.id, {
          id: 'n-r75',
          type: 'message',
          title: 'SSRF Test',
          body: 'Should be blocked',
          created_at: new Date().toISOString(),
        });
        assert.equal(internalHits, 0, 'dispatchWebPush must NOT hit internal HTTP trap');
      } finally {
        d.close();
      }
    });

    await step('2. Mail account routes and verifySmtpAccount/verifyImapAccount block internal hosts by default', async () => {
      const badHosts = ['127.0.0.1', 'localhost', '169.254.169.254', '192.168.1.1'];
      for (const h of badHosts) {
        const uRes = await member.http.post('/api/mail/accounts', {
          email_address: 'u@example.com',
          smtp_host: h,
          smtp_port: tcpTrapPort,
          verify_now: true,
        });
        assert.equal(uRes.status, 400, `Expected 400 for user mail smtp_host=${h}`);

        const aRes = await admin.http.post('/api/admin/mail/accounts', {
          email_address: 'gw@example.com',
          imap_host: h,
          imap_port: tcpTrapPort,
        });
        assert.equal(aRes.status, 400, `Expected 400 for admin mail imap_host=${h}`);
      }

      const { DatabaseSync } = await import('node:sqlite');
      const { verifySmtpAccount, verifyImapAccount } = await import('./mailGateway.mjs');
      const d = new DatabaseSync(TMP_DB);
      try {
        tcpHits = 0;
        delete process.env.EKOFLOW_ALLOW_PRIVATE_MAIL_HOST;
        const sBlocked = await verifySmtpAccount(d, {
          id: 'macc-none',
          org_id: 'org-ekotech',
          email_address: 't@example.com',
          smtp_host: '127.0.0.1',
          smtp_port: tcpTrapPort,
          smtp_secure: 0,
        });
        assert.equal(sBlocked.ok, false);
        const iBlocked = await verifyImapAccount(d, {
          id: 'macc-none',
          org_id: 'org-ekotech',
          email_address: 't@example.com',
          imap_host: '127.0.0.1',
          imap_port: tcpTrapPort,
          imap_secure: 0,
        });
        assert.equal(iBlocked.ok, false);
        assert.equal(tcpHits, 0, 'verifySmtpAccount/verifyImapAccount must NOT connect to localhost TCP trap by default');

        // With explicit opt-in, localhost connection is allowed
        process.env.EKOFLOW_ALLOW_PRIVATE_MAIL_HOST = '1';
        await verifySmtpAccount(d, {
          id: 'macc-none',
          org_id: 'org-ekotech',
          email_address: 't@example.com',
          smtp_host: '127.0.0.1',
          smtp_port: tcpTrapPort,
          smtp_secure: 0,
        });
        assert.ok(tcpHits >= 1, 'Opt-in EKOFLOW_ALLOW_PRIVATE_MAIL_HOST=1 should permit local SMTP mock');
      } finally {
        delete process.env.EKOFLOW_ALLOW_PRIVATE_MAIL_HOST;
        d.close();
      }
    });

    await step('3. Mesh R2 storage guards block internal endpoint_url without fetching', async () => {
      const { putShardToR2, getShardFromR2 } = await import('./meshStorage.mjs');
      internalHits = 0;
      const r2Bad = {
        enabled: true,
        bucket: 'test-bucket',
        endpoint_url: `http://127.0.0.1:${httpTrapPort}`,
        access_key_id: 'ak',
        secret_access_key: 'sk',
      };
      const putRes = await putShardToR2(r2Bad, `r75-${Date.now()}`, Buffer.from('hello'), { orgId: 'org-ekotech' });
      assert.equal(putRes.remote, false);
      const getRes = await getShardFromR2(r2Bad, `r75-missing-${Date.now()}`, { orgId: 'org-ekotech' });
      assert.equal(getRes, null);
      assert.equal(internalHits, 0, 'Mesh R2 must NOT fetch internal endpoint_url');
    });

    console.log(`\nPASS: test-r75-outbound-ssrf-guards (${passed}/3 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    httpTrap.close();
    tcpTrap.close();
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
