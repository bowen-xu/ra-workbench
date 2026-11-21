import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_FIXTURE_VALUES_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-fixture-values-tests'], {cwd: root, stdio: 'inherit'});
const files = ['original/notes/agent-rewrite', 'original/notes/agent-rewrite-candidate',
  'original/ai/configuration-original/selection', 'original/ai/runtime-original/embedding',
  'original/ai/runtime-original/runtime', 'original/ai/runtime-original/lifecycle',
  'original/ai/catalog-original/app-server', 'original/ai/catalog-original/catalog',
  'original/ai/catalog-original/model-metadata', 'original/ai/catalog-original/process-reader',
  'original/ai/catalog-original/versions',
  'contracts/original-fixture-values', 'contracts/codex-bridge-cancellation'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...files.map(file => path.join(root, 'services/core/lib/tests', file + '.test.mjs'))],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: 11, regressionTestFiles: 2,
  emittedJavaScript: true, sqlAdapter: 'worker', completeTraceAcceptance: false}));
