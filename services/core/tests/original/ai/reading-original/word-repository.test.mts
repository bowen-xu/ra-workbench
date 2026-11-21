import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** Original word_explanation_repository.rs upgrade/reopen regression, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {migrateThrough} from '../../storage-migration-fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../../../src/storage/integrity.mts';
import {save, list} from '../../../../src/ai/word-explanation-repository.mts';
import {object} from '../provider-original/fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';

async function checksums(db: Connection) {return db.all('select version,sha256 from migration_checksums where version<=154 order by version');}
test('upgrades_reopens_and_keeps_word_aids_separate_from_annotations', async () => {
  const path = join(tmpdir(), `word-explanations-${randomUUID()}.sqlite`); let db = await openFixtureConnection(path);db.configure('integerMode','bigint');
  try {
    await db.exec('pragma foreign_keys=ON'); await migrateThrough(db, 154); await backfillMigrationChecksums(db);
    const before = await checksums(db), hash = 'a'.repeat(64);
    await db.run("insert into content_objects(sha256,byte_size,mime_type,relative_path,created_at) values(?1,1,'application/pdf','fixture','now')", [hash]);
    await db.run("insert into attachments(id,content_sha256,display_name,created_at) values('pdf',?1,'fixture.pdf','now')", [hash]);
    await migrate(db); assert.deepEqual(await checksums(db), before);
    const draft = {attachmentId: 'pdf', contentSha256: hash, context: {word: 'work', before: 'In this ', after: ', we study vision.'},
      segments: [{pageIndex: 0n, text: 'work', prefix: 'In this ', suffix: ', we study vision.', rects: [{x: 0.1, y: 0.2, width: 0.1, height: 0.02}]}],
      explanation: {translation: '本研究', explanation: '指本文的研究工作。', providerId: 'fixture', modelId: 'test'}};
    const first = await save(db, structuredClone(draft)), second = await save(db, structuredClone(draft));
    assert.equal(object(first).id, object(second).id); await db.close(); db = await openFixtureConnection(path);db.configure('integerMode','bigint'); await migrate(db);
    assert.deepEqual(await checksums(db), before); assert.deepEqual(await list(db, 'pdf', hash), [first]);
    assert.deepEqual(await list(db, 'pdf', 'b'.repeat(64)), []);
    const stale = structuredClone(draft); stale.contentSha256 = 'b'.repeat(64); await assert.rejects(save(db, stale));
    const invalid = structuredClone(draft); requireFixtureValue(requireFixtureValue(invalid.segments[0]).rects[0]).width = 2.0; await assert.rejects(save(db, invalid));
    assert.equal((await db.get('select count(*) as count from word_explanations'))?.count, 1n);
  } finally {await db.close(); await rm(path, {force: true});}
});
