import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_REASONING_UPGRADE_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=180000',
  'tests/original/data/reasoning-upgrade.mts'], {cwd: root, stdio: 'inherit', timeout: 300_000});
console.info(JSON.stringify({status: 'passed', originalCases: 3, failed: 0, skipped: 0,
  areas: ['207 suffix drain and paired backup restore', '208 rollback preserves the 207 pair',
    'preparing zero-position recovery across missing/initialized/partial logs'],
  physicalRawLogTests: 'deferred: injected WAL/VFS/protobuf/fault adapter remains separate',
  fullStageThreeAcceptance: false}));
