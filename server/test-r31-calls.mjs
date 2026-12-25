import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const desktopHelpers = require(path.join(ROOT_DIR, 'desktop', 'desktopHelpers.cjs'));

const GB = 1024 * 1024 * 1024;
const FIVE_GB = 5 * GB;

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}:`, err?.stack || err);
  }
}

function makeClient(baseUrl, extraHeaders = {}) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    getToken() {
      return token;
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json', ...extraHeaders };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { status: resp.status, data, text };
    },
  };
}

function startMockCloudflareTurn() {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url?.includes('/credentials/generate-ice-servers')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          iceServers: [
            {
              urls: ['turn:turn.cloudflare.com:3478?transport=udp'],
              username: 'cf-turn-user-mock',
              credential: 'cf-turn-pass-mock',
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function connectWs(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const idx = waiters.findIndex((w) => w.pred(msg));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else {
          inbox.push(msg);
        }
      } catch {}
    });
    ws.on('open', () => {
      resolve({
        ws,
        send: (type, payload) => ws.send(JSON.stringify({ type, payload })),
        waitFor: (pred, timeoutMs = 4000) => {
          const idx = inbox.findIndex(pred);
          if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`WS timeout (${timeoutMs}ms)`)), timeoutMs);
            waiters.push({ pred, resolve: res, reject: rej, timer });
          });
        },
        close: () => new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r() : (ws.once('close', r), ws.close()))),
      });
    });
    ws.on('error', reject);
  });
}

async function waitForHealth(proc, baseUrl, getErr) {
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early (${proc.exitCode}): ${getErr?.() || ''}`);
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for health at ${baseUrl}: ${getErr?.() || ''}`);
}

function stopProc(proc) {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', () => resolve());
    try {
      proc.kill('SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
      resolve();
    }, 2000);
  });
}

async function run() {
  console.log('\n=== R31 Lượt A Calls & Electron Verification ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r31-calls-'));
  const mockTurn = await startMockCloudflareTurn();
  let serverProc = null;

  try {
    await test('Unit: Electron media & screen permissions enforce exact configured server origin', async () => {
      const allowedOrigin = 'https://app.ekotech.io.vn';
      assert.equal(
        desktopHelpers.isMediaPermissionAllowed({
          permission: 'media',
          requestingOrigin: 'https://app.ekotech.io.vn/calls',
          allowedOrigin,
          appPermissions: { camera: 'granted', microphone: 'granted' },
          details: { mediaTypes: ['audio', 'video'] },
        }),
        true,
      );
      assert.equal(
        desktopHelpers.isMediaPermissionAllowed({
          permission: 'media',
          requestingOrigin: 'https://evil.example.com/calls',
          allowedOrigin,
          appPermissions: { camera: 'granted', microphone: 'granted' },
          details: { mediaTypes: ['audio', 'video'] },
        }),
        false,
      );
      assert.equal(
        desktopHelpers.isDisplayCaptureAllowed({
          requestingOrigin: 'https://app.ekotech.io.vn/',
          allowedOrigin,
          screenPermission: 'granted',
        }),
        true,
      );
      assert.equal(
        desktopHelpers.isDisplayCaptureAllowed({
          requestingOrigin: 'https://app.ekotech.io.vn/',
          allowedOrigin,
          screenPermission: 'denied',
        }),
        false,
      );
      assert.equal(
        desktopHelpers.isDisplayCaptureAllowed({
          requestingOrigin: 'http://localhost:3840/',
          allowedOrigin,
          screenPermission: 'granted',
        }),
        false,
      );
    });

    const APP_PORT = 3977;
    const OPS_PORT = 3978;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
    const WS_BASE = `ws://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'ekoflow-v2.db');

    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r31-test-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: dbPath,
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        CF_TURN_KEY_ID: 'cf-key-id-mock',
        CF_TURN_API_TOKEN: 'cf-api-token-mock',
        CF_TURN_API_BASE: mockTurn.baseUrl,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    await waitForHealth(serverProc, APP_BASE, () => serverErr);
    await waitForHealth(serverProc, OPS_BASE, () => serverErr);

    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE organizations SET plan = 'Startup Free' WHERE id = 'org-ekotech'").run();

    const admin = makeClient(APP_BASE);
    const loginRes = await admin.req('POST', '/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(loginRes.status, 200, `Login failed: ${serverErr}`);
    admin.setToken(loginRes.data.token);

    const opsClient = makeClient(OPS_BASE, { 'x-platform-ops-key': 'r31-test-ops-key' });
    const opsLogin = await makeClient(OPS_BASE).req('POST', '/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    opsClient.setToken(opsLogin.data.token);

    await test('R31.1: Relay usage tracks getStats bytes, enforces Free 5 GB cap -> STUN only + notice + Ops metrics', async () => {
      const cfgBefore = await admin.req('GET', '/api/rtc/config');
      assert.equal(cfgBefore.status, 200);
      assert.equal(cfgBefore.data.relay_quota_exceeded, false);
      assert.equal(cfgBefore.data.turn_source, 'cloudflare');
      assert.ok(cfgBefore.data.iceServers.some((s) => String(s.urls).includes('turn:')));
      assert.equal(cfgBefore.data.relay_usage?.quota_bytes, FIVE_GB);

      const startHud = await admin.req('POST', '/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Relay Meter Check',
      });
      assert.equal(startHud.status, 201);

      const rep1 = await admin.req('POST', '/api/rtc/relay-usage', {
        huddle_id: startHud.data.id,
        bytes_sent: 1024 * 1024,
        bytes_received: 2 * 1024 * 1024,
      });
      assert.equal(rep1.status, 200);
      assert.equal(rep1.data.used_bytes, 3 * 1024 * 1024);
      assert.equal(rep1.data.exceeded, false);

      const usage1 = await admin.req('GET', '/api/calls/usage');
      assert.equal(usage1.status, 200);
      assert.equal(usage1.data.relay_used_bytes, 3 * 1024 * 1024);
      assert.equal(usage1.data.relay_quota_bytes, FIVE_GB);
      assert.equal(usage1.data.relay_exceeded, false);

      // Push over 5 GB monthly relay limit using 20 reports of 256 MB (respects per-request cap)
      let repOver = null;
      for (let i = 0; i < 20; i++) {
        repOver = await admin.req('POST', '/api/rtc/relay-usage', {
          huddle_id: startHud.data.id,
          bytes_sent: 256 * 1024 * 1024,
          bytes_received: 0,
        });
        assert.equal(repOver.status, 200);
      }
      assert.equal(repOver.data.exceeded, true);

      const cfgAfter = await admin.req('GET', '/api/rtc/config');
      assert.equal(cfgAfter.status, 200);
      assert.equal(cfgAfter.data.relay_quota_exceeded, true);
      assert.equal(cfgAfter.data.turn_source, 'quota_exceeded');
      assert.ok(cfgAfter.data.relay_notice);
      assert.equal(
        cfgAfter.data.iceServers.some((s) => String(s.urls).includes('turn:')),
        false,
        'Exceeded org must receive STUN-only ICE servers when no org custom TURN is configured',
      );

      // Platform Ops overview reports relay bytes and quota
      const ov = await opsClient.req('GET', '/api/platform/overview');
      assert.equal(ov.status, 200);
      const ekotech = ov.data.organizations.find((o) => o.id === 'org-ekotech');
      assert.ok(ekotech.rtc_relay_bytes >= FIVE_GB);
      assert.equal(ekotech.rtc_relay_quota_bytes, FIVE_GB);

      await admin.req('POST', `/api/huddles/${startHud.data.id}/leave`);
    });

    await test('R31.2: Free 45-minute huddle expires on server -> 410 on join and allows immediate call-again', async () => {
      const h1 = await admin.req('POST', '/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Free 45m Cap Test',
      });
      assert.equal(h1.status, 201);
      assert.equal(h1.data.max_duration_minutes, 45);
      const diffMins = (Date.parse(h1.data.expires_at) - Date.parse(h1.data.started_at)) / 60000;
      assert.ok(diffMins >= 44.5 && diffMins <= 45.5);

      // Force expiry in the past
      db.prepare('UPDATE huddles SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 5000).toISOString(), h1.data.id);

      const joinExpired = await admin.req('POST', `/api/huddles/${h1.data.id}/join`, {});
      assert.equal(joinExpired.status, 410);
      assert.match(joinExpired.data.error, /45 phút/);

      // User can immediately start a new call again
      const h2 = await admin.req('POST', '/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Call Again Session',
      });
      assert.equal(h2.status, 201);
      assert.equal(h2.data.active, true);
      await admin.req('POST', `/api/huddles/${h2.data.id}/leave`);
    });

    await test('R31.3: 6th participant receives clear CALL_ROOM_FULL notice via HTTP (403) and WebSocket (rtc:room-full)', async () => {
      const peerClients = [];
      for (let i = 1; i <= 5; i++) {
        const uRes = await admin.req('POST', '/api/admin/users', {
          name: `Call Peer ${i}`,
          email: `r31-peer${i}@ekotech.io.vn`,
          role_key: 'member',
        });
        assert.equal(uRes.status, 201, `Create peer ${i} failed: ${uRes.text}`);
        const lRes = await makeClient(APP_BASE).req('POST', '/api/auth/login', {
          email: `r31-peer${i}@ekotech.io.vn`,
          password: uRes.data.temp_password,
        });
        assert.equal(lRes.status, 200);
        const c = makeClient(APP_BASE);
        c.setToken(lRes.data.token);
        if (lRes.data.user?.must_change_password) {
          const chRes = await c.req('POST', '/api/auth/change-password', {
            current_password: uRes.data.temp_password,
            new_password: 'PeerStrongPassword!2026',
          });
          assert.equal(chRes.status, 200);
        }
        peerClients.push(c);
      }

      const hud = await admin.req('POST', '/api/huddles/start', {
        channel_id: 'ch-general',
        title: '5-User Mesh Cap',
      });
      assert.equal(hud.status, 201);
      const hid = hud.data.id;

      // Peers 1..4 join HTTP (total 5)
      for (let i = 0; i < 4; i++) {
        const j = await peerClients[i].req('POST', `/api/huddles/${hid}/join`, {});
        assert.equal(j.status, 200);
      }

      // 6th user rejected with clear CALL_ROOM_FULL message
      const blockedHttp = await peerClients[4].req('POST', `/api/huddles/${hid}/join`, {});
      assert.equal(blockedHttp.status, 403);
      assert.equal(blockedHttp.data.code, 'CALL_ROOM_FULL');
      assert.match(blockedHttp.data.error, /5\/5/);

      const blockedCode = await peerClients[4].req('POST', '/api/huddles/join-code', {
        code: hud.data.meeting_code,
      });
      assert.equal(blockedCode.status, 403);
      assert.equal(blockedCode.data.code, 'CALL_ROOM_FULL');

      // Also check WebSocket rtc:join 6th socket gets rtc:room-full with CALL_ROOM_FULL
      const sockets = [];
      try {
        const wsHost = await connectWs(`${WS_BASE}/ws`, admin.getToken());
        sockets.push(wsHost);
        wsHost.send('rtc:join', { huddleId: hid });
        await wsHost.waitFor((m) => m.type === 'rtc:peers');

        for (let i = 0; i < 4; i++) {
          const s = await connectWs(`${WS_BASE}/ws`, peerClients[i].getToken());
          sockets.push(s);
          s.send('rtc:join', { huddleId: hid });
          await s.waitFor((m) => m.type === 'rtc:peers');
        }

        // Put 6th user into participants_json directly to simulate direct WS rtc:join race
        const curRow = db.prepare('SELECT participants_json FROM huddles WHERE id = ?').get(hid);
        const curParts = JSON.parse(curRow.participants_json);
        const p5Me = await peerClients[4].req('GET', '/api/auth/me');
        curParts.push(p5Me.data.user.id);
        db.prepare('UPDATE huddles SET participants_json = ? WHERE id = ?').run(JSON.stringify(curParts), hid);

        const ws6 = await connectWs(`${WS_BASE}/ws`, peerClients[4].getToken());
        sockets.push(ws6);
        ws6.send('rtc:join', { huddleId: hid });
        const fullMsg = await ws6.waitFor((m) => m.type === 'rtc:room-full');
        assert.equal(fullMsg.payload.code, 'CALL_ROOM_FULL');
        assert.match(fullMsg.payload.error, /5/);
      } finally {
        for (const s of sockets) await s.close();
      }
    });

    db.close();
  } finally {
    await stopProc(serverProc);
    await mockTurn.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\nR31 Lượt A Summary: passed=${passed}, failed=${failed}`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
