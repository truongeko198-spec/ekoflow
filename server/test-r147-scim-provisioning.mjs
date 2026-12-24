import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TEST_PORT = 4594;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-scim-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow.db');
const DNS_FILE = path.join(TMP_ROOT, 'dns.json');
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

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

async function run() {
  fs.writeFileSync(DNS_FILE, '{}');
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DATA_ROOT: TMP_ROOT,
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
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

    for (const domain of ['acme-scim.test', 'ekotech.io.vn']) {
      const added = await call('POST', '/api/admin/sso/domains', { domain });
      const rec = added.data.domains.find((d) => d.domain === domain);
      const map = JSON.parse(fs.readFileSync(DNS_FILE, 'utf8'));
      map[domain] = [rec.txt_value];
      fs.writeFileSync(DNS_FILE, JSON.stringify(map));
      assert.equal((await call('POST', `/api/admin/sso/domains/${domain}/verify`)).status, 200);
    }

    let token = '';
    await step('admin creates a SCIM token that is shown once', async () => {
      const before = await call('GET', '/api/admin/scim');
      assert.equal(before.data.enabled, false);
      assert.ok(before.data.base_url.endsWith('/scim/v2'));
      const created = await call('POST', '/api/admin/scim/token');
      assert.equal(created.status, 201);
      token = created.data.token;
      assert.ok(token.startsWith('scim_'));
      const after = await call('GET', '/api/admin/scim');
      assert.equal(after.data.enabled, true);
      assert.equal(after.data.token, undefined);
    });

    const scim = (method, url, body, tok = token) =>
      fetch(`${BASE}/scim/v2${url}`, {
        method,
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/scim+json' },
        body: body ? JSON.stringify(body) : undefined,
      }).then(async (r) => ({ status: r.status, data: r.status === 204 ? null : await r.json(), type: r.headers.get('content-type') }));

    await step('requests without the right token are refused', async () => {
      const none = await scim('GET', '/Users', null, 'nope');
      assert.equal(none.status, 401);
      assert.ok(none.data.schemas[0].endsWith(':Error'));
      const cfg = await scim('GET', '/ServiceProviderConfig');
      assert.equal(cfg.status, 200);
      assert.equal(cfg.data.patch.supported, true);
      assert.ok(cfg.type.includes('application/scim+json'));
    });

    let newId = '';
    await step('the provider creates a user on a verified domain', async () => {
      const created = await scim('POST', '/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'Lan.Tran@acme-scim.test',
        externalId: 'entra-42',
        name: { givenName: 'Lan', familyName: 'Tran' },
        title: 'Kế toán',
        active: true,
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      newId = created.data.id;
      assert.equal(created.data.userName, 'lan.tran@acme-scim.test');
      assert.equal(created.data.externalId, 'entra-42');
      assert.equal(created.data.displayName, 'Lan Tran');
      assert.equal(created.data.active, true);

      const dup = await scim('POST', '/Users', { userName: 'lan.tran@acme-scim.test' });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.scimType, 'uniqueness');
      const outside = await scim('POST', '/Users', { userName: 'x@other.test' });
      assert.equal(outside.status, 400);
    });

    await step('filters and paging follow the SCIM shapes', async () => {
      const byName = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "LAN.TRAN@acme-scim.test"')}`);
      assert.equal(byName.data.totalResults, 1);
      assert.equal(byName.data.Resources[0].id, newId);
      const byExt = await scim('GET', `/Users?filter=${encodeURIComponent('externalId eq "entra-42"')}`);
      assert.equal(byExt.data.totalResults, 1);
      const page = await scim('GET', '/Users?startIndex=2&count=2');
      assert.equal(page.data.startIndex, 2);
      assert.equal(page.data.Resources.length, 2);
      assert.ok(page.data.totalResults >= 5);
      const bad = await scim('GET', `/Users?filter=${encodeURIComponent('title co "x"')}`);
      assert.equal(bad.status, 400);
      assert.equal(bad.data.scimType, 'invalidFilter');
    });

    await step('PATCH in the Entra style updates the profile and locks the account', async () => {
      const upd = await scim('PATCH', `/Users/${newId}`, {
        schemas: [PATCH_SCHEMA],
        Operations: [
          { op: 'Replace', path: 'displayName', value: 'Trần Thị Lan' },
          { op: 'Replace', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'Tài chính' },
        ],
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.data.displayName, 'Trần Thị Lan');
      assert.equal(upd.data['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'].department, 'Tài chính');

      const off = await scim('PATCH', `/Users/${newId}`, { schemas: [PATCH_SCHEMA], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
      assert.equal(off.data.active, false);
      const on = await scim('PATCH', `/Users/${newId}`, { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', value: { active: true } }] });
      assert.equal(on.data.active, true);
      const noSchema = await scim('PATCH', `/Users/${newId}`, { Operations: [] });
      assert.equal(noSchema.status, 400);
    });

    await step('PUT replaces attributes and email changes stay on verified domains', async () => {
      const put = await scim('PUT', `/Users/${newId}`, { userName: 'lan@acme-scim.test', displayName: 'Lan T', title: 'Trưởng nhóm', active: true });
      assert.equal(put.status, 200, JSON.stringify(put.data));
      assert.equal(put.data.userName, 'lan@acme-scim.test');
      assert.equal(put.data.title, 'Trưởng nhóm');
      const bad = await scim('PUT', `/Users/${newId}`, { userName: 'lan@other.test' });
      assert.equal(bad.status, 400);
    });

    await step('deactivating someone who belongs to another company only removes them here', async () => {
      const gh = await login('giahuy@ekotech.io.vn');
      const side = await fetch(`${BASE}/api/orgs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${gh.data.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Side Co' }),
      });
      assert.equal(side.status, 201);
      const found = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "giahuy@ekotech.io.vn"')}`);
      const ghId = found.data.Resources[0].id;
      const off = await scim('PATCH', `/Users/${ghId}`, { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] });
      assert.equal(off.status, 200);
      assert.equal(off.data.active, false);
      assert.equal((await scim('GET', `/Users/${ghId}`)).status, 404);
      assert.equal((await login('giahuy@ekotech.io.vn')).status, 200);
    });

    await step('DELETE locks an account that belongs to this company alone', async () => {
      const found = await scim('GET', `/Users?filter=${encodeURIComponent('userName eq "thaovy@ekotech.io.vn"')}`);
      const id = found.data.Resources[0].id;
      const del = await scim('DELETE', `/Users/${id}`);
      assert.equal(del.status, 204);
      assert.equal((await login('thaovy@ekotech.io.vn')).status, 401);
      assert.equal((await scim('GET', `/Users/${id}`)).data.active, false);
    });

    await step('revoking the token stops provisioning', async () => {
      const rotated = await call('POST', '/api/admin/scim/token');
      assert.equal((await scim('GET', '/Users')).status, 401);
      assert.equal((await scim('GET', '/Users', null, rotated.data.token)).status, 200);
      await call('DELETE', '/api/admin/scim/token');
      assert.equal((await scim('GET', '/Users', null, rotated.data.token)).status, 401);
    });

    console.log('\nALL R147 SCIM PROVISIONING CHECKS PASSED!');
  } finally {
    proc.kill();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
