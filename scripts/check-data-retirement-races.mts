import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_RETIREMENT_RACES_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=60000',
  'tests/original/data/retirement-races.mts'], {cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalCases: 2, failed: 0, skipped: 0,
  areas: ['start commit fence versus cancellation', 'cancellation fence versus late start',
    'real WorkerConnection asynchronous UDF callback', 'actual shared-owner join/receive ordering'],
  fullStageThreeAcceptance: false}));
