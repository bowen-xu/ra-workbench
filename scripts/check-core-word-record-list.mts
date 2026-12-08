/** Finite candidate acceptance, never a production admission switch.
 * node scripts/check-core-word-record-list.mts --package <built-package>
 *   --scenario <plugin-owned-json> --sdk-root <frozen-installed-sdk-root>
 * Run outside the sandbox. The complete Core/test closure is strictly emitted
 * into a new OS temporary directory. Only that disposable output loses the
 * unpublished admission throw; source, capabilities and shared lib stay intact.
 */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {copyCoreResources} from './core-build-cache.mts';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2), names = ['--package', '--scenario', '--sdk-root'];
assert.equal(args.length, 6, 'provide exactly --package, --scenario and --sdk-root');
const options = new Map<string, string>();
for (let index = 0; index < args.length; index += 2) {
  const name = args[index], value = args[index + 1];
  assert.ok(name && names.includes(name) && !options.has(name) && value && path.isAbsolute(value));
  options.set(name, await realpath(value));
}
const packagePath = options.get('--package'), scenarioPath = options.get('--scenario'), sdk = options.get('--sdk-root');
assert.ok(packagePath && scenarioPath && sdk);
assert.ok((await lstat(packagePath)).isDirectory() && (await lstat(scenarioPath)).isFile());
const sha = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');
const userConfigs = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
const originalConfigs = await Promise.all(userConfigs.map(name => readFile(path.join(root, name))));
const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'ra-word-list-contract-')));
const output = path.join(temporary, 'core'), service = path.join(root, 'services/core');
let completed = false;
try {
  const mappings: Record<string, readonly string[]> = {};
  for (const name of ['workbench-sdk', 'workbench-backend-sdk', 'agent-api', 'semantic-engine-api']) {
    const installed = path.join(sdk, 'web', name);
    assert.ok((await lstat(installed)).isDirectory(), 'frozen public SDK package missing: ' + name);
    mappings['@research-assistant/' + name] = [path.join(installed, 'lib/index.d.ts')];
    mappings['@research-assistant/' + name + '/*'] = [path.join(installed, 'lib/*.d.ts')];
  }
  const configuration = path.join(temporary, 'tsconfig.json');
  await writeFile(configuration, JSON.stringify({extends: path.join(service, 'tsconfig.build.json'), compilerOptions: {
    rootDir: service, outDir: output, noEmit: false, noEmitOnError: true, declaration: false,
    sourceMap: false, incremental: false, paths: mappings,
    typeRoots: [path.join(service, 'node_modules/@types'), path.join(root, 'node_modules/@types')],
  }, include: [path.join(service, 'src/**/*.mts'), path.join(service, 'src/**/*.ts'),
    path.join(service, 'tests/acceptance/word-record-list*.mts')], exclude: []}, null, 2));
  const compiler = compilerExecutable(), scriptConfiguration = path.join(temporary, 'tsconfig-script.json');
  await writeFile(scriptConfiguration, JSON.stringify({extends: path.join(root, 'tsconfig.node.json'),
    compilerOptions: {noEmit: true, allowImportingTsExtensions: true, typeRoots: [path.join(root, 'node_modules/@types')]},
    files: [fileURLToPath(import.meta.url)], include: []}));
  execFileSync(compiler, ['-p', scriptConfiguration, '--pretty', 'false'], {cwd: root, stdio: 'inherit'});
  execFileSync(compiler, ['-p', configuration, '--pretty', 'false'], {cwd: root, stdio: 'inherit'});
  await copyCoreResources(path.join(service, 'src'), path.join(output, 'src'));
  const metadata = JSON.parse(await readFile(path.join(service, 'package.json'), 'utf8')) as {imports: Record<string, string>};
  const imports = Object.fromEntries(Object.entries(metadata.imports).map(([name, value]) => [name, value.replace(/\.mts$/u, '.mjs')]));
  await writeFile(path.join(output, 'package.json'), JSON.stringify({...metadata, imports}));
  // Resolve public runtime dependencies without mutating any shared install.
  const modules = path.join(output, 'node_modules'); await mkdir(modules);
  const dependencyRoots = [path.join(service, 'node_modules'), path.join(root, 'node_modules')];
  const moduleNames = new Set<string>();
  for (const location of dependencyRoots) for (const entry of await readdir(location)) {
    if (entry === '@research-assistant' || moduleNames.has(entry)) continue;
    moduleNames.add(entry); await symlink(path.join(location, entry), path.join(modules, entry));
  }
  const scope = path.join(modules, '@research-assistant'); await mkdir(scope);
  const scopedNames = new Set<string>();
  for (const location of dependencyRoots) {
    const sourceScope = path.join(location, '@research-assistant');
    for (const entry of await readdir(sourceScope)) {
      if (scopedNames.has(entry)) continue;
      scopedNames.add(entry);
      const frozen = path.join(sdk, 'web', entry);
      const useFrozen = ['workbench-sdk', 'workbench-backend-sdk', 'agent-api', 'semantic-engine-api'].includes(entry)
        && await lstat(frozen).then(value => value.isDirectory(), () => false);
      await symlink(useFrozen ? frozen : path.join(sourceScope, entry), path.join(scope, entry));
    }
  }
  const declaration = path.join(output, 'src/plugin-data/declaration.mjs');
  const before = await readFile(declaration, 'utf8');
  const gate = /^\s*throw RuntimePluginError\.new\('plugin_file_results_unsupported', [^\n]+\n/gmu;
  assert.equal([...before.matchAll(gate)].length, 1, 'unpublished gate must exist exactly once; update this finite acceptance when production opens');
  const after = before.replace(gate, '\n'); await writeFile(declaration, after);
  console.info(JSON.stringify({stage: 'isolated-candidate-only', temporary, strictCompile: true,
    packagePath, scenarioPath, sdkRoot: sdk, packageManifestSha256: sha(await readFile(path.join(packagePath, 'manifest.json'))),
    scenarioSha256: sha(await readFile(scenarioPath)), declarationBeforeSha256: sha(Buffer.from(before)),
    declarationAfterSha256: sha(Buffer.from(after)), productionSourceOrCapabilitiesChanged: false}));
  const runtimeTemporary = path.join(temporary, 'runtime-temp'); await mkdir(runtimeTemporary);
  execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1',
    '--test-timeout=180000', path.join(output, 'tests/acceptance/word-record-list.test.mjs')], {
    cwd: root, stdio: 'inherit', env: {...process.env, TMPDIR: runtimeTemporary, TMP: runtimeTemporary, TEMP: runtimeTemporary, RA_WORD_LIST_CANDIDATE_PACKAGE: packagePath, RA_WORD_LIST_SCENARIO: scenarioPath},
  });
  completed = true;
} finally {
  const current = await Promise.all(userConfigs.map(name => readFile(path.join(root, name))));
  originalConfigs.forEach((bytes, index) => assert.deepEqual(current[index], bytes, 'user configuration changed during this run: ' + userConfigs[index]));
  if (completed) {await rm(temporary, {recursive: true, force: true}); console.info(JSON.stringify({status: 'passed', temporaryBuildRemoved: true, userConfigsUnchanged: true,
    isolatedCandidateAdmissionOnly: true, normalInstallationOrGuiAccepted: false}));}
  else console.error(JSON.stringify({retainedBuild: temporary, completed: false, normalInstallationOrGuiAccepted: false}));
}
