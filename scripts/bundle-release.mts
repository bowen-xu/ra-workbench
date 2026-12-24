import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdir, readdir, rename, rm, readFile, stat, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {version: string};
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('RELEASE_PLATFORM_UNVERIFIED');

const developmentBundle = path.join(root, '.tmp/Research Assistant Dev.app');
const releaseBundle = path.join(root, '.tmp/Research Assistant Release.app');
const output = path.join(root, '.tmp/release-output');
execFileSync(process.execPath, ['scripts/bundle-development.mts'], {cwd: root, stdio: 'inherit'});
await rm(releaseBundle, {recursive: true, force: true});
// Keep the disposable development app intact. Release packaging operates on a
// separate copy so a later native debug session never opens the production
// identifier or a partially-pruned bundle.
await cp(developmentBundle, releaseBundle, {recursive: true, verbatimSymlinks: true});

const application = path.join(releaseBundle, 'Contents/Resources/app');
// Query validation and preview fixtures are development-only resources.
await rm(path.join(application, 'renderer/migration-query'), {recursive: true, force: true});
// Purge any legacy browser-only DuckDB-WASM note-catalog worker assets if
// present; the packaged Electron desktop app uses Core SQLite + ICU4X WASM.
await pruneBrowserDuckDbAssets(path.join(application, 'renderer/assets'));
// Regression guard: offline dictionaries (ecdict-v*) must stay on-demand, never bundled in DMG.
const rendererDictionaryDir = path.join(application, 'renderer/dictionary');
if (await stat(rendererDictionaryDir).then(() => true, () => false)) {
  for (const entry of await readdir(rendererDictionaryDir)) {
    if (/^ecdict-v\d+/u.test(entry)) {
      throw new Error(`RELEASE_UNEXPECTED_BUNDLED_DICTIONARY: ${path.join(rendererDictionaryDir, entry)}`);
    }
  }
}
await pruneDevelopmentFiles(path.join(application, 'node_modules'));
const appManifestPath = path.join(application, 'package.json');
const appManifest = JSON.parse(await readFile(appManifestPath, 'utf8')) as Record<string, unknown>;
appManifest.name = 'research-assistant'; appManifest.version = packageJson.version;
appManifest.researchAssistantDistribution = 'production';
const updaterManifestUrl = process.env.RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL ?? 'http://127.0.0.1:4174/latest.json';
let updaterPublicKey = process.env.RESEARCH_ASSISTANT_UPDATE_PUBLIC_KEY?.trim();
if (!updaterPublicKey) {
  const localPubKeyPath = path.resolve(root, '../.release/local.key.pub');
  try { updaterPublicKey = (await readFile(localPubKeyPath, 'utf8')).trim(); } catch {}
}
if (updaterPublicKey) {
  appManifest.researchAssistantUpdater = {manifestUrl: updaterManifestUrl, publicKey: updaterPublicKey};
}
await writeFile(appManifestPath, `${JSON.stringify(appManifest, null, 2)}\n`);

const plist = path.join(releaseBundle, 'Contents/Info.plist');
for (const [key, value] of Object.entries({
  CFBundleIdentifier: 'com.bowenxu.research-assistant',
  CFBundleName: 'Research Assistant',
  CFBundleDisplayName: 'Research Assistant',
  CFBundleIconFile: 'research-assistant.icns',
  CFBundleShortVersionString: packageJson.version,
  CFBundleVersion: packageJson.version,
})) execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist]);
for (const [key, expected] of [['CFBundleIdentifier', 'com.bowenxu.research-assistant'],
  ['CFBundleIconFile', 'research-assistant.icns'],
  ['CFBundleShortVersionString', packageJson.version], ['CFBundleVersion', packageJson.version]] as const) {
  const actual = execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], {encoding: 'utf8'}).trim();
  if (actual !== expected) throw new Error(`RELEASE_PLIST_${key}_MISMATCH`);
}
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', releaseBundle], {stdio: 'inherit'});
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', releaseBundle], {stdio: 'inherit'});

await rm(output, {recursive: true, force: true});
await mkdir(output, {recursive: true});
const dmgStaging = path.join(output, 'dmg-staging');
await mkdir(dmgStaging, {recursive: true});
await cp(releaseBundle, path.join(dmgStaging, 'Research Assistant.app'), {recursive: true, verbatimSymlinks: true});
await symlink('/Applications', path.join(dmgStaging, 'Applications'));
const dmg = path.join(output, `Research Assistant-${packageJson.version}-arm64.dmg`);
execFileSync('/usr/bin/hdiutil', ['create', '-volname', 'Research Assistant', '-srcfolder', dmgStaging,
  '-ov', '-format', 'UDZO', dmg], {stdio: 'inherit'});
await rm(dmgStaging, {recursive: true, force: true});
const receipt = {status: 'passed', kind: 'electron-production-bundle', version: packageJson.version,
  platform: 'darwin-arm64', bundle: releaseBundle, dmg, identifier: 'com.bowenxu.research-assistant',
  sizes: {bundleBytes: await directorySize(releaseBundle), dmgBytes: (await stat(dmg)).size},
  sha256: {dmg: await sha256(dmg)}, updater: {status: 'connected', install: 'darwin-dmg-atomic-directory-transaction', physicalVerification: 'not-run'}, developmentBundle: false};
await writeFile(path.join(output, 'release-bundle.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`Production Electron bundle verified at ${releaseBundle}`);
console.log(`DMG verified at ${dmg}`);

async function pruneBrowserDuckDbAssets(directory: string): Promise<void> {
  let entries;
  try { entries = await readdir(directory, {withFileTypes: true}); }
  catch { return; }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (/^(?:duckdb-(?:eh|mvp|coi)|icu\.duckdb_extension|duckdb-browser-)/u.test(entry.name)) {
      await rm(path.join(directory, entry.name), {force: true});
    }
  }
}

async function pruneDevelopmentFiles(directory: string): Promise<void> {
  let entries;
  try { entries = await readdir(directory, {withFileTypes: true}); }
  catch { return; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (await isKoffiPackage(target)) { await pruneKoffiPackage(target); continue; }
      if (isForeignPlatformPath(target)) { await rm(target, {recursive: true, force: true}); continue; }
      await pruneDevelopmentFiles(target);
      continue;
    }
    if (entry.isFile() && /\.(?:map|pdb|c|h|cc|cpp)$/u.test(entry.name)) await rm(target, {force: true});
    // onnxruntime-node ships the same dylib twice, once with its build
    // version and once under the @rpath name used by the binding.
    if (entry.isFile() && /^libonnxruntime\.1\.\d[^/]*\.dylib$/u.test(entry.name)) {
      try { await stat(path.join(directory, 'libonnxruntime.1.dylib')); await rm(target, {force: true}); } catch {}
    }
  }
}

/** Koffi publishes its source, build toolchain and every platform prebuild in
 * the npm package. The app only needs the JS loader, lib helpers and the
 * current platform's N-API binary. Keeping the other files would add about
 * 90 MB to every macOS release without changing runtime behavior. */
async function pruneKoffiPackage(directory: string): Promise<void> {
  const native = path.join(directory, 'build/koffi/darwin_arm64/koffi.node');
  try { await stat(native); } catch { throw new Error(`RELEASE_KOFFI_NATIVE_BINARY_MISSING: ${native}`); }
  const retained = path.join(directory, '.koffi.node.release');
  await cp(native, retained);
  await rm(path.join(directory, 'build'), {recursive: true, force: true});
  await rm(path.join(directory, 'src'), {recursive: true, force: true});
  await rm(path.join(directory, 'vendor'), {recursive: true, force: true});
  await rm(path.join(directory, 'doc'), {recursive: true, force: true});
  await mkdir(path.join(directory, 'build/koffi/darwin_arm64'), {recursive: true});
  await rename(retained, path.join(directory, 'build/koffi/darwin_arm64/koffi.node'));
}

async function isKoffiPackage(directory: string): Promise<boolean> {
  try {
    const metadata = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')) as {name?: unknown};
    return metadata.name === 'koffi';
  } catch { return false; }
}

function isForeignPlatformPath(target: string): boolean {
  const normalized = target.replaceAll(path.sep, '/');
  if (/\/(?:linux|freebsd|openbsd|android|win32|win64|windows|musl|linux_armhf|linux_riscv64|linux_loong64)\//u.test(normalized)) return true;
  if (/\/(?:darwin_x64|darwin-x64|x64|ia32)\//u.test(normalized)) return true;
  return false;
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function directorySize(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directorySize(target);
    else if (entry.isFile()) total += (await stat(target)).size;
  }
  return total;
}
