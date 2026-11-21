import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_NOTE_CATALOG_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-note-catalog-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/notes/catalog');
const files = (await readdir(directory)).filter(file => file.endsWith('.test.mjs')).sort();
const expected = ['consistency', 'index', 'legacy-search', 'metadata-projection', 'metadata-search', 'order-keys',
  'order-upgrade', 'projection-boundary', 'search-plan', 'search', 'sorted', 'text-projection'].map(name => name + '.test.mjs');
if (JSON.stringify(files) !== JSON.stringify(expected)) throw new Error('CORE_NOTE_CATALOG_ORIGINAL_INVENTORY_MISMATCH');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=90000',
  ...files.map(file => path.join(directory, file)),
  path.join(root, 'services/core/lib/tests/original/notes/draft-original.test.mjs'),
  path.join(root, 'services/core/lib/tests/original/notes/metadata-batch-original.test.mjs'),
  path.join(root, 'services/core/lib/tests/contracts/sqlite-statement-status.test.mjs')],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length + 2, regressionCases: 3,
  emittedJavaScript: true, sqlAdapter: 'worker', completeCoreAcceptance: false}));
