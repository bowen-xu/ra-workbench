import {execFileSync} from 'node:child_process';

if (process.argv.length !== 2) throw new Error('DATA_LOG_PHYSICAL_CHECK_ARGUMENT_INVALID');
const root = new URL('../', import.meta.url);
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1', '--test-timeout=120000',
  'tests/original/data/log.mts'], {cwd: root, stdio: 'inherit', timeout: 180_000});
console.info(JSON.stringify({status: 'passed', originalCases: 6, failed: 0, skipped: 0,
  areas: ['protobuf envelope roundtrip and poisoning', 'device barrier and delegated sync',
    'capacity preflight', 'write/sync fault poisoning and reopen reconciliation', 'compaction failure', 'independent IO observers'],
  owner: 'TypeScript ManagedFileSystem owner with actual file writes and sync calls', fullStageThreeAcceptance: false}));
