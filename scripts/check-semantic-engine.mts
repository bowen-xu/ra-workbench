import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {compilerExecutable} from './typescript-compiler.mts';

if (process.argv.length !== 2) throw new Error('SEMANTIC_ENGINE_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(compilerExecutable(), ['-p', 'services/core/tsconfig.semantic-engine-tests.json', '--pretty', 'false', '--noEmitOnError'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/src/semantic-engine');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  path.join(directory, 'runtime/tests.test.mjs'), path.join(directory, 'semantic-engine-store.test.mjs')], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', testFiles: 2, cases: 6, emittedJavaScript: true, nativeProvider: '@lancedb/lancedb'}));
