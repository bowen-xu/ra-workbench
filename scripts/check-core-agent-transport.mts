import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_TRANSPORT_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-transport-tests'], {cwd: root, stdio: 'inherit'});
const relative = 'tests/original/agent/model-transport-original';
const sources = await readdir(path.join(root, 'services/core', relative), {withFileTypes: true});
const tests = sources.filter(entry => entry.isFile() && entry.name.endsWith('.test.mts'))
  .map(entry => path.join(root, 'services/core/lib', relative, entry.name.replace(/\.mts$/u, '.mjs'))).sort();
if (tests.length === 0) throw new Error('CORE_AGENT_TRANSPORT_TESTS_MISSING');
// These original cases use real loopback HTTP and isolated SQL workers. Run the
// entire check outside the sandbox so all servers and clients share a namespace.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...tests], {cwd: root, stdio: 'inherit',
    env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length, emittedJavaScript: true}));
