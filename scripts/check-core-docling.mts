import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_DOCLING_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-docling-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/docling');
async function entries(directory: string, prefix = ''): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const name = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await entries(path.join(directory, entry.name), name));
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) result.push(name);
  }
  return result.sort();
}
const files = await entries(directory);
if (JSON.stringify(files) !== JSON.stringify(['locking.test.mjs', 'models-install.test.mjs', 'overlay-large.test.mjs',
  'parse-input/input.test.mjs', 'preparation/preparation.test.mjs'])) throw new Error('CORE_DOCLING_ORIGINAL_INVENTORY_MISMATCH');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=45000',
  ...files.map(file => path.join(directory, file)), path.join(root, 'services/core/lib/tests/contracts/docling-typed-columns.test.mjs')],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length, originalCases: 22, regressionCases: 2,
  emittedJavaScript: true, sqlAdapter: 'worker', actualInferenceAcceptance: false, completeCoreAcceptance: false}));
