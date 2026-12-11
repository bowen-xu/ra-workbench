import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, symlink} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareRaftLogNative} from './prepare-raft-log-native.mts';

if (process.argv.length !== 2) throw new Error('DATA_RUNTIME_ALL_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
const parent = path.join(root, '.tmp/data-runtime-all');
await mkdir(parent, {recursive: true});
const directory = await mkdtemp(path.join(parent, 'run-')), output = path.join(directory, 'lib');
console.info(JSON.stringify({dataRuntimeAllEvidence: directory}));
// The data-runtime package consumes the public /file-lock entry from the
// shared node-runtime package. Build that producer first so its package export
// resolves exactly as it does for an installed consumer.
await prepareRaftLogNative({root});
execFileSync('pnpm', ['--filter', '@research-assistant/node-runtime', 'build'],
  {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync('pnpm', ['exec', 'tsc', '-p', 'tests/compatibility/tsconfig.journal.json', '--outDir', output, '--pretty', 'false'],
  {cwd: root, stdio: 'inherit', timeout: 180_000});
await mkdir(path.join(output, 'node_modules/@research-assistant'), {recursive: true});
await symlink(path.join(root, 'packages/node-runtime'), path.join(output, 'node_modules/@research-assistant/node-runtime'), 'dir');
const entries = ['capacity', 'coordinator', 'extent', 'inspection', 'inspection-mutex', 'log', 'preparing', 'process', 'process-child', 'recovery', 'boundaries'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000',
  ...entries.map(entry => path.join(output, 'tests/contracts/data-runtime-original-' + entry + '.mjs'))],
{cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalEntries: entries.length, originalCases: 44,
  emittedJavaScript: true, typeLoadingDisabled: true, fullStageThreeAcceptance: false}));
