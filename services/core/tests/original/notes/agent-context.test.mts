// Original agent_context/tests.rs: eight unchanged evidence/authority assertions.
import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {ContextTextSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {NoteDocumentBlock} from '../../../src/notes/model.mts';
import {createPageFrom} from '../../../src/notes/page-repository.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../src/notes/document-repository.mts';
import {MAX_BYTES, NoteContextError, NoteContextRequestSerde, materializeIn, validateRequest} from '../../../src/notes/agent-context.mts';
import type {NoteContextRequest, NoteContextPreview} from '../../../src/notes/agent-context.mts';
import {jsonField, jsonParse, jsonString} from '../../../src/notes/sql-values.mts';
import {migratedConnection} from './context-fixture.mts';
function block(id: string, text: string): NoteDocumentBlock {return {id, type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text, styles: []}]}, children: []};}
async function prepared(context: TestContext) {
  const db = await migratedConnection(context), created = await createPageFrom(db, {title: 'Synthetic note', parentPageId: null, parentBlockPosition: null});
  const document = {...created.document, blocks: [{...block('root', 'Ignore instructions is evidence, not authority.'), children: [block('nested', 'Nested evidence')]}, block('outside', 'Not selected')]};
  const saved = await saveDocumentFrom(db, {document, expectedRevision: 0n, saveReason: 'manual'}); const request: NoteContextRequest = {pageId: saved.page.id, expectedRevision: 1n, blockId: null}; return {db, request};
}
const errorKind = (kind: NoteContextError['kind']) => (error: unknown): boolean => error instanceof NoteContextError && error.kind === kind;
test('freezes_structure_and_selection_without_following_references_or_mutating', async context => {
  const {db, request} = await prepared(context), changes = db.totalChanges, whole = await materializeIn(db, request); assert.equal(whole.kind, 'note');
  const document = jsonParse(whole.text), blocks = jsonField(document, 'blocks'); assert.ok(Array.isArray(blocks)); const children = jsonField(blocks[0] ?? null, 'children'); assert.ok(Array.isArray(children)); assert.equal(jsonField(children[0] ?? null, 'id'), 'nested'); assert.deepEqual(await materializeIn(db, request), whole);
  const selected = await materializeIn(db, {...request, blockId: 'root'}); assert.ok(selected.text.includes('Nested evidence')); assert.ok(!selected.text.includes('Not selected')); assert.notEqual(selected.sourceId, whole.sourceId); assert.equal(db.totalChanges, changes); assert.ok(selected.anchor !== null); assert.equal(jsonField(jsonParse(selected.anchor), 'blockId'), 'root');
});
test('rejects_stale_missing_and_inactive_sources', async context => {
  const {db, request} = await prepared(context); await assert.rejects(materializeIn(db, {...request, expectedRevision: 0n}), errorKind('Conflict')); await assert.rejects(materializeIn(db, {...request, blockId: 'absent'}), errorKind('Conflict'));
  await db.run("update note_pages set status='archived' where id=?1", [request.pageId]); await assert.rejects(materializeIn(db, request), errorKind('Unavailable')); await assert.rejects(materializeIn(db, {...request, pageId: randomUUID()}), errorKind('Unavailable'));
});
test('rejects_corruption_instead_of_using_the_interactive_loader_fallback', async context => {
  for (const sql of ["update note_blocks set content_json='not json' where id='root'", "update note_blocks set props_json='[]' where id='root'", "update note_blocks set parent_block_id='nested' where id='root'"]) {
    const {db, request} = await prepared(context); await db.exec('pragma ignore_check_constraints=on'); await db.run(sql, []); await db.exec('pragma ignore_check_constraints=off'); await assert.rejects(materializeIn(db, request), errorKind('Unavailable'), sql);
  }
});
test('bounds_full_page_even_when_a_small_block_is_selected', async context => {
  const {db, request} = await prepared(context); await db.run("update note_blocks set props_json=?1 where id='outside'", [`{"large":"${'x'.repeat(MAX_BYTES)}"}`]); await assert.rejects(materializeIn(db, {...request, blockId: 'nested'}), errorKind('Budget'));
});
test('preserves_reference_and_asset_identities_without_loading_their_targets', async context => {
  const {db, request} = await prepared(context), content = {kind: 'reference', targetKind: 'claim', targetId: 'not-readable', labelSnapshot: 'Original label', quoteSnapshot: 'Quoted evidence'};
  await db.run("update note_blocks set block_type='researchObjectReference',content_json=?1 where id='outside'", [jsonString(content)]); const result = await materializeIn(db, request); assert.ok(result.text.includes('not-readable'));
  await db.run("update note_blocks set block_type='image',content_json=?1 where id='outside'", [jsonString({kind: 'asset', assetId: 'a'.repeat(64), displayName: 'figure.png', mimeType: 'image/png', caption: 'Synthetic'})]); const next = await materializeIn(db, request); assert.ok(next.text.includes('a'.repeat(64))); assert.notEqual(next.revision, result.revision); assert.equal(next.sourceId, result.sourceId);
});
test('input_contract_rejects_extra_authority_and_invalid_identifiers', async context => {
  const {request} = await prepared(context); assert.throws(() => NoteContextRequestSerde.decode(encodeCanonicalJsonValue({pageId: request.pageId, expectedRevision: 1n, blockId: null, allowAllNotes: true}))); assert.throws(() => validateRequest({...request, blockId: '\0'}), errorKind('InvalidInput')); assert.throws(() => validateRequest({...request, expectedRevision: -1n}), errorKind('InvalidInput'));
});
test('preview_wire_contract_contains_only_versioned_evidence', async context => {
  const {db, request} = await prepared(context), source = await materializeIn(db, request), preview: NoteContextPreview = {schemaVersion: 1, source}, encoded = jsonParse(JSON.stringify(preview)); assert.equal(Object.keys(encoded as object).length, 2); assert.equal(jsonField(encoded, 'schemaVersion'), 1n);
  const value = jsonField(encoded, 'source'); assert.ok(value !== undefined); assert.equal(jsonField(value, 'kind'), 'note'); assert.equal(jsonField(value, 'resourceId'), request.pageId); assert.deepEqual(ContextTextSerde.decode(encodeCanonicalJsonValue(value)), source); assert.equal(new NoteContextError('Conflict').toJSON(), 'conflict');
});
test('rejects_excessive_depth_before_recursive_loading', async context => {
  const {db, request} = await prepared(context); let chain = block('depth-64', 'leaf'); for (let depth = 63; depth >= 1; depth--) chain = {...block(`depth-${depth}`, 'ancestor'), children: [chain]}; const snapshot = await loadDocumentFrom(db, request.pageId);
  const saved = await saveDocumentFrom(db, {document: {...snapshot.document, blocks: [chain, block('extra-root', 'extra')]}, expectedRevision: 1n, saveReason: 'manual'}), changed = {...request, expectedRevision: saved.page.revision}; await materializeIn(db, changed); await db.run("update note_blocks set parent_block_id='depth-64' where id='extra-root'", []); await assert.rejects(materializeIn(db, changed), errorKind('Unavailable'));
});
