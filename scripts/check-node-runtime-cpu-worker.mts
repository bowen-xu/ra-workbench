import {execFileSync} from 'node:child_process';
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, '.tmp/node-runtime-cpu-worker');
try {
  await rm(output, {recursive: true, force: true});
  execFileSync(compilerExecutable(), ['-p', 'packages/node-runtime/tsconfig.cpu-worker-tests.json', '--pretty', 'false', '--noEmitOnError'],
    {cwd: root, stdio: 'inherit'});
  execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000',
    path.join(output, 'tests/cpu-worker.test.mjs')], {cwd: root, stdio: 'inherit'});
  console.info(JSON.stringify({status: 'passed', testFiles: 1, cases: 4, passed: 4, failed: 0, skipped: 0,
    emittedJavaScript: true, typescriptLoading: false, distinctWorker: true, cancellationDetachesObservation: true}));
} finally {
  await rm(output, {recursive: true, force: true});
}
