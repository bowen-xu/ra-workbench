/** Full structured_resource_upgrade_tests.rs migration/draft/reopen regression. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFixtureConnection} from '../../agent/sqlite-fixture-owner.mts';
import {migrateThrough} from '../../storage-migration-fixture.mts';
import {backfillMigrationChecksums} from '../../../../src/storage/integrity.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import * as resources from '../../../../src/structured-resources/index.mts';
import {ReadingEvidence, write} from '../../hbs-storage/test-sources.mts';
import {json} from './fixture.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {sqlInteger} from '../../sqlite-values.mts';
function checksums(db: Connection) {return db.all('select version,sha256 from migration_checksums where version<=176 order by version');}
test('resource_upgrade_preserves_manual_content_old_checksums_and_reopens_repair_drafts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'structured-upgrade-original-')), path = join(root, 'upgrade.sqlite3'); let db = await openFixtureConnection(path);
  try {
    await migrateThrough(db, 176); await backfillMigrationChecksums(db); const before = await checksums(db);
    await db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Paper','now','now');\n      insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values('unit','paper','research_question','Question','手工正文必须保留。','question','now','now');");
    await migrate(db); const identities = (await resources.ensurePaperResources(db, 'paper')).map(row => row.id); assert.equal(identities.length, 3);
    const catalog = {templates: [{id: 'custom-a', label: '同名模板', fields: [{id: 'question', title: '问题', question: '回答哪一个问题？'}]},
      {id: 'custom-b', label: '同名模板', fields: [{id: 'result', title: '结果', question: '取得什么结果？'}]}]};
    const input: resources.LegacyImportDraft = {requestId: 'import', catalog: {some: catalog}, paperId: 'paper', presentation: null};
    await resources.importLegacyWithEvidence(new ReadingEvidence(), db, structuredClone(input));
    const reading = await resources.findByPaper(db, 'paper', 'structuredReading'); assert.notEqual(reading.content, null); assert.ok(reading.content !== null); assert.ok(json(reading.content.some).includes('手工正文必须保留。'));
    await resources.importLegacyWithEvidence(new ReadingEvidence(), db, input); assert.equal((await resources.get(db, reading.id)).revision, reading.revision);
    const editable = await write(db, {resourceId: reading.id, expectedRevision: reading.revision, content: json(reading.content.some), requestId: 'manual-after-upgrade',
      conversationId: null, expectedDraftRevision: null, sourceSnapshotId: null, submissionId: null, editorKind: 'human'});
    assert.equal(editable.status, 'applied', `imported manual content must remain editable: ${json(editable.errors.map(issue => decodeJsonValue(resources.ValidationIssueSerde.encode(issue))))}`);
    const global = (await resources.listHeaders(db, null)).filter(row => row.kind === 'readingTemplate' && row.paperId === null && row.title === '同名模板');
    assert.equal(global.length, 2, 'equal names must not collapse different template definitions'); const target = global[0]; assert.ok(target);
    const invalid = await write(db, {resourceId: target.id, expectedRevision: target.revision, content: '{not JSON', requestId: 'invalid-draft', conversationId: 'conversation',
      expectedDraftRevision: null, sourceSnapshotId: null, submissionId: 'first-turn', editorKind: 'agent'});
    assert.equal(invalid.status, 'invalid'); const pending = invalid.draft; assert.ok(pending); assert.deepEqual(await checksums(db), before);
    await db.close(); db = await openFixtureConnection(path); await migrate(db); assert.deepEqual(await checksums(db), before);
    assert.deepEqual((await resources.ensurePaperResources(db, 'paper')).map(row => row.id), identities);
    const reopened = await resources.readText(db, target.id, 'conversation', false); assert.equal(reopened.text, '{not JSON'); assert.equal(reopened.draft?.revision, pending.revision);
    assert.ok(!(await resources.readText(db, target.id, 'other-conversation', false)).text.includes('{not JSON'));
    assert.equal((await db.get("select body from structured_reading_units where id='unit'"))?.body, '手工正文必须保留。');
    assert.equal((await db.all('pragma foreign_key_check')).length, 0);
    const intents = await db.get('select count(*) from structured_resource_write_intents where request_id=?1', ['invalid-draft']); assert.ok(intents);
    assert.equal(sqlInteger(Object.values(intents)[0]), 1n);
  } finally {await db.close(); await rm(root, {recursive: true, force: true});}
});
