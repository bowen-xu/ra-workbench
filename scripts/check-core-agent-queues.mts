import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_QUEUES_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-queue-tests'],
  {cwd: root, stdio: 'inherit'});
const original = path.join(root, 'services/core/lib/tests/original/agent');
const groups = ['context-session-queue-original', 'repository-steering-original'];
const tests: string[] = [];
for (const group of groups) {
  const directory = path.join(original, group);
  tests.push(...(await readdir(directory)).filter(name => name.endsWith('.test.mjs'))
    .sort().map(name => path.join(directory, name)));
}
if (tests.length !== 5) throw new Error('CORE_AGENT_QUEUES_TESTS_MISSING');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=60000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', testFiles: tests.length,
  emittedJavaScript: true, sqlAdapter: 'worker', completeContextQueueGroup: true,
  completeRepositorySteeringGroup: true, fullAgentParityAccepted: false}));
