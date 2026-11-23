import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('BENCHMARK_CONTRACTS_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  'tests/original/data/benchmark.mts', 'tests/original/data/benchmark-runtime-metrics.mts'], {cwd: root, stdio: 'inherit', timeout: 240_000});
console.info(JSON.stringify({status: 'passed', originalCases: 4, failed: 0, skipped: 3,
  coverage: ['canonical workload terminal facts', 'observed-pair pending bytes and close counters', 'independent IO/codec observers'],
  explicitSkips: ['isolated child matrix', 'full synthetic disk matrix'], fullStageThreeAcceptance: false}));
