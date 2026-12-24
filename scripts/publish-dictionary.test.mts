import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {gunzipSync} from 'node:zlib';
import {
  defaultPublishOutputDirectory,
  publishDictionaryPackage,
} from './publish-dictionary.mts';

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function listTarEntries(tarGz: Buffer): string[] {
  const tar = gunzipSync(tarGz);
  const names: string[] = [];
  let offset = 0;
  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/u, '');
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/u, '').trim();
    const size = parseInt(sizeText, 8);
    names.push(rawName);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

test('defaultPublishOutputDirectory defaults to ecdict-v3 and supports ecdict-v2', () => {
  assert.equal(
    defaultPublishOutputDirectory({RESEARCH_ASSISTANT_RELEASE_DIRECTORY: '/tmp/release'}),
    path.resolve('/tmp/release', 'dictionary', 'ecdict-v3'),
  );
  assert.equal(
    defaultPublishOutputDirectory({RESEARCH_ASSISTANT_RELEASE_DIRECTORY: '/tmp/release'}, 'ecdict-v2'),
    path.resolve('/tmp/release', 'dictionary', 'ecdict-v2'),
  );
});

test('publishDictionaryPackage packages verified ecdict-v3 assets into ecdict-v3.tar.gz and latest.json', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'publish-dict-v3-'));
  t.after(async () => rm(root, {recursive: true, force: true}));

  const srcDir = path.join(root, 'src-v3');
  const outDir = path.join(root, 'out-v3');
  await mkdir(srcDir, {recursive: true});

  const spellBytes = Buffer.from('mock-spell-lexicon-gz');
  const sqliteBytes = Buffer.from('mock-definitions-sqlite3');
  const licenseBytes = Buffer.from('MIT License\n');
  await writeFile(path.join(srcDir, 'spell-lexicon.bin.gz'), spellBytes);
  await writeFile(path.join(srcDir, 'definitions.sqlite3'), sqliteBytes);
  await writeFile(path.join(srcDir, 'LICENSE.txt'), licenseBytes);

  const manifest = {
    format: 3,
    version: 'ecdict-v3',
    schema: 'hybrid-sqlite-frontcoding-v3',
    source: 'ECDICT',
    ref: 'test-ref',
    corpus: 'test-corpus',
    entryCount: 42,
    files: {
      'spell-lexicon.bin.gz': {bytes: spellBytes.byteLength, sha256: sha256(spellBytes)},
      'definitions.sqlite3': {bytes: sqliteBytes.byteLength, sha256: sha256(sqliteBytes)},
      'LICENSE.txt': {bytes: licenseBytes.byteLength, sha256: sha256(licenseBytes)},
    },
  };
  await writeFile(path.join(srcDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const published = await publishDictionaryPackage({
    version: 'ecdict-v3',
    sourceDirectory: srcDir,
    outputDirectory: outDir,
    prepareIfMissing: false,
  });

  assert.equal(published.version, 'ecdict-v3');
  assert.equal(published.fileCount, 4);
  assert.equal(published.entryCount, 42);
  assert.equal(published.archive.path, 'ecdict-v3.tar.gz');

  const latestJson = JSON.parse(await readFile(path.join(outDir, 'latest.json'), 'utf8')) as typeof published;
  assert.deepEqual(latestJson, published);

  const archiveBytes = await readFile(path.join(outDir, 'ecdict-v3.tar.gz'));
  assert.equal(archiveBytes.byteLength, published.archive.sizeBytes);
  assert.equal(sha256(archiveBytes), published.archive.sha256);
  assert.deepEqual(listTarEntries(archiveBytes), [
    'LICENSE.txt',
    'definitions.sqlite3',
    'manifest.json',
    'spell-lexicon.bin.gz',
  ]);
});

test('publishDictionaryPackage preserves ecdict-v2 packaging compatibility and rejects corrupted v3 files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'publish-dict-v2-'));
  t.after(async () => rm(root, {recursive: true, force: true}));

  const srcV2 = path.join(root, 'src-v2');
  const outV2 = path.join(root, 'out-v2');
  await mkdir(srcV2, {recursive: true});

  const shardBytes = Buffer.from(JSON.stringify({cat: {e: [['cat', '', '猫', '', '']], l: []}}));
  const licenseBytes = Buffer.from('MIT License\n');
  await writeFile(path.join(srcV2, '00.json'), shardBytes);
  await writeFile(path.join(srcV2, 'LICENSE.txt'), licenseBytes);
  await writeFile(path.join(srcV2, 'manifest.json'), JSON.stringify({
    format: 1,
    schema: 'entry-tuples-v1',
    corpus: 'test-corpus',
    ref: 'test-ref',
    entryCount: 1,
    files: {
      '00': {bytes: shardBytes.byteLength, sha256: sha256(shardBytes)},
    },
  }));

  // Auto-detects ecdict-v2 from format: 1 manifest even without explicit version option.
  const publishedV2 = await publishDictionaryPackage({
    sourceDirectory: srcV2,
    outputDirectory: outV2,
    prepareIfMissing: false,
  });
  assert.equal(publishedV2.version, 'ecdict-v2');
  assert.equal(publishedV2.archive.path, 'ecdict-v2.tar.gz');
  assert.equal(publishedV2.fileCount, 3);

  // Rejects corrupted ecdict-v3 file checksum.
  const srcBadV3 = path.join(root, 'src-bad-v3');
  await mkdir(srcBadV3, {recursive: true});
  await writeFile(path.join(srcBadV3, 'spell-lexicon.bin.gz'), 'tampered');
  await writeFile(path.join(srcBadV3, 'definitions.sqlite3'), 'db');
  await writeFile(path.join(srcBadV3, 'LICENSE.txt'), 'MIT');
  await writeFile(path.join(srcBadV3, 'manifest.json'), JSON.stringify({
    format: 3,
    version: 'ecdict-v3',
    schema: 'hybrid-sqlite-frontcoding-v3',
    corpus: 'test-corpus',
    ref: 'test-ref',
    entryCount: 1,
    files: {
      'spell-lexicon.bin.gz': {bytes: 8, sha256: '0'.repeat(64)},
      'definitions.sqlite3': {bytes: 2, sha256: sha256('db')},
      'LICENSE.txt': {bytes: 3, sha256: sha256('MIT')},
    },
  }));
  await assert.rejects(
    () => publishDictionaryPackage({
      version: 'ecdict-v3',
      sourceDirectory: srcBadV3,
      outputDirectory: path.join(root, 'out-bad'),
      prepareIfMissing: false,
    }),
    /DICTIONARY_PUBLISH_CHECKSUM_MISMATCH: spell-lexicon\.bin\.gz/,
  );
});
