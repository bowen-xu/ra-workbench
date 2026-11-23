import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, realpath, stat, symlink, writeFile} from 'node:fs/promises';
import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {compilerExecutable} from './typescript-compiler.mts';
import {emitIncrementalProject, withCoreBuildLock} from './core-build-cache.mts';

const owned = new Map([
  ['@research-assistant/node-runtime', 'packages/node-runtime'],
  ['@research-assistant/agent-core', 'packages/agent-core'],
  ['@research-assistant/data-runtime', 'packages/data-runtime'],
  ['@research-assistant/docling-service', 'services/docling'],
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
  await execute(process.execPath, ['scripts/build-core-runtime.mts', '--incremental'], root);
  return withCoreBuildLock(root, async () => {
    await emitIncrementalProject({root, key: 'desktop-docling', configuration: 'services/docling/tsconfig.build.json',
      sourceDirectories: ['services/docling/src'], outputDirectory: '.tmp/desktop-development/docling-build',
      compile: buildInfo => execute(compilerExecutable(), ['-p', 'services/docling/tsconfig.build.json', '--incremental', '--tsBuildInfoFile', buildInfo,
        '--outDir', path.join(root, '.tmp/desktop-development/docling-build'), '--pretty', 'false'], root),
    });
    await emitIncrementalProject({root, key: 'desktop-development', configuration: 'apps/desktop/tsconfig.json',
      sourceDirectories: ['apps/desktop/src'], outputDirectory: '.tmp/desktop-build',
      compile: buildInfo => execute(compilerExecutable(), ['-p', 'apps/desktop/tsconfig.json', '--incremental', '--tsBuildInfoFile', buildInfo, '--pretty', 'false'], root),
    });
    const parent = path.join(root, '.tmp/desktop-development/generations'); await mkdir(parent, {recursive: true});
    const generation = await mkdtemp(path.join(parent, 'generation-'));
    await cp(path.join(root, '.tmp/desktop-build'), generation, {recursive: true});
    await cp(path.join(root, 'services/core/lib'), path.join(generation, 'services/core/lib'), {recursive: true});
    const doclingResource = path.join(generation, 'docling');
    await cp(path.join(root, '.tmp/desktop-development/docling-build'), path.join(doclingResource, 'entry'), {recursive: true});
    await cp(path.join(root, 'services/docling/assets'), path.join(doclingResource, 'assets'), {recursive: true});
    await writeFile(path.join(doclingResource, 'service.mjs'), Buffer.from('// Stable Docling resource entry; Core publishes an atomic runtime wrapper.\n'));
    const coreManifest = path.join(root, 'services/core/package.json'), core = await metadata(coreManifest);
    const workbenchManifest = path.join(root, 'package.json'), workbench = await metadata(workbenchManifest);
    const modules = path.join(generation, 'node_modules'); await mkdir(modules, {recursive: true});
    for (const [name, directory] of owned) {
      const destination = path.join(modules, name); await mkdir(destination, {recursive: true});
      await cp(path.join(root, directory, 'package.json'), path.join(destination, 'package.json'));
      if (name === '@research-assistant/docling-service') {
        await mkdir(path.join(destination, 'lib'), {recursive: true});
        for (const file of ['model-resources.mjs', 'model-resources.d.mts']) await cp(path.join(root, directory, 'lib', file), path.join(destination, 'lib', file));
      } else await cp(path.join(root, directory, 'lib'), path.join(destination, 'lib'), {recursive: true});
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
    // The daemon entry lives beside the generation, while its external
    // dependencies are staged under the owned package's exact dependency
    // graph. Expose that graph at the resource root so Node resolution from
    // docling/entry remains independent of the Electron bundle.
    await symlink(path.relative(path.dirname(path.join(doclingResource, 'node_modules')),
      path.join(modules, '@research-assistant/docling-service', 'node_modules')),
      path.join(doclingResource, 'node_modules'), 'dir');
    // A copied node-runtime package must retain the worker entrypoints that
    // its public adapters resolve relative to their emitted module URL. Fail
    // the generation before launch instead of surfacing a renderer plugin
    // filesystem error from a partially copied package.
    for (const relative of ['lib/file-lock.worker.mjs', 'lib/cpu-worker.worker.mjs']) {
      try {await stat(path.join(modules, '@research-assistant/node-runtime', relative));}
      catch {throw new Error(`DESKTOP_DEV_PACKAGE_INCOMPLETE: @research-assistant/node-runtime/${relative}`);}
    }
    for (const relative of ['service.mjs', 'entry/main.mjs', 'entry/tray-helper.mjs', 'assets/menu-bar-logo.png']) {
      try {await stat(path.join(doclingResource, relative));}
      catch {throw new Error(`DESKTOP_DEV_PACKAGE_INCOMPLETE: docling/${relative}`);}
    }
    await writeFile(path.join(generation, 'package.json'), JSON.stringify({name: 'research-assistant-development',
      version: workbench.version, type: 'module', main: 'apps/desktop/src/main/development-direct-entry.js', developmentGeneration: 1}) + '\n');
    return generation;
  });
}
