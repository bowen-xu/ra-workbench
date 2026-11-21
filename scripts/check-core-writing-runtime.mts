import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_WRITING_RUNTIME_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-writing-runtime-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/runtime-plugins/writing-projects');
const tests = (await readdir(directory)).filter(name => name.endsWith('.test.mjs')).sort().map(name => path.join(directory, name));
if (tests.length === 0) throw new Error('CORE_WRITING_RUNTIME_TESTS_MISSING');
const originalTestFiles = tests.length;
tests.push(path.join(root, 'services/core/lib/tests/contracts/original-writing-runtime.test.mjs'));
// Existing independent-package/platform gates stay on their original cases.
// A green command never proves the gated product/plugin workflows.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=90000', ...tests], {cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles, regressionTestFiles: 1,
  emittedJavaScript: true, sqlAdapter: 'worker', independentPackageAcceptance: false}));
