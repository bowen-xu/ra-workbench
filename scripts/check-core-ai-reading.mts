import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AI_READING_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-ai-reading-tests'], {cwd: root, stdio: 'inherit'});
const tests: string[] = [];
for (const group of ['reading-original', 'structured-original']) {
  const directory = path.join(root, 'services/core/lib/tests/original/ai', group);
  const files = (await readdir(directory)).filter(file => file.endsWith('.test.mjs')).sort();
  tests.push(...files.map(file => path.join(directory, file)));
}
if (tests.length !== 15) throw new Error('CORE_AI_READING_ORIGINAL_INVENTORY_MISMATCH');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=90000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length, regressionTestFiles: 0, emittedJavaScript: true,
  sqlAdapter: 'worker', completeCoreAcceptance: false}));
