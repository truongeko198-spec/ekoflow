import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const TEST_E2E_DIR = __dirname;
export const SERVER_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const CLIENT_DIR = path.join(REPO_ROOT, 'client');
export const SHARED_LIVE_DB_PATH = path.join(SERVER_DIR, 'data', 'ekoflow-v2.db');

export const DEMO_USERS = {
  admin: { id: 'u-minhanh', email: 'minhanh@ekotech.io.vn', password: '123456', role: 'admin' },
  manager1: { id: 'u-giahuy', email: 'giahuy@ekotech.io.vn', password: '123456', role: 'manager' },
  manager2: { id: 'u-thaovy', email: 'thaovy@ekotech.io.vn', password: '123456', role: 'manager' },
  member1: { id: 'u-ducminh', email: 'ducminh@ekotech.io.vn', password: '123456', role: 'member' },
  member2: { id: 'u-linhchi', email: 'linhchi@ekotech.io.vn', password: '123456', role: 'member' },
  guest: { id: 'u-guest', email: 'koc.linh@ekotech.io.vn', password: '123456', role: 'guest' },
};

const tokenCacheByBaseUrl = new Map();

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function findFreePort(startPort = 3871, maxPort = 3999) {
  for (let port = startPort; port <= maxPort; port += 1) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(false));
      srv.listen(port, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (free) return port;
  }
  throw new Error(`No free port found between ${startPort} and ${maxPort}`);
}

export function createIsolatedDbLocation(tierName = 'e2e') {
  const safeTier = String(tierName).replace(/[^a-zA-Z0-9_-]/g, '');
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpDir = path.join(TEST_E2E_DIR, `.tmp-${safeTier}-${process.pid}-${rand}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  return {
    tmpDir,
    dbPath: path.join(tmpDir, 'ekoflow.db'),
  };
}

async function unlinkWithRetry(filePath, attempts = 10, delayMs = 100) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return;
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err?.code) || i === attempts - 1) {
        throw err;
      }
      await sleep(delayMs);
    }
  }
}

export async function removeDirWithRetry(dirPath, attempts = 10, delayMs = 100) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      }
      return;
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err?.code) || i === attempts - 1) {
        return;
      }
      await sleep(delayMs);
    }
  }
}

export async function startTestServer({
  tierName = 'e2e',
  startPort = 3871,
  extraEnv = {},
  reuseDbLocation = null,
} = {}) {
  const port = await findFreePort(startPort);
  const location = reuseDbLocation || createIsolatedDbLocation(tierName);
  const { tmpDir, dbPath } = location;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const stdout = [];
  const stderr = [];
  const pushChunk = (arr, chunk) => {
    arr.push(chunk.toString('utf8'));
    if (arr.length > 100) arr.shift();
  };

  const proc = spawn(process.execPath, ['server/index.mjs'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      EKOFLOW_DB_PATH: dbPath,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stdout.on('data', (d) => pushChunk(stdout, d));
  proc.stderr.on('data', (d) => pushChunk(stderr, d));

  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  const exitPromise = new Promise((resolve) => {
    proc.once('close', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      resolve({ code, signal });
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const trackedWs = new Set();

  let healthy = false;
  let lastHealthError = null;
  for (let i = 0; i < 60; i += 1) {
    if (exited) {
      throw new Error(
        `Test server exited early (code=${exitCode}, signal=${exitSignal}) before becoming healthy.\nSTDERR:\n${stderr.join('')}\nSTDOUT:\n${stdout.join('')}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const json = await res.json();
        if (json?.ok === true) {
          healthy = true;
          break;
        }
      }
      lastHealthError = `HTTP ${res.status}`;
    } catch (err) {
      lastHealthError = err?.message || String(err);
    }
    await sleep(200);
  }

  if (!healthy) {
    await stopTestServer({ proc, exitPromise, trackedWs, dbPath, tmpDir, cleanupFiles: true });
    throw new Error(
      `Test server failed health check at ${baseUrl}/api/health (${lastHealthError}).\nSTDERR:\n${stderr.join('')}`,
    );
  }

  const isolatedDb = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;

  return {
    port,
    baseUrl,
    wsUrl,
    dbPath,
    tmpDir,
    proc,
    exitPromise,
    trackedWs,
    isolatedDb,
    stdout,
    stderr,
    cleanupFiles: !reuseDbLocation,
  };
}

export async function stopTestServer(handle, { removeFiles } = {}) {
  if (!handle) return;
  const shouldRemove = removeFiles !== undefined ? removeFiles : handle.cleanupFiles !== false;

  if (handle.trackedWs) {
    for (const ws of [...handle.trackedWs]) {
      try {
        ws.terminate?.();
        ws.close?.();
      } catch {
        // ignore close errors during teardown
      }
    }
    handle.trackedWs.clear();
  }

  if (handle.proc && handle.proc.exitCode === null && handle.proc.signalCode === null) {
    try {
      handle.proc.kill('SIGTERM');
    } catch {
      // ignore if already dead
    }
    const closedInTime = await Promise.race([
      handle.exitPromise.then(() => true),
      sleep(3000).then(() => false),
    ]);
    if (!closedInTime) {
      try {
        handle.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      await Promise.race([handle.exitPromise, sleep(1500)]);
    }
  } else if (handle.exitPromise) {
    await Promise.race([handle.exitPromise, sleep(500)]);
  }

  tokenCacheByBaseUrl.delete(handle.baseUrl);

  if (shouldRemove) {
    const dbFiles = [handle.dbPath, `${handle.dbPath}-wal`, `${handle.dbPath}-shm`];
    for (const f of dbFiles) {
      if (f) {
        try {
          await unlinkWithRetry(f, 10, 100);
        } catch {
          // ignore on final sweep, removeDirWithRetry will attempt dir cleanup
        }
      }
    }
    if (handle.tmpDir) {
      await removeDirWithRetry(handle.tmpDir, 10, 100);
    }
  }
}

export async function api(baseUrl, method, urlPath, { token, body, headers = {}, rawBody } = {}) {
  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }

  let fetchBody;
  if (rawBody !== undefined) {
    fetchBody = rawBody;
  } else if (body !== undefined) {
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      fetchBody = body;
    } else {
      if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      fetchBody = typeof body === 'string' ? body : JSON.stringify(body);
    }
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: fetchBody,
  });

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const text = buffer.toString('utf8');
  let data = null;
  const contentType = res.headers.get('content-type') || '';
  if (text && (contentType.includes('application/json') || text.trim().startsWith('{') || text.trim().startsWith('['))) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    data,
    text,
    buffer,
  };
}

export async function login(baseUrl, email, password = '123456') {
  let cache = tokenCacheByBaseUrl.get(baseUrl);
  if (!cache) {
    cache = new Map();
    tokenCacheByBaseUrl.set(baseUrl, cache);
  }
  const cacheKey = `${email}::${password}`;
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  const res = await api(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}: HTTP ${res.status} ${res.text}`);
  assert.ok(res.data?.token, `Login response missing token for ${email}`);
  const result = {
    token: res.data.token,
    user: res.data.user,
    permissions: res.data.permissions || [],
  };
  cache.set(cacheKey, result);
  return result;
}

export async function loginDemoUsers(baseUrl) {
  const entries = await Promise.all(
    Object.entries(DEMO_USERS).map(async ([key, u]) => {
      const auth = await login(baseUrl, u.email, u.password);
      return [key, auth];
    }),
  );
  return Object.fromEntries(entries);
}

export function clearTokenCache(baseUrl) {
  if (baseUrl) tokenCacheByBaseUrl.delete(baseUrl);
  else tokenCacheByBaseUrl.clear();
}

export async function connectWs(wsUrl, token, serverHandle = null, timeoutMs = 4000) {
  const url = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  const ws = new WebSocket(url);
  if (serverHandle?.trackedWs) {
    serverHandle.trackedWs.add(ws);
  }

  const events = [];
  const waiters = [];

  ws.on('message', (raw) => {
    let parsed;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      parsed = { type: 'raw', payload: raw.toString('utf8') };
    }
    events.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w.predicate(parsed)) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(parsed);
      }
    }
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS connect timeout (${timeoutMs}ms)`)), timeoutMs);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return {
    ws,
    events,
    waitForEvent(predicate, waitMs = 4000) {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for WS event after ${waitMs}ms`));
        }, waitMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
    async close() {
      if (serverHandle?.trackedWs) {
        serverHandle.trackedWs.delete(ws);
      }
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          resolve();
        }, 1000);
        ws.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          ws.close();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
}

export async function startEphemeralWebhookServer() {
  const requests = [];
  const waiters = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBuffer = Buffer.concat(chunks);
      const rawBody = rawBuffer.toString('utf8');
      let json = null;
      try {
        json = JSON.parse(rawBody);
      } catch {
        json = null;
      }
      const entry = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        rawBody,
        rawBuffer,
        json,
        receivedAt: Date.now(),
      };
      requests.push(entry);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w.predicate(entry)) {
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(entry);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: true }));
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/webhook`;

  return {
    url,
    requests,
    waitForRequest(predicate = () => true, timeoutMs = 4000) {
      const existing = requests.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for webhook delivery after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export function verifyWebhookSignature(rawBody, secret, signatureHeader) {
  if (!signatureHeader || !secret) return false;
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const normalized = String(signatureHeader).trim();
  return normalized === `sha256=${expectedHex}` || normalized === expectedHex;
}

export function assertStatus(res, expected, context) {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(res.status)) {
    const snippet = (res.text || '').replace(/\s+/g, ' ').slice(0, 240);
    throw new Error(`${context} -> HTTP ${res.status} (expected ${list.join('|')}) | body=${snippet}`);
  }
}

export function createSuite(suiteName) {
  const tests = [];
  const results = [];

  return {
    suiteName,
    test(id, milestone, title, fn, opts = {}) {
      const phase = opts?.phase || 'BASELINE';
      tests.push({ id, milestone, phase, title, fn, opts: { ...opts, phase } });
    },
    getRegistered() {
      return tests.map(({ id, milestone, phase, title, opts }) => ({ id, milestone, phase, title, opts }));
    },
    async run(ctx = {}, { filterIds = null, onlyReadOnly = false, phases = null } = {}) {
      results.length = 0;
      const phaseSet = Array.isArray(phases) && phases.length > 0 ? new Set(phases) : null;
      const selected = tests.filter((tc) => {
        if (filterIds && !filterIds.includes(tc.id)) return false;
        if (onlyReadOnly && !tc.opts?.readOnly) return false;
        if (phaseSet && !phaseSet.has(tc.phase)) return false;
        return true;
      });
      console.log(`\n=== ${suiteName} (${selected.length}/${tests.length} tests${phaseSet ? ` | phases=${[...phaseSet].join(',')}` : ''}) ===`);
      for (const tc of selected) {
        const started = Date.now();
        try {
          await tc.fn(ctx);
          const durationMs = Date.now() - started;
          results.push({
            id: tc.id,
            milestone: tc.milestone,
            phase: tc.phase,
            title: tc.title,
            status: 'PASS',
            durationMs,
            error: null,
          });
          console.log(`[PASS] ${tc.id} (${tc.milestone}/${tc.phase}) ${tc.title} (${durationMs}ms)`);
        } catch (err) {
          const durationMs = Date.now() - started;
          const errorMsg = err?.message || String(err);
          results.push({
            id: tc.id,
            milestone: tc.milestone,
            phase: tc.phase,
            title: tc.title,
            status: 'FAIL',
            durationMs,
            error: errorMsg,
          });
          console.log(`[FAIL] ${tc.id} (${tc.milestone}/${tc.phase}) ${tc.title} -> ${errorMsg}`);
        }
      }

      if (results.length > 0) {
        const byPhase = new Map();
        for (const r of results) {
          const cur = byPhase.get(r.phase) || { pass: 0, fail: 0 };
          if (r.status === 'PASS') cur.pass += 1;
          else cur.fail += 1;
          byPhase.set(r.phase, cur);
        }
        const summaryParts = [...byPhase.entries()].map(
          ([ph, st]) => `${ph}: ${st.pass}/${st.pass + st.fail} pass`,
        );
        console.log(`--- ${suiteName} Summary: ${summaryParts.join(' | ')} ---`);
      }

      return results;
    },
    getResults() {
      return results;
    },
  };
}
