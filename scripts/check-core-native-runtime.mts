import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_NATIVE_RUNTIME_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-native-runtime-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/runtime-plugins/native');
const tests = (await readdir(directory)).filter(name => name.endsWith('.test.mjs')).sort().map(name => path.join(directory, name));
if (tests.length === 0) throw new Error('CORE_NATIVE_RUNTIME_TESTS_MISSING');
const originalTestFiles = tests.length;
for (const name of ['core-host-locks', 'original-package-staging', 'native-service-cancellation']) tests.push(path.join(root, 'services/core/lib/tests/contracts', name + '.test.mjs'));
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=90000', ...tests], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', originalTestFiles, regressionTestFiles: 3,
  emittedJavaScript: true, independentPackageAcceptance: false}));
