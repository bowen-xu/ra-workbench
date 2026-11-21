import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_TASK_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-task-tests'],
  {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/agent/execution-task-contracts-original');
const tests = (await readdir(directory)).filter(name => name.endsWith('.test.mjs')).sort()
  .map(name => path.join(directory, name));
if (tests.length === 0) throw new Error('CORE_AGENT_TASK_TESTS_MISSING');
tests.push(path.join(root, 'services/core/lib/tests/original/ai/provider-original/cancellation.test.mjs'));
const originalTestFiles = tests.length;
tests.push(path.join(root, 'services/core/lib/tests/contracts/agent-task-cancellation.test.mjs'));
tests.push(path.join(root, 'services/core/lib/tests/contracts/core-host-locks.test.mjs'));
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', originalTestFiles, regressionTestFiles: 2, emittedJavaScript: true}));
