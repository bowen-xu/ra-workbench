import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import {validateSteeringInput} from '@research-assistant/agent-core/steering';
import {AgentEvent, encodeAgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {SteeringHandoffIntent, prepareSteeringHandoff, inspectSteeringHandoffs, queueFailure} from '../../src/data-interface/sql-immediate/steering-handoff.mts';
import {FinishSteeringHandoff, finishSteeringHandoff} from '../../src/data-interface/sql-immediate/steering-handoff-finish.mts';
import {cancelUnregisteredSteeringHandoff} from '../../src/data-interface/sql-immediate/steering-handoff-cancel.mts';
import {releaseSteeringHandoff} from '../../src/data-interface/sql-immediate/steering-handoff-release.mts';
import {inspectSteeringHandoffResolution} from '../../src/data-interface/sql-immediate/steering-handoff-status.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {QueueStorageError, applyChecked, loadSql} from '../../src/agent/repository/input-queue.mts';
import {SqlRepositoryError} from '../../src/agent/repository/sql-error.mts';
import {SqliteSteeringStore} from '../../src/agent/repository/steering.mts';
import {sources} from '../../src/app/core-sources.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

const id = (value: number): string => `${value.toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`;
function intent() {return new SteeringHandoffIntent(id(1), id(2), id(3), id(4), id(5), 0n, null, {kind: 'context'}, 0, false, false, null, 'frozen');}

test('handoff restores the original wire field order, fingerprint and shared Steering input', () => {
  const value = intent();
  const expected = `{"operationId":"${id(1)}","conversationId":"${id(2)}","turnId":"${id(3)}","steeringInputId":"${id(4)}","queueInputId":"${id(5)}","expectedRevision":0,"expectedEpoch":null,"scope":{"kind":"context"},"queueIndex":0,"queuePaused":false,"inputPaused":false,"origin":null,"text":"frozen","userInput":[]}`;
  assert.equal(value.encoded(), expected);
  assert.deepEqual(value.identity(), {operationId: id(1), kind: 'agent.steering.handoff.prepare', version: 1,
    fingerprint: createHash('sha256').update('["agent.steering.handoff.prepare",1,' + expected + ']').digest()});
  assert.deepEqual(SteeringHandoffIntent.decode(expected), value);
  assert.deepEqual(value.identity().fingerprint, createHash('sha256').update('["agent.steering.handoff.prepare",1,' + expected + ']').digest());
  assert.deepEqual(value.input(), {scope: {conversation_id: id(2), turn_id: id(3)}, input_id: id(4), text: 'frozen', user_input: [], skill_instructions: []});
  validateSteeringInput(value.input());
});

test('handoff decode retains original option defaults, u8 bounds and all scope variants', () => {
  const base = intent().encoded();
  assert.deepEqual(SteeringHandoffIntent.decode(base.replace('"expectedEpoch":null,', '').replace('"origin":null,', '').replace(',"userInput":[]', '')), intent());
  for (const scope of [{kind: 'context'}, {kind: 'manuscript', manuscriptId: id(6)}, {kind: 'paper', paperId: 'doi:fixture'}, {kind: 'note', resourceId: id(7)}, {kind: 'readingNote', resourceId: id(8)}] as const) {
    const encoded = base.replace('"scope":{"kind":"context"}', '"scope":' + JSON.stringify(scope)).replace('"queueIndex":0', '"queueIndex":255');
    const decoded = SteeringHandoffIntent.decode(encoded);
    assert.deepEqual(decoded.scope, scope); assert.equal(decoded.queueIndex, 255); assert.equal(decoded.encoded(), encoded);
  }
});

test('handoff rejects malformed or duplicate fields using the original Serde contract', () => {
  const base = intent().encoded();
  const invalid = [
    base.replace('"operationId":', '"unknown":'), base.replace(id(1), 'not-a-uuid'),
    base.replace('"expectedRevision":0', '"expectedRevision":-1'), base.replace('"expectedRevision":0', '"expectedRevision":18446744073709551616'),
    base.replace('"expectedRevision":0', '"expectedRevision":0.0'), base.replace('"queueIndex":0', '"queueIndex":256'),
    base.replace('"queueIndex":0', '"queueIndex":0.0'), base.replace('"kind":"context"', '"kind":"context","extra":true'),
    base.replace('"kind":"context"', '"kind":"manuscript"'), // A kind of any declared shape is taken since migration 245; one with a space in it is not of that shape.
    base.replace('"origin":null', '"origin":{"kind":"other kind","resourceId":"x"}'),
    base.replace('"userInput":[]', '"userInput":null'), base.replace('"text":"frozen"', '"text":"frozen","text":"frozen"'),
  ];
  for (const raw of invalid) assert.throws(() => SteeringHandoffIntent.decode(raw));
});

test('queue failure mapping preserves original phases, classifications and safe SQLite evidence', () => {
  const fence = {epoch: id(10), position: 9n};
  const sql = Object.assign(new Error('synthetic private SQL message'), {code: 'SQLITE_BUSY', errno: 5});
  for (const phase of ['queue', 'receipt', 'remove', 'pause'] as const) {
    const storage = queueFailure(id(1), fence, phase, SqlRepositoryError.sql(sql), 'fallback');
    assert.equal(storage.kind, 'Unavailable'); assert.equal(storage.diagnostic()?.sqliteCode, 'SQLITE_BUSY');
    assert.equal(storage.diagnostic()?.sqliteExtendedCode, 5); assert.equal(storage.diagnostic()?.operationId, id(1));
    assert.equal(storage.diagnostic()?.phase, 'steering-handoff-' + phase);
    assert.doesNotMatch(JSON.stringify(storage), /synthetic private SQL message/u);
    for (const [kind, expected] of [['Corrupt', 'Corrupt'], ['Storage', 'Unavailable'], ['Closed', 'Conflict']] as const) {
      const failure = queueFailure(id(1), fence, phase, SqlRepositoryError.domain(new QueueStorageError(kind)), 'fallback');
      assert.equal(failure.kind, expected);
    }
  }
});

async function fixture(t: TestContext) {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/steering-handoff-', import.meta.url)));
  const runtime = await openNoteProjectionRuntime();
  const ports = AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime});
  const paths = {dataDirectory: path.join(directory, 'data'), agentConfigurationDirectory: path.join(directory, 'configuration')};
  let store = await AppStore.openWithPaths(paths, ports);
  t.after(async () => {try {await store.sharedAgentConnection().close();} finally {runtime.close(); await rm(directory, {recursive: true, force: true});}});
  const conversation = randomUUID(), turn = randomUUID(), inputId = randomUUID();
  await store.query(async sql => {
    await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic handoff')", conversation);
    await sql.run('insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,?5)', conversation, randomUUID(), turn, randomUUID(), '{}');
  });
  async function append(payload: EventPayload) {
    await store.query(async sql => {
      const last = await sql.get('select coalesce(max(ordinal),0) as ordinal from agent_items where conversation_id=?1', conversation);
      const ordinal = BigInt(String(last?.ordinal)) + 1n;
      const event = AgentEvent.new(conversation, ordinal, 0n, randomUUID(), payload);
      await sql.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)', conversation, ordinal, Buffer.from(encodeAgentEvent(event)).toString());
    });
  }
  await append({type: 'turnStarted', turnId: turn, contextSnapshotId: randomUUID(), model: {providerId: 'fixture', modelId: 'synthetic', revision: null}, taskKind: 'regular'});
  const queue = await store.query(sql => applyChecked(sql, conversation, randomUUID(), 0n, {kind: 'add', input: {id: inputId, text: 'frozen', userInput: [], origin: null}}, async () => {}));
  const epoch = await store.query(async sql => String((await sql.get('select epoch from data_runtime_state'))?.epoch));
  const value = new SteeringHandoffIntent(randomUUID(), conversation, turn, randomUUID(), inputId, queue.revision(), epoch, {kind: 'context'}, 0, queue.paused(), queue.inputPaused(inputId), null, 'frozen');
  return {value, append, get database() {return store.sharedAgentConnection();},
    queue: () => store.query(sql => loadSql(sql, conversation)),
    setAdmissionOrdinal: (ordinal: number) => store.query(sql => sql.run('update agent_steering_inputs set ordinal=?1 where input_id=?2', ordinal, value.steeringInputId)),
    async reopen() {await store.sharedAgentConnection().close(); store = await AppStore.openWithPaths(paths, ports);},
  };
}
const conflict = (cause: unknown): boolean => cause instanceof SqlImmediateFailure && cause.kind === 'Conflict';

test('prepare, actual steering admission, complete history and finish retain their receipts across reopen', async t => {
  const item = await fixture(t), request = new FinishSteeringHandoff(item.value, item.value.expectedEpoch ?? '');
  const prepared = await prepareSteeringHandoff(item.database, item.value);
  assert.equal(prepared.replayed, false);
  assert.equal((await prepareSteeringHandoff(item.database, item.value)).replayed, true);
  assert.equal((await inspectSteeringHandoffs(item.database, item.value.conversationId, request.expectedEpoch))[1][0]?.history, 'unconfirmed');
  await assert.rejects(cancelUnregisteredSteeringHandoff(item.database, request), conflict);
  await new SqliteSteeringStore(item.database).enqueue(item.value.input());
  await item.append({type: 'itemStarted', turnId: item.value.turnId, itemId: item.value.steeringInputId, kind: {type: 'userMessage'}});
  await assert.rejects(finishSteeringHandoff(item.database, request), conflict);
  assert.equal((await item.queue()).inputs().length, 1);
  await item.append({type: 'textDelta', turnId: item.value.turnId, itemId: item.value.steeringInputId, text: item.value.text});
  await item.append({type: 'itemCompleted', turnId: item.value.turnId, itemId: item.value.steeringInputId});
  assert.equal((await inspectSteeringHandoffs(item.database, item.value.conversationId, request.expectedEpoch))[1][0]?.history, 'confirmed');
  await finishSteeringHandoff(item.database, request);
  assert.equal((await item.queue()).inputs().length, 0);
  assert.equal((await inspectSteeringHandoffResolution(item.database, request)).kind, 'finished');
  await item.reopen();
  assert.equal((await finishSteeringHandoff(item.database, request)).replayed, true);
  assert.equal((await inspectSteeringHandoffResolution(item.database, request)).kind, 'finished');
});

test('cancel receipt prevents late registration and preserves the original queued input', async t => {
  const item = await fixture(t), request = new FinishSteeringHandoff(item.value, item.value.expectedEpoch ?? '');
  await cancelUnregisteredSteeringHandoff(item.database, request);
  assert.equal((await inspectSteeringHandoffResolution(item.database, request)).kind, 'canceled');
  await assert.rejects(prepareSteeringHandoff(item.database, item.value), conflict);
  await item.reopen();
  assert.equal((await cancelUnregisteredSteeringHandoff(item.database, request)).replayed, true);
  assert.equal((await item.queue()).inputs()[0]?.id, item.value.queueInputId);
});

test('terminal unconsumed steering release pauses and retains the queue across reopen', async t => {
  const item = await fixture(t), request = new FinishSteeringHandoff(item.value, item.value.expectedEpoch ?? '');
  await prepareSteeringHandoff(item.database, item.value);
  await new SqliteSteeringStore(item.database).enqueue(item.value.input());
  await assert.rejects(releaseSteeringHandoff(item.database, request), conflict);
  await item.append({type: 'turnFinished', turnId: item.value.turnId, outcome: 'completed'});
  await releaseSteeringHandoff(item.database, request);
  assert.equal((await inspectSteeringHandoffResolution(item.database, request)).kind, 'released');
  await item.reopen();
  const queue = await item.queue(); assert.equal(queue.paused(), true); assert.equal(queue.inputs()[0]?.id, item.value.queueInputId);
  assert.equal((await releaseSteeringHandoff(item.database, request)).replayed, true);
});

test('inspection rejects a non-integer SQLite ordinal instead of coercing a corrupt admission', async t => {
  const item = await fixture(t);
  await prepareSteeringHandoff(item.database, item.value);
  await new SqliteSteeringStore(item.database).enqueue(item.value.input());
  await item.setAdmissionOrdinal(0.5);
  await assert.rejects(inspectSteeringHandoffs(item.database, item.value.conversationId, item.value.expectedEpoch), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Unavailable' && cause.diagnostic()?.phase === 'steering-handoff-status');
  await item.setAdmissionOrdinal(0);
  assert.equal((await inspectSteeringHandoffs(item.database, item.value.conversationId, item.value.expectedEpoch))[1][0]?.history, 'unconfirmed');
});
