import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_WORKSPACE_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-workspace-tests'], {cwd: root, stdio: 'inherit'});
const relative = 'tests/original/agent/workspace';
const entries = await readdir(path.join(root, 'services/core', relative), {withFileTypes: true});
const tests = entries.filter(entry => entry.isFile() && entry.name.endsWith('.test.mts'))
  .map(entry => path.join(root, 'services/core/lib', relative, entry.name.replace(/\.mts$/u, '.mjs'))).sort();
if (tests.length === 0) throw new Error('CORE_AGENT_WORKSPACE_TESTS_MISSING');
// The complete original supervisor file verifies the process producer used by execution leases.
tests.push(path.join(root, 'services/core/lib/tests/original/agent/process-original/supervised.test.mjs'));
// Real filesystem descriptors, SQL workers, PTYs and owned child processes.
// Run the complete check outside the sandbox; all data are isolated fixtures.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests], {cwd: root, stdio: 'inherit',
    env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length, emittedJavaScript: true}));
