import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {generateKeyPairSync, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {access, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {createReleaseServer} from '../../../scripts/serve-release.mts';
import {signMinisignFile} from '../../../scripts/minisign-sign.mts';
import {createUpdaterManifest, updaterTarget} from '../../../scripts/updater-manifest.mts';
import {ApplicationUpdate} from '../../../services/core/src/application-update.mts';
import {ElectronUpdatePlatform} from '../../../services/core/src/app/electron-update-platform.mts';
import {decodeHostOperation} from '../../../services/core/src/app/electron-protocol.mts';
import {MainProcessUpdaterAdapter} from '../src/main/updater-adapter.ts';
import {beginPendingDirectory, confirmPendingDirectory} from '../src/main/updater-install-transaction.ts';

const execFileAsync = promisify(execFile);

function createUnencryptedMinisignPair(): {readonly secretKeyText: string; readonly publicKeyEnvelope: string} {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const spki = publicKey.export({format: 'der', type: 'spki'});
  const pkcs8 = privateKey.export({format: 'der', type: 'pkcs8'});
  const rawPublic = spki.subarray(spki.length - 32);
  const rawSeed = pkcs8.subarray(pkcs8.length - 32);
  const keyId = randomBytes(8);
  const publicPayload = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPublic]).toString('base64');
  const publicKeyText = `untrusted comment: minisign public key ${keyId.toString('hex').toUpperCase()}\n${publicPayload}\n`;
  const publicKeyEnvelope = Buffer.from(publicKeyText, 'utf8').toString('base64');

  // Unencrypted Minisign secret key format (sigAlg 'Ed', kdfAlg '\0\0', ckSumAlg 'B2', 0-byte kdf params + raw 64-byte sk + blake2b-256 checksum).
  const keynumSk = Buffer.concat([keyId, rawSeed, rawPublic]);
  const checksum = requireCryptoBlake2b256(Buffer.concat([Buffer.from('Ed', 'ascii'), keynumSk]));
  const secretBinary = Buffer.concat([
    Buffer.from('Ed', 'ascii'),
    Buffer.from([0, 0]),
    Buffer.from('B2', 'ascii'),
    Buffer.alloc(32), // salt
    Buffer.alloc(8),  // opslimit
    Buffer.alloc(8),  // memlimit
    keynumSk,
    checksum,
  ]);
  const secretKeyText = `untrusted comment: minisign synthetic test secret key\n${secretBinary.toString('base64')}\n`;
  return {secretKeyText, publicKeyEnvelope};
}

import {createHash} from 'node:crypto';
function requireCryptoBlake2b256(data: Buffer): Buffer {
  return createHash('blake2b512').update(data).digest().subarray(0, 32);
}

async function createSyntheticApp(bundlePath: string, version: string): Promise<void> {
  const macosDir = path.join(bundlePath, 'Contents', 'MacOS');
  const frameworkVersionA = path.join(bundlePath, 'Contents', 'Frameworks', 'Demo.framework', 'Versions', 'A');
  await mkdir(macosDir, {recursive: true});
  await mkdir(frameworkVersionA, {recursive: true});
  await writeFile(path.join(macosDir, 'Research Assistant'), `#!/bin/sh\necho ${version}\n`, {mode: 0o755});
  await writeFile(path.join(bundlePath, 'Contents', 'version.txt'), version, 'utf8');
  await writeFile(path.join(frameworkVersionA, 'Demo'), `framework-${version}`, 'utf8');
  // Real macOS `.app` bundles rely on relative Framework symlinks; install must preserve them verbatim.
  await symlink('A', path.join(bundlePath, 'Contents', 'Frameworks', 'Demo.framework', 'Versions', 'Current'));
  await symlink('Versions/Current/Demo', path.join(bundlePath, 'Contents', 'Frameworks', 'Demo.framework', 'Demo'));
}

test('full macOS updater loop: HTTP manifest -> streaming download + Minisign -> hdiutil + ditto -> atomic swap -> relaunch + confirm', {skip: process.platform !== 'darwin'}, async t => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ra-updater-e2e-'));
  t.after(() => rm(workspace, {recursive: true, force: true}));

  const installRoot = path.join(workspace, 'Applications');
  const currentApp = path.join(installRoot, 'Research Assistant.app');
  const currentExe = path.join(currentApp, 'Contents', 'MacOS', 'Research Assistant');
  await createSyntheticApp(currentApp, '0.8.2');

  const dmgSource = path.join(workspace, 'dmg-source');
  await createSyntheticApp(path.join(dmgSource, 'Research Assistant.app'), '0.8.3');

  const serveRoot = path.join(workspace, 'dist');
  const releaseDir = path.join(serveRoot, 'releases', '0.8.3');
  await mkdir(releaseDir, {recursive: true});
  const dmgName = 'Research Assistant-0.8.3-arm64.dmg';
  const dmgPath = path.join(releaseDir, dmgName);
  await execFileAsync('hdiutil', ['create', '-volname', 'Research Assistant', '-srcfolder', dmgSource, '-ov', '-format', 'UDZO', dmgPath]);

  const keysDir = path.join(workspace, 'keys');
  await mkdir(keysDir, {recursive: true});
  const {secretKeyText, publicKeyEnvelope} = createUnencryptedMinisignPair();
  const keyPath = path.join(keysDir, 'local.key');
  const pubKeyPath = path.join(keysDir, 'local.key.pub');
  await writeFile(keyPath, secretKeyText, {mode: 0o600});
  await writeFile(pubKeyPath, publicKeyEnvelope, 'utf8');
  const {signature, publicKey} = await signMinisignFile(dmgPath, keyPath, pubKeyPath, '');

  const server = createReleaseServer(serveRoot);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const manifest = createUpdaterManifest({
    version: '0.8.3',
    archiveFilename: dmgName,
    signature,
    baseUrl,
    target: updaterTarget(),
    notes: 'Synthetic E2E update 0.8.3',
  });
  await writeFile(path.join(serveRoot, 'latest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  const tempDir = path.join(workspace, 'tmp');
  await mkdir(tempDir, {recursive: true});
  const lifecycleOrder: string[] = [];
  const ipcPayloads: unknown[] = [];

  let corePlatform!: ElectronUpdatePlatform;
  const mainAdapter = new MainProcessUpdaterAdapter({
    manifestUrl: `${baseUrl}/latest.json`,
    publicKey,
    fetchImpl: (input, init) => fetch(input, init),
    currentExecutablePath: () => currentExe,
    tempDirectory: () => tempDir,
    beforeRelaunch: async () => {lifecycleOrder.push('beforeRelaunch');},
    onRelaunch: () => {lifecycleOrder.push('onRelaunch');},
    onDownloadProgress: (token, chunkLength, totalBytes) => {
      corePlatform.reportProgress(token, chunkLength, totalBytes);
    },
  });
  t.after(() => mainAdapter.dispose());

  const emittedStatuses: Array<{phase: string; downloaded: bigint; total: bigint | null; version: string | null}> = [];
  corePlatform = new ElectronUpdatePlatform(
    async rawOperation => {
      const operation = decodeHostOperation(rawOperation);
      ipcPayloads.push(operation);
      switch (operation.name) {
        case 'application-update-check': return mainAdapter.check(operation.currentVersion);
        case 'application-update-download': {
          const receipt = await mainAdapter.download(operation.token);
          // Assert the IPC payload never carries the full DMG bytes.
          assert.ok(Buffer.byteLength(JSON.stringify(receipt), 'utf8') < 512);
          return receipt;
        }
        case 'application-update-install': return mainAdapter.install(operation.token, operation.bytes);
        case 'application-update-restart': return mainAdapter.restart();
        default: throw new Error(`unexpected host op: ${operation.name}`);
      }
    },
    '0.8.2',
    status => emittedStatuses.push({phase: status.phase, downloaded: status.downloaded, total: status.total, version: status.version}),
  );

  const updater = new ApplicationUpdate();
  const checked = await updater.check(corePlatform);
  assert.equal(checked.phase, 'available');
  assert.equal(checked.version, '0.8.3');

  const downloaded = await updater.download(corePlatform);
  assert.equal(downloaded.phase, 'downloaded');
  assert.equal(downloaded.readyToInstall, true);
  assert.ok(downloaded.downloaded > 0n);
  assert.equal(downloaded.downloaded, downloaded.total);

  await assert.rejects(updater.install(corePlatform), /UPDATE_RESTART_REQUESTED/u);
  // Wait one microtask tick for the fire-and-forget restart host call to settle.
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(lifecycleOrder, ['beforeRelaunch', 'onRelaunch']);

  // Verify the replacement `.app` is v0.8.3 and its internal Framework symlinks survived intact.
  assert.equal(await readFile(path.join(currentApp, 'Contents', 'version.txt'), 'utf8'), '0.8.3');
  const currentLink = path.join(currentApp, 'Contents', 'Frameworks', 'Demo.framework', 'Versions', 'Current');
  assert.equal((await lstat(currentLink)).isSymbolicLink(), true);
  assert.equal(await readlink(currentLink), 'A');

  // Verify the replacement app's startup transaction confirms and removes the backup & journal.
  assert.equal(await beginPendingDirectory(installRoot), 'marked');
  assert.equal(await confirmPendingDirectory(installRoot), true);
  await assert.rejects(access(path.join(installRoot, '.update-install.json')));
});

test('tampered archive fails streaming Minisign verification and exposes a clear signature diagnostic', async t => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ra-updater-tamper-'));
  t.after(() => rm(workspace, {recursive: true, force: true}));

  const serveRoot = path.join(workspace, 'dist');
  const releaseDir = path.join(serveRoot, 'releases', '0.8.3');
  await mkdir(releaseDir, {recursive: true});
  const dmgName = 'Research Assistant-0.8.3-arm64.dmg';
  const dmgPath = path.join(releaseDir, dmgName);
  await writeFile(dmgPath, Buffer.from('authentic-dmg-bytes'), 'utf8');

  const keysDir = path.join(workspace, 'keys');
  await mkdir(keysDir, {recursive: true});
  const {secretKeyText, publicKeyEnvelope} = createUnencryptedMinisignPair();
  const keyPath = path.join(keysDir, 'local.key');
  const pubKeyPath = path.join(keysDir, 'local.key.pub');
  await writeFile(keyPath, secretKeyText, {mode: 0o600});
  await writeFile(pubKeyPath, publicKeyEnvelope, 'utf8');
  const {signature, publicKey} = await signMinisignFile(dmgPath, keyPath, pubKeyPath, '');

  // Tamper with the served DMG after signing.
  await writeFile(dmgPath, Buffer.from('tampered!-dmg-bytes'), 'utf8');

  const server = createReleaseServer(serveRoot);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  await writeFile(
    path.join(serveRoot, 'latest.json'),
    JSON.stringify(createUpdaterManifest({version: '0.8.3', archiveFilename: dmgName, signature, baseUrl, target: updaterTarget(), notes: 'tamper test'})),
    'utf8',
  );

  const tempDir = path.join(workspace, 'tmp');
  await mkdir(tempDir, {recursive: true});
  const mainAdapter = new MainProcessUpdaterAdapter({
    manifestUrl: `${baseUrl}/latest.json`,
    publicKey,
    fetchImpl: (input, init) => fetch(input, init),
    currentExecutablePath: () => '/nonexistent/App.app/Contents/MacOS/App',
    tempDirectory: () => tempDir,
    onRelaunch: () => {},
  });
  const corePlatform = new ElectronUpdatePlatform(
    async rawOperation => {
      const op = decodeHostOperation(rawOperation);
      if (op.name === 'application-update-check') return mainAdapter.check(op.currentVersion);
      if (op.name === 'application-update-download') return mainAdapter.download(op.token);
      throw new Error(`unexpected op: ${op.name}`);
    },
    '0.8.2',
    () => undefined,
  );
  const updater = new ApplicationUpdate();
  await updater.check(corePlatform);
  const failed = await updater.download(corePlatform);
  assert.equal(failed.phase, 'failed');
  assert.match(failed.message, /签名校验失败/u);
});

test('real staged 300+ MB DMG streams over HTTP, passes Minisign verification, and crosses IPC as a lightweight receipt', async t => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../..');
  const distRoot = path.join(repoRoot, 'dist');
  const pubKeyPath = path.join(repoRoot, '.release', 'local.key.pub');
  const latestPath = path.join(distRoot, 'latest.json');
  const hasArtifacts = await Promise.all([access(latestPath), access(pubKeyPath)]).then(() => true, () => false);
  if (!hasArtifacts) {
    t.skip('no local dist/latest.json or .release/local.key.pub present');
    return;
  }

  const publicKey = (await readFile(pubKeyPath, 'utf8')).trim();
  const originalManifest = JSON.parse(await readFile(latestPath, 'utf8')) as {
    version: string;
    platforms: Record<string, {url: string; signature: string}>;
  };
  const target = updaterTarget();
  const platformEntry = originalManifest.platforms[target];
  assert.ok(platformEntry, `missing platform ${target} in dist/latest.json`);

  const server = createReleaseServer(distRoot);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Serve a temporary latest.json pointing at our ephemeral test port while reusing the real DMG & signature.
  const scratchDir = await mkdtemp(path.join(os.tmpdir(), 'ra-updater-real-dmg-'));
  t.after(() => rm(scratchDir, {recursive: true, force: true}));
  const rewrittenUrl = `${baseUrl}${new URL(platformEntry.url).pathname}`;
  const tempManifestPath = path.join(scratchDir, 'latest.json');
  await writeFile(
    tempManifestPath,
    JSON.stringify({
      ...originalManifest,
      platforms: {[target]: {url: rewrittenUrl, signature: platformEntry.signature}},
    }),
    'utf8',
  );

  let progressEvents = 0;
  let corePlatform!: ElectronUpdatePlatform;
  const mainAdapter = new MainProcessUpdaterAdapter({
    manifestUrl: `http://127.0.0.1:${address.port}/latest.json`,
    publicKey,
    fetchImpl: async (input, init) => {
      if (input.endsWith('/latest.json')) {
        return new Response(await readFile(tempManifestPath, 'utf8'), {status: 200, headers: {'content-type': 'application/json'}});
      }
      return fetch(input, init);
    },
    currentExecutablePath: () => '/nonexistent/App.app/Contents/MacOS/App',
    tempDirectory: () => scratchDir,
    onRelaunch: () => {},
    onDownloadProgress: (token, chunkLength, totalBytes) => {
      progressEvents += 1;
      corePlatform.reportProgress(token, chunkLength, totalBytes);
    },
  });
  t.after(() => mainAdapter.dispose());

  corePlatform = new ElectronUpdatePlatform(
    async rawOperation => {
      const op = decodeHostOperation(rawOperation);
      if (op.name === 'application-update-check') return mainAdapter.check(op.currentVersion);
      if (op.name === 'application-update-download') {
        const receipt = await mainAdapter.download(op.token);
        assert.ok(receipt.sizeBytes > 134_217_728, 'expected real DMG > 128 MiB');
        assert.ok(Buffer.byteLength(JSON.stringify(receipt), 'utf8') < 512, 'IPC receipt must remain tiny');
        return receipt;
      }
      throw new Error(`unexpected op: ${op.name}`);
    },
    '0.0.1',
    () => undefined,
  );

  const updater = new ApplicationUpdate();
  const checked = await updater.check(corePlatform);
  assert.equal(checked.phase, 'available');
  assert.equal(checked.version, originalManifest.version);

  const downloaded = await updater.download(corePlatform);
  assert.equal(downloaded.phase, 'downloaded');
  assert.equal(downloaded.readyToInstall, true);
  assert.ok(progressEvents > 10, `expected streaming progress chunks, got ${progressEvents}`);
  assert.equal(downloaded.downloaded, downloaded.total);
});
