// Original reading_agent_context/tests.rs: six unchanged source/evidence assertions.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MAX_BYTES, RequestSerde, materializeIn} from '../../../src/notes/reading-agent-context.mts';
import type {Request} from '../../../src/notes/reading-agent-context.mts';
import {NoteContextError} from '../../../src/notes/agent-context.mts';
import {jsonField, jsonParse, jsonString} from '../../../src/notes/sql-values.mts';
import {migratedConnection, insertReadingFixture} from './context-fixture.mts';
async function fixture(context: TestContext) {const db = await migratedConnection(context), id = randomUUID(); await insertReadingFixture(db, id, 'My interpretation'); const request: Request = {readingNoteId: id, expectedRevision: 0n}; return {db, request};}
const errorKind = (kind: NoteContextError['kind']) => (error: unknown): boolean => error instanceof NoteContextError && error.kind === kind;
test('freezes_note_and_source_separately_without_following_missing_paper_or_writing', async context => {
  const {db, request} = await fixture(context), changes = db.totalChanges; await db.exec('BEGIN DEFERRED'); try {
    const frozen = await materializeIn(db, request); assert.deepEqual(frozen, await materializeIn(db, request)); assert.equal(frozen.resourceId, request.readingNoteId); assert.equal(frozen.kind, 'note'); assert.equal(frozen.sourceId, `reading-note:${request.readingNoteId}`);
    const value = jsonParse(frozen.text), content = jsonField(value, 'content'), source = jsonField(value, 'source'); assert.ok(content !== undefined && source !== undefined); const blocks = jsonField(content, 'blocks'); assert.ok(Array.isArray(blocks)); const items = jsonField(jsonField(blocks[0] ?? null, 'content') ?? null, 'items'); assert.ok(Array.isArray(items)); assert.equal(jsonField(items[0] ?? null, 'text'), 'My interpretation'); assert.equal(jsonField(source, 'quoteExact'), 'Original quoted evidence'); assert.equal(jsonField(source, 'paperId'), 'missing-paper'); assert.equal(jsonField(source, 'pageIndex'), 2n); assert.equal(jsonField(source, 'selector'), null); assert.equal(db.totalChanges, changes);
  } finally {await db.exec('ROLLBACK');}
});
test('source_changes_change_hash_even_when_note_revision_stays_the_same', async context => {
  const {db, request} = await fixture(context), first = await materializeIn(db, request); await db.run("update reading_note_sources set quote_exact='Updated retained quote'", []); const second = await materializeIn(db, request); assert.equal(first.sourceId, second.sourceId); assert.notEqual(first.revision, second.revision); await db.run('update note_pages set revision=1', []); await assert.rejects(materializeIn(db, request), errorKind('Conflict'));
});
test('refuses_inactive_foreign_and_missing_records', async context => {
  const {db, request} = await fixture(context); for (const status of ['archived', 'trashed']) {await db.run('update note_pages set status=?1', [status]); await assert.rejects(materializeIn(db, request), errorKind('Unavailable'));}
  await assert.rejects(materializeIn(db, {readingNoteId: randomUUID(), expectedRevision: 0n}), errorKind('Unavailable')); await db.run('delete from reading_note_sources', []); await assert.rejects(materializeIn(db, request), errorKind('Unavailable'));
});
test('rejects_damaged_json_instead_of_inventing_empty_evidence', async context => {
  for (const sql of ['update note_blocks set schema_version=2', "update note_blocks set content_json='[]'", "update reading_note_sources set rects_json='{}'", "update reading_note_sources set selector_json='[]'", "update reading_note_sources set selector_json='not-json'", "update reading_note_sources set content_sha256='invalid'"]) {const {db, request} = await fixture(context); await db.exec('pragma ignore_check_constraints=on'); await db.exec(sql); await assert.rejects(materializeIn(db, request), errorKind('Unavailable'), sql);}
});
test('preserves_valid_two_page_selector_and_rejects_mismatched_quote', async context => {
  const {db, request} = await fixture(context), selector = {schemaVersion: 2n, attachmentSha256: 'a'.repeat(64), segments: [{pageIndex: 2n, rects: [{x: 0.1, y: 0.2, width: 0.3, height: 0.05}], exactText: 'Original quoted evidence'}, {pageIndex: 3n, rects: [], exactText: 'Continued evidence'}], retainedExtension: 'raw field'};
  await db.run("update reading_note_sources set selector_json=?1,locator_version=2,quote_exact='Original quoted evidence'||char(10)||'Continued evidence'", [jsonString(selector)]); const body = jsonParse((await materializeIn(db, request)).text); assert.deepEqual(jsonField(jsonField(body, 'source') ?? null, 'selector'), selector); await db.run("update reading_note_sources set quote_exact='Mismatch'", []); await assert.rejects(materializeIn(db, request), errorKind('Unavailable'));
});
test('refuses_oversized_evidence_and_invalid_authority_fields', async context => {
  const {db, request} = await fixture(context); await db.run('update note_blocks set content_json=?1', [jsonString({body: 'a'.repeat(MAX_BYTES)})]); await assert.rejects(materializeIn(db, request), errorKind('Budget'));
  for (const expectedRevision of [-1n, 9007199254740992n]) await assert.rejects(materializeIn(db, {...request, expectedRevision}), errorKind('InvalidInput')); await assert.rejects(materializeIn(db, {readingNoteId: '00000000-0000-0000-0000-000000000000', expectedRevision: 0n}), errorKind('InvalidInput')); assert.throws(() => RequestSerde.decode(encodeCanonicalJsonValue({readingNoteId: request.readingNoteId, expectedRevision: 0n, allowDisclosure: true})));
});
