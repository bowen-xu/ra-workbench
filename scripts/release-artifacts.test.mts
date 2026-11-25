import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {inspectReleaseArtifacts, verifyReleaseDownloads} from './release-artifacts.mts';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'release-artifacts-'));
  const version = '0.8.0', archive = 'Research Assistant.app.tar.gz';
  await mkdir(path.join(root, 'releases', version), {recursive: true}); await mkdir(path.join(root, 'update'), {recursive: true});
  const archiveBytes = Buffer.from('synthetic-archive'), installerBytes = Buffer.from('synthetic-installer');
  await writeFile(path.join(root, 'releases', version, archive), archiveBytes);
  await writeFile(path.join(root, 'releases', version, `${archive}.sig`), 'synthetic-signature\n');
  await writeFile(path.join(root, 'releases', version, 'Research Assistant-0.8.0-arm64.dmg'), installerBytes);
  await writeFile(path.join(root, 'update', 'Research Assistant-0.8.0-arm64.dmg'), installerBytes);
  await writeFile(path.join(root, 'latest.json'), JSON.stringify({version, pub_date: '2026-11-26T00:00:00Z', platforms: {
    'darwin-aarch64': {url: `http://127.0.0.1:4174/releases/${version}/${encodeURIComponent(archive)}`, signature: 'synthetic-signature'},
  }}));
  return {root, version, archive};
}

test('inspects the archived updater artifact contract and verifies served bytes', async t => {
  const value = await fixture(); t.after(() => rm(value.root, {recursive: true, force: true}));
  const inspection = await inspectReleaseArtifacts(value.root, value.version, 'update', 'arm64');
  assert.equal(inspection.platformKey, 'darwin-aarch64'); assert.equal(inspection.manifest.version, value.version);
  assert.ok(inspection.artifacts.some(artifact => artifact.path.endsWith('.app.tar.gz')));
  await verifyReleaseDownloads(value.root, inspection);
});

test('rejects a changed signature and symlinked staged artifact', async t => {
  const signature = await fixture(); t.after(() => rm(signature.root, {recursive: true, force: true}));
  await writeFile(path.join(signature.root, 'releases', signature.version, `${signature.archive}.sig`), 'wrong\n');
  await assert.rejects(inspectReleaseArtifacts(signature.root, signature.version, 'update', 'arm64'), /RELEASE_MANIFEST_ARTIFACT_MISMATCH/u);
  const linked = await fixture(); t.after(() => rm(linked.root, {recursive: true, force: true}));
  const outside = path.join(linked.root, 'outside'); await writeFile(outside, 'outside');
  await symlink(outside, path.join(linked.root, 'releases', linked.version, 'escape'));
  await assert.rejects(inspectReleaseArtifacts(linked.root, linked.version, 'update', 'arm64'), /RELEASE_SYMLINK_FORBIDDEN/u);
});

test('rejects downloaded bytes that differ from the inspection receipt', async t => {
  const value = await fixture(); t.after(() => rm(value.root, {recursive: true, force: true}));
  const inspection = await inspectReleaseArtifacts(value.root, value.version, 'update', 'arm64');
  await writeFile(path.join(value.root, 'releases', value.version, value.archive), 'tampered');
  await assert.rejects(verifyReleaseDownloads(value.root, inspection), /RELEASE_ARTIFACT_DOWNLOAD_MISMATCH/u);
});
