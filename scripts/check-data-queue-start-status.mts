import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_QUEUE_START_STATUS_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync('pnpm', ['build:core'], {cwd: root, stdio: 'inherit', timeout: 180_000});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=60000',
  'tests/original/data/queued-start-status.mts'], {cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalTestFiles: 1, originalCases: 13,
  projectionRuntime: 'node-note-query', emittedCore: true, fullStageThreeAcceptance: false}));
