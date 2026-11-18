// Five complete original workspace/objects/tests.rs tests, c54f796. Not run.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Fixture, fs, bytes, version, error} from './objects-fixture.mts';
test('stages_empty_and_binary_bytes_and_reuses_identical_objects', async () => {
  await using f = await Fixture.new(); const store = await f.objects();
  for (const data of [Buffer.alloc(0), Buffer.from([0, 255, 0, 1]), Buffer.alloc(1024 * 1024 + 1, 42)]) {
    const v = version(data), path = await store.stage(v, data), before = (await fs.stat(f.join(path), {bigint: true})).ino;
    assert.equal(await store.stage(v, data), path); assert.equal((await fs.stat(f.join(path), {bigint: true})).ino, before);
    assert.deepEqual(await fs.readFile(f.join(path)), data); assert.equal((await fs.stat(f.join(path))).mode & 0o111, 0); await store.verifyRegistered(v, path);
  }
});
test('refuses_wrong_or_corrupt_bytes_without_overwriting', async () => {
  await using f = await Fixture.new(); const store = await f.objects(), v = version('original');
  await assert.rejects(store.stage(v, bytes('different')), error('Conflict')); assert.equal((await fs.readdir(f.root)).length, 0);
  const path = await store.stage(v, bytes('original')); await fs.writeFile(f.join(path), 'changed!');
  await assert.rejects(store.stage(v, bytes('original')), error('Conflict')); await assert.rejects(store.verifyRegistered(v, path), error('Conflict')); assert.deepEqual(await fs.readFile(f.join(path)), bytes('changed!'));
});
test('accepts_existing_pdf_path_but_rejects_escaping_and_linked_objects', async () => {
  await using f = await Fixture.new(); const store = await f.objects(), data = bytes('%PDF-fixture'), v = version(data), path = await store.stage(v, data), pdf = `${path}.pdf`;
  await fs.rename(f.join(path), f.join(pdf)); await store.verifyRegistered(v, pdf);
  for (const invalid of [`../${pdf}`, `${path}../bad`, 'short', `${path}.pdf/extra`]) await assert.rejects(store.verifyRegistered(v, invalid));
  await assert.rejects(store.verifyRegistered({...v, sha256: 'x'}, pdf)); await fs.symlink(f.join(pdf), f.join(path)); await assert.rejects(store.stage(v, data));
  await fs.unlink(f.join(path)); await fs.link(f.join(pdf), f.join(path)); await assert.rejects(store.verifyRegistered(v, pdf)); await assert.rejects(store.stage(v, data));
});
test('refuses_symlinked_hash_directories', async () => {
  await using f = await Fixture.new(); await using outside = await Fixture.new(); const v = version('data');
  await fs.symlink(outside.root, f.join(v.sha256.slice(0, 2))); const objects = await f.objects(); await assert.rejects(objects.stage(v, bytes('data'))); assert.equal((await fs.readdir(outside.root)).length, 0);
});
test('review_preserves_empty_text_and_reports_binary_or_large_content', async () => {
  await using f = await Fixture.new(); const objects = await f.objects();
  for (const [data, expected] of [[Buffer.alloc(0), {kind: 'Text', text: ''}], [Buffer.from([0, 255]), {kind: 'Binary'}], [Buffer.alloc(1024 * 1024 + 1, 97), {kind: 'TooLarge'}]] as const) {
    const v = version(data), path = await objects.stage(v, data); assert.deepEqual(await objects.reviewRegistered(v, path), expected);
  }
});
