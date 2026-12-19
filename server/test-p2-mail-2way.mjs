import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const TEST_PORT = 3962;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-p2-mail-${Date.now()}.db`);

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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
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
  const smtpMock = await startMockSmtpServer();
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
    const ducminh = await login('ducminh@ekotech.io.vn');
    const hoangnam = await login('giahuy@ekotech.io.vn');

    let accountId = '';
    let webhookSecret = '';

    await step('1. Admin creates SMTP/IMAP gateway with encrypted credentials (ekov1:)', async () => {
      const res = await admin.http.post('/api/admin/mail/accounts', {
        email_address: 'gateway@ekotech.io.vn',
        display_name: 'EkoTech Mail Gateway',
        smtp_host: '127.0.0.1',
        smtp_port: smtpMock.port,
        smtp_secure: false,
        smtp_user: 'gateway@ekotech.io.vn',
        smtp_pass: 'super-smtp-secret-999',
        imap_host: 'imap.ekotech.io.vn',
        imap_port: 993,
        imap_secure: true,
        imap_user: 'gateway@ekotech.io.vn',
        imap_pass: 'super-imap-secret-888',
      });
      assert.equal(res.status, 201);
      accountId = res.data.account.id;
      webhookSecret = res.data.inbound_webhook_secret;
      assert.ok(accountId);
      assert.ok(webhookSecret.startsWith('whmail_'));
      assert.equal(res.data.account.smtp_pass_enc, undefined);

      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb.prepare('SELECT smtp_pass_enc, imap_pass_enc, inbound_webhook_secret_enc FROM mail_accounts WHERE id = ?').get(accountId);
        assert.ok(String(row.smtp_pass_enc).startsWith('ekov1:'));
        assert.ok(String(row.imap_pass_enc).startsWith('ekov1:'));
        assert.ok(String(row.inbound_webhook_secret_enc).startsWith('ekov1:'));
      } finally {
        roDb.close();
      }
    });

    await step('2. POST /api/admin/mail/accounts/:id/test-smtp verifies local TCP SMTP gateway', async () => {
      const res = await admin.http.post(`/api/admin/mail/accounts/${accountId}/test-smtp`, {});
      assert.equal(res.status, 200);
      assert.equal(res.data.ok, true);
      assert.equal(res.data.account.status, 'verified');
    });

    let sentMail = null;
    await step('3. Mixed Internal + BCC + External send with encrypted Cloud attachment', async () => {
      const attPlain = Buffer.from('EkoFlow-Encrypted-Attachment-Payload-2026');
      const hash = sha256(attPlain);
      const init = await admin.http.post('/api/cloud/uploads/init', {
        name: 'hop-dong-ekotech.txt',
        folder_id: 'fld-root',
        mime_type: 'text/plain',
        size_bytes: attPlain.length,
        chunk_size: attPlain.length,
        chunk_hashes: [hash],
      });
      await fetch(`${BASE}/api/cloud/uploads/${init.data.sessionId}/chunk/0`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/octet-stream', 'X-Chunk-Hash': hash },
        body: attPlain,
      });
      const done = await admin.http.post(`/api/cloud/uploads/${init.data.sessionId}/complete`, {});
      const cloudFile = done.data.file;

      const sendRes = await admin.http.post('/api/mail', {
        to_emails: ['ducminh@ekotech.io.vn', 'partner@gmail.com'],
        bcc_emails: ['giahuy@ekotech.io.vn'],
        subject: 'Ký kết hợp đồng Q4 với Đối tác ngoài',
        body: 'Kính gửi Quý đối tác và team nội bộ, vui lòng xem tệp đính kèm.',
        cloud_files: [cloudFile],
      });
      assert.equal(sendRes.status, 201);
      sentMail = sendRes.data;
      assert.equal(sentMail.direction, 'outbound_external');
      assert.equal(sentMail.delivery_status, 'sent_external');
      assert.ok(sentMail.message_id);

      // Internal recipients got inbox copies without BCC leakage
      const dmInbox = await ducminh.http.get('/api/mail?folder=inbox');
      const dmHit = dmInbox.data.emails.find((e) => e.message_id === sentMail.message_id);
      assert.ok(dmHit, 'Internal recipient ducminh must receive inbox email');
      assert.deepEqual(dmHit.bcc_emails, []);

      const hnInbox = await hoangnam.http.get('/api/mail?folder=inbox');
      const hnHit = hnInbox.data.emails.find((e) => e.message_id === sentMail.message_id);
      assert.ok(hnHit, 'Internal BCC recipient hoangnam must receive inbox email');
      assert.deepEqual(hnHit.bcc_emails, []);

      // External SMTP mock received exact RFC-5322 email + decrypted attachment
      assert.equal(smtpMock.captured.length, 1);
      const rawSmtp = smtpMock.captured[0].raw;
      assert.ok(smtpMock.captured[0].rcptTo.some((r) => r.includes('partner@gmail.com')));
      assert.ok(!smtpMock.captured[0].rcptTo.some((r) => r.includes('ducminh@ekotech.io.vn')));
      assert.ok(rawSmtp.includes(sentMail.message_id));
      assert.ok(rawSmtp.includes('hop-dong-ekotech.txt'));
      assert.ok(rawSmtp.includes(attPlain.toString('base64')));
    });

    await step('4. Signed Inbound Webhook delivers 2-way external reply onto exact same thread_id + idempotent dedup', async () => {
      const payload = {
        from_email: 'partner@gmail.com',
        from_name: 'Đối tác ABC',
        to_emails: ['minhanh@ekotech.io.vn'],
        subject: 'Re: Ký kết hợp đồng Q4 với Đối tác ngoài',
        body_text: 'Cảm ơn EkoTech, chúng tôi đã ký và phản hồi lại email này.',
        message_id: `<reply-${Date.now()}@gmail.com>`,
        in_reply_to: sentMail.message_id,
      };
      const rawJson = JSON.stringify(payload);

      // Reject unsigned / invalid signature
      const badRes = await fetch(`${BASE}/api/mail/inbound/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EkoMail-Signature': 'sha256=' + '0'.repeat(64) },
        body: rawJson,
      });
      assert.equal(badRes.status, 401);

      // Valid HMAC-SHA256 signature
      const validSig = 'sha256=' + crypto.createHmac('sha256', webhookSecret).update(rawJson).digest('hex');
      const okRes = await fetch(`${BASE}/api/mail/inbound/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EkoMail-Signature': validSig },
        body: rawJson,
      });
      assert.equal(okRes.status, 201);
      const okData = await okRes.json();
      assert.equal(okData.deduplicated, false);
      assert.equal(okData.thread_id, sentMail.thread_id);

      // Check Minh Anh inbox has inbound external message on same thread_id
      const maInbox = await admin.http.get('/api/mail?folder=inbox');
      const replyHit = maInbox.data.emails.find((e) => e.message_id === payload.message_id);
      assert.ok(replyHit);
      assert.equal(replyHit.thread_id, sentMail.thread_id);
      assert.equal(replyHit.direction, 'inbound_external');
      assert.ok(replyHit.labels.includes('Bên ngoài'));

      // Duplicate webhook with same message_id deduplicates cleanly
      const dupRes = await fetch(`${BASE}/api/mail/inbound/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EkoMail-Signature': validSig },
        body: rawJson,
      });
      assert.equal(dupRes.status, 200);
      const dupData = await dupRes.json();
      assert.equal(dupData.deduplicated, true);
    });

    await step('5. Outbox failure & manual Retry recovers cleanly when SMTP endpoint restores', async () => {
      // Point gateway at closed port temporarily
      const unusedPort = 59991;
      await admin.http.patch(`/api/admin/mail/accounts/${accountId}`, { smtp_port: unusedPort });

      const failSend = await admin.http.post('/api/mail', {
        to_emails: ['client@outside.com'],
        subject: 'Test Retry Queue',
        body: 'Kiểm thử hàng đợi retry outbox',
      });
      assert.equal(failSend.status, 201);
      assert.equal(failSend.data.delivery_status, 'failed');
      assert.ok(failSend.data.outbox_id);

      // Restore SMTP port & retry
      await admin.http.patch(`/api/admin/mail/accounts/${accountId}`, { smtp_port: smtpMock.port });
      const retryRes = await admin.http.post(`/api/mail/outbox/${failSend.data.outbox_id}/retry`, {});
      assert.equal(retryRes.status, 200);
      assert.equal(retryRes.data.ok, true);
      assert.equal(retryRes.data.status, 'sent');

      const outboxList = await admin.http.get('/api/mail/outbox');
      const outRow = outboxList.data.outbox.find((o) => o.id === failSend.data.outbox_id);
      assert.equal(outRow.status, 'sent');

      const sentList = await admin.http.get('/api/mail?folder=sent');
      const updatedMail = sentList.data.emails.find((e) => e.id === failSend.data.id);
      assert.equal(updatedMail.delivery_status, 'sent_external');
    });

    console.log(`\nPASS: ${passed}/5 P2 EkoMail 2-Way (Internal + SMTP/Outbox/Inbound Webhook) checks passed!`);
  } finally {
    proc.kill();
    await smtpMock.close();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
