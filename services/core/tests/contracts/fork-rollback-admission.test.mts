import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {CatalogError, CatalogMutationError, type ConversationForkRequest} from '@research-assistant/agent-core/conversation';
import {fixture, conversation, operation, input} from './context-prepare-replay-fixture.mts';
import {identity} from '../../src/data-interface/sql-immediate/fork.mts';
import {AuthorizeRollback, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import {AuthorizationError, recheckIn} from '../../src/agent/repository/catalog/rollback-authority.mts';

const binding = {kind: 'note', resourceId: 'note-owner'} as const;
function request(): ConversationForkRequest {return {child_id: operation, parent_id: conversation, through_turn_id: input, binding};}
const digest = (bytes: string): Buffer => createHash('sha256').update(bytes).digest();

test('fork Frozen fingerprint keeps original struct field order and canonical nested binding', () => {
  const value = {...request(), binding: {resourceId: ' 文献🙂 ', kind: 'note' as const}};
  assert.deepEqual(identity(value), {operationId: operation, kind: 'agent.conversation.fork', version: 1,
    fingerprint: digest(`{"kind":"agent.conversation.fork","version":1,"child_id":"${operation}","parent_id":"${conversation}","through_turn_id":"${input}","binding":{"kind":"note","resourceId":" 文献🙂 "}}`)});
});

test('rollback authority fingerprint keeps original Frozen order and opaque binding bytes', () => {
  for (const resourceId of [' 文献🙂 ', '\uFEFF']) {
    const command = new AuthorizeRollback(operation, conversation, {resourceId, kind: 'note'});
    assert.deepEqual(command.fingerprint(), digest(`{"kind":"agent.rollback_authority","version":1,"operation_id":"${operation}","conversation_id":"${conversation}","binding":{"kind":"note","resourceId":${JSON.stringify(resourceId)}}}`));
  }
  assert.throws(() => new AuthorizeRollback(operation, conversation, {kind: 'note', resourceId: '\u0085'}).fingerprint(),
    cause => cause instanceof SqlImmediateFailure && cause.kind === 'Invalid' && cause.diagnostic()?.safeCause === 'invalid_authorization_identity');
});

test('missing write-edge fork replay returns null and creates no child or proof', async t => {
  const f = await fixture(t), before = await f.database.owner?.inspect();
  assert.equal(await f.database.forkReplay(request()), null);
  assert.deepEqual(await f.database.owner?.inspect(), before);
  assert.equal((await f.database.forkStatus(request())).kind, 'noSqlReceipt');
  assert.equal((await f.sql.get('select count(*) as count from agent_conversations where id=?1', operation))?.count, 0);
  assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
});

test('invalid fork uses CatalogMutationError publicly and SqlImmediateFailure in the data adapter', async t => {
  const f = await fixture(t), catalog = new SqliteConversationCatalog(f.database), value = {...request(), child_id: conversation};
  for (const action of [() => catalog.fork(value), () => catalog.forkStatus(value), () => catalog.forkInEpoch(value, operation)]) {
    await assert.rejects(action(), cause => cause instanceof CatalogMutationError && cause.failure instanceof CatalogError && cause.failure.code === 'InvalidInput');
  }
  await assert.rejects(f.database.forkStatus(value), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Domain'
    && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput');
});

test('unexpected fork lookup exception keeps its identity', async t => {
  const f = await fixture(t), catalog = new SqliteConversationCatalog(f.database), cause = new Error('synthetic lookup panic');
  const mocked = t.mock.method(catalog, 'run', async () => {throw cause;});
  try {await assert.rejects(catalog.fork(request()), value => value === cause);} finally {mocked.mock.restore();}
  assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
});

test('public authorization retains live resource checks while its historical registration proof stays readable', async t => {
  const f = await fixture(t), catalog = new SqliteConversationCatalog(f.database), command = new AuthorizeRollback(operation, conversation, binding);
  await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", binding.resourceId);
  await f.sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note',?2)", conversation, binding.resourceId);
  await catalog.authorizeRollback(conversation, operation, binding);
  const proof = await catalog.readRollbackAuthorizationStatus(command); assert.equal(proof.kind, 'committed');
  await recheckIn(f.sql, conversation, operation);
  await f.sql.run('delete from agent_conversation_bindings where conversation_id=?1', conversation);
  await assert.rejects(recheckIn(f.sql, conversation, operation), cause => cause instanceof CatalogError && cause.code === 'NotFound');
  await assert.rejects(catalog.authorizeRollback(conversation, operation, binding), cause => cause instanceof AuthorizationError && cause.kind === 'Domain'
    && cause.original instanceof CatalogError && cause.original.code === 'NotFound');
  assert.deepEqual(await catalog.readRollbackAuthorizationStatus(command), proof);
});

test('invalid public rollback binding retains the domain error boundary', async t => {
  const f = await fixture(t), catalog = new SqliteConversationCatalog(f.database);
  await assert.rejects(catalog.authorizeRollback(conversation, operation, {...binding, resourceId: '\u0085'}), cause => cause instanceof AuthorizationError
    && cause.kind === 'Domain' && cause.original instanceof CatalogError && cause.original.code === 'InvalidInput');
});
