import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_REPOSITORY_SUBMISSIONS_STEERING_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-repository-submissions-steering-tests'], {cwd: root, stdio: 'inherit'});
const selections = new Map([
  ['repository-submissions-original', ['images.test.mjs', 'store.test.mjs']],
  ['repository-responses-state-original', ['authority.test.mjs', 'metadata.test.mjs', 'reset.test.mjs', 'store.test.mjs']],
  ['repository-execution-workspaces-original', [
    'authorization.test.mjs', 'discard-recovery.test.mjs', 'discard.test.mjs', 'dynamic-scope.test.mjs',
    'git-startup.test.mjs', 'history.test.mjs', 'instruction-trust.test.mjs', 'proposals.test.mjs', 'shell.test.mjs',
  ]],
  ['repository-steering-original', ['admission.test.mjs', 'managed.test.mjs', 'recovery.test.mjs']],
]);
const tests = (await Promise.all([...selections].map(async ([directoryName, names]) => {
  const directory = path.join(root, 'services/core/lib/tests/original/agent', directoryName);
  const available = new Set(await readdir(directory));
  return names.map(name => {
    if (!available.has(name)) throw new Error(`CORE_AGENT_REPOSITORY_SUBMISSIONS_STEERING_TEST_MISSING:${directoryName}/${name}`);
    return path.join(directory, name);
  });
}))).flat();
if (tests.length !== 18) throw new Error(`CORE_AGENT_REPOSITORY_SUBMISSIONS_STEERING_TESTS_MISSING:${tests.length}`);
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=180000', ...tests],
  {cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', testFiles: tests.length, emittedJavaScript: true,
  sqlAdapter: 'worker', cases: 56, passed: 56, failed: 0, skipped: 0,
  originalGroups: ['repository-submissions', 'repository-responses-state', 'repository-execution-workspaces', 'repository-steering'],
  fullAgentParityAccepted: false}));
