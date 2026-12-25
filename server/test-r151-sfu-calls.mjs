import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createLivekitToken, livekitClientUrl } from './utils/livekitToken.mjs';

// R151: calls above 5 people go through a self-hosted LiveKit SFU. Without one the mesh cap
// of 5 stays; with one the plan's limit applies and only participants get a room token.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_KEY = 'r151-key';
const API_SECRET = 'r151-secret-0123456789abcdef0123456789abcdef';

let passed = 0;
const TOTAL = 6;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decodeJwt(token) {
  const [head, body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', API_SECRET).update(`${head}.${body}`).digest('base64url');
  return {
    header: JSON.parse(Buffer.from(head, 'base64url').toString()),
    payload: JSON.parse(Buffer.from(body, 'base64url').toString()),
    signatureOk: sig === expected,
  };
}

function startServer(port, withSfu) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r151-'));
  const dbPath = path.join(root, 'data', 'ekoflow-v2.db');
  const env = { ...process.env, PORT: String(port), EKOFLOW_DATA_ROOT: root, EKOFLOW_DB_PATH: dbPath, EKOFLOW_DISABLE_RATE_LIMIT: '1' };
  delete env.EKOFLOW_LIVEKIT_URL;
  delete env.EKOFLOW_LIVEKIT_API_KEY;
  delete env.EKOFLOW_LIVEKIT_API_SECRET;
  if (withSfu) {
    env.EKOFLOW_LIVEKIT_URL = 'https://sfu.example.test/sfu';
    env.EKOFLOW_LIVEKIT_API_KEY = API_KEY;
    env.EKOFLOW_LIVEKIT_API_SECRET = API_SECRET;
  }
  const proc = spawn(process.execPath, ['server/index.mjs'], { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.errText = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => (proc.errText += d.toString()));
  const base = `http://127.0.0.1:${port}`;
  const call = (token) => async (method, url, body) => {
    const r = await fetch(`${base}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const client = (token) => {
    const c = call(token);
    return { get: (u) => c('GET', u), post: (u, b = {}) => c('POST', u, b) };
  };
  return {
    proc,
    root,
    dbPath,
    async ready() {
      for (let i = 0; i < 120; i++) {
        try {
          if ((await fetch(`${base}/api/health`)).ok) return;
        } catch {}
        await sleep(250);
      }
      throw new Error(`server ${port} failed to start: ${proc.errText.slice(-1500)}`);
    },
    client,
    async stop() {
      proc.kill();
      await sleep(300);
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {}
    },
  };
}

async function signIn(srv, email) {
  const r = await srv.client().post('/api/auth/login', { email, password: '123456' });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return { http: srv.client(r.data.token), user: r.data.user };
}

function setPlan(dbPath, orgId, plan) {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare('UPDATE organizations SET plan = ? WHERE id = ?').run(plan, orgId);
  } finally {
    db.close();
  }
}

async function run() {
  await step('1. Token helper signs LiveKit claims with HS256 and maps the URL scheme', async () => {
    const token = createLivekitToken({ apiKey: API_KEY, apiSecret: API_SECRET, identity: 'u-1', name: 'A', room: 'org--h1', ttlSeconds: 600 });
    const { header, payload, signatureOk } = decodeJwt(token);
    assert.equal(header.alg, 'HS256');
    assert.ok(signatureOk);
    assert.equal(payload.iss, API_KEY);
    assert.equal(payload.sub, 'u-1');
    assert.equal(payload.video.room, 'org--h1');
    assert.equal(payload.video.roomJoin, true);
    assert.ok(payload.exp - payload.nbf <= 610 + 10);
    assert.equal(livekitClientUrl('https://sfu.example.test/sfu'), 'wss://sfu.example.test/sfu');
    assert.equal(livekitClientUrl('http://10.0.0.2:7880'), 'ws://10.0.0.2:7880');
  });

  const mesh = startServer(4151, false);
  try {
    await mesh.ready();
    setPlan(mesh.dbPath, 'org-ekotech', 'enterprise');
    const host = await signIn(mesh, 'minhanh@ekotech.io.vn');

    await step('2. Without an SFU the call stays capped at 5 and no room token is issued', async () => {
      const cfg = await host.http.get('/api/rtc/config');
      assert.equal(cfg.status, 200);
      assert.equal(Boolean(cfg.data.sfu_enabled), false);
      const start = await host.http.post('/api/huddles/start', { title: 'R151 mesh' });
      assert.equal(start.status, 201, JSON.stringify(start.data).slice(0, 300));
      assert.equal(Number(start.data.max_participants), 5);
      const usage = await host.http.get('/api/calls/usage');
      assert.equal(usage.data.max_participants, 5);
      assert.equal(usage.data.plan_max_participants, 50);
      const tok = await host.http.post(`/api/huddles/${start.data.id}/sfu-token`);
      assert.equal(tok.status, 409, JSON.stringify(tok.data));
      assert.equal(tok.data.code, 'SFU_NOT_CONFIGURED');
      await host.http.post(`/api/huddles/${start.data.id}/end`, {});
    });
  } finally {
    await mesh.stop();
  }

  const sfu = startServer(4152, true);
  try {
    await sfu.ready();
    setPlan(sfu.dbPath, 'org-ekotech', 'enterprise');
    const host = await signIn(sfu, 'minhanh@ekotech.io.vn');
    const guest = await signIn(sfu, 'ducminh@ekotech.io.vn');
    let huddle;

    await step('3. With an SFU the client config advertises it and the plan limit applies', async () => {
      const cfg = await host.http.get('/api/rtc/config');
      assert.equal(cfg.data.sfu_enabled, true);
      assert.equal(cfg.data.sfu_url, 'wss://sfu.example.test/sfu');
      const start = await host.http.post('/api/huddles/start', { title: 'R151 SFU' });
      assert.equal(start.status, 201, JSON.stringify(start.data).slice(0, 300));
      assert.equal(Number(start.data.max_participants), 50);
      assert.equal((await host.http.get('/api/calls/usage')).data.max_participants, 50);
      huddle = start.data;
    });

    await step('4. A member who has not joined the call gets no room token', async () => {
      const tok = await guest.http.post(`/api/huddles/${huddle.id}/sfu-token`);
      assert.equal(tok.status, 403, JSON.stringify(tok.data));
      assert.equal(tok.data.code, 'NOT_IN_CALL');
    });

    await step('5. Participants get a signed token scoped to this call and to themselves', async () => {
      const join = await guest.http.post(`/api/huddles/${huddle.id}/join`);
      assert.equal(join.status, 200, JSON.stringify(join.data).slice(0, 300));
      const tok = await guest.http.post(`/api/huddles/${huddle.id}/sfu-token`);
      assert.equal(tok.status, 200, JSON.stringify(tok.data));
      assert.equal(tok.data.url, 'wss://sfu.example.test/sfu');
      const { payload, signatureOk } = decodeJwt(tok.data.token);
      assert.ok(signatureOk, 'token must be signed with the configured secret');
      assert.equal(payload.sub, guest.user.id);
      assert.equal(payload.video.room, `org-ekotech--${huddle.id}`);
      assert.equal(tok.data.room, payload.video.room);
      const expiresAt = Math.floor(new Date(huddle.expires_at).getTime() / 1000);
      assert.ok(payload.exp <= expiresAt + 120, 'token must not outlive the call');
    });

    await step('6. An ended call issues no more tokens', async () => {
      assert.equal((await host.http.post(`/api/huddles/${huddle.id}/end`, {})).status, 200);
      const tok = await host.http.post(`/api/huddles/${huddle.id}/sfu-token`);
      assert.ok([404, 410].includes(tok.status), JSON.stringify(tok.data));
    });
  } finally {
    if (passed !== TOTAL) console.error(sfu.proc.errText.slice(-2000));
    await sfu.stop();
  }

  console.log(`R151 SFU calls: ${passed}/${TOTAL} passed`);
  if (passed !== TOTAL) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
