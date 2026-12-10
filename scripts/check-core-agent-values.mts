import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_VALUES_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-values-tests'],
  {cwd: root, stdio: 'inherit'});
const original = path.join(root, 'services/core/lib/tests/original/agent');
const repository = path.join(original, 'repository-execution-workspaces-original');
const tests = (await readdir(repository)).filter(name => name.endsWith('.test.mjs')).sort()
  .map(name => path.join(repository, name));
if (tests.length !== 9) throw new Error('CORE_AGENT_WORKSPACE_REPOSITORY_TESTS_MISSING');
for (const name of ['rollback-storage', 'workspace-preview-cancel', 'workspace-preview-prepare', 'workspace-prepare-status']) {
  tests.push(path.join(original, 'command-tail-original', name + '.test.mjs'));
}
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length,
  emittedJavaScript: true, sqlAdapter: 'worker', completeExecutionWorkspaceRepository: true,
  completeCommandWorkflowsAccepted: false}));
