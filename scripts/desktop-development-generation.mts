import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {compilerExecutable} from './typescript-compiler.mts';
import {emitIncrementalProject, withCoreBuildLock} from './core-build-cache.mts';
import {prepareDoclingRuntime} from './prepare-docling-runtime.mts';

const owned = new Map([
  ['@research-assistant/node-runtime', 'packages/node-runtime'],
  ['@research-assistant/agent-core', 'packages/agent-core'],
  ['@research-assistant/data-runtime', 'packages/data-runtime'],
  ['@research-assistant/workbench-capabilities', 'packages/workbench-capabilities'],
]);
interface Metadata {name: string; version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>}
async function metadata(file: string): Promise<Metadata> {return JSON.parse(await readFile(file, 'utf8')) as Metadata;}
function execute(program: string, arguments_: readonly string[], root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, arguments_, {cwd: root, stdio: 'inherit'});
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`DESKTOP_DEV_COMPILER_FAILED: ${code ?? signal}`)));
  });
}

/** Immutable owned JS/metadata per running application; installed public SDK and
 * third-party packages retain their exact resolved package identities. */
export async function buildDesktopDevelopmentGeneration(root: string): Promise<string> {
  const timings = process.env.RESEARCH_ASSISTANT_STARTUP_TIMINGS === '1', started = performance.now();
  const mark = (name: string) => {if (timings) console.error(`[desktop-generation] ${name} ${(performance.now() - started).toFixed(1)}ms`);};
  await execute(process.execPath, ['scripts/build-core-runtime.mts', '--incremental'], root);
  mark('core-built');
  const rustDaemon = await prepareDoclingRuntime({root, profile: 'release',
    destination: path.join(root, '.tmp/desktop-development/docling-rust', process.platform === 'win32' ? 'research-docling-daemon.exe' : 'research-docling-daemon')});
  mark('docling-prepared');
  return withCoreBuildLock(root, async () => {
    await emitIncrementalProject({root, key: 'desktop-development', configuration: 'apps/desktop/tsconfig.json',
      sourceDirectories: ['apps/desktop/src'], outputDirectory: '.tmp/desktop-build',
      compile: buildInfo => execute(compilerExecutable(), ['-p', 'apps/desktop/tsconfig.json', '--incremental', '--tsBuildInfoFile', buildInfo, '--pretty', 'false'], root),
    });
    mark('desktop-built');
    const parent = path.join(root, '.tmp/desktop-development/generations'); await mkdir(parent, {recursive: true});
    const generation = await mkdtemp(path.join(parent, 'generation-'));
    await cp(path.join(root, '.tmp/desktop-build'), generation, {recursive: true});
    mark('desktop-copied');
    // A previous incremental build may retain the removed Electron tray helper.
    // The Rust daemon is the sole macOS menu-bar owner.
    await rm(path.join(generation, 'apps/desktop/src/main/docling-tray-helper.js'), {force: true});
    await cp(path.join(root, 'services/core/lib'), path.join(generation, 'services/core/lib'), {recursive: true});
    mark('core-copied');
    const coreProfile = process.env.RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE ?? 'production';
    if (coreProfile !== 'production' && coreProfile !== 'development') throw new Error('DESKTOP_DEV_CORE_PROFILE_INVALID');
    if (coreProfile === 'development') {
      const manifestPath = path.join(generation, 'services/core/lib/package.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {imports?: Record<string, string>};
      if (manifest.imports === undefined) throw new Error('DESKTOP_DEV_CORE_PROFILE_IMPORTS_MISSING');
      manifest.imports['#app-build-profile'] = './src/app/build-profiles/development.mjs';
      manifest.imports['#app-development-entries'] = './src/app/build-profiles/development-entries.mjs';
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    }
    const doclingResource = path.join(generation, 'docling');
    await mkdir(doclingResource, {recursive: true});
    await cp(rustDaemon, path.join(doclingResource, path.basename(rustDaemon)));
    await cp(path.join(root, 'apps/desktop/docling-daemon/assets'), path.join(doclingResource, 'assets'), {recursive: true});
    await cp(path.join(root, 'apps/desktop/docling-daemon/licenses'), path.join(doclingResource, 'licenses'), {recursive: true});
    const coreManifest = path.join(root, 'services/core/package.json'), core = await metadata(coreManifest);
    const workbenchManifest = path.join(root, 'package.json'), workbench = await metadata(workbenchManifest);
    const modules = path.join(generation, 'node_modules'); await mkdir(modules, {recursive: true});
    for (const [name, directory] of owned) {
      const destination = path.join(modules, name); await mkdir(destination, {recursive: true});
      await cp(path.join(root, directory, 'package.json'), path.join(destination, 'package.json'));
      if (name === '@research-assistant/workbench-capabilities')
        await cp(path.join(root, directory, 'capabilities.json'), path.join(destination, 'capabilities.json'));
      else await cp(path.join(root, directory, 'lib'), path.join(destination, 'lib'), {recursive: true});
    }
    const names = new Set([...Object.keys(workbench.devDependencies ?? {}), ...Object.keys(core.dependencies ?? {})]);
    for (const name of names) {
      if (owned.has(name) || name === 'electron') continue;
      const found = findPackageJSON(name, Object.hasOwn(core.dependencies ?? {}, name) ? coreManifest : workbenchManifest);
      if (found === undefined || (await metadata(found)).name !== name) throw new Error('DESKTOP_DEV_DEPENDENCY_MISSING: ' + name);
      const target = path.join(modules, name); await mkdir(path.dirname(target), {recursive: true});
      await symlink(await realpath(path.dirname(found)), target, 'dir');
    }
    // A copied owned producer loses its original node_modules ancestry. Preserve
    // that producer's exact resolved dependencies, rather than flattening it to
    // Core's versions or relying on the developer checkout during a restart.
    for (const [owner, directory] of owned) {
      const manifest = path.join(root, directory, 'package.json'), producer = await metadata(manifest);
      for (const name of Object.keys(producer.dependencies ?? {})) {
        const target = path.join(modules, owner, 'node_modules', name); await mkdir(path.dirname(target), {recursive: true});
        if (owned.has(name)) await symlink(path.join(modules, name), target, 'dir');
        else {
          const found = findPackageJSON(name, manifest);
          if (found === undefined || (await metadata(found)).name !== name) throw new Error('DESKTOP_DEV_DEPENDENCY_MISSING: ' + name);
          await symlink(await realpath(path.dirname(found)), target, 'dir');
        }
      }
    }
    mark('dependencies-linked');
    // A copied node-runtime package must retain the worker entrypoints that
    // its public adapters resolve relative to their emitted module URL. Fail
    // the generation before launch instead of surfacing a renderer plugin
    // filesystem error from a partially copied package.
    for (const relative of ['lib/file-lock.worker.mjs', 'lib/cpu-worker.worker.mjs']) {
      try {await stat(path.join(modules, '@research-assistant/node-runtime', relative));}
      catch {throw new Error(`DESKTOP_DEV_PACKAGE_INCOMPLETE: @research-assistant/node-runtime/${relative}`);}
    }
    for (const relative of [path.basename(rustDaemon), 'assets/menu-bar-logo.png']) {
      try {await stat(path.join(doclingResource, relative));}
      catch {throw new Error(`DESKTOP_DEV_PACKAGE_INCOMPLETE: docling/${relative}`);}
    }
    await writeFile(path.join(generation, 'package.json'), JSON.stringify({name: 'research-assistant-development',
      version: workbench.version, type: 'module', main: 'apps/desktop/src/main/development-direct-entry.js', developmentGeneration: 1}) + '\n');
    mark('generation-complete'); return generation;
  });
}
