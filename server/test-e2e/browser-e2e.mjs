import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEMO_USERS,
  TEST_E2E_DIR,
  removeDirWithRetry,
  sleep,
  startTestServer,
  stopTestServer,
} from './helpers.mjs';

const NAV_TABS = [
  'home',
  'chat',
  'mail',
  'calendar',
  'notes',
  'sheets',
  'base',
  'cloud',
  'tasks',
  'goals',
  'attendance',
  'approvals',
  'admin',
];

export function resolveBrowserBinary() {
  const candidates = [];
  if (process.env.EKOFLOW_BROWSER_BIN) candidates.push(process.env.EKOFLOW_BROWSER_BIN);
  candidates.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  candidates.push('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  candidates.push('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');

  const localApp = process.env.LOCALAPPDATA;
  if (localApp) {
    const pwDir = path.join(localApp, 'ms-playwright');
    if (fs.existsSync(pwDir)) {
      for (const entry of fs.readdirSync(pwDir).sort().reverse()) {
        if (entry.startsWith('chromium-')) {
          candidates.push(path.join(pwDir, entry, 'chrome-win', 'chrome.exe'));
        }
      }
    }
  }

  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  throw new Error(`No Chromium/Chrome/Edge binary found. Checked: ${candidates.join(', ')}`);
}

async function launchCdpBrowser({ headful = false } = {}) {
  const bin = resolveBrowserBinary();
  const profileDir = path.join(TEST_E2E_DIR, `.tmp-cdp-profile-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    ...(headful ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--window-size=1440,900',
    'about:blank',
  ];

  const proc = spawn(bin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrBuf = '';
  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  let debugPort = null;
  for (let i = 0; i < 50; i += 1) {
    const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (m) {
      debugPort = Number(m[1]);
      break;
    }
    const activePortFile = path.join(profileDir, 'DevToolsActivePort');
    if (fs.existsSync(activePortFile)) {
      const firstLine = fs.readFileSync(activePortFile, 'utf8').split(/\r?\n/)[0]?.trim();
      if (firstLine && /^\d+$/.test(firstLine)) {
        debugPort = Number(firstLine);
        break;
      }
    }
    if (proc.exitCode !== null) {
      throw new Error(`Browser exited early (code=${proc.exitCode}): ${stderrBuf}`);
    }
    await sleep(150);
  }
  if (!debugPort) {
    try {
      proc.kill('SIGKILL');
    } catch {}
    await removeDirWithRetry(profileDir);
    throw new Error(`Timed out waiting for CDP port. STDERR: ${stderrBuf}`);
  }

  let pageTarget = null;
  for (let i = 0; i < 20; i += 1) {
    const listRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = await listRes.json();
    pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (pageTarget) break;
    await sleep(100);
  }
  if (!pageTarget) {
    try {
      proc.kill('SIGKILL');
    } catch {}
    await removeDirWithRetry(profileDir);
    throw new Error('No CDP page target found');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 5000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  let nextId = 1;
  const pending = new Map();
  const eventListeners = new Map();

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`CDP ${msg.method || msg.id}: ${msg.error.message}`));
        else p.resolve(msg.result);
      }
    } else if (msg.method) {
      const list = eventListeners.get(msg.method) || [];
      for (const fn of list) fn(msg.params);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const on = (method, fn) => {
    if (!eventListeners.has(method)) eventListeners.set(method, []);
    eventListeners.get(method).push(fn);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  const waitForSelector = async (selector, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (found) return true;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for selector: ${selector}`);
  };

  const click = async (selector) => {
    await waitForSelector(selector, 8000);
    const clicked = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`);
    assert.ok(clicked, `Failed to click ${selector}`);
  };

  const fillInput = async (selector, value) => {
    await waitForSelector(selector, 8000);
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    assert.ok(ok, `Failed to fill input ${selector}`);
  };

  const setViewport = async (width, height, mobile = false) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
  };

  const navigate = async (url) => {
    const loadPromise = new Promise((resolve) => {
      const handler = () => {
        const arr = eventListeners.get('Page.loadEventFired') || [];
        const idx = arr.indexOf(handler);
        if (idx >= 0) arr.splice(idx, 1);
        resolve();
      };
      on('Page.loadEventFired', handler);
    });
    await send('Page.navigate', { url });
    await Promise.race([loadPromise, sleep(8000)]);
    await sleep(300);
  };

  const reload = async () => {
    const loadPromise = new Promise((resolve) => {
      const handler = () => {
        const arr = eventListeners.get('Page.loadEventFired') || [];
        const idx = arr.indexOf(handler);
        if (idx >= 0) arr.splice(idx, 1);
        resolve();
      };
      on('Page.loadEventFired', handler);
    });
    await send('Page.reload', { ignoreCache: true });
    await Promise.race([loadPromise, sleep(8000)]);
    await sleep(400);
  };

  const close = async () => {
    try {
      ws.close();
    } catch {}
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill('SIGTERM');
      } catch {}
      await Promise.race([
        new Promise((resolve) => proc.once('close', resolve)),
        sleep(2500),
      ]);
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
        await sleep(500);
      }
    }
    await removeDirWithRetry(profileDir);
  };

  return {
    send,
    on,
    evaluate,
    waitForSelector,
    click,
    fillInput,
    setViewport,
    navigate,
    reload,
    close,
  };
}

export async function runBrowserE2E({
  baseUrl = null,
  profile = 'full',
  readOnly = false,
  screenshotDir = null,
  headful = false,
} = {}) {
  let ownedServer = null;
  let targetUrl = baseUrl;
  if (!targetUrl) {
    ownedServer = await startTestServer({ tierName: 'browser-e2e', startPort: 3935 });
    targetUrl = ownedServer.baseUrl;
  }

  const cdp = await launchCdpBrowser({ headful });
  const consoleErrors = [];
  const pageErrors = [];
  const networkErrors = [];
  const checks = [];

  const recordCheck = async (id, title, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      const ms = Date.now() - t0;
      checks.push({ id, title, status: 'PASS', durationMs: ms, error: null });
      console.log(`[PASS] ${id} ${title} (${ms}ms)`);
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err?.message || String(err);
      checks.push({ id, title, status: 'FAIL', durationMs: ms, error: msg });
      console.log(`[FAIL] ${id} ${title} -> ${msg}`);
    }
  };

  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Uncaught exception';
    pageErrors.push(desc);
  });

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params?.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(text);
    }
  });

  cdp.on('Network.loadingFailed', (params) => {
    if (params?.canceled || params?.errorText === 'net::ERR_ABORTED') return;
    networkErrors.push(`loadingFailed: ${params?.type || 'req'} ${params?.errorText || ''}`);
  });

  cdp.on('Network.responseReceived', (params) => {
    const status = params?.response?.status;
    const url = params?.response?.url || '';
    if (status >= 400 && !url.includes('favicon.ico')) {
      networkErrors.push(`HTTP ${status} ${url}`);
    }
  });

  try {
    await cdp.setViewport(1440, 900, false);

    await recordCheck('BRW-01', 'Login as Admin via [data-testid="login-email/password/submit"]', async () => {
      await cdp.navigate(targetUrl);
      await cdp.waitForSelector('[data-testid="login-email"]', 10000);
      await cdp.fillInput('[data-testid="login-email"]', DEMO_USERS.admin.email);
      await cdp.fillInput('[data-testid="login-password"]', DEMO_USERS.admin.password);
      await cdp.click('[data-testid="login-submit"]');
      await cdp.waitForSelector('[data-testid="nav-chat"]', 10000);
    });

    await recordCheck('BRW-02', 'Light Mode traversal across all 13 NavTabs with zero overflow', async () => {
      const theme = await cdp.evaluate(`document.documentElement.dataset.theme || 'light'`);
      assert.equal(theme, 'light', `Expected initial theme light, got ${theme}`);
      for (const tab of NAV_TABS) {
        await cdp.click(`[data-testid="nav-${tab}"]`);
        await sleep(220);
        if (tab === 'admin') {
          await cdp.waitForSelector('[data-testid="admin-back-workspace"]', 8000);
          const overflow = await cdp.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
          assert.ok(overflow <= 2, `Horizontal overflow on Light AdminView: ${overflow}px`);
          await cdp.click('[data-testid="admin-back-workspace"]');
          await cdp.waitForSelector('[data-testid="nav-chat"]', 6000);
        } else {
          const overflow = await cdp.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
          assert.ok(overflow <= 2, `Horizontal overflow on Light tab=${tab}: ${overflow}px`);
        }
      }
    });

    await recordCheck('BRW-03', 'Dark Mode toggle, localStorage persistence across reload, and all 13 NavTabs contrast', async () => {
      await cdp.click('[data-testid="toggle-theme-btn"]');
      await sleep(200);
      const afterToggle = await cdp.evaluate(`({
        attr: document.documentElement.dataset.theme,
        ls: localStorage.getItem('ekoflow-v2-theme')
      })`);
      assert.equal(afterToggle.attr, 'dark', 'data-theme should be dark');
      assert.equal(afterToggle.ls, 'dark', 'localStorage ekoflow-v2-theme should be dark');

      await cdp.reload();
      await cdp.waitForSelector('[data-testid="nav-chat"]', 10000);
      const afterReload = await cdp.evaluate(`document.documentElement.dataset.theme`);
      assert.equal(afterReload, 'dark', 'Dark theme did not persist across reload');

      for (const tab of NAV_TABS) {
        await cdp.click(`[data-testid="nav-${tab}"]`);
        await sleep(220);
        const bgInfo = await cdp.evaluate(`(() => {
          const main = document.querySelector('main') || document.body;
          const st = getComputedStyle(main);
          const canvas = getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim();
          return { mainBg: st.backgroundColor, canvas };
        })()`);
        assert.notEqual(bgInfo.mainBg, 'rgb(255, 255, 255)', `Dark mode main background stayed white on tab=${tab}`);
        if (tab === 'admin') {
          await cdp.waitForSelector('[data-testid="admin-back-workspace"]', 8000);
          await cdp.click('[data-testid="admin-back-workspace"]');
          await cdp.waitForSelector('[data-testid="nav-chat"]', 6000);
        }
      }

      if (screenshotDir) {
        fs.mkdirSync(screenshotDir, { recursive: true });
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(screenshotDir, 'dark-mode.png'), Buffer.from(shot.data, 'base64'));
      }
    });

    await recordCheck('BRW-04', 'Mobile viewport (390x844) renders pill dock with zero horizontal overflow', async () => {
      await cdp.setViewport(390, 844, true);
      await sleep(250);
      await cdp.waitForSelector('[data-testid="mobile-more-apps"]', 6000);
      const overflow = await cdp.evaluate(`document.documentElement.scrollWidth - window.innerWidth`);
      assert.ok(overflow <= 2, `Mobile horizontal overflow: ${overflow}px`);
      await cdp.setViewport(1440, 900, false);
      await sleep(200);
    });

    if (!readOnly) {
      await recordCheck('BRW-05', 'Persistence across reload: Create task in TasksView and verify after reload', async () => {
        const marker = `E2E-Task-${Date.now()}`;
        await cdp.click('[data-testid="nav-tasks"]');
        await cdp.waitForSelector('[data-testid="new-task-btn"]', 6000);
        await cdp.click('[data-testid="new-task-btn"]');
        await cdp.fillInput('input[placeholder="Tên công việc..."]', marker);
        await cdp.click('form button[type="submit"]');
        await sleep(500);
        const foundBefore = await cdp.evaluate(`document.body.innerText.includes(${JSON.stringify(marker)})`);
        assert.ok(foundBefore, 'Created task did not render before reload');

        await cdp.reload();
        await cdp.waitForSelector('[data-testid="nav-tasks"]', 10000);
        await cdp.click('[data-testid="nav-tasks"]');
        await sleep(500);
        const foundAfter = await cdp.evaluate(`document.body.innerText.includes(${JSON.stringify(marker)})`);
        assert.ok(foundAfter, 'Created task did not persist across browser reload');
      });
    }

    if (profile === 'full') {
      await recordCheck('BRW-U1-01', '[UPGRADE_M1] Semantic CSS tokens & My Day cockpit active in browser', async () => {
        const tokens = await cdp.evaluate(`(() => {
          const cs = getComputedStyle(document.documentElement);
          return {
            card: cs.getPropertyValue('--bg-card').trim(),
            s1: cs.getPropertyValue('--bg-surface-1').trim(),
            s2: cs.getPropertyValue('--bg-surface-2').trim(),
            sh: cs.getPropertyValue('--bg-surface-hover').trim(),
            hair: cs.getPropertyValue('--border-hairline').trim(),
            ring: cs.getPropertyValue('--focus-ring').trim(),
          };
        })()`);
        for (const [k, v] of Object.entries(tokens)) {
          assert.ok(v.length > 0, `CSS token ${k} is empty/undefined in browser`);
        }
        await cdp.click('[data-testid="nav-home"]');
        await sleep(300);
        const homeHasMyDay = await cdp.evaluate(`(() => {
          const t = document.body.innerText;
          return /phê duyệt|việc|lịch/i.test(t) && !/Truy cập nhanh toàn bộ ứng dụng/i.test(t);
        })()`);
        assert.ok(homeHasMyDay, 'HomeView still shows static launcher instead of My Day cockpit');
      });

      if (!readOnly) {
        await recordCheck('BRW-U2-01', '[UPGRADE_M2] Attendance 4-Step Wizard creates & persists Attendance Group across reload', async () => {
          const grpName = `Nhóm Browser E2E ${Date.now().toString().slice(-4)}`;
          await cdp.click('[data-testid="nav-attendance"]');
          await cdp.waitForSelector('[data-testid="attendance-tab-groups"]', 6000);
          await cdp.click('[data-testid="attendance-tab-groups"]');
          await cdp.waitForSelector('[data-testid="new-attendance-group-btn"]', 6000);
          await cdp.click('[data-testid="new-attendance-group-btn"]');
          await cdp.waitForSelector('[data-testid="att-group-name-input"]', 6000);
          await cdp.fillInput('[data-testid="att-group-name-input"]', grpName);
          await cdp.click('[data-testid="att-group-submit-btn"]');
          await sleep(600);
          await cdp.reload();
          await cdp.waitForSelector('[data-testid="nav-attendance"]', 10000);
          await cdp.click('[data-testid="nav-attendance"]');
          await cdp.click('[data-testid="attendance-tab-groups"]');
          await sleep(500);
          const persisted = await cdp.evaluate(`document.body.innerText.includes(${JSON.stringify(grpName)})`);
          assert.ok(persisted, 'Attendance Group did not persist across page reload');
        });
      }
    }

    await recordCheck('BRW-TELEMETRY', 'Zero uncaught page errors, zero console errors, zero HTTP >= 400 errors', async () => {
      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join(' | ')}`);
      assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(' | ')}`);
      assert.equal(networkErrors.length, 0, `Network errors: ${networkErrors.join(' | ')}`);
    });

    const failed = checks.filter((c) => c.status !== 'PASS').length;
    return {
      ok: failed === 0,
      results: checks,
      consoleErrors,
      pageErrors,
      networkErrors,
    };
  } finally {
    await cdp.close();
    if (ownedServer) {
      await stopTestServer(ownedServer);
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const profile = args.find((a) => a.startsWith('--profile='))?.split('=')[1] || 'full';
  const baseUrl = args.find((a) => a.startsWith('--url='))?.split('=')[1] || null;
  const readOnly = args.includes('--read-only');
  const headful = args.includes('--headful');

  const report = await runBrowserE2E({ baseUrl, profile, readOnly, headful });
  console.log(`\nBrowser E2E (${profile}): ${report.results.filter((r) => r.status === 'PASS').length}/${report.results.length} passed`);
  process.exitCode = report.ok ? 0 : 1;
}
