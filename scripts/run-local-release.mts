import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {cp, lstat, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {signMinisignFile} from './minisign-sign.mts';
import {verifyMinisign} from './minisign-verify.mts';
import {createUpdaterManifest, updaterTarget, validateUpdaterManifest} from './updater-manifest.mts';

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
const keyPath = process.env.RESEARCH_ASSISTANT_SIGNING_KEY_PATH ?? path.join(mainRoot, '.release/local.key');
const pubKeyPath = process.env.RESEARCH_ASSISTANT_SIGNING_PUBKEY_PATH ?? path.join(mainRoot, '.release/local.key.pub');
const baseUrl = process.env.RESEARCH_ASSISTANT_UPDATE_BASE_URL ?? 'http://127.0.0.1:4174';

if (dryRun) {
  console.log(JSON.stringify({mode: 'local', label, profile, version, baseUrl, steps: [
    'signing key preflight', 'project-local typecheck', 'bundle:release', 'DMG Minisign signing & verification',
    'local artifact staging & dist/latest.json generation', 'temporary HTTP byte & signature verification',
  ]}, null, 2));
  process.exit(0);
}
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('RELEASE_PLATFORM_UNVERIFIED');

// Preflight: require both existing local signing keys; never rotate or log private key material.
const [hasKey, hasPub] = await Promise.all([
  lstat(keyPath).then(s => s.isFile()).catch(() => false),
  lstat(pubKeyPath).then(s => s.isFile()).catch(() => false),
]);
if (!hasKey || !hasPub) {
  throw new Error(`RELEASE_SIGNING_KEYS_INCOMPLETE: expected both ${keyPath} and ${pubKeyPath}`);
}

execFileSync('pnpm', ['exec', 'tsc', '-p', 'apps/desktop/tsconfig.json', '--noEmit', '--pretty', 'false'],
  {cwd: root, stdio: 'inherit'});
execFileSync('pnpm', ['check:docling-rust'], {cwd: root, stdio: 'inherit'});
if (profile === 'standard') execFileSync('pnpm', ['check:electron-core'], {cwd: root, stdio: 'inherit'});
else execFileSync(process.execPath, ['--no-warnings', 'scripts/build-desktop-renderer.mts'], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, ['scripts/bundle-release.mts'], {cwd: root, stdio: 'inherit'});

const output = path.join(root, '.tmp/release-output');
const receipt = JSON.parse(await readFile(path.join(output, 'release-bundle.json'), 'utf8')) as {
  dmg: string; version: string; sha256: {dmg: string}; sizes: {dmgBytes: number};
};
const releaseDirectory = path.join(dist, 'releases', receipt.version);
await rm(releaseDirectory, {recursive: true, force: true});
await mkdir(releaseDirectory, {recursive: true});
const dmgName = path.basename(receipt.dmg);
const stagedDmg = path.join(releaseDirectory, dmgName);
await cp(receipt.dmg, stagedDmg);

const labelDirectory = path.join(dist, label);
await rm(labelDirectory, {recursive: true, force: true});
await mkdir(labelDirectory, {recursive: true});
await cp(receipt.dmg, path.join(labelDirectory, dmgName));

// Sign the staged DMG with the local Minisign key and write `.sig` + `dist/latest.json`.
const {signature, publicKey} = await signMinisignFile(stagedDmg, keyPath, pubKeyPath, process.env.RESEARCH_ASSISTANT_SIGNING_KEY_PASSWORD ?? '');
const stagedSig = `${stagedDmg}.sig`;
await writeFile(stagedSig, `${signature}\n`, 'utf8');
const target = updaterTarget();
const manifest = createUpdaterManifest({
  version: receipt.version,
  archiveFilename: dmgName,
  signature,
  baseUrl,
  target,
  notes: `Local Electron release ${receipt.version} (${profile}, ${label})`,
});
const latestJsonPath = path.join(dist, 'latest.json');
await writeFile(latestJsonPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

// Verify `/latest.json` and the DMG over a temporary localhost HTTP server, including Minisign verification.
await verifyServedFeed(dist, receipt.version, target, publicKey, receipt.sha256.dmg, receipt.sizes.dmgBytes);

await writeFile(path.join(dist, 'release-report.json'), `${JSON.stringify({status: 'packaged', mode: 'local', label,
  profile, version: receipt.version, productionBundle: receipt,
  updater: {status: 'connected', manifest: latestJsonPath, signature: stagedSig, baseUrl, install: 'darwin-dmg-atomic-directory-transaction',
    httpAndSignatureVerified: true, physicalVerification: 'not-run'},
  inAppUpdateTested: false, stagedArtifacts: [stagedDmg, stagedSig, latestJsonPath]}, null, 2)}\n`);
console.log(`Local Electron release package staged at ${releaseDirectory}`);
console.log(`Signed updater manifest verified at ${latestJsonPath}`);

async function verifyServedFeed(
  serveRoot: string,
  expectedVersion: string,
  expectedTarget: ReturnType<typeof updaterTarget>,
  pubKey: string,
  expectedSha256: string,
  expectedBytes: number,
): Promise<void> {
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      const candidate = path.resolve(serveRoot, `.${pathname.startsWith('/') ? pathname : `/${pathname}`}`);
      if (!candidate.startsWith(serveRoot + path.sep)) {response.writeHead(403); response.end(); return;}
      const info = await stat(candidate);
      if (!info.isFile()) {response.writeHead(404); response.end(); return;}
      response.writeHead(200);
      createReadStream(candidate).pipe(response);
    } catch {response.writeHead(404); response.end();}
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('RELEASE_VERIFY_SERVER_INVALID');
    const origin = `http://127.0.0.1:${address.port}`;
    const manifestResp = await fetch(`${origin}/latest.json`, {signal: AbortSignal.timeout(15_000)});
    if (!manifestResp.ok) throw new Error(`RELEASE_VERIFY_MANIFEST_HTTP_${manifestResp.status}`);
    const verified = validateUpdaterManifest(await manifestResp.json(), expectedVersion, expectedTarget);
    const platformEntry = verified.platforms[expectedTarget]!;
    const archivePath = new URL(platformEntry.url).pathname;
    const dmgResp = await fetch(`${origin}${archivePath}`, {signal: AbortSignal.timeout(120_000)});
    if (!dmgResp.ok) throw new Error(`RELEASE_VERIFY_DMG_HTTP_${dmgResp.status}`);
    const bytes = new Uint8Array(await dmgResp.arrayBuffer());
    if (bytes.byteLength !== expectedBytes) throw new Error('RELEASE_VERIFY_DMG_SIZE_MISMATCH');
    if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256) throw new Error('RELEASE_VERIFY_DMG_SHA256_MISMATCH');
    verifyMinisign(bytes, pubKey, platformEntry.signature);
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}
