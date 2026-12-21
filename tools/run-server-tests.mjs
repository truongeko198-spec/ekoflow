#!/usr/bin/env node
// Runs every server/test-*.mjs one after another from the repository root.
// Usage: node tools/run-server-tests.mjs [name-filter]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const serverDir = path.join(root, 'server');
const filter = process.argv[2] || '';
const timeoutMs = Number(process.env.EKOFLOW_TEST_TIMEOUT_MS) || 300_000;
const files = fs
  .readdirSync(serverDir)
  .filter((f) => /^test-.*\.mjs$/.test(f) && f.includes(filter))
  .sort();

function runOne(file) {
  const source = fs.readFileSync(path.join(serverDir, file), 'utf8').replaceAll("'d:\\\\ekoflow'", 'process.cwd()');
  const tmp = path.join(serverDir, `.ci-${file}`);
  fs.writeFileSync(tmp, source);
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [tmp], { cwd: root, env: process.env });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.rmSync(tmp, { force: true });
      resolve({ file, code, output, seconds: Math.round((Date.now() - started) / 1000) });
    });
  });
}

const failures = [];
for (const file of files) {
  const result = await runOne(file);
  const ok = result.code === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${file} (${result.seconds}s)`);
  if (!ok) {
    failures.push(file);
    console.log(result.output.split('\n').slice(-40).join('\n'));
  }
}
console.log(`\n${files.length - failures.length}/${files.length} test files passed`);
if (failures.length) {
  console.log(`Failed: ${failures.join(', ')}`);
  process.exit(1);
}
