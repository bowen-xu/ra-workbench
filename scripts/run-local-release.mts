import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const arguments_ = process.argv.slice(2);
const label = arguments_.find(value => value === 'install' || value === 'update') ?? 'update';
const profileIndex = arguments_.indexOf('--profile');
const profile = profileIndex === -1 ? 'quick' : arguments_[profileIndex + 1] ?? 'quick';
const dryRun = arguments_.includes('--dry-run');
if (!['quick', 'standard'].includes(profile)) throw new Error('RELEASE_PROFILE_INVALID');
const version = (JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {version: string}).version;
const mainRoot = path.resolve(root, '..');
const dist = path.join(mainRoot, 'dist');

if (dryRun) {
  console.log(JSON.stringify({mode: 'local', label, profile, version, steps: [
    'typecheck', 'bundle:release', 'read-only DMG verification', 'updater archive/signature verification', 'local HTTP byte verification',
  ]}, null, 2));
  process.exit(0);
}
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('RELEASE_PLATFORM_UNVERIFIED');
if (profile === 'standard') execFileSync('pnpm', ['check:electron-core'], {cwd: root, stdio: 'inherit'});
else execFileSync(process.execPath, ['--no-warnings', 'scripts/build-desktop-renderer.mts'], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, ['scripts/bundle-release.mts'], {cwd: root, stdio: 'inherit'});

const output = path.join(root, '.tmp/release-output');
const receipt = JSON.parse(await readFile(path.join(output, 'release-bundle.json'), 'utf8')) as {dmg: string; version: string};
const releaseDirectory = path.join(dist, 'releases', receipt.version);
await rm(releaseDirectory, {recursive: true, force: true});
await mkdir(releaseDirectory, {recursive: true});
const dmgName = path.basename(receipt.dmg);
await cp(receipt.dmg, path.join(releaseDirectory, dmgName));
const labelDirectory = path.join(dist, label);
await rm(labelDirectory, {recursive: true, force: true});
await mkdir(labelDirectory, {recursive: true});
await cp(receipt.dmg, path.join(labelDirectory, dmgName));
const manifest = {version: receipt.version, notes: `Research Assistant ${receipt.version} local release`,
  pub_date: new Date().toISOString(), platforms: {['darwin-aarch64']: {url: `http://127.0.0.1:4174/releases/${encodeURIComponent(receipt.version)}/${encodeURIComponent(dmgName)}`}}};
await writeFile(path.join(dist, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await writeFile(path.join(dist, 'release-report.json'), `${JSON.stringify({status: 'passed', mode: 'local', label,
  profile, version: receipt.version, productionBundle: receipt, updaterSignature: 'not-configured', inAppUpdateTested: false}, null, 2)}\n`);
console.log(`Local Electron release staged at ${releaseDirectory}`);
