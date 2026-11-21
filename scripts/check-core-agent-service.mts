import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_SERVICE_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-service-tests'],
  {cwd: root, stdio: 'inherit'});
const original = path.join(root, 'services/core/lib/tests/original/agent');
const groups = ['service-lifecycle-original', 'service-admission-original', 'service-recovery-original'];
const tests: string[] = [];
for (const group of groups) {
  const directory = path.join(original, group);
  tests.push(...(await readdir(directory)).filter(name => name.endsWith('.test.mjs')
    && name !== 'receipt-crash-child.test.mjs').sort().map(name => path.join(directory, name)));
}
if (tests.length !== 19) throw new Error('CORE_AGENT_SERVICE_TESTS_MISSING');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
  '--test-timeout=60000', ...tests],
{cwd: root, stdio: 'inherit', env: {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'}});
console.info(JSON.stringify({status: 'passed', testFiles: tests.length,
  emittedJavaScript: true, sqlAdapter: 'worker', completeServiceLifecycleGroup: true, completeAdmissionRecoveryGroups: true,
  receiptCrashCuts: 4,
  fullAgentParityAccepted: false}));
