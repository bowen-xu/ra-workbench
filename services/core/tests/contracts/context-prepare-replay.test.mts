import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {ContextSessionError} from '../../src/agent/context-session/error.mts';
import {prepareError, previewHash} from '../../src/data-interface/sql-immediate/context-prepare.mts';
import {prepareContextOwned} from '../../src/data-interface/sql-immediate/context-prepare/mutation.mts';
import {contextPrepareStatus, replayContextPrepare} from '../../src/data-interface/sql-immediate/context-prepare/status.mts';
import {inspectContextStart} from '../../src/data-interface/sql-immediate/context-start-status.mts';
import {recordTaskSettlement, TaskSettlement} from '../../src/data-interface/sql-immediate/task-settlement.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {fixture, intent, operation, conversation, input} from './context-prepare-replay-fixture.mts';
const fence = {epoch: '10000000-0000-4000-8000-000000000010', position: 9007199254740993n};

test('context preparation commits once, replays its frozen preview and survives cold reopen', async t => {
  const f = await fixture(t), command = intent(), [preview, receipt] = await prepareContextOwned(f.database, command, f.source);
  assert.equal(preview.requestId, operation); assert.equal(preview.input.text, 'frozen'); assert.equal(receipt.replayed, false);
  const replayed = await prepareContextOwned(f.database, command, {...f.source, model: [{providerId: 'fixture', modelId: 'different', revision: null}, null, null]});
  assert.equal(previewHash(replayed[0]), previewHash(preview)); assert.equal(replayed[1].replayed, true);
  assert.equal((await contextPrepareStatus(f.database, command)).kind, 'committed'); await f.reopen();
  const restored = await replayContextPrepare(f.database, command); assert.ok(restored); assert.equal(previewHash(restored[0]), previewHash(preview));
});
test('context start inspection distinguishes frozen identity, live start and settled owner', async t => {
  const f = await fixture(t), [preview] = await prepareContextOwned(f.database, intent(), f.source);
  const request = {conversationId: conversation, requestId: operation, contextSnapshotId: preview.contextSnapshotId, queue: null, resumeQueue: false};
  let status = await inspectContextStart(f.database, {...request, contextSnapshotId: randomUUID()}); assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') assert.equal(status.detail.safeCause, 'context_start_intent_mismatch');
  await f.history(preview, true); status = await inspectContextStart(f.database, request); assert.equal(status.kind, 'started');
  if (status.kind === 'started') {assert.equal(status.turnId, preview.turnId); assert.equal(status.outcome, 'completed'); assert.equal(status.ownerSettled, false);}
  await recordTaskSettlement(f.database, new TaskSettlement(conversation, operation, preview.turnId), randomUUID());
  status = await inspectContextStart(f.database, request); assert.equal(status.kind, 'started'); if (status.kind === 'started') assert.equal(status.ownerSettled, true);
});
test('context unknown admission retains its original request and safe SQL metadata', () => {
  const request = randomUUID(), error = prepareError(intent(), fence, new ContextSessionError('QueueAdmissionUnknown', {conversation_id: conversation, request_id: request, phase: 'commit', safe_cause: 'commit_unconfirmed', sqlite_code: 'SQLITE_IOERR', sqlite_extended_code: 10}));
  assert.equal(error.kind, 'Unknown'); assert.equal(error.diagnostic()?.operationId, request); assert.equal(error.diagnostic()?.epoch, null); assert.equal(error.diagnostic()?.sqliteCode, 'SQLITE_IOERR');
});
test('context error mapping preserves unexpected identities and invalid payloads', () => {
  for (const original of [null, undefined, Symbol('unwind'), new Error('unwind'), {kind: 'Budget'}]) assert.throws(() => prepareError(intent(), fence, original), cause => cause === original);
  const original = new ContextSessionError('QueueAdmissionUnknown', {request_id: operation}); assert.throws(() => prepareError(intent(), fence, original), cause => cause === original);
  assert.equal(prepareError(intent(), fence, new ContextSessionError('Budget')).kind, 'Invalid');
});
test('safe diagnostic cloning preserves exact nullable fields and independent mutable metadata', () => {
  const original = SqlImmediateDiagnostic.forOperation(operation, fence, 'phase', 'safe').sqlite({code: 'SQLITE_IOERR', errno: 10});
  const copy = original.clone(conversation); assert.notEqual(copy, original); assert.equal(copy.operationId, conversation); assert.equal(copy.sqlFence, fence.position.toString());
  copy.sqliteCode = 'SQLITE_ERROR'; copy.safeCause = 'other'; assert.equal(original.sqliteCode, 'SQLITE_IOERR'); assert.equal(original.safeCause, 'safe');
  assert.equal(SqlImmediateDiagnostic.forOperation(operation, undefined, 'phase', 'safe').clone().epoch, null);
});

test('queued preparation replays the frozen revision after the live queue changes', async t => {
  const f = await fixture(t), queue = await import('../../src/agent/repository/input-queue.mts'), command = intent();
  const userInput = [{type: 'text' as const, text: 'frozen', textElements: []}]; command.request.userInput = userInput;
  await f.database.withGuard(guard => queue.applyChecked(guard.raw, conversation, randomUUID(), 0n, {kind: 'add', input: {id: input, text: 'frozen', userInput, origin: null}}, async () => {}));
  command.request.queue = {inputId: input, expectedRevision: 1n}; const [preview] = await prepareContextOwned(f.database, command, f.source); assert.equal(preview.queue?.expectedRevision, 2n);
  await f.database.withGuard(guard => queue.applyChecked(guard.raw, conversation, randomUUID(), 2n, {kind: 'add', input: {id: randomUUID(), text: 'tail', userInput: [], origin: null}}, async () => {}));
  const [saved] = await prepareContextOwned(f.database, command, f.source); assert.equal(previewHash(saved), previewHash(preview)); assert.equal(saved.queue?.expectedRevision, 2n);
});
test('typed queue start admission is observed without launching a worker and keeps the public request diagnostic', async t => {
  const f = await fixture(t), queue = await import('../../src/agent/repository/input-queue.mts'), command = intent();
  await f.database.withGuard(guard => queue.applyChecked(guard.raw, conversation, randomUUID(), 0n, {kind: 'add', input: {id: input, text: 'frozen', userInput: [], origin: null}}, async () => {}));
  command.request.queue = {inputId: input, expectedRevision: 1n}; const [preview] = await prepareContextOwned(f.database, command, f.source);
  const request = {conversationId: conversation, requestId: operation, contextSnapshotId: preview.contextSnapshotId, queue: preview.queue, resumeQueue: false};
  const {executeSql} = await import('../../src/data-interface/sql-immediate/kernel.mts'), admission = await import('../../src/data-interface/sql-immediate/context-queue-admission.mts'), receipts = await import('../../src/data-interface/sql-immediate/receipts.mts');
  const id = admission.contextQueueIdentity(request);
  await executeSql(f.database, id.operationId, async (tx, at) => {
    await queue.admitInTx(tx, conversation, operation, 2n, input, preview.input, [], false, async () => {});
    await admission.insertContextQueueAdmission(tx, at, request); const receipt = await receipts.lookup(tx, id, at, 'fixture'); assert.ok(receipt); return receipt;
  });
  let status = await inspectContextStart(f.database, request); assert.equal(status.kind, 'admitted'); if (status.kind === 'admitted') assert.equal(status.record.turn_id, preview.turnId);
  status = await inspectContextStart(f.database, {...request, resumeQueue: true}); assert.equal(status.kind, 'unconfirmed'); if (status.kind === 'unconfirmed') {assert.equal(status.detail.operationId, operation); assert.equal(status.detail.safeCause, 'operation_id_content_changed');}
});
test('context proof corruption blocks write admission while retaining exact operation diagnostics', async t => {
  const f = await fixture(t), command = intent(); await prepareContextOwned(f.database, command, f.source);
  await f.sql.run('UPDATE data_sql_operation_receipts SET result_json=? WHERE operation_id=?', ['{"sha256":"incorrect"}', operation]); f.expectRecovery();
  await assert.rejects(replayContextPrepare(f.database, command), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt' && cause.diagnostic()?.safeCause === 'context_prepare_result_proof_mismatch');
  await assert.rejects(replayContextPrepare(f.database, command), cause => cause instanceof SqlImmediateFailure && cause.kind === 'RecoveryRequired' && cause.diagnostic()?.operationId === operation);
  await assert.rejects(f.database.lock()); assert.equal(f.sql.inTransaction, false);
});
test('known source rejection rolls back, while unknown source unwind retains its identity and transaction', async t => {
  const f = await fixture(t), command = intent();
  const known = t.mock.method(f.store, 'workspaceResourceSource', () => {throw new ContextSessionError('Budget');});
  await assert.rejects(prepareContextOwned(f.database, command, f.source), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Invalid' && cause.diagnostic()?.safeCause === 'context_prepare_budget');
  assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async () => {}); known.mock.restore();
  const original = Symbol('source unwind'); t.mock.method(f.store, 'workspaceResourceSource', () => {throw original;}); f.expectRecovery();
  await assert.rejects(prepareContextOwned(f.database, command, f.source), cause => cause === original); assert.equal(f.sql.inTransaction, true); await assert.rejects(f.database.lock());
});
test('native catalog scope failure retains the actual diagnostic after SQL rollback', async t => {
  const f = await fixture(t), {ContextCatalogFailure} = await import('../../src/agent/context-catalog.mts');
  const {WorkspaceContextReader} = await import('../../src/agent/workspace-context.mts'), {prepareContextWithReader, ContextPrepareScopeFailure} = await import('../../src/data-interface/sql-immediate/context-prepare/mutation.mts');
  const catalog = new ContextCatalogFailure({code: 'synthetic_catalog', message: 'synthetic resource unavailable', packageKey: 'synthetic-package', phase: 'catalog', safeCause: 'resource_missing', resourceId: null, resourceVersion: null, sqliteCode: null, sqliteExtendedCode: null});
  t.mock.method(f.store, 'workspaceResourceSource', () => {throw new ContextSessionError('NativeCatalogUnavailable', catalog);});
  const reader = new class extends WorkspaceContextReader {async selected(): Promise<never> {throw new Error('unexpected source read');} async currentFile(): Promise<never> {throw new Error('unexpected file read');}}();
  const result = await prepareContextWithReader(f.database, intent(), f.source, reader); assert.ok(result instanceof ContextPrepareScopeFailure); assert.equal(result.catalog, catalog); assert.equal(result.error.kind, 'Unavailable'); assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async () => {});
});

test('unfinished tool receipts prevent task-owner settlement even after an interrupted turn', async t => {
  const f = await fixture(t), [preview] = await prepareContextOwned(f.database, intent(), f.source), call = randomUUID(), item = randomUUID();
  await f.history(preview, false, [
    {type: 'itemStarted', turnId: preview.turnId, itemId: item, kind: {type: 'toolCall', callId: call, name: 'synthetic', providerCallId: null, namespace: null}},
    {type: 'textDelta', turnId: preview.turnId, itemId: item, text: '{}'},
    {type: 'itemCompleted', turnId: preview.turnId, itemId: item},
    {type: 'toolReceiptPending', turnId: preview.turnId, callId: call},
    {type: 'turnFinished', turnId: preview.turnId, outcome: 'interrupted'},
  ]);
  const status = await inspectContextStart(f.database, {conversationId: conversation, requestId: operation, contextSnapshotId: preview.contextSnapshotId, queue: null, resumeQueue: false});
  assert.equal(status.kind, 'started'); if (status.kind === 'started') {assert.equal(status.outcome, 'interrupted'); assert.equal(status.ownerSettled, false);}
  await assert.rejects(recordTaskSettlement(f.database, new TaskSettlement(conversation, operation, preview.turnId), randomUUID()), cause => cause instanceof SqlImmediateFailure && cause.kind === 'Invalid' && cause.diagnostic()?.safeCause === 'task_history_not_settled');
  await f.database.withGuard(async () => {});
});

test('legacy queue admission stays a candidate until the original task settlement is proven', async t => {
  const f = await fixture(t), queue = await import('../../src/agent/repository/input-queue.mts'), command = intent();
  await f.database.withGuard(guard => queue.applyChecked(guard.raw, conversation, randomUUID(), 0n, {kind: 'add', input: {id: input, text: 'frozen', userInput: [], origin: null}}, async () => {}));
  command.request.queue = {inputId: input, expectedRevision: 1n}; const [preview] = await prepareContextOwned(f.database, command, f.source);
  await f.database.withGuard(async guard => {
    await guard.raw.exec('BEGIN IMMEDIATE');
    try {await queue.admitInTx(guard.raw, conversation, operation, 2n, input, preview.input, [], false, async () => {}); await guard.raw.exec('COMMIT');}
    finally {if (guard.raw.inTransaction) await guard.raw.exec('ROLLBACK');}
  });
  await f.history(preview, true);
  const request = {conversationId: conversation, requestId: operation, contextSnapshotId: preview.contextSnapshotId, queue: preview.queue, resumeQueue: false};
  let status = await inspectContextStart(f.database, request); assert.equal(status.kind, 'legacyObservedCandidate');
  await recordTaskSettlement(f.database, new TaskSettlement(conversation, operation, preview.turnId), randomUUID());
  status = await inspectContextStart(f.database, request); assert.equal(status.kind, 'legacySettled'); if (status.kind === 'legacySettled') assert.equal(status.outcome, 'completed');
});
for (const [kind, classification, reason] of [
  ['InvalidInput', 'Invalid', 'context_prepare_invalid_input'], ['ConversationUnavailable', 'Invalid', 'context_prepare_conversation_unavailable'],
  ['SourceUnavailable', 'Unavailable', 'context_prepare_source_unavailable'], ['NoteTextViewUnstable', 'Unavailable', 'MODEL_NOTE_TEXT_VIEW_UNSTABLE'],
  ['SourceNotIndexed', 'Unavailable', 'context_prepare_source_not_indexed'], ['SourceNotParsed', 'Unavailable', 'context_prepare_source_not_parsed'],
  ['SourceParseFailed', 'Unavailable', 'context_prepare_source_parse_failed'], ['Budget', 'Invalid', 'context_prepare_budget'],
  ['ModelUnavailable', 'Unavailable', 'context_prepare_model_unavailable'], ['ConfirmationMismatch', 'Conflict', 'context_prepare_confirmation_mismatch'],
  ['Unavailable', 'Unavailable', 'context_prepare_unavailable'], ['NativeCatalogUnavailable', 'Unavailable', 'context_prepare_unavailable'],
  ['TaskObservationUnavailable', 'Unavailable', 'context_prepare_task_observation_unavailable'],
] as const) test(`context preparation preserves original ${kind} classification`, () => {
  const error = prepareError(intent(), fence, new ContextSessionError(kind));
  assert.equal(error.kind, classification); assert.equal(error.diagnostic()?.safeCause, reason); assert.equal(error.diagnostic()?.operationId, operation); assert.equal(error.diagnostic()?.sqlFence, fence.position.toString());
});

for (const [workspace, expected] of [['invalidInput', 'Invalid'], ['conflict', 'Conflict'], ['unavailable', 'Unavailable'], ['budget', 'Invalid']] as const) test(`workspace materialization ${workspace} retains the original context failure through SQL rollback`, async t => {
  const f = await fixture(t), {MaterializationError} = await import('../../src/agent/context-session/sources.mts'), {Flow} = await import('../../src/ai/structured-resource-validation/flow.mts');
  t.mock.method(f.store, 'workspaceResourceSource', () => {throw new MaterializationError('Workspace', Flow.original(workspace));});
  await assert.rejects(prepareContextOwned(f.database, intent(), f.source), cause => cause instanceof SqlImmediateFailure && cause.kind === expected);
  assert.equal(f.sql.inTransaction, false); await f.database.withGuard(async () => {});
});
