import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// R115: an invitation made out to an email, and a company that lets in everyone on its email
// domain, only apply once the account has proved it owns that email. Before, registering with
// someone else's address (no mailbox needed) joined their company with the invited role.

const TEST_PORT = 4036;
const MAIL_PORT = 4037;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r115-verify-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');
const INVITED = 'r115.invited@r115-mail.test';
const DOMAIN = 'r115corp.test';

let passed = 0;
const TOTAL = 5;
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

// Stands in for the mail provider and keeps the codes it was asked to send.
const sent = [];
const mailServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const m = String(body.text || '').match(/\b(\d{6})\b/);
    sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, code: m ? m[1] : null });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `mock-${sent.length}` }));
  });
});
const lastCodeFor = (to) => [...sent].reverse().find((s) => s.to === to)?.code || null;

async function waitForHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start');
}

function makeClient(token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${BASE}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return { get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), patch: (u, b = {}) => call('PATCH', u, b) };
}

async function register(email, name) {
  const r = await makeClient().post('/api/auth/register', { name, email, password: 'Password!123' });
  assert.equal(r.status, 201, `register ${email}: ${JSON.stringify(r.data)}`);
  return { ...r.data, client: makeClient(r.data.token) };
}

function startServer() {
  const env = {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    RESEND_API_KEY: 're_mock_r115',
    RESEND_API_BASE_URL: `http://127.0.0.1:${MAIL_PORT}`,
    SMTP_HOST: '',
  };
  const proc = spawn(process.execPath, ['server/index.mjs'], { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  return proc;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  await new Promise((r) => mailServer.listen(MAIL_PORT, '127.0.0.1', r));
  const proc = startServer();
  try {
    await waitForHealth();
    const adminLogin = await makeClient().post('/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.data));
    const admin = makeClient(adminLogin.data.token);
    const invite = await admin.post('/api/admin/invites', { email: INVITED, role_key: 'manager' });
    assert.equal(invite.status, 201, JSON.stringify(invite.data));
    const domains = await admin.patch('/api/admin/organization', { allowed_domains: [DOMAIN], domain_join_mode: 'auto' });
    assert.equal(domains.status, 200, JSON.stringify(domains.data));

    let squatter;
    await step('1. Registering with an invited email (no proof) does not join the company', async () => {
      squatter = await register(INVITED, 'Người lạ');
      assert.equal(squatter.needs_onboarding, true, JSON.stringify(squatter));
      assert.equal(squatter.onboarding_state, 'verify_email');
      assert.ok(!squatter.user.active_org_id, 'must not be placed in the inviting company');
      assert.equal(squatter.user.email_verified, false);
    });

    await step('2. Unverified, the invitation is neither listed, accepted, nor usable by its code', async () => {
      const mine = await squatter.client.get('/api/orgs/invites/mine');
      assert.equal(mine.status, 200);
      assert.equal(mine.data.length, 0, 'an unverified account must not see the invitation');
      const acc = await squatter.client.post(`/api/orgs/invites/${invite.data.id}/accept`);
      assert.equal(acc.status, 403, JSON.stringify(acc.data));
      assert.equal(acc.data.code, 'EMAIL_NOT_VERIFIED');
      const byCode = await squatter.client.post('/api/orgs/join', { org_code: invite.data.code, invite_code: invite.data.code });
      assert.equal(byCode.status, 403, JSON.stringify(byCode.data));
      assert.equal(byCode.data.code, 'EMAIL_NOT_VERIFIED');
    });

    await step('3. An unproven address on an auto-join domain neither joins nor files a join request', async () => {
      const d = await register(`anyone@${DOMAIN}`, 'Ai đó');
      assert.equal(d.needs_onboarding, true, JSON.stringify(d));
      assert.equal(d.onboarding_state, 'verify_email');
      const reqs = await admin.get('/api/admin/join-requests');
      assert.ok(!JSON.stringify(reqs.data).includes(`anyone@${DOMAIN}`), 'no join request on an unproven address');
    });

    await step('4. A wrong code is refused and does not verify', async () => {
      const r = await squatter.client.post('/api/auth/verify-email/request');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const real = lastCodeFor(INVITED);
      assert.match(String(real), /^\d{6}$/, 'a code should have been mailed');
      const wrong = real === '111111' ? '222222' : '111111';
      const bad = await squatter.client.post('/api/auth/verify-email/confirm', { code: wrong });
      assert.equal(bad.status, 400, JSON.stringify(bad.data));
      assert.equal((await squatter.client.get('/api/orgs/invites/mine')).data.length, 0);
    });

    await step('5. The real owner types the mailed code: email verified and placed in the inviting company', async () => {
      const code = lastCodeFor(INVITED);
      const ok = await squatter.client.post('/api/auth/verify-email/confirm', { code });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.user.email_verified, true);
      assert.equal(ok.data.needs_onboarding, false, JSON.stringify(ok.data));
      assert.equal(ok.data.user.active_org_id, 'org-ekotech');
      assert.equal(ok.data.user.role_key, 'manager');
    });
  } finally {
    proc.kill();
    mailServer.close();
    await sleep(300);
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {}
  }
  console.log(`R115 org join needs a verified email: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) {
    console.error(proc.errText.slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
