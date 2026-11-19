import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DataError} from '../../src/data-interface/error.mts';
import {SqlImmediateFailure, SqlMutationError} from '../../src/data-interface/sql-immediate/types.mts';
import {cancelError} from '../../src/data-interface/sql-immediate/preview-cancel.mts';
import {prepareError} from '../../src/data-interface/sql-immediate/preview-prepare.mts';
import {replayQueuedCompactionPrepare} from '../../src/data-interface/sql-immediate/queued-compaction.mts';
import {executeSql} from '../../src/data-interface/sql-immediate/kernel.mts';
import {prepareCommand} from '../../src/agent/repository/input-queue/queued-compaction.mts';
import {fixture, rejected, operation, conversation, cancel, prepare, compact} from './queue-mutation-errors-fixture.mts';

const fence = {epoch: '10000000-0000-4000-8000-000000000010', position: 9007199254740993n};
function recoveryRequired(cause: unknown): boolean {
  return cause instanceof DataError && cause.kind === 'Admission' && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required';
}
const adapters = [
  {name: 'cancel', reason: 'queue_cancel_state_corrupt', convert: (cause: unknown, at = fence) => cancelError(cancel, at, 'synthetic-phase', cause)},
  {name: 'prepare', reason: 'queue_prepare_state_corrupt', convert: (cause: unknown, at = fence) => prepareError(prepare, at, 'synthetic-phase', cause)},
];
for (const adapter of adapters) {
  test(`${adapter.name} distinguishes original catalog Corrupt from ordinary domain errors`, () => {
    const corrupt = adapter.convert(new SqlMutationError('Domain', new CatalogError('Corrupt')));
    assert.equal(corrupt.kind, 'Corrupt'); assert.equal(corrupt.diagnostic()?.safeCause, adapter.reason);
    assert.equal(corrupt.diagnostic()?.operationId, operation); assert.equal(corrupt.diagnostic()?.sqlFence, fence.position.toString());
    const original = new CatalogError('Conflict'), conflict = adapter.convert(new SqlMutationError('Domain', original));
    assert.equal(conflict.kind, 'Domain'); assert.equal(conflict.reason, original);
  });
  test(`${adapter.name} retains safe SQLite metadata without exposing SQL text`, () => {
    const error = adapter.convert(new SqlMutationError('Sql', {code: 'SQLITE_CONSTRAINT', errno: 2067, message: 'PRIVATE_SYNTHETIC_SQL'}));
    assert.equal(error.kind, 'Unavailable'); assert.equal(error.diagnostic()?.sqliteCode, 'SQLITE_CONSTRAINT'); assert.equal(error.diagnostic()?.sqliteExtendedCode, 2067);
    assert.equal(error.diagnostic()?.phase, 'synthetic-phase'); assert.equal(JSON.stringify(error).includes('PRIVATE_SYNTHETIC_SQL'), false);
  });
  test(`${adapter.name} preserves unexpected exception and invalid domain-payload identities`, () => {
    for (const original of [undefined, null, Symbol('unwind'), new Error('unwind'), {kind: 'Domain', original: new CatalogError('Corrupt')}]) assert.throws(() => adapter.convert(original), cause => cause === original);
    const original = {kind: 'Corrupt'}; assert.throws(() => adapter.convert(new SqlMutationError('Domain', original)), cause => cause === original);
  });
  test(`${adapter.name} corruption blocks the real owner after confirmed rollback`, async t => {
    const f = await fixture(t), original = new CatalogError('Corrupt');
    const error = await rejected(() => executeSql(f.database, operation, async (_tx, at) => {await f.sql.run("UPDATE fixture_data SET value='after'"); throw adapter.convert(new SqlMutationError('Domain', original), at);}));
    assert.ok(error instanceof SqlImmediateFailure); assert.equal(error.kind, 'Corrupt'); assert.equal(f.sql.inTransaction, false);
    await assert.rejects(f.database.lock(), recoveryRequired);
    assert.equal((await f.sql.get('SELECT value FROM fixture_data'))?.value, 'before'); await f.reopen();
    await f.database.withGuard(async guard => assert.equal((await guard.raw.get('SELECT value FROM fixture_data'))?.value, 'before'));
  });
  test(`${adapter.name} ordinary refusal rolls back and keeps the same owner available`, async t => {
    const f = await fixture(t), refusal = adapter.convert(new SqlMutationError('Domain', new CatalogError('Conflict')));
    assert.equal(await rejected(() => executeSql(f.database, operation, async () => {await f.sql.run("UPDATE fixture_data SET value='after'"); throw refusal;})), refusal);
    assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async guard => assert.equal((await guard.raw.get('SELECT value FROM fixture_data'))?.value, 'before'));
  });
  test(`${adapter.name} unknown unwind preserves the open transaction and fences until cold reopen`, async t => {
    const f = await fixture(t), original = Symbol('original unwind');
    assert.equal(await rejected(() => executeSql(f.database, operation, async (_tx, at) => {await f.sql.run("UPDATE fixture_data SET value='unconfirmed'"); throw adapter.convert(original, at);})), original);
    assert.equal(f.sql.inTransaction, true); await assert.rejects(f.database.lock(), recoveryRequired);
    await f.reopen(); await f.database.withGuard(async guard => assert.equal((await guard.raw.get('SELECT value FROM fixture_data'))?.value, 'before'));
  });
}

test('compaction initial command errors preserve actual domain refusal and unexpected identity', async t => {
  const f = await fixture(t), invalid = await rejected(() => replayQueuedCompactionPrepare(f.database, {...compact, expectedQueueRevision: (1n << 64n) - 1n}));
  assert.ok(invalid instanceof SqlImmediateFailure); assert.equal(invalid.kind, 'Domain'); assert.ok(invalid.reason instanceof CatalogError); assert.equal(invalid.reason.code, 'InvalidInput');
  const original = Symbol('command unwind'), command = {...compact, get conversationId(): string {throw original;}};
  assert.equal(await rejected(() => replayQueuedCompactionPrepare(f.database, command)), original); await f.database.withGuard(async guard => assert.equal(guard.raw.inTransaction, false));
});

test('compaction replay corruption uses the original blocking branch', async t => {
  const f = await fixture(t), command = prepareCommand(compact);
  await f.sql.run('INSERT INTO agent_input_queue_receipts VALUES(?,?,?,?)', [operation, conversation, command, 'invalid snapshot']);
  const error = await rejected(() => replayQueuedCompactionPrepare(f.database, compact));
  assert.ok(error instanceof SqlImmediateFailure); assert.equal(error.kind, 'Corrupt'); assert.equal(error.diagnostic()?.safeCause, 'queued_compaction_state_corrupt');
  await assert.rejects(f.database.lock(), recoveryRequired);
});

test('compaction replay SQL failure preserves fence and releases the real admission owner', async t => {
  const f = await fixture(t); await f.sql.exec('DROP TABLE agent_input_queue_receipts');
  const error = await rejected(() => replayQueuedCompactionPrepare(f.database, compact));
  assert.ok(error instanceof SqlImmediateFailure); assert.equal(error.kind, 'Unavailable'); assert.equal(error.diagnostic()?.operationId, operation); assert.equal(error.diagnostic()?.phase, 'queue-prepare-replay'); assert.equal(error.diagnostic()?.sqliteCode, 'SQLITE_ERROR');
  await f.database.withGuard(async guard => assert.equal(guard.raw.inTransaction, false));
});
