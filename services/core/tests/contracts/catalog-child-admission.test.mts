import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import {childSubmissionRequestId, type ConversationBinding, type CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import {fixture, conversation, operation} from './context-prepare-replay-fixture.mts';
import {identity as creationIdentity} from '../../src/data-interface/sql-immediate/create-bound.mts';
import {identity as renameIdentity, mutationError} from '../../src/data-interface/sql-immediate/rename.mts';
import {archiveIdentity} from '../../src/data-interface/sql-immediate/archive.mts';
import {ChildCleanupIntent} from '../../src/data-interface/sql-immediate/child-cleanup.mts';
import {ChildSubmissionIntent} from '../../src/data-interface/sql-immediate/child-submission-write.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import {rawUuidBytes, uuidV5} from '../../src/data-interface/operation-identity.mts';
import {SqlImmediateFailure, SqlMutationError} from '../../src/data-interface/sql-immediate/types.mts';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import {withSqlFault} from '../../src/data-interface/sql-immediate/testing-faults.mts';
const binding: ConversationBinding = {kind: 'note', resourceId: 'catalog-note'};
const input: SubmissionInput = {text: 'frozen', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null, remoteCompactionV2: null, context: [], instructions: [], instructionConfigs: [], skills: []};
const hash = (bytes: string): Buffer => createHash('sha256').update(bytes).digest();
function cleanup(child: string, request = operation, watermark = 0n): ChildCleanupIntent {
  return new ChildCleanupIntent(request, {operation_id: uuidV5(child, Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'), rawUuidBytes(request)])), id: child, archived: true, expected_watermark: watermark});
}
async function boundFixture(t: TestContext) {
  const f = await fixture(t); await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", binding.resourceId);
  const child = randomUUID(); await f.sql.run("insert into agent_conversations(id,title) values(?1,'Child')", child);
  for (const id of [conversation, child]) await f.sql.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', id, binding.kind, binding.resourceId);
  return {f, child, intent: new ChildSubmissionIntent(conversation, child, childSubmissionRequestId(child), binding, input)};
}

test('create fingerprint retains original Frozen field order and nested binding order', () => {
  const command: CreateBoundConversation = {operation_id: operation, id: conversation, binding};
  assert.deepEqual(creationIdentity(command).fingerprint, hash(`{"kind":"agent.conversation.create_bound","version":1,"operation_id":"${operation}","conversation_id":"${conversation}","binding":{"kind":"note","resourceId":"catalog-note"}}`));
});
test('rename fingerprint keeps opaque padded intent and original integer version', () => {
  assert.deepEqual(renameIdentity({operation_id: operation, id: conversation, expected_title: ' A ', title: ' B '}).fingerprint, hash(`{"kind":"agent.conversation.rename","version":1,"operation_id":"${operation}","conversation_id":"${conversation}","expected_title":" A ","title":" B "}`));
});
test('archive fingerprint preserves exact watermark and explicit restore null', () => {
  for (const archived of [true, false]) {
    const watermark = archived ? 9007199254740991n : null;
    assert.deepEqual(archiveIdentity({operation_id: operation, id: conversation, archived, expected_watermark: watermark}).fingerprint, hash(`{"kind":"agent.conversation.archive","version":1,"operation_id":"${operation}","conversation_id":"${conversation}","archived":${archived},"expected_watermark":${watermark}}`));
  }
});
test('child cleanup fingerprint retains original UUID phase bytes and Frozen order', () => {
  const command = cleanup(conversation, operation, 9007199254740991n);
  assert.deepEqual(command.identity().fingerprint, hash(`{"kind":"agent.child.cleanup.prepare","version":1,"child_id":"${conversation}","request_id":"${operation}","archive_operation_id":"${command.archive.operation_id}","expected_watermark":9007199254740991}`));
});
test('child submission fingerprint keeps canonical nested input without empty optional fields', () => {
  const request = childSubmissionRequestId(conversation), command = new ChildSubmissionIntent(operation, conversation, request, binding, input);
  const expected = `{"kind":"agent.child.submission","version":1,"parent":"${operation}","child":"${conversation}","request":"${request}","binding":{"kind":"note","resourceId":"catalog-note"},"input":{"text":"frozen","model":{"providerId":"fixture","modelId":"synthetic","revision":null},"reasoningEffort":null,"context":[]}}`;
  assert.deepEqual(command.identity().fingerprint, hash(expected));
});
test('catalog creation replay requires a live target while historical status retains the proof', async t => {
  const f = await fixture(t); await f.sql.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic','now','now')", binding.resourceId);
  const command = {operation_id: randomUUID(), id: randomUUID(), binding}, catalog = new SqliteConversationCatalog(f.database);
  const first = await catalog.createBound(command); assert.equal(first.replayed, false); assert.equal((await catalog.createBound(command)).replayed, true);
  assert.equal((await catalog.read(command.id, binding)).title, '新对话'); await f.sql.run('delete from note_pages where id=?1', binding.resourceId);
  await assert.rejects(catalog.createBound(command), cause => cause instanceof Error && 'kind' in cause && cause.kind === 'domain' && 'failure' in cause && cause.failure instanceof CatalogError && cause.failure.code === 'NotFound');
  const status = await catalog.createBoundStatus(command); assert.equal(status.kind, 'committed'); if (status.kind === 'committed') assert.equal(status.proof.operation_id, command.operation_id);
});
test('invalid catalog creation rejects through the Promise and leaves no SQL proof', async t => {
  const f = await fixture(t), command = {operation_id: randomUUID(), id: randomUUID(), binding: {...binding, resourceId: ''}};
  await assert.rejects(f.database.createBoundConversation(command), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Domain' && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput');
  assert.equal((await f.sql.get('select count(*) as n from data_sql_operation_receipts'))?.n, 0);
});
test('mutation errors use the actual owner and keep unexpected exceptions unchanged', () => {
  const at = {epoch: operation, position: 9007199254740993n}, original = new CatalogError('NotFound');
  assert.equal(mutationError(operation, at, 'validate', new SqlMutationError('Domain', original)).reason, original);
  const sql = mutationError(operation, at, 'mutate', new SqlMutationError('Sql', {code: 'SQLITE_IOERR', errno: 10, message: 'private sql'}));
  assert.equal(sql.diagnostic()?.sqliteCode, 'SQLITE_IOERR'); assert.equal(sql.diagnostic()?.sqlFence, '9007199254740993'); assert.ok(!JSON.stringify(sql).includes('private sql'));
  for (const cause of [Symbol('unwind'), {kind: 'Domain', cause: original}, new Error('unwind')]) assert.throws(() => mutationError(operation, at, 'mutate', cause), value => value === cause);
});
test('child submission commits and exactly replays with the original request and snapshot identities', async t => {
  const {f, child, intent} = await boundFixture(t), first = await f.database.prepareChildSubmission(intent), saved = await f.database.prepareChildSubmission(intent);
  assert.equal(first.replayed, false); assert.equal(saved.replayed, true); assert.deepEqual(saved.record, first.record);
  const observation = await f.database.inspectChildSubmission(conversation, child, intent.request, binding); assert.deepEqual(observation.record, [first.record.turn_id, first.record.context_snapshot_id]);
  await assert.rejects(f.database.prepareChildSubmission(new ChildSubmissionIntent(conversation, child, intent.request, binding, {...input, text: 'changed'})), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Conflict');
  await f.reopen(); assert.deepEqual((await f.database.prepareChildSubmission(intent)).record, first.record);
});
test('child submission replay rechecks the live resource and parent binding', async t => {
  const {f, intent} = await boundFixture(t); await f.database.prepareChildSubmission(intent); await f.sql.run('delete from agent_conversation_bindings where conversation_id=?1', conversation);
  await assert.rejects(f.database.prepareChildSubmission(intent), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Conflict' && cause.diagnostic()?.safeCause === 'child_submission_binding_changed');
  await f.database.withGuard(async () => {});
});
test('unsubmitted cleanup and child submission retain exactly one winner', async t => {
  const {f, child, intent} = await boundFixture(t), cleanupIntent = cleanup(child, intent.request);
  const results = await Promise.allSettled([f.database.prepareChildSubmission(intent), f.database.prepareUnsubmittedChildCleanup(cleanupIntent)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejection = results.find(result => result.status === 'rejected'); assert.ok(rejection && rejection.status === 'rejected'); assert.ok(rejection.reason instanceof SqlImmediateFailure); assert.equal(rejection.reason.kind, 'Conflict');
});
test('child submission receipt failure rolls back both the input and its proof', async t => {
  const {f, intent} = await boundFixture(t); await f.sql.exec("create trigger reject_child_receipt before insert on data_sql_operation_receipts when new.kind='agent.child.submission' begin select raise(abort,'synthetic');end;");
  await assert.rejects(f.database.prepareChildSubmission(intent), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Unavailable');
  assert.equal((await f.sql.get('select count(*) as n from agent_submissions'))?.n, 0); assert.equal((await f.sql.get('select count(*) as n from data_sql_operation_receipts'))?.n, 0); assert.equal(f.sql.inTransaction, false);
});
test('lost child acknowledgement blocks until cold reopen and keeps the original result', async t => {
  const {f, intent} = await boundFixture(t); f.expectRecovery();
  await assert.rejects(withSqlFault({kind: 'afterCommit'}, () => f.database.prepareChildSubmission(intent)), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Unknown');
  await assert.rejects(f.database.inspectChildSubmission(conversation, intent.child, intent.request, binding), cause => cause instanceof SqlImmediateFailure && cause.kind === 'RecoveryRequired');
  await f.reopen(); const restored = await f.database.prepareChildSubmission(intent); assert.equal(restored.replayed, true); assert.equal(restored.record.request_id, intent.request);
});
