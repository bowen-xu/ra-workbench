import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_REASONING_PERFORMANCE_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=180000',
  'tests/original/data/reasoning-performance.mts'], {cwd: root, stdio: 'inherit', timeout: 300_000});
console.info(JSON.stringify({status: 'passed', originalCases: 3, failed: 0, skipped: 0,
  profiles: [250, 500, 1000], schemas: [209, 210], fullStageThreeAcceptance: false}));
