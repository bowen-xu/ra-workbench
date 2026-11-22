import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('DATA_RUNTIME_ALL_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
const parent = path.join(root, '.tmp/data-runtime-all');
await mkdir(parent, {recursive: true});
const directory = await mkdtemp(path.join(parent, 'run-')), output = path.join(directory, 'lib');
console.info(JSON.stringify({dataRuntimeAllEvidence: directory}));
execFileSync('pnpm', ['exec', 'tsc', '-p', 'tests/compatibility/tsconfig.journal.json', '--outDir', output, '--pretty', 'false'],
  {cwd: root, stdio: 'inherit', timeout: 180_000});
const entries = ['capacity', 'coordinator', 'extent', 'inspection', 'inspection-mutex', 'log', 'preparing', 'process', 'process-child', 'recovery'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000',
  ...entries.map(entry => path.join(output, 'tests/contracts/data-runtime-original-' + entry + '.mjs'))],
{cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalEntries: entries.length, originalCases: 36,
  emittedJavaScript: true, typeLoadingDisabled: true, fullStageThreeAcceptance: false}));
