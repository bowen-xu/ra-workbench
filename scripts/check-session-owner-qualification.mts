/** Explicit real-combined-package qualification. Run outside the sandbox:
 * node scripts/check-session-owner-qualification.mts --package <built-package>
 *   --sdk-root <frozen-installed-sdk-root>
 * Strict isolated emit, then keep the actual Core schema alive while the actual
 * bundle activates through the production frontend loader and SDK facade plugin.
 * No production admission, installation or UI selector is changed.
 */
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {copyCoreResources} from './core-build-cache.mts';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2), names = ['--package', '--sdk-root'];
assert.equal(args.length, 4, 'provide exactly --package and --sdk-root');
const options = new Map<string, string>();
for (let index = 0; index < args.length; index += 2) {
  const name = args[index], value = args[index + 1];
  assert.ok(name && names.includes(name) && !options.has(name) && value && path.isAbsolute(value));
  options.set(name, await realpath(value));
}
const packagePath = options.get('--package'), sdk = options.get('--sdk-root');
assert.ok(packagePath && sdk);
assert.ok((await lstat(packagePath)).isDirectory());
const sha = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');
const userConfigs = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
const originalConfigs = await Promise.all(userConfigs.map(name => readFile(path.join(root, name))));
const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'ra-session-owner-contract-')));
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
    path.join(service, 'tests/acceptance/session-owner-qualification*.mts')], exclude: []}, null, 2));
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
  const runtimeTemporary = path.join(temporary, 'runtime-temp'); await mkdir(runtimeTemporary);
  const report = path.join(temporary, 'core-ready.json');
  const child = spawn(process.execPath, ['--no-experimental-strip-types', path.join(output, 'tests/acceptance/session-owner-qualification.test.mjs')], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, TMPDIR: runtimeTemporary, TMP: runtimeTemporary, TEMP: runtimeTemporary,
      RA_SESSION_COMBINED_PACKAGE: packagePath, RA_SESSION_QUALIFICATION_REPORT: report, RA_SESSION_QUALIFICATION_HOLD_STDIN: '1'},
  });
  child.stdout.pipe(process.stdout, {end: false}); child.stderr.pipe(process.stderr, {end: false});
  let settled = false, exitCode: number | null | undefined;
  const exit = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {settled = true; exitCode = code; resolve();});
  });
  try {
    const readyUntil = Date.now() + 90_000;
    while (!await lstat(report).then(value => value.isFile(), () => false)) {
      assert.equal(settled, false, 'Core exited before genuine schema/scope readiness');
      assert.ok(Date.now() < readyUntil, 'Core qualification readiness deadline');
      await delay(50);
    }
    assert.equal(settled, false);
    const evidence = JSON.parse(await readFile(report, 'utf8')) as {coreProcessId: number; packageKey: string};
    assert.equal(evidence.coreProcessId, child.pid, 'the held actual Core owner must still be the same process');
    const webTest = path.join(root, 'apps/web/tests/acceptance/runtimePluginSessionSelection.package.acceptance.tsx');
    const webConfiguration = path.join(temporary, 'vitest.config.mts');
    const installedWebModules = await realpath(path.join(root, 'apps/web/node_modules'));
    const installedWorkspaceModules = path.resolve(installedWebModules, '../../../node_modules');
    assert.ok((await lstat(installedWorkspaceModules)).isDirectory());
    await symlink(path.join(root, 'node_modules'), path.join(temporary, 'node_modules'));
    const publicPureAliases = ['activation', 'manifest', 'composition', 'configuration', 'transport'].map(name =>
      ({find: '@research-assistant/workbench-sdk/' + name, replacement: path.join(sdk, 'web/workbench-sdk/lib', name + '.js')}));
    publicPureAliases.push({find: '@research-assistant/workbench-sdk', replacement: path.join(sdk, 'web/workbench-sdk/lib/index.js')});
    await writeFile(webConfiguration, `import {mergeConfig,defineConfig} from 'vitest/config';
import base from ${JSON.stringify(path.join(root, 'vitest.config.mts'))};
import {runtimeSdkPlugin} from ${JSON.stringify(path.join(root, 'apps/web/runtimeSdkPlugin.ts'))};
// Test-only module loading reuses the production resolveId/load hooks.
// This test does not generate build output.
const producer=runtimeSdkPlugin('1','none');
const sdk={name:'session-qualification-production-resolution-hooks',resolveId:producer.resolveId,load:producer.load};
export default mergeConfig(base,defineConfig({root:${JSON.stringify(root)},plugins:[sdk],
resolve:{alias:${JSON.stringify(publicPureAliases)}},cacheDir:${JSON.stringify(path.join(temporary, 'vite-cache'))},build:{outDir:${JSON.stringify(path.join(root, '.tmp/session-owner-qualification-unused'))}},
server:{fs:{strict:true,allow:[${JSON.stringify(root)},${JSON.stringify(runtimeTemporary)},${JSON.stringify(installedWebModules)},${JSON.stringify(installedWorkspaceModules)}]}},
test:{include:[${JSON.stringify(webTest)}],exclude:[],environment:'happy-dom',maxWorkers:1,testTimeout:120000,hookTimeout:120000}}));`);
    // Resolve the public CLI of the existing installed test runner; no install or cache update.
    const require = createRequire(import.meta.url), vitestPackage = require.resolve('vitest/package.json');
    const vitest = path.join(path.dirname(vitestPackage), 'vitest.mjs');
    console.info(JSON.stringify({stage:'simultaneous-core-and-frontend-qualification',temporary,sourceRoot:root,
      packagePath,sdkRoot:sdk,report,packageKey:evidence.packageKey,coreProcessId:child.pid,productionGateChanged:false}));
    execFileSync(process.execPath, [vitest, 'run', '--config', webConfiguration, '--configLoader', 'runner'], {cwd: root, stdio: 'inherit',
      env: {...process.env, RA_SESSION_QUALIFICATION_REPORT: report}});
    assert.equal(settled, false, 'Core must remain open throughout actual frontend activation');
  } finally {child.stdin.end(); await exit;}
  assert.equal(exitCode, 0, 'all actual Core qualification contracts must pass');
  completed = true;
} finally {
  const current = await Promise.all(userConfigs.map(name => readFile(path.join(root, name))));
  originalConfigs.forEach((bytes, index) => assert.deepEqual(current[index], bytes, 'user configuration changed during this run: ' + userConfigs[index]));
  if (completed) {await rm(temporary, {recursive: true, force: true}); console.info(JSON.stringify({status:'passed',temporaryBuildRemoved:true,userConfigsUnchanged:true,
    sessionUiMounted:false,legacySplitPackagePairingProved:false,productionBehaviorChanged:false}));}
  else console.error(JSON.stringify({retainedBuild:temporary,completed:false,productionBehaviorChanged:false}));
}
