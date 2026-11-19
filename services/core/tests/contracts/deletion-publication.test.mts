import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {CatalogDataFailure, CatalogError, type ConversationDeletionRequest} from '@research-assistant/agent-core/conversation';
import {fixture, conversation, operation} from './context-prepare-replay-fixture.mts';
import {PreparedDeletion, deletionRequestHash, failure} from '../../src/agent/repository/catalog/deletion.mts';
import {DeletionFailure, identity} from '../../src/data-interface/sql-immediate/deletion.mts';
import {Database} from '../../src/data-interface/database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {insert} from '../../src/data-interface/sql-immediate/receipts.mts';

function request(): ConversationDeletionRequest {
  return {request_id: operation, conversation_id: conversation, binding: null,
    expected_title: 'synthetic independent context', expected_durable_count: 0n, force: false};
}
const digest = (bytes: string): Buffer => createHash('sha256').update(bytes).digest();

test('deletion keeps deployed Value key ordering, integer version and opaque confirmation bytes', () => {
  const value = {...request(), expected_title: '  文献🙂  ', expected_durable_count: 9007199254740991n};
  for (const binding of [null, {kind: 'note', resourceId: ' note🙂 '} ] as const) {
    const json = `{"bindingKind":${binding ? '"note"' : 'null'},"conversationId":"${conversation}","force":false,"requestId":"${operation}","resourceId":${binding ? '" note🙂 "' : 'null'},"title":"  文献🙂  ","version":1,"watermark":9007199254740991}`;
    const hash = digest(json).toString('hex');
    assert.equal(deletionRequestHash({...value, binding}), hash);
    assert.deepEqual(identity({...value, binding}), {operationId: operation, kind: 'agent.conversation.delete', version: 1,
      fingerprint: digest('agent.conversation.delete:1:' + hash)});
  }
});

test('invalid deletion retains the original storage-wrapped validation boundary', async t => {
  const f = await fixture(t), invalid = {...request(), expected_title: ' \n '};
  const isValidation = (cause: unknown): boolean => cause instanceof SqlImmediateFailure && cause.kind === 'Domain'
    && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput';
  assert.throws(() => identity(invalid), isValidation);
  for (const call of [() => f.database.deletionReplay(invalid),
    () => f.database.deleteConversation(new PreparedDeletion(invalid, '', [], false))]) {
    await assert.rejects(call(), cause => cause instanceof DeletionFailure && cause.kind === 'Storage' && isValidation(cause.original));
  }
  await assert.rejects(f.database.deletionStatus(invalid), isValidation);
  await assert.rejects(f.database.deleteConversationsBatch([]), cause => cause instanceof DeletionFailure && cause.kind === 'Domain');
  assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
});

for (const [change, reason] of [
  ['update agent_conversations set archived=0', 'delete_not_archived_after_workspace_cleanup'],
  ["update agent_conversations set title='changed'", 'delete_conflict_after_workspace_cleanup'],
  ['delete from agent_conversations', 'delete_not_found_after_workspace_cleanup'],
] as const) {
  test('confirmed workspace cleanup retains partial diagnostic: ' + reason, async t => {
    const f = await fixture(t), value = request();
    await f.sql.run('update agent_conversations set archived=1');
    // Exercise the original immutable post-cleanup handoff; this is not a physical discard test.
    const prepared = new PreparedDeletion(value, deletionRequestHash(value), [], true);
    await f.sql.exec(change);
    await assert.rejects(f.database.deleteConversation(prepared), cause => {
      assert.ok(cause instanceof DeletionFailure); assert.equal(cause.kind, 'CleanupComplete');
      assert.ok(cause.original instanceof SqlImmediateDiagnostic);
      assert.equal(cause.original.safeCause, reason); assert.equal(cause.original.operationId, operation);
      const mapped = failure(cause); assert.ok(mapped.cause instanceof CatalogDataFailure);
      assert.equal(mapped.cause.kind, 'Partial'); assert.equal(mapped.cause.diagnostic.safeCause, reason);
      assert.equal(mapped.cause.diagnostic.operationId, operation);
      return true;
    });
    assert.equal(f.sql.inTransaction, false);
    assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
    assert.equal((await f.sql.get('select count(*) as count from agent_conversation_deletions'))?.count, 0);
  });
}

test('managed proof without tombstone stays corrupt and cleanup preparation blocks its owner', async t => {
  const f = await fixture(t), value = request(), owner = f.database.owner;
  assert.ok(owner);
  const before = await owner.inspect(), fence = {epoch: before.accepted.epoch, position: before.materialized};
  // Deliberately corrupt this synthetic pair: a managed proof with no business tombstone.
  await insert(f.sql, identity(value), fence);
  const corrupt = (cause: unknown): boolean => cause instanceof DeletionFailure && cause.kind === 'Storage'
    && cause.original instanceof SqlImmediateFailure && cause.original.kind === 'Corrupt'
    && cause.original.diagnostic()?.safeCause === 'delete_tombstone_missing';
  await assert.rejects(f.database.deletionReplay(value), corrupt);
  assert.deepEqual(await owner.inspect(), before);
  const guard = await f.database.lock();
  try {await assert.rejects(Database.deletionCleanupNeeded(guard, value), corrupt);} finally {await guard.close();}
  assert.equal((await owner.inspect()).blocked, true); f.expectRecovery();
});

test('unexpected inspection exception preserves object identity instead of becoming deletion storage failure', async t => {
  const f = await fixture(t), cause = new Error('synthetic inspection exception');
  const mocked = t.mock.method(f.database.raw, 'run', async () => {throw cause;});
  try {await assert.rejects(f.database.deletionReplay(request()), value => value === cause);} finally {mocked.mock.restore();}
});
