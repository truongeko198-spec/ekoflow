// Runs the EkoSheet formula engine unit tests (client/src/utils/sheetFormula*.test.ts)
// so they are part of the server test suite.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const files = ['client/src/utils/sheetFormula.test.ts', 'client/src/utils/sheetFormulaExtra.test.ts'];

console.log('\n=== R44 EkoSheet formula functions ===');
const result = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', '--test-reporter=tap', ...files], {
  cwd: ROOT_DIR,
  encoding: 'utf8',
});
const out = `${result.stdout || ''}${result.stderr || ''}`;
const pass = Number(out.match(/^[#ℹ]\s*pass\s+(\d+)/m)?.[1] || 0);
const fail = Number(out.match(/^[#ℹ]\s*fail\s+(\d+)/m)?.[1] || 0);
if (result.status !== 0 || fail > 0 || pass === 0) {
  console.error(out);
  console.error(`R44: ${pass} passed, ${fail} failed`);
  process.exit(1);
}
console.log(`R44: ${pass} passed, 0 failed`);
