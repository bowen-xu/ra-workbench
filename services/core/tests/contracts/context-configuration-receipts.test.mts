import {observeSql} from '../../src/storage/sql-authorizer.mts';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {fixture, conversation, operation, input} from './context-prepare-replay-fixture.mts';
import {ContextConfigurationIntent, ContextConfigurationSeedIntent, ContextConfigurationFailure, seedContextConfigurationWith} from '../../src/data-interface/sql-immediate/context-configuration.mts';
import {ContextSessionError} from '../../src/agent/context-session/error.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic} from '../../src/data-interface/sql-immediate/types.mts';
import {AiError} from '../../src/ai/error.mts';
import {MutexUnwind} from '../../src/storage/synchronization.mts';
const state = () => ({schemaVersion: 1n, persistent: [], temporary: []});
const digest = (text: string) => createHash('sha256').update(text).digest();
function sqlFailure(error: unknown, kind: SqlImmediateFailure['kind'], cause?: string): boolean {
  return error instanceof ContextConfigurationFailure && error.kind === 'Storage' && error.original instanceof SqlImmediateFailure
    && error.original.kind === kind && (cause === undefined || error.original.diagnostic()?.safeCause === cause);
}
async function intent(f: Awaited<ReturnType<typeof fixture>>, revision = 0n, request = randomUUID()) {
  const [fence] = await f.database.contextConfigurationEnvironment({operationId: request, conversationId: conversation});
  return new ContextConfigurationIntent(request, conversation, fence.epoch, revision, state());
}

test('seed identity retains the original tuple and declared struct field order', () => {
  const command = new ContextConfigurationSeedIntent(operation, conversation, input);
  assert.deepEqual(command.identity().fingerprint, digest(`["agent.context.configuration.seed",1,{"operationId":"${operation}","conversationId":"${conversation}","expectedEpoch":"${input}"}]`));
});

test('configuration fingerprint keeps outer struct order and recursively sorts only the original JSON Value', () => {
  const command = new ContextConfigurationIntent(operation, conversation, input, 9007199254740990n,
    {z: [{b: 'Ω 🧪', a: 18446744073709551615n}], '2': 'two', '10': 'ten', a: -0});
  const expected = `["agent.context.configuration.save",1,{"operationId":"${operation}","conversationId":"${conversation}","expectedEpoch":"${input}","expectedRevision":9007199254740990,"state":{"10":"ten","2":"two","a":-0.0,"z":[{"a":18446744073709551615,"b":"Ω 🧪"}]}}]`;
  assert.deepEqual(command.identity().fingerprint, digest(expected));
  const reordered = new ContextConfigurationIntent(operation, conversation, input, 9007199254740990n,
    {a: -0, '10': 'ten', '2': 'two', z: [{a: 18446744073709551615n, b: 'Ω 🧪'}]});
  assert.deepEqual(reordered.identity().fingerprint, command.identity().fingerprint);
});

for (const bigint of [false, true]) test('actual configuration save, later revision and cold replay with ' + (bigint ? 'BigInt' : 'mixed') + ' integers', async t => {
  const f = await fixture(t); if (bigint) f.sql.configure('integerMode', 'bigint');
  const first = await intent(f), saved = await f.database.saveContextConfiguration(first);
  assert.equal(saved.replayed, false);
  assert.equal((await f.sql.get('select state_json from agent_context_configurations where conversation_id=?1', conversation))?.state_json, '{"persistent":[],"schemaVersion":1,"temporary":[]}');
  const second = await intent(f, 1n); await f.database.saveContextConfiguration(second);
  assert.equal((await f.database.saveContextConfiguration(first)).replayed, true);
  const [, current] = await f.database.contextConfigurationEnvironment({operationId: randomUUID(), conversationId: conversation});
  assert.equal(current?.revision, 2n); assert.deepEqual(current?.state, state());
  await f.reopen(); assert.equal((await f.database.saveContextConfiguration(first)).replayed, true);
  const status = await f.database.contextConfigurationStatus(first); assert.ok(status.kind === 'committed'); assert.equal(status.receipt.operationId, saved.operationId);
});

test('configuration failure retains original untagged domain and structured SQL serialization', () => {
  const domain = new ContextConfigurationFailure('Domain', new ContextSessionError('ConfirmationMismatch'));
  assert.equal(domain.toJSON(), 'confirmationMismatch'); assert.equal(JSON.stringify(domain), '"confirmationMismatch"');
  const original = new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, 'context-configuration-seed', 'capability_unavailable'));
  assert.deepEqual(new ContextConfigurationFailure('Storage', original).toJSON(), original.toJSON());
});

test('seed capability errors preserve the original code, request and reusable SQL owner', async t => {
  const f = await fixture(t), save = await intent(f), seed = new ContextConfigurationSeedIntent(save.operationId, conversation, save.expectedEpoch);
  await assert.rejects(seedContextConfigurationWith(f.database, seed, async () => {throw new AiError('CapabilityUnavailable', 'synthetic.source');}), error => sqlFailure(error, 'Unavailable', 'capability_unavailable'));
  assert.equal((await f.database.contextConfigurationSeedStatus(seed)).kind, 'noSqlReceipt'); assert.equal(f.sql.inTransaction, false);
  await seedContextConfigurationWith(f.database, seed, async () => {}); assert.equal((await f.database.contextConfigurationSeedStatus(seed)).kind, 'committed');
});

test('actual seed SQL denial retains SQLite status and rolls back the original registration', async t => {
  const f = await fixture(t), save = await intent(f), seed = new ContextConfigurationSeedIntent(save.operationId, conversation, save.expectedEpoch);
  await observeSql(f.sql, [{action: sqlite3.READ, argument1: 'bibliographic_items', decision: 'deny'}]);
  try {await assert.rejects(seedContextConfigurationWith(f.database, seed, async tx => {
    try {await tx.all('select id from bibliographic_items');} catch (error) {assert.ok(error instanceof Error); throw AiError.fromDatabase(error);}
  }), error => {
    assert.ok(error instanceof ContextConfigurationFailure && error.original instanceof SqlImmediateFailure);
    assert.equal(error.original.kind, 'Unavailable'); assert.equal(error.original.diagnostic()?.sqliteExtendedCode, 23); assert.equal(error.original.diagnostic()?.operationId, seed.operationId); return true;
  });} finally {await observeSql(f.sql, null);}
  assert.equal(f.sql.inTransaction, false); assert.equal((await f.database.contextConfigurationSeedStatus(seed)).kind, 'noSqlReceipt');
});

test('domain validation failures keep their identity and roll back without blocking the owner', async t => {
  const f = await fixture(t), command = await intent(f);
  const invalid = new ContextConfigurationIntent(command.operationId, conversation, command.expectedEpoch, 0n, {schemaVersion: 1n, persistent: [], temporary: [], extra: true});
  await assert.rejects(f.database.saveContextConfiguration(invalid), error => error instanceof ContextConfigurationFailure && error.kind === 'Domain' && error.original instanceof ContextSessionError && error.original.kind === 'InvalidInput');
  assert.equal((await f.database.contextConfigurationStatus(invalid)).kind, 'noSqlReceipt'); assert.equal(f.sql.inTransaction, false);
  await f.database.saveContextConfiguration(command);
});

test('environment reads map original SQL mutex poison and fence subsequent admissions', async t => {
  const f = await fixture(t), command = await intent(f), unwind = new MutexUnwind('synthetic unwind');
  const owner = f.database.owner; assert.ok(owner); const materialize = owner.materializeGuard.bind(owner);
  // Poison after projection has completed, exactly at the original scoped-read
  // lock boundary. Earlier poison correctly fails in the projection owner.
  owner.materializeGuard = callback => materialize(async admission => {
    await assert.rejects(f.database.raw.run(async () => {throw unwind;}), error => error === unwind);
    return callback(admission);
  });
  t.after(() => {owner.materializeGuard = materialize;}); f.expectRecovery();
  await assert.rejects(f.database.contextConfigurationEnvironment({operationId: command.operationId, conversationId: conversation}), error => {
    assert.ok(error instanceof ContextConfigurationFailure && error.original instanceof SqlImmediateFailure);
    assert.equal(error.original.kind, 'RecoveryRequired'); assert.equal(error.original.diagnostic()?.safeCause, 'sql_mutex_poisoned'); assert.equal(error.original.diagnostic()?.phase, 'context-configuration-environment'); return true;
  });
  assert.equal((await owner.inspect()).blocked, true);
});

test('a configuration receipt cannot be reused for a different original SQL family', async t => {
  const f = await fixture(t), command = await intent(f); await f.database.saveContextConfiguration(command);
  const seed = new ContextConfigurationSeedIntent(command.operationId, conversation, command.expectedEpoch);
  await assert.rejects(seedContextConfigurationWith(f.database, seed, async () => {throw new Error('must not seed on conflict');}), error => sqlFailure(error, 'Conflict'));
  const [, saved] = await f.database.contextConfigurationEnvironment({operationId: randomUUID(), conversationId: conversation});
  assert.ok(saved && isJsonObject(saved.state)); assert.equal(saved.revision, 1n);
});

test('save freezes the original configuration before waiting for the SQL owner', async t => {
  const f = await fixture(t), original = await intent(f), selected = state();
  const command = new ContextConfigurationIntent(original.operationId, original.conversationId, original.expectedEpoch, original.expectedRevision, selected);
  const expected = command.identity().fingerprint, held = await f.database.raw.acquire();
  const pending = f.database.saveContextConfiguration(command);
  selected.schemaVersion = 99n;
  held.release(); await pending;
  const status = await f.database.contextConfigurationStatus(new ContextConfigurationIntent(command.operationId, conversation, command.expectedEpoch, 0n, state()));
  assert.ok(status.kind === 'committed');
  const [, saved] = await f.database.contextConfigurationEnvironment({operationId: randomUUID(), conversationId: conversation});
  assert.deepEqual(saved?.state, state());
  assert.deepEqual(new ContextConfigurationIntent(command.operationId, conversation, command.expectedEpoch, 0n, state()).identity().fingerprint, expected);
});

test('environment reads retain the original request scope across SQL lock waiting', async t => {
  const f = await fixture(t), request = {operationId: randomUUID(), conversationId: conversation}, held = await f.database.raw.acquire();
  const pending = f.database.contextConfigurationEnvironment(request);
  request.conversationId = input;
  held.release(); const [, saved] = await pending;
  assert.equal(saved, null); assert.equal(f.sql.inTransaction, false);
});
