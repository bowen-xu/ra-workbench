import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {TestContext} from 'node:test';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {DataError} from '../../src/data-interface/error.mts';
import {PaperPreparationInputV1Serde, PaperPreparationDecisionV1Serde, type PaperPreparationDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import type {PreparedPaperContextV1, SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {PaperContextSnapshot} from '../../src/ai/paper-reading-contracts.mts';
import type {BuildCapture, SnapshotCapture, PaperContextResources} from '../../src/runtime-plugins/literature-context.mts';
import type {PreparationResources, SessionCapture} from '../../src/runtime-plugins/literature-context/preparation.mts';
import {attempt, Cache, type Need, type Result, type Step, type PolicyCapture} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/worker.mts';
import type {Operation, Output} from '../../src/runtime-plugins/literature-trace/service/paper-prepare.mts';

export const paper = '00000000-0000-0000-0000-000000000001';
export const attachment = '00000000-0000-0000-0000-000000000002';
export const parse = '00000000-0000-0000-0000-000000000003';
export const contextHash = 'b'.repeat(64), snapshotId = `paper-context-${contextHash}`;
export const nativeOrigin = {packageKey: 'synthetic-package', instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-native-request'};

export async function fixture(t: TestContext, pictures = false, expectRecovery = false) {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url)); await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(join(temporary, 'paper-preparation-')), runtime = await openNoteProjectionRuntime();
  let opened: AppStore | undefined;
  t.after(async () => {try {
    if (opened) {
      const closing = opened.sharedAgentConnection().close();
      if (expectRecovery) await assert.rejects(closing, cause => cause instanceof DataError && cause.kind === 'Admission'
        && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required');
      else await closing;
    }
  } finally {runtime.close(); await rm(directory, {recursive: true, force: true});}});
  const store = await AppStore.openWithPaths({dataDirectory: join(directory, 'data'), agentConfigurationDirectory: join(directory, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime})); opened = store;
  await store.query(db => db.exec('create table paper_worker_fixture(id text,hash text); create table paper_worker_image_writes(count integer); insert into paper_worker_image_writes values(0); create trigger paper_worker_image_attempt before insert on content_objects begin update paper_worker_image_writes set count=count+1; end'));
  const regions = [{pageIndex: 0, rect: {x: 0, y: 0, width: 1, height: 1}}];
  const prepared: PreparedPaperContextV1 = {attachmentStatuses: [{attachmentId: attachment, displayName: 'synthetic.pdf', contentSha256: 'a'.repeat(64), parseRunId: parse, parseStatus: 'available'}],
    contextItems: pictures ? ['10', '2'].map(id => ({id, paperId: paper, attachmentId: attachment, contentSha256: 'a'.repeat(64), parseRunId: parse,
      rawRef: `#/pictures/${id}`, kind: 'picture', label: null, pageIndex: 0, regions, charspan: null, sourceTextHash: null, text: null, tableJson: null})) : [],
    imageRequests: pictures ? ['10', '2'].map(id => ({contextItemId: id, attachmentId: attachment, pageIndex: 0, regions, label: null})) : [],
    textItemCount: 0n, tableItemCount: 0n, pictureItemCount: pictures ? 2n : 0n};
  const capture: BuildCapture = {input: {paperId: paper, attachments: [{id: attachment, displayName: 'synthetic.pdf', contentSha256: 'a'.repeat(64),
    parse: {id: parse, jsonContent: {pictures: []}}, hasStaleParse: false}]}, witness: {resolved: [], parseSources: ['{"pictures":[]}']}};
  const projection: SnapshotProjectionV1 = {contextSchemaVersion: 1n, attachments: [{attachmentId: attachment, contentSha256: 'a'.repeat(64), parseRunId: parse, ordinal: 0n}], items: [], contextHash, snapshotId};
  const snapshot = new PaperContextSnapshot(snapshotId, paper, contextHash, 1n, projection.attachments, [], '2026-11-19T00:00:00Z');
  const state: {capture: BuildCapture; snapshotCapture: SnapshotCapture; session: SessionCapture; failure: unknown; publications: number; digests: (string | null)[]} = {
    capture, snapshotCapture: {existing: null, witness: {hashRows: [], header: [], attachments: [], items: []}},
    session: {input: null, latest: [], summary: []}, failure: undefined, publications: 0, digests: []};
  const resources: {context: Pick<PaperContextResources, 'captureBuild' | 'captureSnapshot' | 'applySnapshot'>; captureSession: PreparationResources['captureSession']} = {
    context: {
      async captureBuild(db, id, attachments) {assert.equal(db.inTransaction, false); assert.equal(id, paper); assert.deepEqual(attachments, [attachment]); if (state.failure !== undefined) throw state.failure; return structuredClone(state.capture);},
      async captureSnapshot(db) {assert.equal(db.inTransaction, false); return structuredClone(state.snapshotCapture);},
      async applySnapshot(db, id, value, captured, digest) {
        assert.equal(id, paper); assert.deepEqual(value, projection); assert.deepEqual(captured, structuredClone(state.snapshotCapture));
        state.publications++; state.digests.push(digest); await db.run('insert into paper_worker_fixture values(?1,?2)', [snapshotId, contextHash]); return snapshot;
      },
    },
    async captureSession() {return structuredClone(state.session);},
  };
  async function run(cache: Cache, operation: Operation): Promise<Result<Step>> {
    const [returned, result]: Awaited<ReturnType<typeof attempt>> = await Reflect.apply(attempt, undefined, [store, operation, resources, cache]);
    assert.equal(returned, cache); return result;
  }
  function built(): Cache {const cache = new Cache(); cache.built = [structuredClone(state.capture), structuredClone(prepared)]; return cache;}
  return {store, state, prepared, projection, snapshot, directory, run, built};
}

export function need(result: Result<Step>): Need {if (!result.ok) throw result.error;
  assert.equal(result.value.kind, 'Need'); if (result.value.kind !== 'Need') throw new Error('expected finite preparation need'); return result.value.need;}
export function complete(result: Result<Step>): Output {if (!result.ok) throw result.error;
  assert.equal(result.value.kind, 'Complete'); if (result.value.kind !== 'Complete') throw new Error('expected preparation completion'); return result.value.output;}
export function decide(cache: Cache, capture: PolicyCapture, decision: PaperPreparationDecisionV1): void {
  cache.push({input: PaperPreparationInputV1Serde.decode(PaperPreparationInputV1Serde.encode(capture.input)), hint: capture.hint},
    PaperPreparationDecisionV1Serde.decode(PaperPreparationDecisionV1Serde.encode(decision)), nativeOrigin);
}
