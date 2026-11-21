import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_STRUCTURED_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-structured-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/structured-resources');
const tests = (await readdir(directory)).filter(file => file.endsWith('.test.mjs')).sort().map(file => path.join(directory, file));
if (tests.length === 0) throw new Error('CORE_STRUCTURED_TESTS_MISSING');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=90000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length, emittedJavaScript: true,
  sqlAdapter: 'worker', independentPluginAcceptance: false}));
