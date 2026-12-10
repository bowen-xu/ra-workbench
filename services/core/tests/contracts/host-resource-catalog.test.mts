import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sqlite3 from '@appthreat/sqlite3';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {fixture, conversation} from './context-prepare-replay-fixture.mts';
import {insertReadingFixture} from '../original/notes/context-fixture.mts';
// The item of the package's kind is the package's to confirm: the stand-in provides that kind, as the application's package does.
import {KIND as SOURCE_KIND, seedSourceItem, withScope} from './reading-scope-fixture.mts';
import {KIND as WORKSPACE_KIND, seedWorkspace, scopeKinds as workspaceScopeKinds} from './package-kind-fixture.mts';
import {authorize, list, listWithFiles, RequestSerde, Error as CatalogError} from '../../src/agent/resource-catalog.mts';

const isError = (kind: CatalogError['kind']) => (cause: unknown): boolean => cause instanceof CatalogError && cause.kind === kind;
async function note(db: Parameters<typeof insertReadingFixture>[0], id: string) {
  await db.run("insert into note_pages(id,title,revision,created_at,updated_at) values(?1,'Synthetic',9007199254740993,'now','now')", id);
  await db.run("insert into note_blocks(id,scope_kind,page_id,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,'paragraph',?3,'Synthetic body','now','now')",
    randomUUID(), id, JSON.stringify({kind: 'inline', items: [{type: 'text', text: 'Synthetic body', styles: []}]}));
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
  const wire = {conversationId: conversation, kind: SOURCE_KIND, resourceId: 'source-item'};
  assert.deepEqual(decodeJsonValue(RequestSerde.encode(RequestSerde.decode(encodeJsonValue(wire)))), wire);
  assert.throws(() => RequestSerde.decode(encodeJsonValue({...wire, conversation_id: conversation})), SerdeError);
});

test('existing conversations retain exact binding while new drafts may select each original host kind', async t => {
  const f = await fixture(t), noteId = randomUUID(), sourceItem = randomUUID(), workspaceResource = randomUUID(), readingId = randomUUID();
  await note(f.sql, noteId); await insertReadingFixture(f.sql, readingId, 'Synthetic reading body');
  await seedSourceItem(f.sql, sourceItem);
  await f.sql.run("insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now')");
  await seedWorkspace(f.sql, workspaceResource);
  const scoped = withScope(f.store.withSessionKinds(workspaceScopeKinds(f.store)));
  for (const [kind, resourceId] of [['note', noteId], [SOURCE_KIND, sourceItem], [WORKSPACE_KIND, workspaceResource], ['readingNote', readingId]]) {
    await f.sql.run('delete from agent_conversation_bindings where conversation_id=?1', conversation);
    await f.sql.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', conversation, kind!, resourceId!);
    await authorize(scoped, {conversationId: conversation, kind: kind!, resourceId: resourceId!});
    await assert.rejects(authorize(scoped, {conversationId: conversation, kind: kind!, resourceId: randomUUID()}), isError('Unbound'));
    await authorize(scoped, {conversationId: randomUUID(), kind: kind!, resourceId: resourceId!});
    await assert.rejects(authorize(scoped, {conversationId: randomUUID(), kind: kind!, resourceId: randomUUID()}), isError('Unbound'));
  }
  await f.sql.run('update agent_conversations set archived=1 where id=?1', conversation);
  await assert.rejects(authorize(scoped, {conversationId: conversation, kind: 'readingNote', resourceId: readingId}), isError('Unbound'));
});

test('request validation and SQL refusal retain original classification and release guards', async t => {
  const f = await fixture(t), id = randomUUID(), request = {conversationId: conversation, kind: 'note', resourceId: id};
  for (const changed of [{...request, conversationId: '00000000-0000-0000-0000-000000000000'}, {...request, kind: 'other kind'},
    {...request, resourceId: ' \u0085 '}, {...request, resourceId: '中'.repeat(342)}]) await assert.rejects(authorize(f.store, changed), isError('Invalid'));
  await observeSql(f.sql, [{action: sqlite3.READ, argument1: 'agent_conversations', decision: 'deny'}]);
  try {await assert.rejects(authorize(f.store, request), isError('Unavailable'));} finally {await observeSql(f.sql, null);}
  await f.database.withGuard(async () => {}); assert.equal(f.sql.inTransaction, false);
});

test('ordinary note selection keeps exact SQL revision and original context materialization', async t => {
  const f = await fixture(t), id = randomUUID(); await note(f.sql, id);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, id);
  const resources = await list(f.store, {conversationId: conversation, kind: 'note', resourceId: id});
  assert.equal(resources.length, 1); assert.equal(resources[0]?.input.type, 'mention');
  if (resources[0]?.input.type === 'mention' && resources[0].input.target.kind === 'file') assert.match(resources[0].input.target.revision ?? '', /^revision:9007199254740993:/);
});

test('workspace callback preserves original pending input, file limit and text-only identities', async t => {
  const f = await fixture(t), workspaceResource = randomUUID();
  // The resource is one the package has, or the scope of the conversation is not confirmed.
  await f.sql.run("insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now') on conflict(id) do nothing");
  await seedWorkspace(f.sql, workspaceResource);
  await f.sql.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', conversation, WORKSPACE_KIND, workspaceResource);
  const store = f.store.withSessionKinds(workspaceScopeKinds(f.store));
  const request = {conversationId: conversation, kind: WORKSPACE_KIND, resourceId: workspaceResource}, input = {kind: 'hostFiles' as const, resourceId: workspaceResource, rows: {columns: [], rows: []}};
  assert.deepEqual(await listWithFiles(store, request, async () => ({kind: 'Need', input})), {kind: 'Need', input});
  const row = {relativePath: '目录/main.tex', kind: 'tex', sha256: 'a'.repeat(64)};
  const result = await listWithFiles(store, request, async () => ({kind: 'Ready', value: [row, {...row, kind: 'image'}]}));
  assert.equal(result.kind, 'Ready'); if (result.kind === 'Ready') {assert.equal(result.value.length, 1); assert.equal(result.value[0]?.input.type, 'mention');
    if (result.value[0]?.input.type === 'mention' && result.value[0].input.target.kind === 'file') assert.equal(result.value[0].input.target.sourceId, 'writing:' + createHash('sha256').update(workspaceResource + '/目录/main.tex').digest('hex'));}
  await assert.rejects(listWithFiles(store, request, async () => ({kind: 'Ready', value: Array.from({length: 257}, () => row)})), isError('Invalid'));
  await f.database.withGuard(async () => {});
});
