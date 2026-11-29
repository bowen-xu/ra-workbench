import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compareUpdaterVersions, createUpdaterManifest, updateUrl, validateUpdaterManifest} from './updater-manifest.mts';

const base = {version: '0.8.0', pub_date: '2026-11-26T00:00:00Z', platforms: {'darwin-aarch64': {signature: 'signed-envelope', url: 'https://updates.example.test/releases/0.8.0/Research%20Assistant.app.tar.gz'}}};

test('validates the archived Tauri latest.json target shape', () => {
  assert.deepEqual(validateUpdaterManifest(base, '0.8.0', 'darwin-aarch64').platforms['darwin-aarch64'], base.platforms['darwin-aarch64']);
});

test('creates the versioned archive URL with encoded path segments', () => {
  const manifest = createUpdaterManifest({version: '0.8.0', archiveFilename: 'Research Assistant.app.tar.gz', signature: ' signed-envelope ', baseUrl: 'https://updates.example.test', pubDate: base.pub_date});
  assert.equal(manifest.platforms['darwin-aarch64']?.url, 'https://updates.example.test/releases/0.8.0/Research%20Assistant.app.tar.gz');
  assert.equal(updateUrl('http://127.0.0.1:4174', '0.8.0', 'Research Assistant.app.tar.gz'), 'http://127.0.0.1:4174/releases/0.8.0/Research%20Assistant.app.tar.gz');
});

test('rejects version, target, signature and insecure URL drift', () => {
  assert.throws(() => validateUpdaterManifest({...base, version: 'latest'}, undefined, 'darwin-aarch64'), /UPDATER_MANIFEST_VERSION_INVALID/u);
  assert.throws(() => validateUpdaterManifest({...base, platforms: {...base.platforms, 'darwin-x86_64': base.platforms['darwin-aarch64']}}, undefined, 'darwin-aarch64'), /UPDATER_MANIFEST_TARGET_INVALID/u);
  assert.throws(() => validateUpdaterManifest({...base, platforms: {'darwin-aarch64': {...base.platforms['darwin-aarch64'], signature: ''}}}, undefined, 'darwin-aarch64'), /UPDATER_MANIFEST_SIGNATURE_INVALID/u);
  assert.throws(() => validateUpdaterManifest({...base, platforms: {'darwin-aarch64': {...base.platforms['darwin-aarch64'], url: 'http://updates.example.test/latest'}}}, undefined, 'darwin-aarch64'), /UPDATER_MANIFEST_URL_INSECURE/u);
});

test('orders release versions without allowing a downgrade', () => {
  assert.equal(compareUpdaterVersions('0.8.1', '0.8.0'), 1);
  assert.equal(compareUpdaterVersions('0.8.0', '0.8.0'), 0);
  assert.equal(compareUpdaterVersions('0.8.0', '0.8.1'), -1);
  assert.equal(compareUpdaterVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareUpdaterVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1);
});
