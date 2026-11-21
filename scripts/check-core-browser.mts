import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_BROWSER_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-browser-tests'], {cwd: root, stdio: 'inherit'});
const files = ['original/platform/browser-connector-original.test', 'original/platform/browser-lease-original.test'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=60000', ...files.map(file => path.join(root, 'services/core/lib/tests', file + '.mjs'))],
{cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length, emittedJavaScript: true,
  completeCaptureAcceptance: false}));
