import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const TEST_PORT = 3974;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r9-multi-mail-${Date.now()}.db`);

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

function startMockSmtpServer() {
  const captured = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let authLoginStep = 0;
    let current = { mailFrom: '', rcptTo: [], raw: '' };

    socket.write('220 ekoflow-mock-smtp ESMTP Ready\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk;
      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx < 0) break;
          current.raw = buffer.slice(0, endIdx).replace(/\r\n\.\./g, '\r\n.');
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          captured.push({ ...current });
          current = { mailFrom: '', rcptTo: [], raw: '' };
          socket.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }

        const nlIdx = buffer.indexOf('\r\n');
        if (nlIdx < 0) break;
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 2);
        const upper = line.toUpperCase();

        if (authLoginStep === 1) {
          authLoginStep = 2;
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (authLoginStep === 2) {
          authLoginStep = 0;
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('EHLO')) {
          socket.write('250-ekoflow-mock-smtp\r\n250-SIZE 20971520\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        } else if (upper.startsWith('HELO')) {
          socket.write('250 ekoflow-mock-smtp\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('AUTH LOGIN')) {
          authLoginStep = 1;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          current.mailFrom = line.slice(10).trim();
          socket.write('250 2.1.0 Ok\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          current.rcptTo.push(line.slice(8).trim());
          socket.write('250 2.1.5 Ok\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'NOOP') {
          socket.write('250 Ok\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 Ok\r\n');
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        captured,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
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
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
  const smtp1 = await startMockSmtpServer();
  const smtp2 = await startMockSmtpServer();

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_ALLOW_PRIVATE_MAIL_HOST: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const peer = await login('thaovy@ekotech.io.vn');

    let acc1Id = '';
    let acc2Id = '';

    await step('1. GET /api/mail/providers returns 6 Outlook-style provider presets', async () => {
      const res = await peer.http.get('/api/mail/providers');
      assert.equal(res.status, 200);
      assert.equal(res.data.providers.length, 6);
      const outlook = res.data.providers.find((p) => p.id === 'outlook');
      assert.equal(outlook.smtp_host, 'smtp.office365.com');
      assert.equal(outlook.smtp_port, 587);
      assert.equal(outlook.imap_host, 'outlook.office365.com');
      assert.equal(outlook.imap_port, 993);
    });

    await step('2. Personal account CRUD + preset auto-fill + app_password ekov1: encryption', async () => {
      // Create Account #1 via Outlook preset (verifies auto-fill of Outlook SMTP/IMAP hosts & ports)
      const create1 = await admin.http.post('/api/mail/accounts', {
        provider: 'outlook',
        email_address: 'minhanh.outlook@ekobrand.vn',
        display_name: 'Minh Anh Outlook',
        color: '#0052FF',
        app_password: 'outlook-app-secret-123',
      });
      assert.equal(create1.status, 201);
      acc1Id = create1.data.account.id;
      assert.equal(create1.data.account.scope, 'personal');
      assert.equal(create1.data.account.can_edit, true);
      assert.equal(create1.data.account.smtp_host, 'smtp.office365.com');
      assert.equal(create1.data.account.smtp_port, 587);
      assert.equal(create1.data.account.imap_host, 'outlook.office365.com');
      assert.equal(create1.data.account.imap_port, 993);

      // Point Account #1 at Mock SMTP #1 & verify test endpoint
      const patch1 = await admin.http.patch(`/api/mail/accounts/${acc1Id}`, {
        smtp_host: '127.0.0.1',
        smtp_port: smtp1.port,
        smtp_secure: false,
        imap_host: '',
      });
      assert.equal(patch1.status, 200);
      const test1 = await admin.http.post(`/api/mail/accounts/${acc1Id}/test`, {});
      assert.equal(test1.status, 200);
      assert.equal(test1.data.ok, true);
      assert.equal(test1.data.smtp.ok, true);

      // Verify SQLite encrypted BOTH smtp_pass_enc and imap_pass_enc with ekov1:
      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb
          .prepare('SELECT smtp_pass_enc, imap_pass_enc, inbound_webhook_secret_enc FROM mail_accounts WHERE id = ?')
          .get(acc1Id);
        assert.ok(String(row.smtp_pass_enc).startsWith('ekov1:'));
        assert.ok(String(row.imap_pass_enc).startsWith('ekov1:'));
        assert.ok(String(row.inbound_webhook_secret_enc).startsWith('ekov1:'));
      } finally {
        roDb.close();
      }
    });

    await step('3. Strict multi-user privacy isolation on personal mail accounts & identities', async () => {
      // Peer CANNOT see Admin's personal mailbox in /api/mail/accounts or /api/mail/identities
      const peerAccs = await peer.http.get('/api/mail/accounts');
      assert.equal(peerAccs.status, 200);
      assert.ok(!peerAccs.data.accounts.some((a) => a.id === acc1Id));

      const peerIdns = await peer.http.get('/api/mail/identities');
      assert.equal(peerIdns.status, 200);
      assert.ok(!peerIdns.data.identities.some((i) => i.id === acc1Id));

      // Peer is blocked (403) from modifying, testing, syncing, or deleting Admin's personal account
      const blockedPatch = await peer.http.patch(`/api/mail/accounts/${acc1Id}`, { display_name: 'Hacked' });
      assert.equal(blockedPatch.status, 403);
      const blockedDel = await peer.http.del(`/api/mail/accounts/${acc1Id}`);
      assert.equal(blockedDel.status, 403);
      const blockedTest = await peer.http.post(`/api/mail/accounts/${acc1Id}/test`, {});
      assert.equal(blockedTest.status, 403);
      const blockedSync = await peer.http.post(`/api/mail/accounts/${acc1Id}/sync`, {});
      assert.equal(blockedSync.status, 403);
    });

    await step('4. Per-account SMTP routing (Account #2 routes strictly to Mock SMTP #2) & ?account_id= filter', async () => {
      const create2 = await admin.http.post('/api/mail/accounts', {
        provider: 'gmail',
        email_address: 'minhanh.gmail@gmail.com',
        display_name: 'Minh Anh Gmail',
        color: '#D97706',
        app_password: 'gmail-app-password',
        smtp_host: '127.0.0.1',
        smtp_port: smtp2.port,
        smtp_secure: false,
        imap_host: '',
        verify_now: true,
      });
      assert.equal(create2.status, 201);
      acc2Id = create2.data.account.id;
      assert.equal(create2.data.verification.ok, true);

      // Send external email explicitly via Account #2
      const sendViaAcc2 = await admin.http.post('/api/mail', {
        to_emails: ['partner@example.com'],
        subject: 'Routing Check Account 2',
        body: 'Sent specifically from Gmail personal account #2',
        sender_account_id: acc2Id,
      });
      assert.equal(sendViaAcc2.status, 201);
      assert.equal(sendViaAcc2.data.account_id, acc2Id);
      assert.equal(sendViaAcc2.data.from_email, 'minhanh.gmail@gmail.com');

      assert.equal(smtp1.captured.length, 0, 'Mock SMTP #1 must NOT receive Account #2 email');
      assert.equal(smtp2.captured.length, 1, 'Mock SMTP #2 MUST receive Account #2 email');
      assert.ok(smtp2.captured[0].raw.includes('Routing Check Account 2'));
      assert.ok(smtp2.captured[0].raw.includes('minhanh.gmail@gmail.com'));

      // Filter by ?account_id=acc2Id returns the email, while acc1Id does not
      const listAcc2 = await admin.http.get(`/api/mail?folder=sent&account_id=${acc2Id}`);
      assert.equal(listAcc2.status, 200);
      assert.ok(listAcc2.data.emails.some((e) => e.id === sendViaAcc2.data.id));
      assert.ok(listAcc2.data.counts.by_account && typeof listAcc2.data.counts.by_account.internal === 'number');

      const listAcc1 = await admin.http.get(`/api/mail?folder=sent&account_id=${acc1Id}`);
      assert.equal(listAcc1.status, 200);
      assert.ok(!listAcc1.data.emails.some((e) => e.id === sendViaAcc2.data.id));
    });

    await step('5. Personal inbound email stays private to owning user & tagged with account_id', async () => {
      // Create a custom webhook secret directly or test via signed HMAC webhook using decrypted secret
      const { decryptSecret } = await import('./cryptoVault.mjs');
      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      let whSecret = '';
      try {
        const row = roDb.prepare('SELECT inbound_webhook_secret_enc FROM mail_accounts WHERE id = ?').get(acc1Id);
        whSecret = decryptSecret(row.inbound_webhook_secret_enc, {
          db: roDb,
          orgId: 'org-ekotech',
          aad: `mail_accounts:inbound_webhook_secret_enc:${acc1Id}`,
        });
      } finally {
        roDb.close();
      }

      const payload = JSON.stringify({
        from_email: 'vip-client@external.com',
        from_name: 'VIP Client',
        to_emails: ['minhanh.outlook@ekobrand.vn'],
        subject: 'Private Personal Inbound Email',
        body_text: 'Confidential message only for Minh Anh personal Outlook',
        message_id: `<priv-${Date.now()}@external.com>`,
      });
      const sig = `sha256=${crypto.createHmac('sha256', whSecret).update(payload).digest('hex')}`;
      const whRes = await fetch(`${BASE}/api/mail/inbound/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EkoMail-Signature': sig },
        body: payload,
      });
      assert.equal(whRes.status, 201);

      const adminAcc1Inbox = await admin.http.get(`/api/mail?folder=inbox&account_id=${acc1Id}`);
      assert.equal(adminAcc1Inbox.status, 200);
      assert.ok(adminAcc1Inbox.data.emails.some((e) => e.subject === 'Private Personal Inbound Email'));
      assert.equal(adminAcc1Inbox.data.counts.by_account[acc1Id], 1);

      const peerInbox = await peer.http.get('/api/mail?folder=inbox');
      assert.equal(peerInbox.status, 200);
      assert.ok(!peerInbox.data.emails.some((e) => e.subject === 'Private Personal Inbound Email'));
    });

    console.log(`\nPASS: test-r9-multi-account-mail (${passed}/5 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    await smtp1.close();
    await smtp2.close();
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
