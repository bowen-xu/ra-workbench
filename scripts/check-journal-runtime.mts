import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareRaftLogNative} from './prepare-raft-log-native.mts';

if (process.argv.length !== 2) throw new Error('JOURNAL_RUNTIME_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
const checks = path.join(root, '.tmp/journal-runtime');
await mkdir(checks, {recursive: true});
// Every invocation owns its compiler output and synthetic databases; simultaneous
// checks neither overwrite running JavaScript nor delete another test's files.
const directory = await mkdtemp(path.join(checks, 'run-')), output = path.join(directory, 'lib');
console.info(JSON.stringify({journalRuntimeEvidence: directory}));
// The journal sources import the installed-style /file-lock subpath. Build
// its shared producer before compiling this isolated consumer closure.
await prepareRaftLogNative({root});
execFileSync('pnpm', ['--filter', '@research-assistant/node-runtime', 'build'],
  {cwd: root, stdio: 'inherit', timeout: 180000});
execFileSync('pnpm', ['exec', 'tsc', '-p', 'tests/compatibility/tsconfig.journal.json', '--outDir', output, '--pretty', 'false'],
  {cwd: root, stdio: 'inherit', timeout: 180000});
for (const entry of ['journal-contract', 'journal-crash']) {
  execFileSync(process.execPath, ['--no-experimental-strip-types', path.join(output, 'tests/compatibility', entry + '.mjs')],
    {cwd: root, stdio: 'inherit', timeout: 180000});
}
const originals = ['coordinator', 'extent', 'recovery', 'log'];
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000',
  ...originals.map(entry => path.join(output, 'tests/contracts/data-runtime-original-' + entry + '.mjs'))],
  {cwd: root, stdio: 'inherit', timeout: 180000});
console.info(JSON.stringify({status: 'passed', originalEntries: originals.length,
  emittedJavaScript: true, typeLoadingDisabled: true, fullStageThreeAcceptance: false}));
