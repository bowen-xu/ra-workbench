import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {authorize} from '../../src/data-interface/sql-immediate/queue-edit/authorization.mts';
import {QueueEditIntent, type QueueEditScope} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {QueueStorageError} from '../../src/agent/repository/input-queue/error.mts';
import {SqlRepositoryError} from '../../src/agent/repository/sql-error.mts';

async function fixture(t: TestContext) {
  const db = await sqlite3.open(':memory:');
  t.after(() => db.close());
  await db.exec(`
    create table agent_conversations(id text primary key, archived integer not null);
    create table agent_conversation_bindings(conversation_id text, resource_kind text, resource_id text);
    -- No table of the resources: whether one may still host a session is its package's answer, taken before the operation.
    create table note_pages(id text primary key, status text not null);
    create table reading_note_sources(page_id text, block_id text);
  `);
  const conversation = randomUUID(), resource = randomUUID();
  await db.run('insert into agent_conversations values(?1, 0)', [conversation]);
  const intent = (scope: QueueEditScope) => new QueueEditIntent(
    conversation, randomUUID(), 0n, null, scope, {kind: 'pause'},
  );
  const bind = (kind: string, id = resource) => db.run(
    'insert into agent_conversation_bindings values(?1, ?2, ?3)', [conversation, kind, id],
  );
  return {db, conversation, resource, intent, bind};
}

async function closed(operation: Promise<void>) {
  await assert.rejects(operation, (cause: unknown) => {
    assert.ok(cause instanceof SqlRepositoryError);
    assert.equal(cause.kind, 'Domain');
    assert.ok(cause.original instanceof QueueStorageError);
    assert.equal(cause.original.kind, 'Closed');
    assert.equal(cause.original.message, 'queue conversation unavailable');
    return true;
  });
}

test('context queue authorization rejects archived conversations and manuscript bindings', async t => {
  const {db, conversation, intent, bind} = await fixture(t);
  await authorize(db, intent({kind: 'context'}));
  await bind('manuscript');
  await closed(authorize(db, intent({kind: 'context'})));
  await db.run('delete from agent_conversation_bindings');
  await db.run('update agent_conversations set archived=1 where id=?1', [conversation]);
  await closed(authorize(db, intent({kind: 'context'})));
});

test('workspace queue authorization binds the exact resource identity; the resource itself is not looked up', async t => {
  // Since the fourth step of plan 5.18 the package that provides the kind confirms, before the operation, that the
  // resource may still host a session (exercised with the package in its own repository); the transaction keeps the binding.
  const {db, resource, intent, bind} = await fixture(t);
  await bind('workspace');
  await authorize(db, intent({kind: 'workspace', resourceId: resource}));
  await closed(authorize(db, intent({kind: 'workspace', resourceId: randomUUID()})));
  await db.run('delete from agent_conversation_bindings');
  await closed(authorize(db, intent({kind: 'workspace', resourceId: resource})));
});

// The item's own state is not Core's decision: the package that provides the kind
// confirms it before the edit (`reading-scope.test.mts`).
test('source queue authorization rejects missing resources and archived conversations', async t => {
  const {db, conversation, resource, intent, bind} = await fixture(t);
  await bind('source');
  await authorize(db, intent({kind: 'source', resourceId: resource}));
  await closed(authorize(db, intent({kind: 'source', resourceId: randomUUID()})));
  await db.run('update agent_conversations set archived=1 where id=?1', [conversation]);
  await closed(authorize(db, intent({kind: 'source', resourceId: resource})));
});
test('ordinary note queue authorization excludes reading-note pages and inactive owners', async t => {
  const {db, resource, intent, bind} = await fixture(t);
  await bind('note');
  await db.run("insert into note_pages values(?1, 'active')", [resource]);
  await authorize(db, intent({kind: 'note', resourceId: resource}));
  await db.run('insert into reading_note_sources values(?1, ?2)', [resource, randomUUID()]);
  await closed(authorize(db, intent({kind: 'note', resourceId: resource})));
  await db.run('delete from reading_note_sources');
  await db.run("update note_pages set status='archived'");
  await closed(authorize(db, intent({kind: 'note', resourceId: resource})));
});

test('reading-note queue authorization retains block identity and active page ownership', async t => {
  const {db, resource, intent, bind} = await fixture(t), page = randomUUID();
  await bind('readingNote');
  await db.run("insert into note_pages values(?1, 'active')", [page]);
  await db.run('insert into reading_note_sources values(?1, ?2)', [page, resource]);
  await authorize(db, intent({kind: 'readingNote', resourceId: resource}));
  await closed(authorize(db, intent({kind: 'readingNote', resourceId: page})));
  await db.run("update note_pages set status='archived'");
  await closed(authorize(db, intent({kind: 'readingNote', resourceId: resource})));
  await db.run("update note_pages set status='active'");
  await db.run('delete from reading_note_sources');
  await closed(authorize(db, intent({kind: 'readingNote', resourceId: resource})));
});

test('native SQL failures retain their repository category and SQLite cause', async t => {
  const {db, intent} = await fixture(t);
  await db.exec('drop table agent_conversations');
  await assert.rejects(authorize(db, intent({kind: 'context'})), (cause: unknown) => {
    assert.ok(cause instanceof SqlRepositoryError);
    assert.equal(cause.kind, 'Sql');
    assert.ok(cause.original instanceof Error);
    assert.ok('code' in cause.original);
    assert.equal(cause.original.code, 'SQLITE_ERROR');
    return true;
  });
});

test('authorization preserves the exact SQL error object and does not invent one for other throws', async t => {
  const {db, intent} = await fixture(t);
  const original = Object.assign(new Error('fixture SQL failure'), {code: 'SQLITE_BUSY'});
  let thrown: unknown = original;
  t.mock.method(db, 'get', async () => {throw thrown;});
  await assert.rejects(authorize(db, intent({kind: 'context'})), (cause: unknown) => {
    assert.ok(cause instanceof SqlRepositoryError);
    assert.equal(cause.kind, 'Sql');
    assert.strictEqual(cause.original, original);
    return true;
  });
  thrown = {fixture: 'non-SQL throw'};
  await assert.rejects(authorize(db, intent({kind: 'context'})), cause => cause === thrown);
});

test('authorization accepts lossless SQLite integer observations', async t => {
  const {db, intent} = await fixture(t);
  let observed = 1n;
  t.mock.method(db, 'get', async () => ({allowed: observed}));
  await authorize(db, intent({kind: 'context'}));
  observed = 0n;
  await closed(authorize(db, intent({kind: 'context'})));
});
