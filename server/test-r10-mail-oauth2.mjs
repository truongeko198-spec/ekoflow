import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const TEST_PORT = 3975;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-r10-oauth2-${Date.now()}.db`);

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

function startMockOAuthIdp() {
  const tokenCalls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      if (url.pathname === '/google/token' && req.method === 'POST') {
        const params = new URLSearchParams(raw);
        const grantType = params.get('grant_type');
        tokenCalls.push({ provider: 'google', grantType, params: Object.fromEntries(params.entries()) });
        if (grantType === 'authorization_code') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'goog-initial-access-tok',
              refresh_token: 'goog-refresh-tok-secret',
              expires_in: 3600,
              token_type: 'Bearer',
              scope: 'openid email profile https://mail.google.com/',
            }),
          );
          return;
        }
        if (grantType === 'refresh_token' && params.get('refresh_token') === 'goog-refresh-tok-secret') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: 'goog-refreshed-bearer-tok-999',
              expires_in: 3600,
              token_type: 'Bearer',
            }),
          );
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }

      if (url.pathname === '/google/userinfo' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ email: 'thaovy.oauth@gmail.com', name: 'Thảo Vy Google' }));
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        base: `http://127.0.0.1:${port}`,
        tokenCalls,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function startMockXoauthSmtpServer() {
  const captured = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let current = { xoauthDecoded: '', mailFrom: '', rcptTo: [], raw: '' };

    socket.write('220 ekoflow-xoauth2-smtp ESMTP Ready\r\n');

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
          current = { xoauthDecoded: '', mailFrom: '', rcptTo: [], raw: '' };
          socket.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }

        const nlIdx = buffer.indexOf('\r\n');
        if (nlIdx < 0) break;
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO')) {
          socket.write('250-ekoflow-xoauth2-smtp\r\n250-SIZE 20971520\r\n250-AUTH XOAUTH2 PLAIN\r\n250 OK\r\n');
        } else if (upper.startsWith('AUTH XOAUTH2 ')) {
          const b64 = line.slice(13).trim();
          current.xoauthDecoded = Buffer.from(b64, 'base64').toString('utf8');
          socket.write('235 2.7.0 XOAUTH2 Authentication successful\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          current.mailFrom = line.slice(10).trim();
          socket.write('250 2.1.0 Ok\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          current.rcptTo.push(line.slice(8).trim());
          socket.write('250 2.1.5 Ok\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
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
    put: (u, b = {}) => call('PUT', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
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
  const idp = await startMockOAuthIdp();
  const smtp = await startMockXoauthSmtpServer();

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_ALLOW_PRIVATE_MAIL_HOST: '1',
      EKOFLOW_GOOGLE_OAUTH_TOKEN_URL: `${idp.base}/google/token`,
      EKOFLOW_GOOGLE_USERINFO_URL: `${idp.base}/google/userinfo`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const peer = await login('thaovy@ekotech.io.vn');

    let oauthState = '';
    let browserCookie = '';
    let oauthAccountId = '';

    await step('1. Admin configures Google & Microsoft OAuth2 apps (ekov1: encrypted secret, no leak)', async () => {
      const saveG = await admin.http.put('/api/admin/mail/oauth-apps/google', {
        client_id: 'goog-client-123',
        client_secret: 'goog-secret-top-secret',
        enabled: true,
      });
      assert.equal(saveG.status, 200);
      assert.equal(saveG.data.app.configured, true);
      assert.equal(saveG.data.app.client_secret, undefined);

      const saveM = await admin.http.put('/api/admin/mail/oauth-apps/microsoft', {
        client_id: 'ms-client-456',
        client_secret: 'ms-secret-top-secret',
        tenant_id: 'common',
        enabled: true,
      });
      assert.equal(saveM.status, 200);
      assert.equal(saveM.data.app.configured, true);

      const pub = await peer.http.get('/api/mail/oauth/status');
      assert.equal(pub.status, 200);
      assert.equal(pub.data.providers.google.configured, true);
      assert.equal(pub.data.providers.microsoft.configured, true);
      assert.equal(pub.data.providers.google.client_secret, undefined);

      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb.prepare("SELECT client_secret_enc FROM mail_oauth_apps WHERE provider = 'google'").get();
        assert.ok(String(row.client_secret_enc).startsWith('ekov1:'));
      } finally {
        roDb.close();
      }
    });

    await step('2. Non-admin Peer blocked (403) from Admin OAuth config; callback refused without the start browser cookie; user starts PKCE flow', async () => {
      const blocked = await peer.http.put('/api/admin/mail/oauth-apps/google', {
        client_id: 'evil',
        client_secret: 'evil',
      });
      assert.equal(blocked.status, 403);

      // A start from someone else's browser: its consent link must not link a mailbox
      // when finished in a browser that lacks the start's one-time cookie.
      const foreign = await peer.http.post('/api/mail/oauth/start', { provider: 'google' });
      assert.equal(foreign.status, 200);
      assert.equal(foreign.data.binder, undefined, 'binder must not be in the JSON body');
      const noCookie = await fetch(
        `${BASE}/api/mail/oauth/callback?state=${encodeURIComponent(foreign.data.state)}&code=auth-code-777`,
      );
      assert.equal(noCookie.status, 400);
      assert.ok((await noCookie.text()).includes('trình duyệt'));
      const afterForeign = await peer.http.get('/api/mail/accounts');
      assert.ok(!afterForeign.data.accounts.some((a) => a.email_address === 'thaovy.oauth@gmail.com'));

      const rawStart = await fetch(`${BASE}/api/mail/oauth/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${peer.token}` },
        body: JSON.stringify({ provider: 'google', color: '#0E9F6E', is_default: true }),
      });
      const startRes = { status: rawStart.status, data: await rawStart.json() };
      assert.equal(startRes.status, 200);
      const setCookie = rawStart.headers.getSetCookie ? rawStart.headers.getSetCookie() : [rawStart.headers.get('set-cookie') || ''];
      const binderCookie = setCookie.find((c) => c.startsWith('ekf_mo_')) || '';
      assert.ok(binderCookie.includes('HttpOnly'), 'binder cookie is HttpOnly');
      browserCookie = binderCookie.split(';')[0];
      assert.ok(startRes.data.state);
      assert.ok(startRes.data.auth_url.includes('code_challenge_method=S256'));
      assert.ok(startRes.data.auth_url.includes('client_id=goog-client-123'));
      oauthState = startRes.data.state;
    });

    await step('3. Callback exchanges code, stores ekov1: tokens, verifies mailbox & blocks state replay', async () => {
      const cbRes = await fetch(
        `${BASE}/api/mail/oauth/callback?state=${encodeURIComponent(oauthState)}&code=auth-code-777`,
        { headers: { Cookie: browserCookie } },
      );
      assert.equal(cbRes.status, 200);
      const html = await cbRes.text();
      assert.ok(html.includes('ekoflow:mail-oauth-complete'));
      assert.ok(html.includes('thaovy.oauth@gmail.com'));

      // Replay must be rejected (400)
      const replay = await fetch(
        `${BASE}/api/mail/oauth/callback?state=${encodeURIComponent(oauthState)}&code=auth-code-777`,
        { headers: { Cookie: browserCookie } },
      );
      assert.equal(replay.status, 400);

      // Verify personal OAuth2 account created for peer
      const accs = await peer.http.get('/api/mail/accounts');
      assert.equal(accs.status, 200);
      const oa = accs.data.accounts.find((a) => a.email_address === 'thaovy.oauth@gmail.com');
      assert.ok(oa);
      oauthAccountId = oa.id;
      assert.equal(oa.auth_type, 'oauth2');
      assert.equal(oa.oauth_provider, 'google');
      assert.equal(oa.status, 'verified');
      assert.equal(oa.has_oauth_token, true);
      assert.equal(oa.oauth_access_token_enc, undefined);

      // Verify SQLite encrypted tokens
      const roDb = new DatabaseSync(TMP_DB, { readOnly: true });
      try {
        const row = roDb
          .prepare('SELECT oauth_access_token_enc, oauth_refresh_token_enc FROM mail_accounts WHERE id = ?')
          .get(oauthAccountId);
        assert.ok(String(row.oauth_access_token_enc).startsWith('ekov1:'));
        assert.ok(String(row.oauth_refresh_token_enc).startsWith('ekov1:'));
      } finally {
        roDb.close();
      }
    });

    await step('4. Expired token auto-refreshes & authenticates mock SMTP via AUTH XOAUTH2 Bearer token', async () => {
      // Point OAuth2 account SMTP at our local mock XOAUTH2 SMTP server & expire access token
      const patchRes = await peer.http.patch(`/api/mail/accounts/${oauthAccountId}`, {
        smtp_host: '127.0.0.1',
        smtp_port: smtp.port,
        smtp_secure: false,
        imap_host: '',
      });
      assert.equal(patchRes.status, 200);

      const rwDb = new DatabaseSync(TMP_DB);
      try {
        const expiredIso = new Date(Date.now() - 120_000).toISOString();
        rwDb.prepare('UPDATE mail_accounts SET oauth_expires_at = ? WHERE id = ?').run(expiredIso, oauthAccountId);
      } finally {
        rwDb.close();
      }

      const sendRes = await peer.http.post('/api/mail', {
        to_emails: ['external-client@example.com'],
        subject: 'XOAUTH2 Auto-Refresh Test',
        body: 'Sent via refreshed OAuth2 Bearer token!',
        sender_account_id: oauthAccountId,
      });
      assert.equal(sendRes.status, 201);
      assert.equal(sendRes.data.delivery_status, 'sent_external');

      // Confirm IdP received refresh_token grant and Mock SMTP received XOAUTH2 with newly refreshed token
      assert.ok(idp.tokenCalls.some((c) => c.grantType === 'refresh_token'));
      assert.equal(smtp.captured.length, 1);
      assert.ok(smtp.captured[0].xoauthDecoded.includes('user=thaovy.oauth@gmail.com'));
      assert.ok(smtp.captured[0].xoauthDecoded.includes('auth=Bearer goog-refreshed-bearer-tok-999'));
      assert.ok(smtp.captured[0].raw.includes('XOAUTH2 Auto-Refresh Test'));
    });

    console.log(`\nPASS: test-r10-mail-oauth2 (${passed}/4 steps passed)\n`);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    await idp.close();
    await smtp.close();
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
