import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_CHECKPOINT_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-checkpoint-tests'],
  {cwd: root, stdio: 'inherit'});
const original = path.join(root, 'services/core/lib/tests/original/agent');
const repository = path.join(original, 'repository-responses-state-original');
const tests = (await readdir(repository)).filter(name => name.endsWith('.test.mjs')).sort()
  .map(name => path.join(repository, name));
if (tests.length !== 11) throw new Error('CORE_AGENT_CHECKPOINT_TESTS_MISSING');
for (const name of ['managed', 'session-start']) {
  tests.push(path.join(original, 'repository-context-windows-original', name + '.test.mjs'));
}
tests.push(path.join(root, 'services/core/lib/tests/contracts/note-legacy-header.test.mjs'));
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', testFiles: tests.length,
  emittedJavaScript: true, sqlAdapter: 'worker', completeResponsesStateGroup: true,
  fullAgentParityAccepted: false}));
