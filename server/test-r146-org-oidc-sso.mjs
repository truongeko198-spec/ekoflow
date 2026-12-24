import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 4592;
const IDP_PORT = 4593;
const BASE = `http://localhost:${TEST_PORT}`;
const ISSUER = `http://127.0.0.1:${IDP_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-sso-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');
const DNS_FILE = path.join(TMP_ROOT, 'dns.json');
const CLIENT_ID = 'ekoflow-test-client';
const CLIENT_SECRET = 'idp-secret-value';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const rogueKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };

const idp = { claims: {}, signWith: privateKey, pending: new Map() };

function signJwt(payload, key) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function startIdp() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, ISSUER);
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/authorize') {
      const code = crypto.randomBytes(8).toString('hex');
      idp.pending.set(code, {
        nonce: url.searchParams.get('nonce'),
        challenge: url.searchParams.get('code_challenge'),
        clientId: url.searchParams.get('client_id'),
      });
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
        if (auth !== `${CLIENT_ID}:${CLIENT_SECRET}`) return json(401, { error: 'invalid_client' });
        const p = idp.pending.get(form.get('code'));
        if (!p) return json(400, { error: 'invalid_grant' });
        idp.pending.delete(form.get('code'));
        const challenge = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
        if (challenge !== p.challenge) return json(400, { error: 'invalid_grant' });
        const now = Math.floor(Date.now() / 1000);
        const idToken = signJwt(
          { iss: ISSUER, aud: CLIENT_ID, iat: now, exp: now + 300, nonce: p.nonce, ...idp.claims },
          idp.signWith,
        );
        return json(200, { access_token: 'x', token_type: 'Bearer', id_token: idToken });
      });
      return;
    }
    json(404, {});
  });
  return new Promise((resolve) => server.listen(IDP_PORT, '127.0.0.1', () => resolve(server)));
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

function cookieFrom(res) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return all.map((c) => c.split(';')[0]).filter((c) => c && !c.endsWith('=')).join('; ');
}

// Runs the browser side of a sign-in and returns where the callback sent the browser.
async function browserSso(email) {
  const start = await fetch(`${BASE}/api/auth/sso/start?email=${encodeURIComponent(email)}&return=/home`, { redirect: 'manual' });
  assert.equal(start.status, 302, await start.text().catch(() => ''));
  const stateCookie = cookieFrom(start);
  const authorize = await fetch(start.headers.get('location'), { redirect: 'manual' });
  assert.equal(authorize.status, 302);
  const callback = await fetch(authorize.headers.get('location'), { redirect: 'manual', headers: { Cookie: stateCookie } });
  return { status: callback.status, location: callback.headers.get('location') || '', body: callback.status === 302 ? null : await callback.json() };
}

async function run() {
  const idpServer = await startIdp();
  fs.writeFileSync(DNS_FILE, '{}');
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
      EKOFLOW_ALLOW_PRIVATE_OIDC: '1',
      EKOFLOW_SSO_DNS_OVERRIDE_FILE: DNS_FILE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const login = (email, password = '123456') =>
      fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }).then(async (r) => ({ status: r.status, data: await r.json() }));
    const admin = await login('minhanh@ekotech.io.vn');
    const hdr = { Authorization: `Bearer ${admin.data.token}`, 'Content-Type': 'application/json' };
    const call = (method, url, body) =>
      fetch(`${BASE}${url}`, { method, headers: hdr, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({
        status: r.status,
        data: await r.json(),
      }));

    let txtValue = '';
    await step('admin cannot switch SSO on before a domain is verified', async () => {
      const early = await call('PUT', '/api/admin/sso', { issuer: ISSUER, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, enabled: true });
      assert.equal(early.status, 400);
      assert.equal(early.data.code, 'SSO_DOMAIN_REQUIRED');
      const added = await call('POST', '/api/admin/sso/domains', { domain: '@Acme-SSO.test' });
      assert.equal(added.status, 201);
      const d = added.data.domains.find((x) => x.domain === 'acme-sso.test');
      assert.equal(d.verified, false);
      txtValue = d.txt_value;
      assert.ok(txtValue.startsWith('ekoflow-verify='));
    });

    await step('domain verification needs the TXT record', async () => {
      const missing = await call('POST', '/api/admin/sso/domains/acme-sso.test/verify');
      assert.equal(missing.status, 400);
      assert.equal(missing.data.code, 'SSO_DOMAIN_TXT_MISSING');
      fs.writeFileSync(DNS_FILE, JSON.stringify({ 'acme-sso.test': ['v=spf1 -all', txtValue] }));
      const ok = await call('POST', '/api/admin/sso/domains/acme-sso.test/verify');
      assert.equal(ok.status, 200);
      assert.equal(ok.data.domains[0].verified, true);
    });

    await step('saving the config checks the provider and never returns the secret', async () => {
      const bad = await call('PUT', '/api/admin/sso', { issuer: 'ftp://idp.example', client_id: CLIENT_ID });
      assert.equal(bad.status, 400);
      const saved = await call('PUT', '/api/admin/sso', {
        issuer: `${ISSUER}/`,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        enabled: true,
        default_role: 'member',
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(saved.data.config.issuer, ISSUER);
      assert.equal(saved.data.config.has_secret, true);
      assert.ok(!JSON.stringify(saved.data).includes(CLIENT_SECRET));
      assert.ok(saved.data.redirect_uri.endsWith('/api/auth/sso/callback'));
      const role = await call('PUT', '/api/admin/sso', { default_role: 'admin' });
      assert.equal(role.status, 400);
    });

    await step('lookup only reports verified, enabled domains', async () => {
      const yes = await fetch(`${BASE}/api/auth/sso/lookup?email=new.hire@acme-sso.test`).then((r) => r.json());
      assert.equal(yes.sso, true);
      const no = await fetch(`${BASE}/api/auth/sso/lookup?email=someone@other.test`).then((r) => r.json());
      assert.equal(no.sso, false);
    });

    await step('a new employee signs in through the provider and joins the company', async () => {
      idp.claims = { sub: 'emp-001', email: 'New.Hire@acme-sso.test', email_verified: true, name: 'New Hire' };
      const flow = await browserSso('new.hire@acme-sso.test');
      assert.equal(flow.status, 302);
      assert.ok(flow.location.startsWith('/home#auth_code='), flow.location);
      const code = decodeURIComponent(flow.location.split('auth_code=')[1]);
      const ex = await fetch(`${BASE}/api/auth/exchange-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }).then((r) => r.json());
      assert.ok(ex.token);
      const me = await fetch(`${BASE}/api/auth/me`, { headers: { Authorization: `Bearer ${ex.token}` } }).then((r) => r.json());
      const u = me.user || me;
      assert.equal(u.email, 'new.hire@acme-sso.test');
      assert.equal(u.active_org_id, 'org-ekotech');
      assert.equal(u.role_key, 'member');

      const again = await browserSso('new.hire@acme-sso.test');
      assert.ok(again.location.includes('auth_code='));
    });

    await step('the provider cannot vouch for emails outside the verified domains', async () => {
      idp.claims = { sub: 'emp-evil', email: 'ceo@other.test', email_verified: true };
      const flow = await browserSso('new.hire@acme-sso.test');
      assert.ok(flow.location.endsWith('#auth_error=SSO_EMAIL_DOMAIN_MISMATCH'), flow.location);
    });

    await step('tokens signed with another key are rejected', async () => {
      idp.claims = { sub: 'emp-002', email: 'x@acme-sso.test', email_verified: true };
      idp.signWith = rogueKey;
      const flow = await browserSso('x@acme-sso.test');
      idp.signWith = privateKey;
      assert.ok(flow.location.endsWith('#auth_error=SSO_INVALID_TOKEN'), flow.location);
    });

    await step('a callback without the browser state cookie is refused', async () => {
      const start = await fetch(`${BASE}/api/auth/sso/start?email=new.hire@acme-sso.test`, { redirect: 'manual' });
      const authorize = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const cb = await fetch(authorize.headers.get('location'), { redirect: 'manual' });
      assert.equal(cb.status, 400);
      assert.equal((await cb.json()).code, 'OAUTH_INVALID_STATE');
    });

    const giahuy = await login('giahuy@ekotech.io.vn');
    const ghHdr = { Authorization: `Bearer ${giahuy.data.token}`, 'Content-Type': 'application/json' };
    const org2 = await fetch(`${BASE}/api/orgs`, { method: 'POST', headers: ghHdr, body: JSON.stringify({ name: 'Side Company' }) });
    assert.equal(org2.status, 201);

    await step('enforced SSO blocks password sign-in for accounts in this company only', async () => {
      const add = await call('POST', '/api/admin/sso/domains', { domain: 'ekotech.io.vn' });
      const rec = add.data.domains.find((x) => x.domain === 'ekotech.io.vn');
      fs.writeFileSync(DNS_FILE, JSON.stringify({ 'acme-sso.test': [txtValue], 'ekotech.io.vn': [rec.txt_value] }));
      assert.equal((await call('POST', '/api/admin/sso/domains/ekotech.io.vn/verify')).status, 200);
      assert.equal((await call('PUT', '/api/admin/sso', { enforce: true })).status, 200);

      const blocked = await login('thaovy@ekotech.io.vn');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.data.code, 'SSO_REQUIRED');
      const wrongPassword = await login('thaovy@ekotech.io.vn', 'nope');
      assert.equal(wrongPassword.status, 401);

      const multiCompany = await login('giahuy@ekotech.io.vn');
      assert.equal(multiCompany.status, 200);
    });

    await step('accounts that also belong to another company cannot use SSO', async () => {
      idp.claims = { sub: 'emp-gh', email: 'giahuy@ekotech.io.vn', email_verified: true };
      const flow = await browserSso('giahuy@ekotech.io.vn');
      assert.ok(flow.location.endsWith('#auth_error=SSO_ACCOUNT_IN_OTHER_ORG'), flow.location);
    });

    await step('removing the last verified domain switches SSO off', async () => {
      await call('DELETE', '/api/admin/sso/domains/ekotech.io.vn');
      const last = await call('DELETE', '/api/admin/sso/domains/acme-sso.test');
      assert.equal(last.data.config.enabled, false);
      assert.equal(last.data.config.enforce, false);
      assert.equal((await login('thaovy@ekotech.io.vn')).status, 200);
    });

    console.log('\nALL R146 ORG OIDC SSO CHECKS PASSED!');
  } finally {
    proc.kill();
    idpServer.close();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
