import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {InputQueue, QueueError} from '@research-assistant/agent-core/input-queue';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {QueueEditIntent, QueueEditFailure, QueueEditIntentSerde} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {state, QueueStateSerde} from '../../src/agent/queue-contract.mts';
import {editStatus, EditStatusResponseSerde} from '../../src/agent/queue-contract/status.mts';
import {failure} from '../../src/agent/queue-contract/storage.mts';
import {QueueStorageError} from '../../src/agent/repository/input-queue/error.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {raw} from '../../src/data-interface/sql-immediate/queue-edit.mts';
import {SqlRepositoryError} from '../../src/agent/repository/sql-error.mts';
import {conversation, operation, input} from './context-prepare-replay-fixture.mts';
const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString();
const intent = (epoch: string | null = null) => new QueueEditIntent(conversation, operation, 9007199254740990n, epoch, {kind: 'context'}, {kind: 'pause'});
const hash = (value: string) => createHash('sha256').update(value).digest();
for (const epoch of [null, conversation]) test(`queue intent preserves original struct order and exact u64 with epoch ${epoch === null ? 'absent' : 'present'}`, () => {
  const original = `{"conversationId":"${conversation}","requestId":"${operation}","expectedRevision":9007199254740990${epoch === null ? '' : `,"expectedEpoch":"${epoch}"`},"scope":{"kind":"context"},"edit":{"type":"pause"}}`;
  assert.equal(encode(QueueEditIntentSerde.encode(intent(epoch))), original);
  assert.deepEqual(intent(epoch).identity().fingerprint, hash(`["agent.input_queue.edit",1,${original}]`));
});
test('queue state keeps original integer versions, field order and empty optional omissions', () => {
  const queue = new InputQueue(conversation).apply(0n, {kind: 'add', input: {id: input, text: 'frozen', userInput: [], origin: null}});
  assert.equal(encode(QueueStateSerde.encode(state(queue))), `{"schemaVersion":1,"conversationId":"${conversation}","revision":1,"paused":false,"preparingInputId":null,"inputs":[{"inputId":"${input}","text":"frozen"}]}`);
  assert.throws(() => QueueStateSerde.decode(QueueStateSerde.encode(state(queue))));
});
test('queue state retains paused inputs, structured user input and original provenance', () => {
  const queue = new InputQueue(conversation).apply(0n, {kind: 'add', input: {id: input, text: 'frozen', userInput: [{type: 'text', text: 'frozen', textElements: []}], origin: {kind: 'note', resourceId: conversation}}}).apply(1n, {kind: 'pauseInput', id: input});
  const encoded = encode(QueueStateSerde.encode(state(queue))), decoded = JSON.parse(encoded);
  assert.equal(decoded.inputs[0].paused, true); assert.equal(decoded.inputs[0].userInput[0].text, 'frozen'); assert.deepEqual(decoded.inputs[0].origin, {kind: 'note', resourceId: conversation});
});
test('edit status serializes the original intent and typed safe diagnostic without float integers', () => {
  const detail = SqlImmediateDiagnostic.forOperation(operation, {epoch: conversation, position: 9007199254740993n}, 'queue-edit-status', 'pending_suffix_receipt_unconfirmed').sqlite({code: 'SQLITE_IOERR', errno: 10, message: 'private statement'});
  const bytes = EditStatusResponseSerde.encode(editStatus(intent(), {kind: 'unconfirmed', detail})), text = encode(bytes), value = JSON.parse(text);
  assert.equal(value.schemaVersion, 1); assert.ok(text.includes('"schemaVersion":1,')); assert.ok(text.includes('"sqliteExtendedCode":10,')); assert.ok(!text.includes('10.0'));
  assert.equal(value.status.detail.sqlFence, '9007199254740993'); assert.equal(value.status.detail.operationId, operation); assert.ok(!text.includes('private statement'));
  assert.throws(() => EditStatusResponseSerde.decode(bytes));
});
for (const code of ['Invalid', 'Conflict', 'Busy', 'Paused', 'Capacity'] as const) test(`public queue failure preserves original ${code} refusal`, () => {
  assert.deepEqual(failure(intent(), new QueueEditFailure('Domain', QueueStorageError.fromQueue(new QueueError(code)))).toJSON(), {code: code.toLowerCase()});
});
test('public storage failure retains six original fields without queue text or unknown details', () => {
  const d = SqlImmediateDiagnostic.forOperation(operation, undefined, 'admission', 'managed_owner_required');
  const value = failure(intent(), new QueueEditFailure('Storage', new SqlImmediateFailure('Unmanaged', d))).toJSON();
  assert.deepEqual(value, {code: 'QUEUE_STORAGE_FAILURE', conversationId: conversation, requestId: operation, operationId: operation, scope: {kind: 'context'}, reason: {code: 'DATA_SQL_UNMANAGED', reason: d.toJSON()}});
  assert.doesNotThrow(() => JSON.stringify(value)); assert.ok(decodeJsonValue(Buffer.from(JSON.stringify(value))));
});
test('queue boundaries preserve unexpected exception identity instead of converting it to a refusal', async () => {
  for (const cause of [Symbol('unwind'), new Error('unwind'), {kind: 'Storage'}]) assert.throws(() => failure(intent(), cause), value => value === cause);
  const unexpected = Symbol('bad domain'); await assert.rejects(raw(Promise.reject(SqlRepositoryError.domain(unexpected)), intent(), {epoch: conversation, position: 0n}, 'test', {}), cause => cause === unexpected);
});
