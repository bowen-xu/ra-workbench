import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const arguments_ = process.argv.slice(2);
if (arguments_.length > 1 || arguments_.some(value => value !== '--compatibility')) throw new Error('CORE_CONTENT_CHECK_ARGUMENT_INVALID');
const adapter = arguments_.length === 0 ? 'worker' : 'compatibility';
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-content-tests'], {cwd: root, stdio: 'inherit'});
console.info(`Core content SQL adapter: ${adapter}`);
// The original ignored performance case requires serial isolation. Keep its
// 10,000-object / 500ms assertions and run it explicitly in this owned check.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  'services/core/lib/tests/original/content/gc-original.test.mjs',
  'services/core/lib/tests/original/content/pdf-objects-original.test.mjs',
  'services/core/lib/tests/original/content/session-retention-original.test.mjs',
  'services/core/lib/tests/original/content/stored-read-reference-original.test.mjs',
  'services/core/lib/tests/original/platform/storage-upgrades-original.test.mjs',
  'services/core/lib/tests/original/hbs-storage/main.test.mjs',
  'services/core/lib/tests/original/hbs-storage/preservation.test.mjs',
  'services/core/lib/tests/original/hbs-storage/production.test.mjs',
  'services/core/lib/tests/original/hbs-storage/kernel.test.mjs',
  'services/core/lib/tests/original/hbs-storage/kernel/recovery.test.mjs',
], {cwd: root, stdio: 'inherit', env: {...process.env, RA_CONTENT_GC_PERFORMANCE: '1', RA_CORE_TEST_SQL_ADAPTER: adapter}});
