import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {stageSignedRelease} from './release-staging.mts';

test('stages a supplied signed archive and verifies the local feed', async t => {
  const source = await mkdtemp(path.join(tmpdir(), 'release-staging-source-'));
  const output = await mkdtemp(path.join(tmpdir(), 'release-staging-output-'));
  t.after(async () => {await rm(source, {recursive: true, force: true}); await rm(output, {recursive: true, force: true});});
  const archive = path.join(source, 'Research Assistant.app.tar.gz'), signature = path.join(source, 'Research Assistant.app.tar.gz.sig');
  const installer = path.join(source, 'Research Assistant-0.8.0-arm64.dmg');
  await writeFile(archive, 'signed archive bytes'); await writeFile(signature, 'trusted signature\n'); await writeFile(installer, 'installer bytes');
  const staged = await stageSignedRelease({outputDirectory: output, version: '0.8.0', archive, signature, installer,
    label: 'update', baseUrl: 'http://127.0.0.1:4174', target: 'darwin-aarch64', pubDate: '2026-11-26T00:00:00Z'});
  assert.equal(staged.manifest.platforms['darwin-aarch64']?.signature, 'trusted signature');
  assert.equal(staged.inspection.manifest.version, '0.8.0');
  assert.ok(staged.inspection.artifacts.some(item => item.path.endsWith('.app.tar.gz')));
});

test('rejects an empty signature and refuses to overwrite an existing feed', async t => {
  const source = await mkdtemp(path.join(tmpdir(), 'release-staging-source-'));
  const output = await mkdtemp(path.join(tmpdir(), 'release-staging-output-'));
  t.after(async () => {await rm(source, {recursive: true, force: true}); await rm(output, {recursive: true, force: true});});
  const archive = path.join(source, 'Research Assistant.app.tar.gz'), signature = path.join(source, 'Research Assistant.app.tar.gz.sig'), installer = path.join(source, 'Research Assistant-0.8.0-arm64.dmg');
  await writeFile(archive, 'archive'); await writeFile(signature, ' \n'); await writeFile(installer, 'installer');
  await assert.rejects(stageSignedRelease({outputDirectory: output, version: '0.8.0', archive, signature, installer,
    label: 'update', baseUrl: 'http://127.0.0.1:4174', target: 'darwin-aarch64'}), /UPDATER_MANIFEST_SIGNATURE_INVALID/u);
  await writeFile(signature, 'signature');
  await stageSignedRelease({outputDirectory: output, version: '0.8.0', archive, signature, installer,
    label: 'update', baseUrl: 'http://127.0.0.1:4174', target: 'darwin-aarch64'});
  await assert.rejects(stageSignedRelease({outputDirectory: output, version: '0.8.0', archive, signature, installer,
    label: 'update', baseUrl: 'http://127.0.0.1:4174', target: 'darwin-aarch64'}), /EEXIST/u);
});
