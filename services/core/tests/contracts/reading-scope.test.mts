// A reading session asks the package that provides its kind to confirm its scope (plan
// 5.18, third step, second item): before its submission is restored, which precedes every
// model request, and before its queue is read or edited. The package's `unbound` is the
// session's `Unbound`; anything else, and a kind without a provider, is `Unavailable`.
// Core asks before it takes its own connection, then keeps only the facts of its own
// records: the conversation is active and bound to the resource, and the record exists.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {CommandError} from '../../src/agent/queue-contract.mts';
import * as reading from '../../src/agent/reading-submission.mts';
import * as queue from '../../src/agent/paper-queue.mts';
import {insertIn} from '../../src/agent/repository/submissions.mts';
import type {AppStore} from '../../src/storage/index.mts';
import {closeDatabase} from '../original/agent/catalog-child-original/sql-fixture.mts';
import {openDatabase, openStore, temporary} from '../original/agent/command-tail-original/sql-fixture.mts';
import {populateDatabase, record, uuid} from '../original/agent/command-tail-original/reading-submission-fixture.mts';
import {item, kindsWith, queueRequest, receiptFor, resource, snapshot, withScope} from './reading-scope-fixture.mts';

const outside = () => Promise.reject(new PluginDeclaredError('unbound', 'outside the scope', {}));
const other = () => Promise.reject(new PluginDeclaredError('sample_refused', 'cannot answer', {}));
const exited = () => Promise.reject(new PluginDataError('plugin_backend_exited', 'exited', 'notStarted'));
const failure = (kind: 'Unbound' | 'Unavailable') => (cause: unknown) => cause instanceof reading.Error && cause.kind === kind;
const queueFailure = (kind: 'Closed' | 'Unavailable') => (cause: unknown) => cause instanceof CommandError && cause.kind === kind;

/** A provider that records what it is asked and answers as told. */
function asking(store: AppStore) {
  const calls: JsonValue[] = [];
  let pending: () => Promise<unknown> = async () => ({confirmed: true});
  const kinds = kindsWith(async call => {calls.push(call.payload); return pending();});
  return {calls, answer(next: () => Promise<unknown>) {pending = next;}, get: () => store.withSessionKinds(kinds)};
}

test('a reading session asks the provider of its kind for its scope and keeps only the facts of its own records', async t => {
  const root = temporary(t), db = await populateDatabase(await openDatabase(join(root, 'scope.sqlite')));
  const saved = await insertIn(db, uuid(1n), uuid(2n), record().input), receipt = receiptFor(saved), request = queueRequest(uuid(1n));
  const store = await openStore(db, join(root, 'objects'));
  t.after(() => closeDatabase(store.sharedAgentConnection()));
  const sql = async (statement: string) => {const guard = await store.connection(); try {await guard.raw.run(statement);} finally {await guard.close();}};
  const provider = asking(store);

  // 1. The provider is asked about the conversation, the resource, the saved submission and the scope claimed for it; the record is returned.
  assert.deepEqual(await reading.restore(provider.get(), receipt), saved);
  assert.deepEqual(provider.calls, [{conversationId: uuid(1n), resourceId: resource, submission: {requestId: uuid(2n), scope: {snapshotId: snapshot}}}]);

  // 2. The package's answers.
  provider.answer(outside); await assert.rejects(reading.restore(provider.get(), receipt), failure('Unbound'));
  provider.answer(other); await assert.rejects(reading.restore(provider.get(), receipt), failure('Unavailable'));
  provider.answer(exited); await assert.rejects(reading.restore(provider.get(), receipt), failure('Unavailable'));

  // 3. A conversation not bound to the resource is not in its scope, and no package is asked.
  await sql('delete from agent_conversation_bindings');
  provider.answer(async () => ({confirmed: true}));
  const asked = provider.calls.length;
  await assert.rejects(reading.restore(provider.get(), receipt), failure('Unbound'));
  assert.equal(provider.calls.length, asked);
  await item.bind(db, uuid(1n));
  //    A binding of another kind beside this one does not change the scope.
  await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note','page-1')", [uuid(1n)]);
  assert.deepEqual(await reading.restore(provider.get(), receipt), saved);
  assert.equal(provider.calls.length, asked + 1);

  // 4. Core's own facts after the provider: an archived conversation, and a missing record.
  await sql('update agent_conversations set archived=1');
  await assert.rejects(reading.restore(provider.get(), receipt), failure('Unbound'));
  await sql('update agent_conversations set archived=0');
  await assert.rejects(reading.restore(provider.get(), {...receipt, requestId: uuid(9n)}), failure('Unavailable'));

  // 5. A kind without a provider cannot confirm a scope.
  await assert.rejects(reading.restore(store, receipt), failure('Unavailable'));

  // 6. The stand-in, through the participant: the record, then a trashed item.
  assert.deepEqual(await reading.restore(withScope(store), receipt), saved);
  await item.trash(db, true);
  await assert.rejects(reading.restore(withScope(store), receipt), failure('Unbound'));
  await item.trash(db, false);

  // 7. The queue asks about the conversation's binding alone, for reading and for editing.
  provider.answer(async () => ({confirmed: true}));
  assert.equal((await queue.read(provider.get(), request)).queue.inputs.length, 0);
  assert.deepEqual(provider.calls.at(-1), {conversationId: uuid(1n), resourceId: resource, submission: null});
  provider.answer(outside);
  await assert.rejects(queue.read(provider.get(), request), queueFailure('Closed'));
  await assert.rejects(queue.edit(provider.get(), new queue.EditRequest(uuid(1n), resource, uuid(5n), 0n, null, {type: 'pause'})), queueFailure('Closed'));
  provider.answer(exited);
  await assert.rejects(queue.read(provider.get(), request), queueFailure('Unavailable'));
  await assert.rejects(queue.read(store, request), queueFailure('Unavailable'));
});
