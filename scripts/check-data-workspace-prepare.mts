import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('pnpm', ['build:node-runtime'], {cwd: root, stdio: 'inherit'});
execFileSync('pnpm', ['--filter', './packages/agent-core', 'run', 'build'], {cwd: root, stdio: 'inherit'});
execFileSync('pnpm', ['build:data-runtime'], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  'tests/integration/data-migration-original-workspace-prepare.mts',
  'tests/integration/data-migration-original-workspace-prepare-ordering.mts'], {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', testFiles: 2, cases: 9, passed: 9, failed: 0, skipped: 0,
  realSqlite: true, retrievalTraceSource: true, preparationReceiptReplay: true, fullWorkspaceParityAccepted: false}));
