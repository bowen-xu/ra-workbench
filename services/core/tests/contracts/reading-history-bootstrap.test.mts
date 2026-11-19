import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {HistoryInputV1Serde} from '@research-assistant/workbench-backend-sdk/analysis-history';
import {ReadingHistoryInputV1Serde, ReadingHistoryDecisionV1Serde, type ReadingHistoryInputV1, type ReadingHistoryDecisionV1} from '@research-assistant/workbench-backend-sdk/reading-history';
import type {PreparedPaperContextV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {AiError} from '../../src/ai/error.mts';
import {capture as analysisCapture} from '../../src/runtime-plugins/literature-analysis/capture.mts';
import {capture as readingCapture, archive} from '../../src/runtime-plugins/literature-reading-history/capture.mts';
import {sourceWire, workerFailure} from '../../src/runtime-plugins/literature-reading-history/failure.mts';
import {BootstrapCache, attempt as bootstrap} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/bootstrap.mts';
import {Cache, type Step} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/worker.mts';
import {Error as PreparationError} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/failure.mts';
import {BoundaryFailure} from '../../src/hbs-storage/boundary.mts';
import {Failure} from '../../src/ai/structured-resource-validation/flow.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {fixture, revision, origin} from './reading-history-fixture.mts';

const prepared: PreparedPaperContextV1 = {attachmentStatuses: [], contextItems: [], imageRequests: [], textItemCount: 0n, tableItemCount: 0n, pictureItemCount: 0n};
const options = {defaultKind: 'context_only', structuredHistory: null, unavailableReason: null};
function isObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {return value !== null && typeof value === 'object' && !Array.isArray(value);}
const completed = (step: Step) => {assert.equal(step.kind, 'Complete'); if (step.kind !== 'Complete') throw new Error('wrong step'); return step.output;};
function readingNeed(step: Step): ReadingHistoryInputV1 {assert.equal(step.kind, 'Need'); if (step.kind !== 'Need' || step.need.kind !== 'ReadingHistory') throw new Error('wrong need'); return ReadingHistoryInputV1Serde.decode(ReadingHistoryInputV1Serde.encode(step.need.input));}
function decide(cache: BootstrapCache, input: ReadingHistoryInputV1, decision: ReadingHistoryDecisionV1) {
  cache.push({input: ReadingHistoryInputV1Serde.decode(ReadingHistoryInputV1Serde.encode(input)), decision: ReadingHistoryDecisionV1Serde.decode(ReadingHistoryDecisionV1Serde.encode(decision)), origin});
}

test('analysis capture retains each actual shared Agent terminal outcome and exact workflow revision', async t => {
  const f = await fixture(t), outcomes = ['completed', 'failed', 'canceled', 'interrupted'] as const;
  for (const [index, outcome] of outcomes.entries()) await f.attempt(index, outcome);
  const request = {kind: 'latest', paperId: 'paper'} as const, workflow = await analysisCapture(f.db, request, f.resources.history.statements());
  assert.ok(workflow); assert.equal(workflow.row.revision, revision);
  assert.deepEqual(workflow.turns[0]?.attempts.map(value => value.sharedTurnOutcome), outcomes);
  assert.deepEqual(workflow.turns[0]?.attempts[0]?.normalizedMessages, [{kind: 'task_prompt', content: 'Historical Ω', sourceTurnId: null}]);
  assert.deepEqual(HistoryInputV1Serde.decode(HistoryInputV1Serde.encode({request, workflow})), {request, workflow});
  assert.equal(f.db.inTransaction, false);
});

test('analysis history skips invalid shared identities and keeps absent journal outcomes nullable', async t => {
  const f = await fixture(t); await f.attempt(0, 'completed');
  await f.db.exec("update agent_paper_analysis_submissions set conversation_id='invalid'; update agent_items set payload_json='invalid' ");
  let result = await analysisCapture(f.db, {kind: 'get', workflowId: 'workflow'}, f.resources.history.statements());
  assert.equal(result?.turns[0]?.attempts[0]?.sharedTurnOutcome, null);
  await f.db.exec("update agent_paper_analysis_submissions set conversation_id='00000000-0000-4000-8000-000000000001'; drop table agent_items");
  result = await analysisCapture(f.db, {kind: 'get', workflowId: 'workflow'}, f.resources.history.statements());
  assert.equal(result?.turns[0]?.attempts[0]?.sharedTurnOutcome, null);
});

test('analysis message JSON conversion precedes other column decoding and preserves the original SQL cause', async t => {
  const f = await fixture(t); await f.attempt(0, 'completed');
  await f.db.exec("update paper_analysis_turn_attempts set id=123, normalized_messages_json='[invalid'");
  await assert.rejects(analysisCapture(f.db, {kind: 'latest', paperId: 'paper'}, f.resources.history.statements()), cause => cause instanceof AiError
    && cause.databaseError instanceof Error && 'column' in cause.databaseError && cause.databaseError.column === 4);
  assert.equal(f.db.inTransaction, false);
});

test('reading archive uses the original single binding and only changes an active matching session', async t => {
  const f = await fixture(t);
  assert.equal(await archive(f.db, f.resources, 'missing'), false); assert.equal(await archive(f.db, f.resources, 'session'), true);
  assert.equal(await archive(f.db, f.resources, 'session'), false);
  assert.deepEqual(await f.db.get("select status from paper_ai_reading_sessions where id='session'"), {status: 'archived'});
  await f.db.exec('drop table paper_ai_reading_sessions');
  await assert.rejects(archive(f.db, f.resources, 'session'), cause => cause instanceof BoundaryFailure && cause.phase === 'archive' && cause.outcome === 'notStarted'
    && cause.failure.cause.kind === 'sourceDatabase');
});

test('reading session decodes messages first, preserves source failures and releases its statement mode', async t => {
  const f = await fixture(t);
  await f.db.run("insert into paper_ai_reading_turns(id,session_id,ordinal,user_message,assistant_message,messages_json,provider_id,model_id,status,concept_retrieval_enabled,created_at) values('reading-turn','session',?1,'user','assistant',?2,'provider','model','completed',1,'created')", [revision, '[{"id":"message","role":"assistant","content":"Ω"}]']);
  const captured = await readingCapture(f.db, f.resources, {kind: 'session', sessionId: 'session'});
  assert.equal(captured.kind, 'session'); if (captured.kind !== 'session') throw new Error('wrong capture');
  assert.equal(captured.turns[0]?.ordinal, revision); assert.deepEqual(captured.turns[0]?.messages, [{id: 'message', role: 'assistant', content: 'Ω'}]);
  await f.db.exec("update paper_ai_reading_turns set id=42, messages_json='[invalid'");
  await assert.rejects(readingCapture(f.db, f.resources, {kind: 'session', sessionId: 'session'}), cause => cause instanceof BoundaryFailure
    && cause.failure.error instanceof AiError && cause.failure.error.databaseError instanceof Error && 'column' in cause.failure.error.databaseError && cause.failure.error.databaseError.column === 5);
  assert.equal(f.db.integerMode, 'bigint');
  f.summaries.clear(); assert.deepEqual(await readingCapture(f.db, f.resources, {kind: 'session', sessionId: 'session'}), {kind: 'session', summary: null, turns: []});
});

test('bootstrap resumes source, captured history and snapshot qualification with exact replay witnesses', async t => {
  const f = await fixture(t), cache = new Cache(), history = new BootstrapCache(f.resources); cache.bootstrap = history;
  const source = readingNeed(await bootstrap(f.db, 'paper', prepared, cache)); decide(history, source, {kind: 'historyRequired'});
  const step = await bootstrap(f.db, 'paper', prepared, cache); assert.equal(step.kind, 'Need');
  if (step.kind !== 'Need' || step.need.kind !== 'AnalysisHistory') throw new Error('wrong analysis need');
  const input = HistoryInputV1Serde.decode(HistoryInputV1Serde.encode(step.need.input)); assert.ok(input.workflow);
  const workflow = {...input.workflow.row, activeClientRequestId: null, turns: []}; history.history = {input, workflow, origin};
  const qualification = readingNeed(await bootstrap(f.db, 'paper', prepared, cache)); decide(history, qualification, {kind: 'snapshotRequired', contextSnapshotId: 'snapshot'});
  const snapshot = readingNeed(await bootstrap(f.db, 'paper', prepared, cache)); assert.equal(snapshot.kind, 'bootstrapSnapshot');
  if (snapshot.kind !== 'bootstrapSnapshot') throw new Error('wrong snapshot'); assert.deepEqual(snapshot.attachments, [['attachment', 'hash', 'parse']]);
  decide(history, snapshot, {kind: 'bootstrap', options}); assert.deepEqual(completed(await bootstrap(f.db, 'paper', prepared, cache)), {kind: 'Bootstrap', options});
  await f.db.exec("update paper_context_attachments set content_sha256='changed'");
  await assert.rejects(bootstrap(f.db, 'paper', prepared, cache), cause => cause instanceof PreparationError && cause.value.kind === 'Conflict' && cause.value.origin === origin);
  await f.db.exec("update paper_analysis_workflows set revision=revision+1");
  await assert.rejects(bootstrap(f.db, 'paper', prepared, cache), cause => cause instanceof PreparationError && cause.value.kind === 'Conflict' && cause.value.origin === origin);
});

test('bootstrap preserves typed source errors but propagates unexpected failures for the guarded owner', async t => {
  const f = await fixture(t), cache = new Cache(), history = new BootstrapCache(f.resources); cache.bootstrap = history;
  decide(history, {kind: 'bootstrapSources', statuses: []}, {kind: 'historyRequired'});
  const unexpected = Symbol('unexpected capture'), failedDb = {integerMode: 'bigint', configure() {}, async prepare() {throw unexpected;}};
  await assert.rejects(Reflect.apply(bootstrap, undefined, [failedDb, 'paper', prepared, cache]), cause => cause === unexpected);
  await f.db.exec('drop table paper_analysis_workflows');
  await assert.rejects(bootstrap(f.db, 'paper', prepared, cache), cause => cause instanceof PreparationError && cause.value.kind === 'Boundary'
    && cause.value.error.phase === 'source-read' && cause.value.error.outcome === 'notStarted' && cause.value.error.failure.error.kind === 'Database');
  const resources = {...f.resources, preparation: {async captureSessionSummary() {return f.summary;}}};
  await assert.rejects(Reflect.apply(readingCapture, undefined, [failedDb, resources, {kind: 'session', sessionId: 'session'}]), cause => cause === unexpected);
});

test('history failure wire retains Native identity and unknown settlement diagnostics', () => {
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'original-code', 'safe cause'); native.operationId = 'operation';
  const boundary = new BoundaryFailure(Failure.original(new AiError('NativeWorkflow', {code: 'original-code', failure: native})), 'source-read', 'notStarted');
  const result = sourceWire(boundary, origin.packageKey, origin);
  assert.ok(isObject(result)); assert.equal(result.code, 'original-code');
  assert.equal(native.packageKey, origin.packageKey); assert.equal(native.instanceId, origin.instanceId); assert.equal(native.requestId, origin.nativeRequestId); assert.equal(native.operationId, 'operation');
  for (const mayHaveWritten of [false, true]) {
    const failure = workerFailure(mayHaveWritten), wire = sourceWire(failure, origin.packageKey, origin);
    assert.ok(isObject(wire));
    assert.equal(wire.code, mayHaveWritten ? 'data_operation_outcome_unknown' : 'plugin_host_source_worker_unsettled');
    assert.equal(failure.needsRecovery(), mayHaveWritten);
  }
});
