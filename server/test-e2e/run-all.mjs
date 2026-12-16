import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  CLIENT_DIR,
  REPO_ROOT,
  SERVER_DIR,
  createIsolatedDbLocation,
  removeDirWithRetry,
  sleep,
  startTestServer,
  stopTestServer,
} from './helpers.mjs';
import { runR2Audit } from './r2-ui-audit.mjs';
import { buildTier1Suite } from './tier1-features.mjs';
import { buildTier2Suite } from './tier2-boundaries.mjs';
import { buildTier34Suite } from './tier3-4-integration.mjs';
import { runBrowserE2E } from './browser-e2e.mjs';

const ALL_STAGES = ['r2', 'build', 'legacy', 'tier1', 'tier2', 'tier3-4', 'browser'];

function parseArgs(argv) {
  const opts = {
    profile: 'full',
    only: null,
    skipBuild: false,
    filterIds: null,
    readOnly: false,
    liveUrl: null,
    jsonOut: null,
  };
  for (const arg of argv) {
    if (arg.startsWith('--profile=')) opts.profile = arg.split('=')[1] || 'full';
    else if (arg.startsWith('--only=')) {
      opts.only = arg
        .split('=')[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg.startsWith('--filter=')) {
      opts.filterIds = arg
        .split('=')[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--read-only') opts.readOnly = true;
    else if (arg.startsWith('--live-url=')) opts.liveUrl = arg.split('=')[1] || null;
    else if (arg.startsWith('--json-out=')) opts.jsonOut = arg.split('=')[1] || null;
  }
  return opts;
}

async function waitForPortFree(port, timeoutMs = 4000) {
  if (!port) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(false));
      srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
    });
    if (free) return;
    await sleep(150);
  }
}

function runLegacyScript(filePath, dbPath, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [filePath], {
      cwd: REPO_ROOT,
      env: { ...process.env, EKOFLOW_DB_PATH: dbPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve({
        ok: false,
        code: -1,
        durationMs: Date.now() - started,
        stdout,
        stderr: `${stderr}\n[TIMEOUT after ${timeoutMs}ms]`,
      });
    }, timeoutMs);

    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        code,
        durationMs: Date.now() - started,
        stdout,
        stderr,
      });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!['full', 'baseline'].includes(opts.profile)) {
    throw new Error(`Invalid --profile=${opts.profile} (expected full|baseline)`);
  }
  const activeStages = new Set(opts.only || ALL_STAGES);
  const phases = opts.profile === 'baseline' ? ['BASELINE'] : null;

  console.log(`\n============================================================`);
  console.log(` EkoFlow E2E Unified Runner | profile=${opts.profile} | stages=${[...activeStages].join(',')}`);
  console.log(`============================================================`);

  const stageSummary = [];
  const allSuiteResults = [];
  const tStart = Date.now();

  // Stage 0A: R2 UI Audit
  if (activeStages.has('r2')) {
    const s0 = Date.now();
    const report = runR2Audit();
    const ok = report.ok;
    console.log(`\n[Stage: r2] Scanned ${report.scannedFiles} files, violations=${report.violations.length} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) {
      for (const v of report.violations.slice(0, 20)) {
        console.log(`  - ${v.file}:L${v.line} [${v.term}]`);
      }
    }
    stageSummary.push({
      stage: 'r2',
      passed: ok ? report.scannedFiles : 0,
      failed: ok ? 0 : report.violations.length,
      durationMs: Date.now() - s0,
      ok,
    });
  }

  // Stage 0B: Client Build
  let builtOnce = false;
  if (activeStages.has('build') && !opts.skipBuild) {
    const s0 = Date.now();
    console.log(`\n=== Stage: build (npm.cmd run build in client/) ===`);
    const res = spawnSync('cmd.exe', ['/c', 'npm.cmd', 'run', 'build'], {
      cwd: CLIENT_DIR,
      encoding: 'utf8',
      timeout: 120000,
    });
    const ok = res.status === 0;
    if (!ok) {
      console.error(res.stderr || res.stdout?.slice(-1200));
    } else {
      builtOnce = true;
      console.log(`[PASS] Client TypeScript + Vite build succeeded (${Date.now() - s0}ms)`);
    }
    stageSummary.push({
      stage: 'build',
      passed: ok ? 1 : 0,
      failed: ok ? 0 : 1,
      durationMs: Date.now() - s0,
      ok,
    });
  }

  // Stage 1: Legacy Suites (all server/test-*.mjs)
  if (activeStages.has('legacy')) {
    const s0 = Date.now();
    const files = fs
      .readdirSync(SERVER_DIR)
      .filter((f) => /^test-.*\.mjs$/.test(f))
      .sort();
    console.log(`\n=== Stage: legacy (${files.length} server/test-*.mjs suites, isolated EKOFLOW_DB_PATH) ===`);
    let passed = 0;
    let failed = 0;
    for (const file of files) {
      const fullPath = path.join(SERVER_DIR, file);
      const src = fs.readFileSync(fullPath, 'utf8');
      const portMatch = src.match(/TEST_PORT\s*=\s*(\d+)/);
      if (portMatch) await waitForPortFree(Number(portMatch[1]));

      const dbLoc = createIsolatedDbLocation(`legacy-${file.replace(/\.mjs$/, '')}`);
      try {
        const runRes = await runLegacyScript(fullPath, dbLoc.dbPath);
        if (runRes.ok) {
          passed += 1;
          console.log(`[PASS] legacy/${file} (${runRes.durationMs}ms)`);
        } else {
          failed += 1;
          console.log(`[FAIL] legacy/${file} (exit=${runRes.code}, ${runRes.durationMs}ms)`);
          console.log((runRes.stderr || runRes.stdout).slice(-600));
        }
      } finally {
        await removeDirWithRetry(dbLoc.tmpDir);
      }
    }
    stageSummary.push({
      stage: 'legacy',
      passed,
      failed,
      durationMs: Date.now() - s0,
      ok: failed === 0,
    });
  }

  // Stage 2: Tier 1
  if (activeStages.has('tier1')) {
    const s0 = Date.now();
    const srv = opts.liveUrl ? null : await startTestServer({ tierName: 'tier1', startPort: 3871 });
    try {
      const baseUrl = opts.liveUrl || srv.baseUrl;
      const wsUrl = opts.liveUrl ? opts.liveUrl.replace(/^http/, 'ws') + '/ws' : srv.wsUrl;
      const suite = buildTier1Suite();
      const results = await suite.run(
        { server: srv, baseUrl, wsUrl, skipBuild: opts.skipBuild || builtOnce },
        { filterIds: opts.filterIds, onlyReadOnly: opts.readOnly, phases },
      );
      allSuiteResults.push(...results.map((r) => ({ stage: 'tier1', ...r })));
      const passed = results.filter((r) => r.status === 'PASS').length;
      const failed = results.length - passed;
      stageSummary.push({ stage: 'tier1', passed, failed, durationMs: Date.now() - s0, ok: failed === 0 });
    } finally {
      await stopTestServer(srv);
    }
  }

  // Stage 3: Tier 2
  if (activeStages.has('tier2')) {
    const s0 = Date.now();
    const srv = opts.liveUrl ? null : await startTestServer({ tierName: 'tier2', startPort: 3895 });
    try {
      const baseUrl = opts.liveUrl || srv.baseUrl;
      const wsUrl = opts.liveUrl ? opts.liveUrl.replace(/^http/, 'ws') + '/ws' : srv.wsUrl;
      const suite = buildTier2Suite();
      const results = await suite.run(
        { server: srv, baseUrl, wsUrl },
        { filterIds: opts.filterIds, onlyReadOnly: opts.readOnly, phases },
      );
      allSuiteResults.push(...results.map((r) => ({ stage: 'tier2', ...r })));
      const passed = results.filter((r) => r.status === 'PASS').length;
      const failed = results.length - passed;
      stageSummary.push({ stage: 'tier2', passed, failed, durationMs: Date.now() - s0, ok: failed === 0 });
    } finally {
      await stopTestServer(srv);
    }
  }

  // Stage 4: Tier 3-4
  if (activeStages.has('tier3-4')) {
    const s0 = Date.now();
    const srv = opts.liveUrl ? null : await startTestServer({ tierName: 'tier3-4', startPort: 3915 });
    try {
      const baseUrl = opts.liveUrl || srv.baseUrl;
      const wsUrl = opts.liveUrl ? opts.liveUrl.replace(/^http/, 'ws') + '/ws' : srv.wsUrl;
      const suite = buildTier34Suite();
      const results = await suite.run(
        { server: srv, baseUrl, wsUrl },
        { filterIds: opts.filterIds, onlyReadOnly: opts.readOnly, phases },
      );
      allSuiteResults.push(...results.map((r) => ({ stage: 'tier3-4', ...r })));
      const passed = results.filter((r) => r.status === 'PASS').length;
      const failed = results.length - passed;
      stageSummary.push({ stage: 'tier3-4', passed, failed, durationMs: Date.now() - s0, ok: failed === 0 });
    } finally {
      await stopTestServer(srv);
    }
  }

  // Stage 5: Browser E2E
  if (activeStages.has('browser')) {
    const s0 = Date.now();
    console.log(`\n=== Stage: browser (CDP Light/Dark E2E, profile=${opts.profile}) ===`);
    const br = await runBrowserE2E({
      baseUrl: opts.liveUrl,
      profile: opts.profile,
      readOnly: opts.readOnly,
    });
    const passed = br.results.filter((r) => r.status === 'PASS').length;
    const failed = br.results.length - passed;
    stageSummary.push({ stage: 'browser', passed, failed, durationMs: Date.now() - s0, ok: br.ok });
  }

  // Print Summary
  console.log(`\n==================== SUMMARY (${opts.profile}) ====================`);
  for (const s of stageSummary) {
    console.log(
      `  ${s.ok ? 'PASS' : 'FAIL'} | ${s.stage.padEnd(8)} | pass=${String(s.passed).padStart(3)} fail=${String(s.failed).padStart(3)} | ${s.durationMs}ms`,
    );
  }
  if (allSuiteResults.length > 0) {
    const byPhase = new Map();
    for (const r of allSuiteResults) {
      const cur = byPhase.get(r.phase) || { pass: 0, fail: 0 };
      if (r.status === 'PASS') cur.pass += 1;
      else cur.fail += 1;
      byPhase.set(r.phase, cur);
    }
    console.log('--- Phase Breakdown (Tier 1-4) ---');
    for (const [ph, st] of byPhase.entries()) {
      console.log(`  ${ph.padEnd(11)} : ${st.pass}/${st.pass + st.fail} pass (${st.fail} fail)`);
    }
  }
  console.log(`Total Duration: ${Date.now() - tStart}ms`);

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(
      opts.jsonOut,
      JSON.stringify({ profile: opts.profile, stageSummary, suiteResults: allSuiteResults }, null, 2),
      'utf8',
    );
  }

  const allOk = stageSummary.every((s) => s.ok);
  process.exitCode = allOk ? 0 : 1;
}

main().catch((err) => {
  console.error('[FATAL] run-all.mjs:', err);
  process.exitCode = 1;
});
