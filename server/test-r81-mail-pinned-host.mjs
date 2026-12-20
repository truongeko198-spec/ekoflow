// SMTP/IMAP connections go to the exact address that passed the public-address check, and keep
// the account's host name for TLS. A second DNS answer (DNS rebinding to 127.0.0.1) must never
// be used for the connection.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';

const RUN_ID = Date.now();
const TMP_ROOT = path.join(os.tmpdir(), `ekoflow-r81-${RUN_ID}`);
fs.mkdirSync(TMP_ROOT, { recursive: true });
process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
process.env.EKOFLOW_DB_PATH = path.join(TMP_ROOT, 'ekoflow.db');
delete process.env.EKOFLOW_ALLOW_PRIVATE_MAIL_HOST;

const PUBLIC_IP = '93.184.216.34';
const MAIL_HOST = 'mail.r81-rebind.test';

// DNS: the first answer is public, every later answer points at the server itself.
let lookups = 0;
const realPromisesLookup = dns.promises.lookup;
const realLookup = dns.lookup;
function answer() {
  lookups += 1;
  return lookups === 1 ? PUBLIC_IP : '127.0.0.1';
}
dns.promises.lookup = async (host, opts = {}) => {
  if (String(host) !== MAIL_HOST) return realPromisesLookup(host, opts);
  const address = answer();
  return opts?.all ? [{ address, family: 4 }] : { address, family: 4 };
};
dns.lookup = (host, opts, cb) => {
  const callback = typeof opts === 'function' ? opts : cb;
  const options = typeof opts === 'function' ? {} : opts || {};
  if (String(host) !== MAIL_HOST) return realLookup(host, options, callback);
  const address = answer();
  process.nextTick(() => (options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4)));
};

// Sockets: record where each library tries to connect, then fail the connection at once.
const attempts = [];
function fakeSocket() {
  const s = new EventEmitter();
  for (const m of ['setKeepAlive', 'setTimeout', 'setNoDelay', 'write', 'end', 'destroy', 'pipe', 'unpipe', 'resume', 'pause', 'removeAllListeners']) {
    if (!s[m]) s[m] = () => s;
  }
  s.destroy = () => s;
  setTimeout(() => {
    const err = new Error('r81: connection blocked by test');
    err.code = 'ECONNREFUSED';
    s.emit('error', err);
    s.emit('close');
  }, 5);
  return s;
}
function record(kind, args) {
  const [a, b] = args;
  const o = typeof a === 'object' && a ? a : { port: a, host: typeof b === 'string' ? b : undefined };
  attempts.push({ kind, host: o.host, servername: o.servername });
  return fakeSocket();
}
const realNetConnect = net.connect;
const realTlsConnect = tls.connect;
net.connect = (...args) => record('net', args);
net.createConnection = net.connect;
tls.connect = (...args) => record('tls', args);

const { verifyImapAccount, verifySmtpAccount, createSmtpTransport } = await import('./mailGateway.mjs');
const { assertPublicHostAsync } = await import('./utils/safeOutbound.mjs');

const fakeDb = { prepare: () => ({ run() {}, get() { return null; }, all() { return []; } }) };
const account = {
  id: `mail-r81-${RUN_ID}`,
  org_id: 'org-ekotech',
  email_address: 'r81@example.invalid',
  auth_type: 'password',
  smtp_host: MAIL_HOST,
  smtp_port: 465,
  smtp_secure: 1,
  smtp_user: '',
  smtp_pass_enc: '',
  imap_host: MAIL_HOST,
  imap_port: 993,
  imap_secure: 1,
  imap_user: 'r81',
  imap_pass_enc: '',
};

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

function assertPinned(label) {
  const mine = attempts.filter((a) => a.host === PUBLIC_IP || a.host === MAIL_HOST || a.host === '127.0.0.1');
  assert.ok(mine.length > 0, `${label}: no connection attempt was recorded`);
  for (const a of mine) {
    assert.equal(a.host, PUBLIC_IP, `${label}: connected to ${a.host} instead of the checked address`);
    if (a.kind === 'tls') assert.equal(a.servername, MAIL_HOST, `${label}: TLS servername must stay the account host`);
  }
}

try {
  await step('1. assertPublicHostAsync returns the checked address and the TLS name', async () => {
    lookups = 0;
    const r = await assertPublicHostAsync(MAIL_HOST, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.connectHost, PUBLIC_IP);
    assert.equal(r.servername, MAIL_HOST);

    const lit = await assertPublicHostAsync(PUBLIC_IP, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    assert.equal(lit.connectHost, PUBLIC_IP);
    assert.equal(lit.servername, undefined, 'an IP literal has no SNI name');

    lookups = 1; // next answer is 127.0.0.1
    const bad = await assertPublicHostAsync(MAIL_HOST, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    assert.equal(bad.ok, false, 'an internal answer is refused');
  });

  await step('2. SMTP transport is built for the checked IP with servername for TLS', async () => {
    const t = createSmtpTransport(fakeDb, account, null, { connectHost: PUBLIC_IP, servername: MAIL_HOST });
    assert.equal(t.options.host, PUBLIC_IP);
    assert.equal(t.options.servername, MAIL_HOST);
    assert.equal(t.options.tls.servername, MAIL_HOST);
  });

  await step('3. verifySmtpAccount connects to the first (checked) answer even when DNS rebinds to 127.0.0.1', async () => {
    lookups = 0;
    attempts.length = 0;
    const r = await verifySmtpAccount(fakeDb, account);
    assert.equal(r.ok, false);
    assert.ok(lookups >= 1);
    assertPinned('SMTP');
  });

  await step('4. verifyImapAccount connects to the first (checked) answer even when DNS rebinds to 127.0.0.1', async () => {
    lookups = 0;
    attempts.length = 0;
    const r = await verifyImapAccount(fakeDb, account);
    assert.equal(r.ok, false);
    assertPinned('IMAP');
  });

  await step('5. A host whose first answer is already internal is refused before any connection', async () => {
    lookups = 1;
    attempts.length = 0;
    const r = await verifySmtpAccount(fakeDb, account);
    assert.equal(r.ok, false);
    assert.equal(attempts.length, 0, `unexpected connection: ${JSON.stringify(attempts)}`);
  });

  console.log(`\nALL R81 TESTS PASSED (${passed}/${passed})`);
} finally {
  net.connect = realNetConnect;
  tls.connect = realTlsConnect;
  dns.promises.lookup = realPromisesLookup;
  dns.lookup = realLookup;
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
process.exit(0);
