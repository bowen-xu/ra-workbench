import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sqlite3 from '@appthreat/sqlite3';
import {ContextTextSerde} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import type {PaperReadingSource} from '../../src/ai/paper-reading-source.mts';
import type {PaperContextPreview, PaperContextItem} from '../../src/ai/paper-reading-contracts.mts';
import {fixture, conversation} from './context-prepare-replay-fixture.mts';
import {insertReadingFixture} from '../original/notes/context-fixture.mts';
// The item of the package's kind is the package's to confirm: the stand-in provides that kind, as the application's package does.
import {withScope} from './reading-scope-fixture.mts';
import {authorize, list, listCurrent, listWithFiles, RequestSerde, Error as CatalogError} from '../../src/agent/resource-catalog.mts';
import {submissionContextFromPreview} from '../../src/ai/paper-context/agent-preview.mts';

const isError = (kind: CatalogError['kind']) => (cause: unknown): boolean => cause instanceof CatalogError && cause.kind === kind;
function unused(): never {throw new Error('Unexpected synthetic source callback');}
function reading(latest: PaperReadingSource['latest'], preview: PaperReadingSource['preview'] = unused): PaperReadingSource {
  return {attachmentPath: unused, prepare: unused, snapshotReady: unused, build: unused, persist: unused, load: unused,
    recanonicalize: unused, preview, latest, snapshotHash: unused, validationLatestSnapshot: unused, snapshotEvidenceRows: unused,
    itemGeometry: unused, frozenEvidenceBelongs: unused, saveImages: unused, validateImages: unused};
}
async function note(db: Parameters<typeof insertReadingFixture>[0], id: string) {
  await db.run("insert into note_pages(id,title,revision,created_at,updated_at) values(?1,'Synthetic',9007199254740993,'now','now')", id);
  await db.run("insert into note_blocks(id,scope_kind,page_id,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,'paragraph',?3,'Synthetic body','now','now')",
    randomUUID(), id, JSON.stringify({kind: 'inline', items: [{type: 'text', text: 'Synthetic body', styles: []}]}));
}
function item(kind: string, extra: Partial<PaperContextItem> = {}): PaperContextItem {
  return {id: kind, attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', rawRef: kind + '-ref', kind,
    label: null, pageIndex: 2, regions: [], charspan: null, sourceTextHash: null, text: null, tableJson: null, imageContentSha256: null, ...extra};
}
function preview(paper: string): PaperContextPreview {
  return {schemaVersion: 1, paperId: paper, snapshotId: 'snapshot', contextHash: 'context-hash', attachments: [], items: [
    {sourceId: 'text-source', item: item('text', {text: 'Frozen text'})},
    {sourceId: 'table-source', item: item('table', {tableJson: {some: {z: 9007199254740993n, a: '表格🙂'}}})},
    {sourceId: 'null-source', item: item('table', {id: 'null-table', tableJson: {some: null}})},
    {sourceId: 'absent-source', item: item('table')}, {sourceId: 'picture-source', item: item('picture')}]};
}

test('resource and note command entries load independently without a previously initialized Note context codec', async () => {
  const emitted = import.meta.url.endsWith('.mjs');
  for (const entry of ['agent/resource-catalog', 'agent/note-submission']) {
    const url = new URL('../../src/' + entry + (emitted ? '.mjs' : '.mts'), import.meta.url).href;
    const {stdout} = await promisify(execFile)(process.execPath, [emitted ? '--no-experimental-strip-types' : '--experimental-transform-types', '--input-type=module', '-e',
      `await import(${JSON.stringify(url)}); console.log('loaded');`]);
    assert.equal(stdout.trim(), 'loaded');
  }
});

test('deferred Note request context retains its original strict codec and exact integer revision', async () => {
  const {PrepareRequestSerde} = await import('../../src/agent/note-submission.mts');
  const wire = {conversationId: conversation, requestId: randomUUID(), text: 'Synthetic', userInput: [],
    context: {pageId: randomUUID(), expectedRevision: 9007199254740993n, blockId: null}, retrieval: null, model: null, sessionConfig: null, turnConfig: null};
  assert.deepEqual(PrepareRequestSerde.encode(PrepareRequestSerde.decode(encodeJsonValue(wire))), encodeJsonValue(wire));
  assert.throws(() => PrepareRequestSerde.decode(encodeJsonValue({...wire, context: {...wire.context, extra: true}})), SerdeError);
});

test('resource request keeps original camelCase wire fields and rejects unknown fields', () => {
  const wire = {conversationId: conversation, kind: 'paper', resourceId: 'paper'};
  assert.deepEqual(decodeJsonValue(RequestSerde.encode(RequestSerde.decode(encodeJsonValue(wire)))), wire);
  assert.throws(() => RequestSerde.decode(encodeJsonValue({...wire, conversation_id: conversation})), SerdeError);
});

test('existing conversations retain exact binding while new drafts may select each original host kind', async t => {
  const f = await fixture(t), noteId = randomUUID(), paper = randomUUID(), manuscript = randomUUID(), readingId = randomUUID();
  await note(f.sql, noteId); await insertReadingFixture(f.sql, readingId, 'Synthetic reading body');
  await f.sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic','now','now')", paper);
  await f.sql.run("insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now')");
  await f.sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'synthetic','Synthetic','main.tex','now','now')", manuscript);
  for (const [kind, resourceId] of [['note', noteId], ['paper', paper], ['manuscript', manuscript], ['readingNote', readingId]]) {
    await f.sql.run('delete from agent_conversation_bindings where conversation_id=?1', conversation);
    await f.sql.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', conversation, kind!, resourceId!);
    await authorize(withScope(f.store), {conversationId: conversation, kind: kind!, resourceId: resourceId!});
    await assert.rejects(authorize(withScope(f.store), {conversationId: conversation, kind: kind!, resourceId: randomUUID()}), isError('Unbound'));
    await authorize(withScope(f.store), {conversationId: randomUUID(), kind: kind!, resourceId: resourceId!});
    await assert.rejects(authorize(withScope(f.store), {conversationId: randomUUID(), kind: kind!, resourceId: randomUUID()}), isError('Unbound'));
  }
  await f.sql.run('update agent_conversations set archived=1 where id=?1', conversation);
  await assert.rejects(authorize(withScope(f.store), {conversationId: conversation, kind: 'readingNote', resourceId: readingId}), isError('Unbound'));
});

test('request validation and SQL refusal retain original classification and release guards', async t => {
  const f = await fixture(t), id = randomUUID(), request = {conversationId: conversation, kind: 'note', resourceId: id};
  for (const changed of [{...request, conversationId: '00000000-0000-0000-0000-000000000000'}, {...request, kind: 'other'},
    {...request, resourceId: ' \u0085 '}, {...request, resourceId: '中'.repeat(342)}]) await assert.rejects(authorize(f.store, changed), isError('Invalid'));
  await observeSql(f.sql, [{action: sqlite3.READ, argument1: 'agent_conversations', decision: 'deny'}]);
  try {await assert.rejects(authorize(f.store, request), isError('Unavailable'));} finally {await observeSql(f.sql, null);}
  await f.database.withGuard(async () => {}); assert.equal(f.sql.inTransaction, false);
});

test('paper selection reads no context outside its bound host and retains absent-source failure', async t => {
  const f = await fixture(t), paper = randomUUID(); let reads = 0;
  await f.sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic','now','now')", paper);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper',?2)", conversation, paper);
  const scoped = withScope(f.store), store = scoped.withTestPaperReadingSource(reading(async () => {reads++; return null;})), request = {conversationId: conversation, kind: 'paper', resourceId: paper};
  assert.deepEqual(await list(store, request), []); assert.equal(reads, 1);
  await assert.rejects(list(store, {...request, resourceId: randomUUID()}), isError('Unbound')); assert.equal(reads, 1);
  await assert.rejects(list(scoped, request), isError('Unavailable')); await f.database.withGuard(async () => {});
});

test('paper evidence retains original ContextText fields, canonical anchor and Some JSON null', () => {
  const contexts = submissionContextFromPreview(preview('paper'));
  assert.deepEqual(contexts.map(source => [source.sourceId, source.resourceId, source.text]),
    [['text-source', 'paper', 'Frozen text'], ['table-source', 'paper', '{"a":"表格🙂","z":9007199254740993}'], ['null-source', 'paper', 'null']]);
  assert.equal(contexts[0]?.anchor, '{"attachmentId":"attachment","kind":"text","pageIndex":2,"paperId":"paper","parseRunId":"parse","rawRef":"text-ref","snapshotId":"snapshot"}');
  for (const context of contexts) assert.deepEqual(ContextTextSerde.decode(ContextTextSerde.encode(context)), context);
});

test('actual paper resource selection converts selected snapshot into original immutable object locators', async t => {
  const f = await fixture(t), paper = randomUUID(); let reads = 0;
  await f.sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic','now','now')", paper);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'paper',?2)", conversation, paper);
  const source = reading(async () => ['snapshot', 'context-hash'], async (_db, request) => {reads++; assert.deepEqual(request, {paperId: paper, snapshotId: 'snapshot', expectedContextHash: 'context-hash'}); return preview(paper);});
  const store = withScope(f.store).withTestPaperReadingSource(source), resources = await listCurrent(store, {conversationId: conversation, kind: 'paper', resourceId: paper});
  assert.equal(reads, 1); assert.equal(resources.length, 3);
  for (const [index, resource] of resources.entries()) {assert.equal(resource.group, 'files'); assert.equal(resource.label, paper); assert.equal(resource.input.type, 'mention');
    if (resource.input.type === 'mention') assert.deepEqual(resource.input.target, {kind: 'file', sourceId: ['text-source', 'table-source', 'null-source'][index],
      resourceId: paper, sourceUrl: `source://library/${paper}/attachment`, revision: 'context-hash'});}
});

test('ordinary note selection keeps exact SQL revision and original context materialization', async t => {
  const f = await fixture(t), id = randomUUID(); await note(f.sql, id);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, id);
  const store = f.store.withTestPaperReadingSource(reading(unused)), resources = await list(store, {conversationId: conversation, kind: 'note', resourceId: id});
  assert.equal(resources.length, 1); assert.equal(resources[0]?.input.type, 'mention');
  if (resources[0]?.input.type === 'mention' && resources[0].input.target.kind === 'file') assert.match(resources[0].input.target.revision ?? '', /^revision:9007199254740993:/);
  assert.deepEqual(await list(f.store, {conversationId: conversation, kind: 'note', resourceId: id}), resources);
});

test('manuscript callback preserves original pending input, file limit and text-only identities', async t => {
  const f = await fixture(t), manuscript = randomUUID();
  // The resource is one the package has, or the scope of the conversation is not confirmed.
  await f.sql.run("insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now') on conflict(id) do nothing");
  await f.sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'synthetic','Synthetic','main.tex','now','now')", manuscript);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)", conversation, manuscript);
  const request = {conversationId: conversation, kind: 'manuscript', resourceId: manuscript}, input = {kind: 'hostFiles' as const, manuscriptId: manuscript, rows: {columns: [], rows: []}};
  assert.deepEqual(await listWithFiles(f.store, request, async () => ({kind: 'Need', input})), {kind: 'Need', input});
  const row = {relativePath: '目录/main.tex', kind: 'tex', sha256: 'a'.repeat(64)};
  const result = await listWithFiles(f.store, request, async () => ({kind: 'Ready', value: [row, {...row, kind: 'image'}]}));
  assert.equal(result.kind, 'Ready'); if (result.kind === 'Ready') {assert.equal(result.value.length, 1); assert.equal(result.value[0]?.input.type, 'mention');
    if (result.value[0]?.input.type === 'mention' && result.value[0].input.target.kind === 'file') assert.equal(result.value[0].input.target.sourceId, 'writing:' + createHash('sha256').update(manuscript + '/目录/main.tex').digest('hex'));}
  await assert.rejects(listWithFiles(f.store, request, async () => ({kind: 'Ready', value: Array.from({length: 257}, () => row)})), isError('Invalid'));
  await f.database.withGuard(async () => {});
});
