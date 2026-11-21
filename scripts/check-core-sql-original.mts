import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_SQL_ORIGINAL_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-sql-original-tests'], {cwd: root, stdio: 'inherit'});
const files = ['original/ai/repository-original/generated', 'original/ai/repository-original/portrait',
  'original/ai/repository-original/create', 'original/ai/repository-original/outcome',
  'original/ai/repository-original/candidates', 'original/ai/repository-original/projection',
  'contracts/original-sql-hook-bindings', 'contracts/context-configuration-receipts',
  'contracts/host-resource-catalog', 'contracts/host-shell-authorization',
  'contracts/owned-transaction-boundary', 'contracts/paper-prepare-replay'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=30000', ...files.map(file => path.join(root, 'services/core/lib/tests', file + '.test.mjs'))],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: 6, regressionTestFiles: files.length - 6,
  emittedJavaScript: true, sqlAdapter: 'worker', completeSqlFaultAcceptance: false}));
