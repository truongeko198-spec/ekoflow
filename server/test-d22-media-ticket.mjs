import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';

// D22: the session token never travels in a URL. Media URLs use short-lived tickets and the
// WebSocket authenticates by cookie, Bearer header or a hello frame.

const TEST_PORT = 4122;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}/ws`;
const MEDIA = '/uploads/sample-koc-poster.svg';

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

async function login(email) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: '123456' }),
  });
  const data = await r.json();
  assert.equal(r.status, 200, `login ${email}`);
  return { token: data.token, user: data.user };
}

async function issueTicket(token) {
  const r = await fetch(`${BASE}/api/auth/media-ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  const data = await r.json();
  return { status: r.status, cacheControl: r.headers.get('cache-control'), data };
}

const withTicket = (p, ticket) => `${BASE}${p}${p.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket)}`;
const ticketHash = (ticket) => crypto.createHash('sha256').update(`media:${ticket}`).digest('hex');

function wsOutcome(options, onOpen) {
  return new Promise((resolve) => {
    const ws = new WebSocket(options.url || WS_URL, options.headers ? { headers: options.headers } : undefined);
    const timer = setTimeout(() => {
      ws.close();
      resolve('open');
    }, options.waitMs || 1500);
    ws.on('open', () => onOpen?.(ws));
    ws.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    ws.on('error', () => {});
  });
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-d22-media-ticket-'));
  const dbPath = path.join(tmpDir, 'ekoflow.db');
  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: 'd:\\ekoflow',
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      EKOFLOW_OPS_PORT: String(TEST_PORT + 100),
      EKOFLOW_DISABLE_PUBLIC_OPS: '1',
      EKOFLOW_DATA_ROOT: tmpDir,
      EKOFLOW_DB_PATH: dbPath,
      EKOFLOW_LEGACY_MEDIA_QUERY_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  proc.stdout.on('data', (d) => (serverOutput += d));
  proc.stderr.on('data', (d) => (serverOutput += d));

  const secrets = [];
  try {
    await waitForHealth();
    const admin = await login('minhanh@ekotech.io.vn');
    const guest = await login('koc.linh@ekotech.io.vn');
    secrets.push(admin.token, guest.token);
    let ticket = '';

    await step('1. Media ticket is issued, not cached, and distinct from the session token', async () => {
      const r = await issueTicket(admin.token);
      assert.equal(r.status, 200);
      assert.match(r.data.ticket, /^mt_/);
      assert.notEqual(r.data.ticket, admin.token);
      assert.ok(r.data.expires_in > 0 && r.data.expires_in <= 900);
      assert.match(r.cacheControl || '', /no-store/);
      ticket = r.data.ticket;
      secrets.push(ticket);
      assert.equal((await issueTicket('')).status, 401);
    });

    await step('2. Ticket opens read-only media routes (GET and HEAD)', async () => {
      assert.equal((await fetch(withTicket(MEDIA, ticket))).status, 200);
      assert.equal((await fetch(withTicket(MEDIA, ticket), { method: 'HEAD' })).status, 200);
      const ics = await fetch(withTicket('/api/calendar/export.ics', ticket));
      assert.equal(ics.status, 200);
      assert.match(await ics.text(), /BEGIN:VCALENDAR/);
    });

    await step('3. A session token in the URL is refused on media routes', async () => {
      assert.equal((await fetch(`${BASE}${MEDIA}?token=${encodeURIComponent(admin.token)}`)).status, 401);
      assert.equal((await fetch(`${BASE}/api/calendar/export.ics?token=${encodeURIComponent(admin.token)}`)).status, 401);
    });

    await step('4. Ticket is useless on other routes and for writes', async () => {
      assert.equal((await fetch(withTicket('/api/auth/me', ticket))).status, 401);
      assert.equal((await fetch(withTicket('/api/bootstrap', ticket))).status, 401);
      assert.equal((await fetch(withTicket('/api/auth/media-ticket', ticket), { method: 'POST' })).status, 401);
      const write = await fetch(withTicket('/api/channels', ticket), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'ticket-write' }),
      });
      assert.equal(write.status, 401);
      assert.notEqual((await fetch(withTicket(MEDIA, ticket), { method: 'DELETE' })).status, 200);
    });

    await step('5. Ticket keeps the holder permissions', async () => {
      const g = await issueTicket(guest.token);
      assert.equal(g.status, 200);
      secrets.push(g.data.ticket);
      assert.equal((await fetch(withTicket('/api/admin/audit-logs/export', g.data.ticket))).status, 403);
      assert.equal((await fetch(withTicket('/api/admin/audit-logs/export', ticket))).status, 200);
    });

    await step('6. Ticket is bound to the organisation it was issued in', async () => {
      const db = new DatabaseSync(dbPath);
      try {
        const original = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(admin.user.id).active_org_id;
        db.prepare('UPDATE users SET active_org_id = ? WHERE id = ?').run('org-other-tenant', admin.user.id);
        assert.equal((await fetch(withTicket(MEDIA, ticket))).status, 401);
        db.prepare('UPDATE users SET active_org_id = ? WHERE id = ?').run(original, admin.user.id);
        assert.equal((await fetch(withTicket(MEDIA, ticket))).status, 200);
      } finally {
        db.close();
      }
    });

    await step('7. Ticket expires', async () => {
      const db = new DatabaseSync(dbPath);
      try {
        db.prepare('UPDATE media_tickets SET expires_at = ? WHERE ticket_hash = ?').run(Date.now() - 1, ticketHash(ticket));
      } finally {
        db.close();
      }
      assert.equal((await fetch(withTicket(MEDIA, ticket))).status, 401);
    });

    await step('8. Logging out kills the session tickets', async () => {
      const second = await login('minhanh@ekotech.io.vn');
      secrets.push(second.token);
      const t = (await issueTicket(second.token)).data.ticket;
      secrets.push(t);
      assert.equal((await fetch(withTicket(MEDIA, t))).status, 200);
      await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${second.token}` } });
      assert.equal((await fetch(withTicket(MEDIA, t))).status, 401);
      assert.equal((await fetch(`${BASE}${MEDIA}`, { headers: { Authorization: `Bearer ${admin.token}` } })).status, 200);
    });

    await step('9. WebSocket ignores a query token and closes unauthenticated sockets', async () => {
      const code = await wsOutcome({ url: `${WS_URL}?token=${encodeURIComponent(admin.token)}`, waitMs: 7000 });
      assert.equal(code, 4401);
    });

    await step('10. WebSocket authenticates by hello frame, Bearer header or cookie', async () => {
      assert.equal(await wsOutcome({}, (ws) => ws.send(JSON.stringify({ type: 'hello', token: admin.token }))), 'open');
      assert.equal(await wsOutcome({ headers: { Authorization: `Bearer ${admin.token}` } }), 'open');
      assert.equal(await wsOutcome({ headers: { Cookie: `ekoflow_session=${encodeURIComponent(admin.token)}` } }), 'open');
      assert.equal(await wsOutcome({}, (ws) => ws.send(JSON.stringify({ type: 'hello', token: 'bogus' }))), 4401);
    });

    await step('11. Server output never contains tokens or tickets', async () => {
      await new Promise((r) => setTimeout(r, 200));
      for (const s of secrets) assert.equal(serverOutput.includes(s), false, 'secret leaked to server output');
    });

    console.log(`\nD22 media ticket: ${passed}/11 passed`);
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
