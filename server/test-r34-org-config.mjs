import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { generateGeminiText, maskSecret } from './utils/gemini.mjs';
import { buildTranslatePrompt, normalizeTranslateLang, translateWithDictionary } from './utils/translate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const GOOD_KEY = 'AIzaGoodKeyForTesting1234567890abcd';
const BAD_KEY = 'AIzaRejectedKeyForTesting0987654321';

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

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const k of Object.keys(prev)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function makeClient(baseUrl) {
  let token = '';
  return {
    setToken(t) {
      token = t || '';
    },
    async req(method, urlPath, body) {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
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

async function waitForHealth(proc, baseUrl) {
  for (let i = 0; i < 75; i++) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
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

/** Fake Gemini: answers generateContent, records the requests, rejects BAD_KEY. */
function startFakeGemini() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const prompt = body?.contents?.[0]?.parts?.[0]?.text || '';
      calls.push({ url: req.url, key: req.headers['x-goog-api-key'] || '', prompt });
      const key = req.headers['x-goog-api-key'];
      if (key === BAD_KEY || !key) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }));
        return;
      }
      if (prompt.includes('FORCE_SERVER_ERROR')) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
        return;
      }
      let text = 'OK';
      if (prompt.includes('Simplified Chinese')) text = '你好，请发送会议报告';
      else if (prompt.includes('into English')) text = 'Hello, please send the meeting report';
      else if (prompt.includes('into Vietnamese')) text = 'Xin chào, vui lòng gửi báo cáo họp';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

async function run() {
  console.log('\n=== R34 Company config + honest AI translation ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r34-orgcfg-'));
  const gemini = await startFakeGemini();
  let serverProc = null;

  try {
    await test('Unit: translate helpers normalise languages, build prompts and never fake a dictionary match', async () => {
      assert.equal(normalizeTranslateLang('zh-CN'), 'zh');
      assert.equal(normalizeTranslateLang('EN'), 'en');
      assert.equal(normalizeTranslateLang('vi'), 'vi');
      assert.equal(normalizeTranslateLang('jp'), null);
      assert.ok(buildTranslatePrompt('xin chào', 'zh').includes('Simplified Chinese'));
      assert.ok(translateWithDictionary('xin chào gửi báo cáo', 'en').includes('Hello'));
      assert.equal(translateWithDictionary('zzqx plorb', 'en'), null);
      assert.equal(translateWithDictionary('xin chào', 'zh'), null);
      assert.equal(maskSecret(GOOD_KEY), '••••abcd');
      assert.equal(maskSecret(''), '');
    });

    await test('Unit: Gemini client sends the key in a header, not the URL, and explains errors', async () => {
      const prev = process.env.GEMINI_API_BASE_URL;
      process.env.GEMINI_API_BASE_URL = gemini.url;
      try {
        const out = await generateGeminiText({ apiKey: GOOD_KEY, prompt: 'Reply with the single word: OK' });
        assert.equal(out, 'OK');
        const last = gemini.calls[gemini.calls.length - 1];
        assert.equal(last.key, GOOD_KEY);
        assert.ok(!last.url.includes(GOOD_KEY));
        await assert.rejects(() => generateGeminiText({ apiKey: BAD_KEY, prompt: 'x' }), (err) => {
          assert.equal(err.code, 'AI_SERVICE_ERROR');
          assert.match(err.message, /khóa Gemini không hợp lệ/);
          return true;
        });
        await assert.rejects(() => generateGeminiText({ apiKey: '', prompt: 'x' }), (err) => err.code === 'AI_NOT_CONFIGURED');
      } finally {
        if (prev === undefined) delete process.env.GEMINI_API_BASE_URL;
        else process.env.GEMINI_API_BASE_URL = prev;
      }
    });

    const APP_PORT = 3987;
    const OPS_PORT = 3988;
    const APP_BASE = `http://127.0.0.1:${APP_PORT}`;
    const dataDir = path.join(tmpRoot, 'srv-data');
    fs.mkdirSync(dataDir, { recursive: true });
    let serverErr = '';
    serverProc = spawn(process.execPath, [path.join(__dirname, 'index.mjs')], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        EKOFLOW_OPS_PORT: String(OPS_PORT),
        EKOFLOW_DISABLE_PUBLIC_OPS: '1',
        EKOFLOW_PLATFORM_OPS_KEY: 'r34-orgcfg-ops-key',
        EKOFLOW_DATA_ROOT: dataDir,
        EKOFLOW_DB_PATH: path.join(dataDir, 'ekoflow-v2.db'),
        EKOFLOW_DISABLE_RATE_LIMIT: '1',
        GEMINI_API_BASE_URL: gemini.url,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => {
      serverErr += d.toString();
    });
    await waitForHealth(serverProc, APP_BASE);

    const admin = makeClient(APP_BASE);
    const adminLogin = await admin.req('POST', '/api/auth/login', { email: 'minhanh@ekotech.io.vn', password: '123456' });
    assert.equal(adminLogin.status, 200, `admin login failed: ${serverErr}`);
    admin.setToken(adminLogin.data.token);
    const member = makeClient(APP_BASE);
    const memberLogin = await member.req('POST', '/api/auth/login', { email: 'ducminh@ekotech.io.vn', password: '123456' });
    assert.equal(memberLogin.status, 200);
    member.setToken(memberLogin.data.token);

    await test('Translate without a key returns AI_NOT_CONFIGURED, never a fake "[EN] text"', async () => {
      await admin.req('DELETE', '/api/admin/org-config/ai/key');
      const r = await member.req('POST', '/api/translate', { text: 'xin chào gửi báo cáo họp', target_lang: 'en' });
      assert.equal(r.status, 503, r.text);
      assert.equal(r.data.code, 'AI_NOT_CONFIGURED');
      assert.ok(!r.text.includes('[EN]'));
      const badLang = await member.req('POST', '/api/translate', { text: 'hi', target_lang: 'jp' });
      assert.equal(badLang.status, 400);
      const long = await member.req('POST', '/api/translate', { text: 'a'.repeat(4001), target_lang: 'en' });
      assert.equal(long.status, 413);
    });

    await test('Company config: members are refused; admins save, mask, test and remove the Gemini key', async () => {
      assert.equal((await makeClient(APP_BASE).req('GET', '/api/admin/org-config')).status, 401);
      assert.equal((await member.req('GET', '/api/admin/org-config')).status, 403);
      assert.equal((await member.req('PUT', '/api/admin/org-config/ai', { api_key: GOOD_KEY })).status, 403);

      const cfg0 = await admin.req('GET', '/api/admin/org-config');
      assert.equal(cfg0.status, 200, cfg0.text);
      assert.equal(cfg0.data.ai.key.configured, false);
      assert.ok(cfg0.data.storage.quota_bytes > 0);
      assert.equal(typeof cfg0.data.storage.used_bytes, 'number');
      assert.ok('company_account' in cfg0.data.mail);

      const badFormat = await admin.req('PUT', '/api/admin/org-config/ai', { api_key: 'short key!' });
      assert.equal(badFormat.status, 400);
      assert.equal(badFormat.data.code, 'GEMINI_KEY_INVALID');

      const testBad = await admin.req('POST', '/api/admin/org-config/ai/test', { api_key: BAD_KEY });
      assert.equal(testBad.status, 502);
      assert.equal(testBad.data.ok, false);
      assert.match(testBad.data.error, /khóa Gemini không hợp lệ/);

      const testGood = await admin.req('POST', '/api/admin/org-config/ai/test', { api_key: GOOD_KEY });
      assert.equal(testGood.status, 200, testGood.text);
      assert.equal(testGood.data.ok, true);

      const saved = await admin.req('PUT', '/api/admin/org-config/ai', { api_key: GOOD_KEY });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.data.ai.key.configured, true);
      assert.equal(saved.data.ai.key.masked, '••••abcd');
      assert.ok(!saved.text.includes(GOOD_KEY), 'config response leaked the key');
      const again = await admin.req('GET', '/api/admin/org-config');
      assert.ok(!again.text.includes(GOOD_KEY));

      const dbConn = new DatabaseSync(path.join(dataDir, 'ekoflow-v2.db'), { readOnly: true });
      const stored = dbConn.prepare("SELECT value FROM bot_settings WHERE key = 'org-ekotech:gemini_api_key'").get();
      const audit = dbConn.prepare("SELECT detail_json FROM audit_logs WHERE action = 'org.config_ai_update' ORDER BY created_at DESC LIMIT 1").get();
      dbConn.close();
      assert.ok(stored?.value && !stored.value.includes(GOOD_KEY), 'key must be stored encrypted');
      assert.ok(audit && !audit.detail_json.includes(GOOD_KEY));

      const testSaved = await admin.req('POST', '/api/admin/org-config/ai/test', {});
      assert.equal(testSaved.status, 200);
    });

    await test('Translate with a saved key uses Gemini for vi, en and zh, and defaults to the user locale', async () => {
      const en = await member.req('POST', '/api/translate', { text: 'xin chào gửi báo cáo họp', target_lang: 'en' });
      assert.equal(en.status, 200, en.text);
      assert.equal(en.data.source, 'gemini');
      assert.equal(en.data.translated, 'Hello, please send the meeting report');
      const zh = await member.req('POST', '/api/translate', { text: 'xin chào gửi báo cáo họp', target_lang: 'zh' });
      assert.equal(zh.data.target_lang, 'zh');
      assert.equal(zh.data.translated, '你好，请发送会议报告');
      const def = await member.req('POST', '/api/translate', { text: 'hello please send the report' });
      assert.equal(def.status, 200);
      assert.equal(def.data.target_lang, 'vi');
      assert.equal(def.data.translated, 'Xin chào, vui lòng gửi báo cáo họp');
    });

    await test('Gemini errors surface as AI_SERVICE_ERROR, or a labelled dictionary result when the admin allows it', async () => {
      const err = await member.req('POST', '/api/translate', { text: 'FORCE_SERVER_ERROR xin chào', target_lang: 'en' });
      assert.equal(err.status, 502, err.text);
      assert.equal(err.data.code, 'AI_SERVICE_ERROR');
      assert.match(err.data.error, /^Dịch vụ AI lỗi:/);

      const on = await admin.req('PUT', '/api/admin/org-config/ai', { dictionary_mode: true });
      assert.equal(on.data.ai.dictionary_mode, true);
      const fallback = await member.req('POST', '/api/translate', { text: 'FORCE_SERVER_ERROR xin chào', target_lang: 'en' });
      assert.equal(fallback.status, 200, fallback.text);
      assert.equal(fallback.data.source, 'dictionary');
      assert.equal(fallback.data.approximate, true);
      assert.ok(fallback.data.ai_error);
      assert.ok(fallback.data.translated.includes('Hello'));
      await admin.req('PUT', '/api/admin/org-config/ai', { dictionary_mode: false });

      const removed = await admin.req('DELETE', '/api/admin/org-config/ai/key');
      assert.equal(removed.data.ai.key.configured, false);
      const after = await member.req('POST', '/api/translate', { text: 'xin chào', target_lang: 'en' });
      assert.equal(after.status, 503);
    });

    await test('Org admins cannot change their own plan or quotas; the platform operator can', async () => {
      const cfg = await admin.req('GET', '/api/admin/org-config');
      const quota = cfg.data.storage.quota_bytes;
      // minhanh is a platform admin in the seed data, so use a fresh org admin
      const dbConn = new DatabaseSync(path.join(dataDir, 'ekoflow-v2.db'));
      dbConn.prepare("UPDATE users SET is_platform_admin = 0 WHERE email = 'minhanh@ekotech.io.vn'").run();
      dbConn.close();
      const sameValues = await admin.req('PATCH', '/api/admin/organization', { name: 'EkoTech Agency', plan: cfg.data.storage.plan });
      assert.equal(sameValues.status, 200, sameValues.text);
      const raise = await admin.req('PATCH', '/api/admin/organization', { storage_quota_bytes: quota * 100 });
      assert.equal(raise.status, 403);
      assert.equal(raise.data.code, 'PLAN_CHANGE_FORBIDDEN');
      const upgrade = await admin.req('PATCH', '/api/admin/organization', { plan: 'Enterprise Unlimited' });
      assert.equal(upgrade.status, 403);
      const cfgAfter = await admin.req('GET', '/api/admin/org-config');
      assert.equal(cfgAfter.data.storage.quota_bytes, quota);
      assert.equal(cfgAfter.data.storage.can_change_plan, false);

      const opsResp = await fetch(`${APP_BASE}/api/admin/organization`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.data.token}`, 'x-platform-ops-key': 'r34-orgcfg-ops-key' },
        body: JSON.stringify({ storage_quota_bytes: quota * 2 }),
      });
      assert.equal(opsResp.status, 200);
      const cfgOps = await admin.req('GET', '/api/admin/org-config');
      assert.equal(cfgOps.data.storage.quota_bytes, quota * 2);
    });
  } finally {
    await stopProc(serverProc);
    await gemini.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== R34 Company config Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
