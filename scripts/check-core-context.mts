import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_CONTEXT_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-context-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/runtime-plugins/context-original');
const files = (await readdir(directory)).filter(file => file.endsWith('.test.mjs')).sort();
if (JSON.stringify(files) !== JSON.stringify(['analysis.test.mjs', 'evidence.test.mjs', 'http.test.mjs',
  'managers.test.mjs', 'metadata.test.mjs', 'retrieval.test.mjs', 'snapshot.test.mjs'])) throw new Error('CORE_CONTEXT_ORIGINAL_INVENTORY_MISMATCH');
// Parent HTTP tests use only loopback. The original proxy test creates its own
// process with the original synthetic environment and controlled local proxy.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=60000',
  ...files.map(file => path.join(directory, file)), path.join(root, 'services/core/lib/tests/contracts/sqlite-typed-rows.test.mjs'),
  path.join(root, 'services/core/lib/tests/contracts/sql-bind-boundaries.test.mjs')],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker',
  HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', http_proxy: '', https_proxy: '', all_proxy: '', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length, originalCases: 39, regressionCases: 5, existingContractCases: 6,
  emittedJavaScript: true, sqlAdapter: 'worker', completeCoreAcceptance: false}));
