import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('BENCHMARK_EXPLICIT_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, [
  '--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=2400000',
  'tests/original/data/benchmark.mts',
], {cwd: root, stdio: 'inherit', timeout: 3_600_000, env: process.env});
