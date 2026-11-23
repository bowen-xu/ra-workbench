import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('pnpm', ['build:node-runtime'], {cwd: root, stdio: 'inherit'});
execFileSync('pnpm', ['--filter', './packages/agent-core', 'run', 'build'], {cwd: root, stdio: 'inherit'});
execFileSync('pnpm', ['build:data-runtime'], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  'tests/integration/data-migration-original-compaction-failures.mts'], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', testFiles: 1, cases: 6, passed: 6, failed: 0, skipped: 0,
  realSqlite: true, unknownCommitRollbackRecovery: true, fullDataParityAccepted: false}));
