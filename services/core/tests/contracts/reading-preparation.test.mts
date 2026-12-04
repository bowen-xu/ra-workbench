// A reading session prepares its submission in a transaction of the package that provides
// its kind (plan 5.18, third step, third item). Core states the request and the identity
// of the receipt it computed, freezes the host's part of the record, asks the package to
// settle the receipt through the `core.agent-sessions` participant, and then reads its own
// record. A submission that is prepared already is not prepared again and needs no model.
// The provider here records what it is asked and answers as told.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import * as reading from '../../src/agent/reading-submission.mts';
import * as flow from '../../src/agent/kind-submission.mts';
import {insertIn, read} from '../../src/agent/repository/submissions.mts';
import {closeDatabase} from '../original/agent/catalog-child-original/sql-fixture.mts';
import {openDatabase, openManaged, temporary} from '../original/agent/command-tail-original/sql-fixture.mts';
import {AppStore} from '../../src/storage/index.mts';
import {populateDatabase, record, uuid} from '../original/agent/command-tail-original/reading-submission-fixture.mts';
import {kindsWith, resource, snapshot} from './reading-scope-fixture.mts';

const EPOCH = '10000000-0000-4000-8000-0000000000e1', FENCE = '9007199254740993';
/** A store over a logged database — a preparation settles a receipt, which needs the
 * managed log — with a saved submission for each request identity given. */
async function loggedStore(t: Parameters<typeof temporary>[0], name: string, requests: readonly bigint[] = []): Promise<AppStore> {
  const root = temporary(t), sql = await openDatabase(join(root, name + '.sqlite'));
  await populateDatabase(sql);
  const store = await AppStore.forTestDatabase(await openManaged(sql, join(root, 'log')), join(root, 'objects'));
  t.after(() => closeDatabase(store.sharedAgentConnection()));
  const guard = await store.connection();
  try {
    await guard.raw.exec('BEGIN');
    for (const id of requests) await insertIn(guard.raw, uuid(1n), uuid(id), record().input);
    await guard.raw.exec('COMMIT');
  } catch (cause) {await guard.raw.exec('ROLLBACK'); throw cause;}
  finally {await guard.close();}
  return store;
}
const settled = (receipt: boolean) => ({epoch: EPOCH, sqlFence: FENCE, receipt});
/** A provider that records what it is asked and answers as told. */
function asking() {
  const calls: {operation: string; requestId?: string; payload: JsonValue}[] = [];
  let answer: (call: {operation: string}) => Promise<unknown> = async call => settled(call.operation !== 'lookup_preparation');
  const kinds = kindsWith(async call => {calls.push(call); return answer(call);});
  return {calls, kinds, answer(next: (call: {operation: string}) => Promise<unknown>) {answer = next;}};
}
/** A model resolver of one synthetic model; `noModel` is one that must not be asked. */
const resolver = (asked: () => void = () => undefined) => ({prepare: async () => {asked(); return {identity: () => ({providerId: 'sample', modelId: 'synthetic', revision: null}), reasoningEffort: () => null, serviceTier: () => null};}}) as never;
const noModel = resolver(() => assert.fail('a prepared submission needs no model'));
const kind = (expected: reading.Error['kind']) => (cause: unknown) => cause instanceof reading.Error && cause.kind === expected;
const storage = (code: string, safeCause: string) => (cause: unknown) => cause instanceof reading.Error && cause.kind === 'Storage'
  && cause.detail instanceof reading.StorageFailure && cause.detail.code === code && cause.detail.safeCause === safeCause && cause.detail.operationId === uuid(2n);
/** The request of a saved record, as the application states it. */
const request = (over: object = {}) => ({conversationId: uuid(1n), requestId: uuid(2n), paperId: resource, paperContextSnapshotId: snapshot,
  expectedContextHash: 'a'.repeat(64), retrieval: null, text: record().input.text, userInput: [], model: null, sessionConfig: null, turnConfig: null, ...over}) as reading.PrepareRequest;
test('a reading session asks the provider of its kind to settle its submission and reads its own record', async t => {
  const provider = asking(), store = (await loggedStore(t, 'prepare', [2n, 3n])).withSessionKinds(provider.kinds);
  const guard = await store.connection();
  let saved: Awaited<ReturnType<typeof read>>;
  try {saved = await read(guard.raw, uuid(1n), uuid(2n));} finally {await guard.close();}
  assert.ok(saved !== null, 'the saved submission is not read'); if (saved === null) assert.fail('unread');

  // 1. Nothing is prepared: the status is unconfirmed, with the epoch and fence the provider states.
  provider.answer(async () => settled(false));
  const before = await reading.prepareStatus.readWithEpoch(store, request(), null);
  assert.equal(before.status.type, 'unconfirmed'); if (before.status.type !== 'unconfirmed') assert.fail('unconfirmed');
  assert.deepEqual([before.status.detail.safeCause, before.status.detail.epoch, before.status.detail.sqlFence, before.status.detail.operationId], ['submission_prepare_worker_unconfirmed', EPOCH, FENCE, uuid(2n)]);
  // The provider receives what Core states — the request as the flow reads it, with the binding and the scope — and the identity of the receipt Core computed.
  assert.deepEqual(provider.calls.map(call => [call.operation, call.requestId]), [['lookup_preparation', undefined]]);
  const payload = provider.calls[0]!.payload as unknown as {conversationId: string; requestId: string; receipt: object; expectedEpoch: string | null; request: JsonValue; host?: JsonValue};
  assert.deepEqual([payload.conversationId, payload.requestId, payload.expectedEpoch, 'host' in payload], [uuid(1n), uuid(2n), null, false]);
  assert.deepEqual(payload.receipt, {kind: 'agent.submission.prepare', version: 1, fingerprint: reading.preparationIdentity(request(), null).fingerprint.toString('hex')});
  assert.deepEqual(payload.request, decodeJsonValue(flow.PrepareRequestSerde.encode(reading.prepareRequestOf(request()))));

  // 2. A settled submission is returned as it is stored; the model is not resolved and nothing is prepared.
  provider.answer(async () => settled(true));
  assert.deepEqual(await reading.prepare(store, noModel, request()), saved);
  assert.deepEqual(provider.calls.map(call => call.operation), ['lookup_preparation', 'lookup_preparation']);
  const committed = await reading.prepareStatus.readWithEpoch(store, request(), null);
  assert.equal(committed.status.type, 'committed');
  if (committed.status.type !== 'committed') assert.fail('committed');
  assert.deepEqual([committed.status.proof.family, committed.status.proof.epoch, committed.status.proof.sqlFence, committed.status.proof.replayed, committed.status.proof.operationId], ['agent.submission.prepare', EPOCH, FENCE, true, uuid(2n)]);

  // 3. A submission that is not prepared is prepared by the provider, with the host's part of the record.
  provider.answer(async call => settled(call.operation !== 'lookup_preparation'));
  const proven = await reading.agentPreparePaperSubmissionProven(store, resolver(), request({requestId: uuid(3n)}), EPOCH);
  assert.equal(proven.status.type, 'committed'); if (proven.status.type !== 'committed') assert.fail('committed');
  assert.deepEqual([proven.status.proof.replayed, proven.status.proof.epoch, proven.status.proof.sqlFence, proven.status.proof.operationId], [false, EPOCH, FENCE, uuid(3n)]);
  assert.deepEqual([proven.status.result.conversationId, proven.status.result.requestId, proven.status.result.input], [uuid(1n), uuid(3n), record().input]);
  assert.deepEqual(provider.calls.slice(3).map(call => [call.operation, call.requestId]), [['lookup_preparation', undefined], ['prepare_submission', uuid(3n)]]);
  const stated = provider.calls.at(-1)!.payload as unknown as {expectedEpoch: string; host: {text: string; context: unknown[]; userInput: unknown[]; model: {modelId: string}}};
  // The write operation is identified by the request, so a retry of an unknown outcome settles once.
  assert.equal(stated.expectedEpoch, EPOCH);
  // The host's part is the host's input without sources: an empty user input is not stated.
  assert.deepEqual([stated.host.text, stated.host.context, 'userInput' in stated.host, stated.host.model.modelId], [record().input.text, [], false, 'synthetic']);
});

test('what the provider declares is the answer of the preparation, and the receipt identity covers the request as the provider reads it', async t => {
  const provider = asking(), prepared = (await loggedStore(t, 'declared', [2n])).withSessionKinds(provider.kinds);
  // Without a provider, or for a conversation that is not bound to the resource, no one can prepare.
  await assert.rejects(reading.prepare(prepared.withSessionKinds(undefined), noModel, request()), kind('Unavailable'));
  await assert.rejects(reading.prepare(prepared, noModel, request({paperId: 'another-item'})), kind('Unbound'));
  // The fields a provider reports; Core keeps a `code` field out of them, so the declared code alone names the class.
  const detail = (over: object = {}) => ({operationId: uuid(2n), epoch: EPOCH, sqlFence: FENCE, phase: 'paper-prepare', safeCause: 'paper_preparation_conflict', sqliteCode: null, sqliteExtendedCode: null, ...over});
  const of = (code: string, safeCause: string, phase = 'paper-prepare') => (cause: unknown) => storage(code, safeCause)(cause)
    && cause instanceof reading.Error && cause.detail instanceof reading.StorageFailure && cause.detail.phase === phase;
  const cases: readonly [() => Promise<never>, (cause: unknown) => boolean][] = [
    [() => Promise.reject(new PluginDeclaredError('unbound', 'outside', {})), kind('Unbound')],
    [() => Promise.reject(new PluginDeclaredError('invalid_input', 'invalid', {})), kind('InvalidInput')],
    [() => Promise.reject(new PluginDeclaredError('sample_refused', 'cannot answer', {})), kind('Unavailable')],
    [() => Promise.reject(new PluginDeclaredError('conflict', 'failed', {phase: 'paper-prepare', safeCause: 'paper_preparation_conflict'})), storage('DATA_SQL_OPERATION_CONFLICT', 'paper_preparation_conflict')],
    // The class is the declared code and the fields are kept: the epoch, fence and phase the provider reports.
    [() => Promise.reject(new PluginDeclaredError('unavailable', 'failed', detail({}))), cause => of('DATA_SQL_UNAVAILABLE', 'paper_preparation_conflict')(cause)
      && cause instanceof reading.Error && cause.detail instanceof reading.StorageFailure && cause.detail.epoch === EPOCH && cause.detail.sqlFence === FENCE],
    [() => Promise.reject(new PluginDeclaredError('invalid', 'failed', detail({safeCause: 'paper_preparation_invalid_input'}))), of('DATA_SQL_INVALID', 'paper_preparation_invalid_input')],
    // Without fields the failure still has the declared class, under the phase and cause of the preparation, which Core now names without the kind.
    [() => Promise.reject(new PluginDeclaredError('conflict', 'failed', {})), of('DATA_SQL_OPERATION_CONFLICT', 'submission_preparation_unavailable', 'submission-prepare')],
    [() => Promise.reject(new PluginDeclaredError('unavailable', 'failed', {epoch: null, sqlFence: null})), cause => of('DATA_SQL_UNAVAILABLE', 'submission_preparation_unavailable', 'submission-prepare')(cause)
      && cause instanceof reading.Error && cause.detail instanceof reading.StorageFailure && cause.detail.epoch === null && cause.detail.sqlFence === null],
    // A failure of the plugin machinery: its outcome says whether the transaction may have committed.
    [() => Promise.reject(new PluginDataError('plugin_backend_exited', 'exited', 'notStarted')), storage('DATA_SQL_UNAVAILABLE', 'plugin_operation_unavailable')],
    [() => Promise.reject(new PluginDataError('plugin_backend_timeout', 'late', 'unknown')), storage('DATA_SQL_COMMIT_UNKNOWN', 'plugin_operation_outcome_unknown')],
  ];
  for (const [fail, expected] of cases) {
    provider.answer(fail);
    await assert.rejects(reading.prepare(prepared, noModel, request()), expected);
  }
  // The envelope is the one of a storage failure of the SQL layer.
  provider.answer(() => Promise.reject(new PluginDeclaredError('conflict', 'failed', detail({}))));
  await assert.rejects(reading.prepare(prepared, noModel, request()), cause => {
    const wire = decodeJsonValue(reading.ErrorSerde.encode(cause as reading.Error)) as {code: string; reason: {code: string; reason: {safeCause: string; epoch: string; sqlFence: string}}};
    return wire.code === 'storage' && wire.reason.code === 'DATA_SQL_OPERATION_CONFLICT' && wire.reason.reason.safeCause === 'paper_preparation_conflict'
      && wire.reason.reason.epoch === EPOCH && wire.reason.reason.sqlFence === FENCE;
  });
  // A record the provider reports corrupt blocks the data owner, as Core's own corrupt records do; a `code` it adds
  // to its fields does not override its declared code.
  provider.answer(() => Promise.reject(new PluginDeclaredError('corrupt', 'failed', detail({code: 'DATA_SQL_UNAVAILABLE'}))));
  await assert.rejects(reading.prepare(prepared, noModel, request()), of('DATA_SQL_CORRUPT', 'paper_preparation_conflict'));
  await assert.rejects(prepared.connection(), (cause: unknown) => {
    for (let current = cause; current !== null && typeof current === 'object'; current = (current as {cause?: unknown}).cause) if ('code' in current && (current as {code?: unknown}).code === 'data_recovery_required') return true;
    return false;
  });
  // The identity of a receipt covers the request as the provider reads it and the one family of every kind: both changed when the scope became the package's (plan 5.18, third step, fifth item), so a receipt settled by an earlier Core does not settle as it did — the retry of a request whose outcome was unknown before is refused by the package's own record, not prepared twice.
  const pinned = {conversationId: '10000000-0000-4000-8000-000000000001', requestId: '10000000-0000-4000-8000-000000000002', paperId: 'item-1', paperContextSnapshotId: 'paper-context-' + 'a'.repeat(64),
    expectedContextHash: 'a'.repeat(64), retrieval: null, text: 'Explain 🙂', userInput: [{type: 'text', text: 'Explain 🙂', textElements: []}],
    model: {provider_id: 'deepseek', model_id: 'deepseek-v4-pro', reasoning_effort: null, service_tier: null}, sessionConfig: null, turnConfig: null} as reading.PrepareRequest;
  const identity = 'ce96f0c575f2f25cd027a9321c2014847e22259ca85d2e44f25a2e4390dfa132';
  assert.equal(reading.preparationIdentity(pinned, null).fingerprint.toString('hex'), identity);
  assert.notEqual(reading.preparationIdentity(pinned, EPOCH).fingerprint.toString('hex'), identity);
  assert.throws(() => reading.preparationIdentity({...pinned, requestId: '00000000-0000-0000-0000-000000000000'}, null), kind('InvalidInput'));
});

test('a corrupt record blocks the data owner, as Core does for its own SQL operations; a status only reports it', async t => {
  const provider = asking(), store = (await loggedStore(t, 'corrupt', [2n])).withSessionKinds(provider.kinds);
  const corrupt = () => Promise.reject(new PluginDeclaredError('corrupt', 'corrupt', {code: 'DATA_SQL_CORRUPT', phase: 'paper-prepare-replay', safeCause: 'paper_prepare_result_invalid'}));
  // The status answers the failure and leaves the owner as it is.
  provider.answer(corrupt);
  await assert.rejects(reading.prepareStatus.readWithEpoch(store, request(), null), storage('DATA_SQL_CORRUPT', 'paper_prepare_result_invalid'));
  await store.connection().then(guard => guard.close());
  // A preparation does not: the owner stays blocked until the application restarts.
  provider.answer(corrupt);
  await assert.rejects(reading.prepare(store, noModel, request()), storage('DATA_SQL_CORRUPT', 'paper_prepare_result_invalid'));
  await assert.rejects(store.connection(), (cause: unknown) => {
    for (let current = cause; current !== null && typeof current === 'object'; current = (current as {cause?: unknown}).cause) if ('code' in current && (current as {code?: unknown}).code === 'data_recovery_required') return true;
    return false;
  });
});
