import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const TEST_PORT = 3957;
const BASE = `http://localhost:${TEST_PORT}`;
const TMP_DB = path.join(os.tmpdir(), `ekoflow-m7-${Date.now()}.db`);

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
    return { status: r.status, headers: r.headers, data };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    put: (u, b = {}) => call('PUT', u, b),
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

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${TEST_PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const idx = waiters.findIndex((w) => w.type === msg.type);
      if (idx >= 0) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg.payload);
      } else {
        queue.push(msg);
      }
    });

    const waitFor = (type, ms = 4000) => {
      const qIdx = queue.findIndex((m) => m.type === type);
      if (qIdx >= 0) {
        const hit = queue.splice(qIdx, 1)[0];
        return Promise.resolve(hit.payload);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`Timeout waiting for WS event ${type}`)), ms);
        waiters.push({ type, resolve: res, timer });
      });
    };

    const send = (type, payload) => {
      ws.send(JSON.stringify({ type, payload }));
    };

    ws.on('open', () => resolve({ ws, waitFor, send }));
    ws.on('error', reject);
  });
}

async function run() {
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_DB_PATH: TMP_DB,
      EKOFLOW_DISABLE_RATE_LIMIT: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const member = await login('ducminh@ekotech.io.vn');

    await step('Permissions-Policy allows camera/mic/display-capture & /api/health returns rtc & db metrics', async () => {
      const r = await fetch(`${BASE}/api/health`);
      assert.equal(r.status, 200);
      const pp = r.headers.get('permissions-policy') || '';
      assert.ok(pp.includes('camera=(self)'), `Expected camera=(self) in Permissions-Policy, got: ${pp}`);
      assert.ok(pp.includes('microphone=(self)'), `Expected microphone=(self) in Permissions-Policy, got: ${pp}`);
      assert.ok(pp.includes('display-capture=(self)'), `Expected display-capture=(self) in Permissions-Policy, got: ${pp}`);
      assert.deepEqual(await r.json(), { ok: true, service: 'ekoflow-v2' });
      const forMember = await fetch(`${BASE}/api/health`, { headers: { Authorization: `Bearer ${member.token}` } });
      assert.deepEqual(await forMember.json(), { ok: true, service: 'ekoflow-v2' });
      const forAdmin = await fetch(`${BASE}/api/health`, { headers: { Authorization: `Bearer ${admin.token}` } });
      const body = await forAdmin.json();
      assert.equal(body.db, 'ok');
      assert.ok(typeof body.uptime_sec === 'number');
      assert.ok(typeof body.memory_mb === 'number');
      assert.ok(body.rtc && typeof body.rtc.activeRooms === 'number');
    });

    await step('GET /api/rtc/config returns STUN iceServers & HD hardware media constraints', async () => {
      const cfgRes = await admin.http.get('/api/rtc/config');
      assert.equal(cfgRes.status, 200);
      assert.ok(Array.isArray(cfgRes.data.iceServers) && cfgRes.data.iceServers.length >= 1);
      assert.ok(cfgRes.data.constraints?.audio?.echoCancellation);
      assert.ok(cfgRes.data.constraints?.video?.width);
    });

    let activeHuddleId = '';
    await step('Real 2-peer WebRTC signaling over WS (join, offer, answer, ice-candidate, rtc-status, peer-left)', async () => {
      const startRes = await admin.http.post('/api/huddles/start', {
        channel_id: 'ch-general',
        title: 'Kiểm thử WebRTC Đa điểm',
      });
      assert.equal(startRes.status, 201);
      activeHuddleId = startRes.data.id;

      const ws1 = await connectWs(admin.token);
      const ws2 = await connectWs(member.token);

      try {
        ws1.send('rtc:join', { huddleId: activeHuddleId });
        const peers1 = await ws1.waitFor('rtc:peers');
        assert.equal(peers1.peers.length, 0);
        const peer1Id = peers1.selfPeerId;
        assert.ok(peer1Id);

        const joinMemberRes = await member.http.post(`/api/huddles/${activeHuddleId}/join`, {});
        assert.equal(joinMemberRes.status, 200);

        ws2.send('rtc:join', { huddleId: activeHuddleId });
        const [peers2, joined1] = await Promise.all([
          ws2.waitFor('rtc:peers'),
          ws1.waitFor('rtc:peer-joined'),
        ]);
        assert.equal(peers2.peers.length, 1);
        assert.equal(peers2.peers[0].peerId, peer1Id);
        const peer2Id = peers2.selfPeerId;
        assert.equal(joined1.peerId, peer2Id);

        const statusRes = await admin.http.get(`/api/huddles/${activeHuddleId}/rtc-status`);
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.data.peer_count, 2);

        ws1.send('rtc:offer', { huddleId: activeHuddleId, targetPeerId: peer2Id, sdp: { type: 'offer', sdp: 'v=0-offer' } });
        const gotOffer = await ws2.waitFor('rtc:offer');
        assert.equal(gotOffer.fromPeerId, peer1Id);
        assert.equal(gotOffer.sdp.type, 'offer');

        ws2.send('rtc:answer', { huddleId: activeHuddleId, targetPeerId: peer1Id, sdp: { type: 'answer', sdp: 'v=0-answer' } });
        const gotAnswer = await ws1.waitFor('rtc:answer');
        assert.equal(gotAnswer.fromPeerId, peer2Id);
        assert.equal(gotAnswer.sdp.type, 'answer');

        ws1.send('rtc:ice-candidate', { huddleId: activeHuddleId, targetPeerId: peer2Id, candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 9999 typ host' } });
        const gotIce = await ws2.waitFor('rtc:ice-candidate');
        assert.equal(gotIce.fromPeerId, peer1Id);

        ws2.ws.close();
        const leftEv = await ws1.waitFor('rtc:peer-left');
        assert.equal(leftEv.peerId, peer2Id);
      } finally {
        ws1.ws.close();
        try { ws2.ws.close(); } catch {}
      }
    });

    await step('Call recording upload, metadata list & HTTP 206 Range streaming', async () => {
      const samplePayload = Buffer.from('WEBM-DUMMY-VIDEO-STREAM-CONTENT-0123456789ABCDEF');
      const fd = new FormData();
      fd.append('file', new Blob([samplePayload], { type: 'video/webm' }), 'test-call-rec.webm');
      fd.append('duration_sec', '18');

      const upRes = await fetch(`${BASE}/api/huddles/${activeHuddleId}/recording`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
        body: fd,
      });
      assert.equal(upRes.status, 201);
      const upData = await upRes.json();
      assert.ok(upData.recording?.id);
      assert.equal(upData.recording.duration_sec, 18);

      const listRes = await admin.http.get(`/api/huddles/${activeHuddleId}/recordings`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.data.length, 1);

      const rangeRes = await fetch(
        `${BASE}/api/huddles/recordings/${upData.recording.id}/stream`,
        { headers: { Range: 'bytes=0-15', Authorization: `Bearer ${member.token}` } },
      );
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
      const chunk = Buffer.from(await rangeRes.arrayBuffer());
      assert.equal(chunk.toString(), samplePayload.subarray(0, 16).toString());
    });

    console.log(`\nPASS: ${passed}/4 M7 Brand, Hardware WebRTC & Enterprise Backend checks passed!`);
  } finally {
    proc.kill();
    try { fs.unlinkSync(TMP_DB); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-wal`); } catch {}
    try { fs.unlinkSync(`${TMP_DB}-shm`); } catch {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
