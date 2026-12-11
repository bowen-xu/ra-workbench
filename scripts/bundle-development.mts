import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod, cp, lstat, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createRequire, findPackageJSON} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareDoclingRuntime} from './prepare-docling-runtime.mts';
import {bundleCoreEntry} from './bundle-core-entry.mts';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {readonly version: string};
const bundle = path.join(root, '.tmp/Research Assistant Dev.app');
const renderer = path.join(root, '.tmp/desktop-renderer');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('DEVELOPMENT_BUNDLE_PLATFORM_UNVERIFIED');
execFileSync(process.execPath, ['scripts/build-desktop-renderer.mts'], {cwd: root, stdio: 'inherit'});
await stat(path.join(renderer, 'source-receipt.json'));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts'], {cwd: root, stdio: 'inherit'});
const rustDaemon = await prepareDoclingRuntime({root, profile: 'release',
  destination: path.join(root, '.tmp/docling-rust-release', process.platform === 'win32' ? 'research-docling-daemon.exe' : 'research-docling-daemon')});
await rm(path.join(root, '.tmp/desktop-build'), {recursive: true, force: true});
execFileSync(compilerExecutable(), ['-p', 'apps/desktop/tsconfig.json'],
  {cwd: root, stdio: 'inherit'});
await rm(bundle, {recursive: true, force: true});
await mkdir(path.dirname(bundle), {recursive: true});
await cp(path.join(path.dirname(require.resolve('electron')), 'dist/Electron.app'), bundle,
  {recursive: true, verbatimSymlinks: true});
const resources = path.join(bundle, 'Contents/Resources');
const application = path.join(resources, 'app');
await cp(path.join(root, '.tmp/desktop-build'), application, {recursive: true});
// Electron.app ships with Electron's own bundle icon. Replace it with the
// product icon before signing so Finder, Dock and generated installers all
// identify the Research Assistant application correctly.
const applicationIcon = path.join(root, 'apps/desktop/assets/icons/icon.icns');
await cp(applicationIcon, path.join(resources, 'research-assistant.icns'));
await stat(path.join(resources, 'research-assistant.icns'));
// Do not carry a stale incremental Electron tray helper into the bundle.
await rm(path.join(application, 'apps/desktop/src/main/docling-tray-helper.js'), {force: true});
await cp(path.join(root, 'apps/desktop/THIRD_PARTY_NOTICES.md'), path.join(application, 'apps/desktop/THIRD_PARTY_NOTICES.md'));
await cp(path.join(root, 'services/core/lib'), path.join(application, 'services/core/lib'), {recursive: true});
// Core receives Contents/Resources/app as its immutable resource root, just
// like the live development generation. Keep the independent Rust daemon
// under that same root so its menu-bar process is identical in both launch modes.
const doclingResource = path.join(application, 'docling');
await mkdir(doclingResource, {recursive: true});
await cp(rustDaemon, path.join(doclingResource, path.basename(rustDaemon)));
await cp(path.join(root, 'apps/desktop/docling-daemon/assets'), path.join(doclingResource, 'assets'), {recursive: true});
await cp(path.join(root, 'apps/desktop/docling-daemon/licenses'), path.join(doclingResource, 'licenses'), {recursive: true});
await stat(path.join(doclingResource, path.basename(rustDaemon)));
await stat(path.join(doclingResource, 'assets', 'menu-bar-logo.png'));
await cp(renderer, path.join(application, 'renderer'), {recursive: true});
await mkdir(path.join(application, 'renderer/migration-query'), {recursive: true});
await cp(path.join(root, 'services/core/src/notes/catalog/icu_collator.wasm'),
  path.join(application, 'renderer/migration-query/icu_collator.wasm'));
await cp(path.join(application, 'tests/compatibility/query-browser-worker.js'),
  path.join(application, 'renderer/migration-query/query-browser-worker.js'));
await writeFile(path.join(application, 'package.json'), JSON.stringify({
  name: 'research-assistant-development', version: packageJson.version, type: 'module',
  main: 'apps/desktop/src/main/index.js',
  researchAssistantDistribution: 'development',
}, null, 2) + '\n');
await rm(path.join(resources, 'default_app.asar'), {force: true});

interface PackageMetadata {
  readonly name: string;
  readonly version: string;
  readonly files?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, {readonly optional?: boolean}>>;
}
const dependencies = new Map<string, {readonly name: string; readonly version: string; readonly source: string}>();
const copied = new Map<string, string>();

async function locatePackage(name: string, base: string): Promise<string> {
  // Resolve package identity even when its exports are ESM-only or seal package.json.
  const metadataPath = findPackageJSON(name, base);
  if (metadataPath === undefined) throw new Error(`DEVELOPMENT_DEPENDENCY_MISSING: ${name}`);
  const metadata: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
  if (metadata === null || typeof metadata !== 'object' || !('name' in metadata) || metadata.name !== name) {
    throw new Error(`DEVELOPMENT_DEPENDENCY_INVALID: ${name}`);
  }
  return realpath(path.dirname(metadataPath));
}

async function linkDependency(name: string, modules: string, target: string): Promise<void> {
  const link = path.join(modules, name);
  await mkdir(path.dirname(link), {recursive: true});
  try { await lstat(link); return; }
  catch (cause) { if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause; }
  await symlink(path.relative(path.dirname(link), target), link, 'dir');
}

async function copyDependency(name: string, base: string): Promise<string> {
  const source = await locatePackage(name, base);
  const metadata = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')) as PackageMetadata;
  const previous = copied.get(source);
  if (previous) return previous;
  // Preserve each dependency's own resolved graph, including simultaneous versions.
  const identity = name.replace(/[@/]/g, '_') + '-' + metadata.version + '-'
    + createHash('sha256').update(source).digest('hex').slice(0, 8);
  const destination = path.join(application, 'node_modules/.store', identity);
  copied.set(source, destination);
  dependencies.set(identity, {name, version: metadata.version, source});
  const ownedFiles = name.startsWith('@research-assistant/')
    ? new Set(['package.json', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'NOTICE', 'NOTICE.md', ...(metadata.files ?? ['lib'])]) : undefined;
  await cp(source, destination, {recursive: true, filter: file => {
    const top = path.relative(source, file).split(path.sep)[0];
    return top !== 'node_modules' && (top === '' || ownedFiles === undefined || ownedFiles.has(top ?? ''));
  }});
  const dependencyBase = path.join(source, 'package.json');
  const required = new Set(Object.keys(metadata.dependencies ?? {}));
  for (const peer of Object.keys(metadata.peerDependencies ?? {})) {
    if (!metadata.peerDependenciesMeta?.[peer]?.optional && !peer.startsWith('@types/')) required.add(peer);
  }
  for (const dependency of required) {
    await linkDependency(dependency, path.join(destination, 'node_modules'),
      await copyDependency(dependency, dependencyBase));
  }
  return destination;
}

for (const dependency of ['@appthreat/sqlite3', '@lancedb/lancedb', 'apache-arrow', 'node-pty', 'onnxruntime-node', 'koffi']) {
  await linkDependency(dependency, path.join(application, 'node_modules'), await copyDependency(dependency, path.join(root, 'package.json')));
}
const coreManifestPath = path.join(root, 'services/core/package.json');
const coreManifest = JSON.parse(await readFile(coreManifestPath, 'utf8')) as PackageMetadata;
for (const dependency of Object.keys(coreManifest.dependencies ?? {})) {
  await linkDependency(dependency, path.join(application, 'services/core/lib/node_modules'),
    await copyDependency(dependency, coreManifestPath));
}
await bundleCoreEntry({workbenchRoot: root, coreLibDirectory: path.join(application, 'services/core/lib')});
const lanceBase = path.join(await locatePackage('@lancedb/lancedb', path.join(root, 'package.json')), 'package.json');
await linkDependency('@lancedb/lancedb-darwin-arm64', path.join(application, 'node_modules'),
  await copyDependency('@lancedb/lancedb-darwin-arm64', lanceBase));
// The npm 1.1.0 macOS prebuild publishes its executable helper without execute bits.
// Apply the executable mode in the owned development artifact before signing.
await chmod(path.join(application, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'), 0o755);
const plist = path.join(bundle, 'Contents/Info.plist');
for (const [key, value] of Object.entries({CFBundleIdentifier: 'com.bowenxu.research-assistant.dev',
  CFBundleName: 'Research Assistant Dev', CFBundleDisplayName: 'Research Assistant Dev',
  CFBundleIconFile: 'research-assistant.icns',
  CFBundleShortVersionString: packageJson.version, CFBundleVersion: packageJson.version})) {
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist]);
}
for (const [key, expected] of [['CFBundleIdentifier', 'com.bowenxu.research-assistant.dev'],
  ['CFBundleIconFile', 'research-assistant.icns'],
  ['CFBundleShortVersionString', packageJson.version], ['CFBundleVersion', packageJson.version]] as const) {
  const actual = execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], {encoding: 'utf8'}).trim();
  if (actual !== expected) throw new Error(`DEVELOPMENT_PLIST_${key}_MISMATCH`);
}
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], {stdio: 'inherit'});
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {stdio: 'inherit'});
const resolved = await realpath(bundle);
if (!resolved.startsWith(path.join(root, '.tmp') + path.sep)) throw new Error('DEVELOPMENT_BUNDLE_PATH_INVALID');
const identifier = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], {encoding: 'utf8'}).trim();
if (identifier !== 'com.bowenxu.research-assistant.dev') throw new Error('DEVELOPMENT_BUNDLE_ID_INVALID');

async function hashFiles(directory: string, prefix = ''): Promise<{path: string; sha256: string}[]> {
  const files: {path: string; sha256: string}[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const relative = prefix + entry.name;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await hashFiles(file, relative + '/'));
    if (entry.isFile() && (entry.name.endsWith('.node') || entry.name.endsWith('.dylib'))) {
      files.push({path: relative, sha256: createHash('sha256').update(await readFile(file)).digest('hex')});
    }
  }
  return files;
}
await mkdir(path.join(root, '.tmp/stages-1-2'), {recursive: true});
await writeFile(path.join(root, '.tmp/stages-1-2/development-bundle.json'), JSON.stringify({
  status: 'passed', bundle: resolved, identifier, platform: process.platform, architecture: process.arch,
  distribution: 'unpacked-development-app', doclingResource: `docling/${path.basename(rustDaemon)}`, dependencies: Object.fromEntries(dependencies),
  nativeFiles: await hashFiles(path.join(application, 'node_modules')),
}, null, 2) + '\n');
console.log(`Development bundle verified at ${resolved}`);
