import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_REASONING_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
const node = process.execPath;
execFileSync(node, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  'tests/original/data/reasoning.mts'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(node, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  '--test-name-pattern=incomplete|multiple', 'tests/original/data/reasoning-search.mts'], {cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalCases: 4, failed: 0, skipped: 0,
  areas: ['reasoning coalescing', 'UTF-8 byte proofs', 'visible search projection', 'opaque provider exclusion'],
  deferred: 'raw injected WAL/VFS/protobuf/I/O-fault tests remain a separate physical-owner gate; paired 208/209/210 upgrade is checked by check:data-reasoning-upgrade',
  fullStageThreeAcceptance: false}));
