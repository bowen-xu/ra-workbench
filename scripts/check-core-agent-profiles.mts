import {execFileSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 2) throw new Error('CORE_AGENT_PROFILES_CHECK_ARGUMENT_INVALID');
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts', '--with-agent-profile-tests'],
  {cwd: root, stdio: 'inherit'});
const lib = path.join(root, 'services/core/lib');
const relative = 'tests/original/agent';
const groups = ['execution-profile-transition-original', 'repository-submissions-original', 'repository-canonical-history-original'] as const;
const tests: string[] = [];
for (const group of groups) {
  const directory = path.join(lib, relative, group);
  tests.push(...(await readdir(directory)).filter(name => name.endsWith('.test.mjs'))
    .sort().map(name => path.join(directory, name)));
}
if (tests.length !== 20) throw new Error('CORE_AGENT_PROFILES_TESTS_MISSING');
const arguments_ = ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=60000'];
const environment = {...process.env, RA_CORE_TEST_SQL_ADAPTER: 'worker'};
execFileSync(process.execPath, [...arguments_, ...tests], {cwd: root, stdio: 'inherit', env: environment});
// Select the original development gate in a copy of these exact emitted producers.
// The application output keeps its actual production profile and installed SDK.
const temporary = path.join(root, '.tmp'); await mkdir(temporary, {recursive: true});
const fixture = await mkdtemp(path.join(temporary, 'core-agent-profiles-'));
try {
  await cp(lib, fixture, {recursive: true});
  await symlink(path.join(root, 'services/core/node_modules'), path.join(fixture, 'node_modules'), 'dir');
  const manifestPath = path.join(fixture, 'package.json');
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest === null || typeof manifest !== 'object') throw new Error('CORE_AGENT_PROFILES_MANIFEST_INVALID');
  const imports: unknown = Reflect.get(manifest, 'imports');
  if (imports === null || typeof imports !== 'object') throw new Error('CORE_AGENT_PROFILES_IMPORTS_INVALID');
  Reflect.set(imports, '#app-build-profile', './src/app/build-profiles/development.mjs');
  Reflect.set(imports, '#app-development-entries', './src/app/build-profiles/development-entries.mjs');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  execFileSync(process.execPath, [...arguments_, '--test-name-pattern',
    '^previous_model_uses_current_codec_without_changing_its_saved_policy$',
    path.join(fixture, relative, groups[0], 'factory-auth.test.mjs')],
  {cwd: root, stdio: 'inherit', env: environment});
} finally {await rm(fixture, {recursive: true, force: true});}
console.info(JSON.stringify({status: 'passed', originalTestFiles: tests.length, originalCases: 75,
  developmentPreviewExecuted: true, emittedJavaScript: true, sqlAdapter: 'worker', fullAgentParityAccepted: false}));
