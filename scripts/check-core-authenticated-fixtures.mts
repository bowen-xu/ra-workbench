import {execFileSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AUTHENTICATED_FIXTURE_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-authenticated-tests'], {cwd: root, stdio: 'inherit'});
const directory = path.join(root, 'services/core/lib/tests/original/ai/authenticated-original');
const files = (await readdir(directory)).filter(file => file.endsWith('.test.mjs')).sort();
if (JSON.stringify(files) !== JSON.stringify(['agent.test.mjs', 'compaction.test.mjs', 'direct.test.mjs', 'process.test.mjs', 'tool.test.mjs'])) {
  throw new Error('CORE_AUTHENTICATED_ORIGINAL_INVENTORY_MISMATCH');
}
// Original explicit skips remain. This checks their emitted import closure and
// synthetic fixture contracts; it cannot authorize a login or provider request.
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000',
  ...files.map(file => path.join(directory, file)),
  path.join(root, 'services/core/lib/tests/contracts/authenticated-fixture-boundaries.test.mjs')],
{cwd: root, stdio: 'inherit'});
console.info(JSON.stringify({status: 'passed', originalTestFiles: files.length, originalCases: 25,
  originalCasesExplicitlySkipped: 25, syntheticFixtureCases: 3, emittedJavaScript: true,
  authenticatedProcessAcceptance: false, providerAcceptance: false, completeCoreAcceptance: false}));
