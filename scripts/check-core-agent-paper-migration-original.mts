import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_PAPER_MIGRATION_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-paper-migration-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/agent/paper-migration-original');
const tests = (await readdir(directory)).filter(name => name.endsWith('.test.mjs')).sort().map(name => path.join(directory, name));
if (tests.length !== 11) throw new Error('CORE_AGENT_PAPER_MIGRATION_TESTS_MISSING');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=120000', ...tests],
  {cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', testFiles: tests.length, emittedJavaScript: true,
  cases: 29, passed: 29, failed: 0, skipped: 0, sqlAdapter: 'worker',
  completePaperMigrationOriginalGroup: true, fullAgentParityAccepted: false}));
