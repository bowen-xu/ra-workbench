/** All three reading_support.rs cases, including original Unix symlink guards. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {PaperReadingFacts, readVerifiedImage, MAX_IMAGE_BYTES} from '../../../../src/ai/reading-support.mts';

test('latest_parse_run_requires_current_attachment_hash', async () => {
  const db = await openFixtureConnection(':memory:');
  try {
    await db.exec('create table docling_parse_runs(\n                    id text primary key, attachment_id text, content_sha256 text,\n                    parse_status text, json_content text, created_at text, finished_at text\n                );');
    await db.run("insert into docling_parse_runs values ('old', 'att', ?1, 'success', '{}', '2', '2')", ['b'.repeat(64)]);
    assert.equal(await new PaperReadingFacts(db).latestParseRunWithSource('att', 'a'.repeat(64)), null);
  } finally {await db.close();}
});
test('verifies_exact_bytes_and_rejects_changed_metadata_or_content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'reading-bytes-original-'));
  try {
    const bytes = Buffer.from('\x89PNG\r\n\x1a\nsynthetic-content', 'latin1'), hash = createHash('sha256').update(bytes).digest('hex');
    const relative = `ai-reading-images/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.png`, path = join(root, relative);
    await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes);
    const load = (p: string | null, mime: string | null, size: bigint | null) => readVerifiedImage(root, hash, p, mime, size);
    assert.deepEqual(await load(relative, 'image/png', BigInt(bytes.length)), bytes);
    for (const [p, mime, size] of [[null, 'image/png', 1n], ['../image.png', 'image/png', 1n],
      [relative, 'image/jpeg', BigInt(bytes.length)], [relative, 'image/png', BigInt(MAX_IMAGE_BYTES) + 1n]] as const) {
      await assert.rejects(load(p, mime, size));
    }
    await writeFile(path, Buffer.alloc(bytes.length)); await assert.rejects(load(relative, 'image/png', BigInt(bytes.length)));
    await rm(path); await assert.rejects(load(relative, 'image/png', BigInt(bytes.length)));
  } finally {await rm(root, {recursive: true, force: true});}
});
test('refuses_symlinked_files_and_directories', {skip: process.platform === 'win32'}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'reading-symlink-original-'));
  try {
    const bytes = Buffer.from('\x89PNG\r\n\x1a\ncontent', 'latin1'), hash = createHash('sha256').update(bytes).digest('hex');
    const relative = `ai-reading-images/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.png`, path = join(root, relative), outside = join(root, 'outside');
    await mkdir(dirname(path), {recursive: true}); await writeFile(outside, bytes); await symlink(outside, path);
    await assert.rejects(readVerifiedImage(root, hash, relative, 'image/png', BigInt(bytes.length)));
    await rm(join(root, 'ai-reading-images'), {recursive: true}); await symlink(root, join(root, 'ai-reading-images'));
    await assert.rejects(readVerifiedImage(root, hash, relative, 'image/png', BigInt(bytes.length)));
  } finally {await rm(root, {recursive: true, force: true});}
});
