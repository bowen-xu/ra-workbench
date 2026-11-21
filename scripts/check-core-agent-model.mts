import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_MODEL_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-model-tests'], {cwd: root, stdio: 'inherit'});
const groups = ['model-contracts-original', 'responses-compaction-contracts-original',
  'responses-continuation-original', 'responses-decoder-original', 'responses-wire-original', 'context-budget-original'];
const tests: string[] = [];
for (const group of groups) {
  const directory = path.join(root, 'services/core/lib/tests/original/agent', group);
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.isFile() && entry.name.endsWith('.test.mjs')) tests.push(path.join(directory, entry.name));
  }
}
if (tests.length === 0) throw new Error('CORE_AGENT_MODEL_TESTS_MISSING');
const originalTestFiles = tests.length;
tests.push(path.join(root, 'services/core/lib/tests/contracts/agent-model-cancellation.test.mjs'));
tests.push(path.join(root, 'services/core/lib/tests/contracts/original-concurrency.test.mjs'));
// Two original transport-error cases use actual loopback sockets. Run this
// process outside the sandbox so servers and clients share a network namespace.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests.sort()], {cwd: root, stdio: 'inherit',
    env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles, regressionTestFiles: 2, emittedJavaScript: true}));
