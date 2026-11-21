import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_ATTACHMENT_RESOURCES_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-attachment-resource-tests'], {cwd: root, stdio: 'inherit'});
const files = ['files', 'index', 'removal', 'resources', 'state', 'transactions'].map(file =>
  'attachments-original/' + file + '.test.mjs');
files.push('general-import-reading-original/pdf.test.mjs');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=60000', ...files.map(file => path.join(root,
    'services/core/lib/tests/original/runtime-plugins', file))],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length,
  emittedJavaScript: true, sqlAdapter: 'worker', independentPluginAcceptance: false}));
