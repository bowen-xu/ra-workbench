import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_CATALOG_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-catalog-tests'],
  {cwd: root, stdio: 'inherit'});
// Original SQL catalog cases. Blocking WorkerRetention and the original ignored
// 10,000-message performance gate retain their separate acceptance boundaries.
const cases = ['activity', 'archive', 'creation', 'creation-managed', 'deletion', 'export',
  'fork', 'fork-origin', 'fork-compaction', 'fork-prefill', 'metadata', 'reading-note', 'rename', 'search'];
const directory = path.join(root, 'services/core/lib/tests/original/agent/repository-catalog-original');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...cases.map(name => path.join(directory, `${name}.test.mjs`))],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: cases.length, emittedJavaScript: true,
  sqlAdapter: 'worker', workerRetentionAccepted: false, searchPerformanceAccepted: false}));
