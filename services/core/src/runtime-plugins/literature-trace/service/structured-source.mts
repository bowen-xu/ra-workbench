import {traceRuntimeError} from '../service-error.mts';
// Original structured_source.rs. Core owns live authorization, snapshot/proof publication, and the accepted lifetime.
import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../../storage/app-store.mts';
import type {Error as ContextError} from '../../../agent/context-session/index.mts';
import type {WritingSubmissionError} from '../../../agent/writing-submission.mts';
import type {AiError} from '../../../ai/error.mts';
import {Failure} from '../../../ai/structured-resource-validation/flow.mts';
import {BoundaryFailure, type HbsOutcome} from '../../../hbs-storage/boundary.mts';
import {HbsOperationError, NativeFailureSerde} from '../../literature-hbs/failure.mts';
import {PaperContextResources} from '../../literature-context.mts';
import * as package_ from '../../native/package.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {NativeHostError} from '../../native/index.mts';
import type {NativeHost} from '../../native/transport.mts';
import {LiteratureTraceService} from '../service.mts';
import {Cache, authorize, attempt} from './structured-source/worker.mts';
import {buildContext, projectContext, digestContext} from './structured-source/calls.mts';
type ReadFailure = {kind: 'Context'; failure: Failure<ContextError>} | {kind: 'Data'; error: BoundaryFailure<AiError>}
  | {kind: 'Native'; error: HbsOperationError} | {kind: 'Writing'; error: WritingSubmissionError}
  | {kind: 'Published'; snapshotId: string; proofConfirmed: boolean; phase: string; outcome: HbsOutcome; failure: Failure<ContextError>};
export class SourceReadError extends Error {
  constructor(readonly value: ReadFailure) {super(`SourceReadError::${value.kind}`); this.name = 'SourceReadError';}
  [Symbol.for('nodejs.util.inspect.custom')](): string {const value = this.value; return value.kind === 'Data' ? `SourceReadError::Data { phase: ${value.error.phase}, outcome: ${value.error.outcome} }` : value.kind === 'Published' ? `SourceReadError::Published { proof_confirmed: ${value.proofConfirmed}, outcome: ${value.outcome} }` : `SourceReadError::${value.kind}`;}
  static missingBinding(): SourceReadError {return this.native(LiteratureTraceService.error('plugin_host_package_unavailable', '当前会话未绑定可用的文献来源插件。'), 'admission', 'notStarted');}
  static context(error: ContextError): SourceReadError {return new SourceReadError({kind: 'Context', failure: Failure.original(error)});}
  static native(error: NativeHostError, phase: string, outcome: HbsOutcome): SourceReadError {return new SourceReadError({kind: 'Native', error: HbsOperationError.native(error, phase, outcome)});}
  static unsettled(): SourceReadError {return this.native(LiteratureTraceService.error('structured_source_worker_unsettled', '论文来源读取未确认结算；请核对原调用与快照，不要自动重复写入。'), 'execution', 'unknown');}
  intoOutput(record: SubmissionRecord, call: ToolCall): ToolOutput {
    const failure = this.value; if (failure.kind === 'Writing') return failure.error.intoSourceToolOutput(record, call);
    let durableSnapshot: string | null = null, proofConfirmed: boolean | null = null, error: HbsOperationError;
    if (failure.kind === 'Native') error = failure.error;
    else if (failure.kind === 'Data') {const value = failure.error; error = HbsOperationError.boundary(new BoundaryFailure(value.failure.mapError(error => error.message), value.phase, value.outcome, value.rollbackError));}
    else if (failure.kind === 'Context') error = HbsOperationError.boundary(new BoundaryFailure(failure.failure.mapError(error => error.message), 'source-read', 'notStarted'));
    else {durableSnapshot = failure.snapshotId; proofConfirmed = failure.proofConfirmed; error = HbsOperationError.boundary(new BoundaryFailure(failure.failure.mapError(error => error.message), failure.phase, failure.outcome));}
    const [message, diagnostic] = error.intoWire();
    const value: Record<string, JsonValue> = {error: message, requestId: record.request_id, turnId: record.turn_id, callId: call.callId,
      guidance: 'Re-list resources or re-read current authorized content; never use the original PDF as a fallback. A snapshot may already be durable; do not treat a failed read as a new authorization or blindly repeat writes.'};
    if (diagnostic !== null) value.nativeFailure = decodeJsonValue(NativeFailureSerde.encode(diagnostic));
    if (durableSnapshot !== null) value.durableSnapshotId = durableSnapshot; if (proofConfirmed !== null) value.readProofConfirmed = proofConfirmed;
    return {content: new TextDecoder().decode(encodeCanonicalJsonValue(value)), is_error: true};
  }
}
export async function paperContextReadResources(owner: LiteratureTraceService, key: string): Promise<PaperContextResources> {
  owner.available();
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await loadResources(owner, key)};} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause}; throw cause;}}).take();} catch {throw LiteratureTraceService.error('plugin_host_source_worker_unsettled', '论文上下文读取准备未确认完成。').package(key);}
  if ('Err' in result) throw result.Err; return result.Ok!;
}
async function loadResources(owner: LiteratureTraceService, key: string): Promise<PaperContextResources> {
  const accepted = await package_.acceptPaperContext(owner.catalog, key); await package_.acceptReadingEvidence(owner.catalog, key);
  try {return await PaperContextResources.load(owner.catalog, accepted);} catch (cause) {throw traceRuntimeError(cause).package(key);}
}
export async function readStructuredSource(owner: LiteratureTraceService, store: AppStore, key: string, record: SubmissionRecord, call: ToolCall): Promise<JsonValue> {
  let result; try {result = await new OwnedTask(async () => {try {return {Ok: await readStructuredSourceOwned(owner, store, key, record, call)};} catch (cause) {if (cause instanceof SourceReadError) return {Err: cause}; throw cause;}}).take();} catch {result = {Err: SourceReadError.unsettled()};}
  if ('Err' in result) {const failure = result.Err!; if (failure.value.kind === 'Native' && failure.value.error.value.kind === 'native') failure.value.error.value.error.packageKey = key; throw failure;} return result.Ok!;
}
async function readStructuredSourceOwned(owner: LiteratureTraceService, store: AppStore, key: string, record: SubmissionRecord, call: ToolCall): Promise<JsonValue> {
  // Original live authorization precedes package/host admission.
  await authorize(store.clone(), structuredClone(record), structuredClone(call));
  available(owner); const lifetime = await owner.doiOperations.read();
  try {
    available(owner); let resources;
    try {resources = await new OwnedTask(async () => {try {return {Ok: await loadResources(owner, key)};} catch (cause) {if (cause instanceof NativeHostError) return {Err: cause}; throw cause;}}).take();} catch {throw SourceReadError.unsettled();}
    if ('Err' in resources) throw SourceReadError.native(resources.Err!, 'admission', 'notStarted');
    if (process.platform === 'win32') throw SourceReadError.native(LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'), 'admission', 'notStarted');
    const slot = await owner.hostMutex.acquire();
    try {
      available(owner); let before: readonly [string, string] | null = null, result;
      try {const host = await owner.ensureHost(key); before = host.requestIdentity(); result = {Ok: await runStructuredSource(owner, host, store, key, record, call, resources.Ok!)};} catch (cause) {result = {Err: cause as NativeHostError};}
      const noStageRequest = 'Err' in result && result.Err!.requestId === null; let finished;
      try {finished = await owner.finishDomain(result);} catch (cause) {
        const error = cause as NativeHostError; if (noStageRequest || before !== null && error.instanceId === before[0] && error.requestId === before[1]) error.requestId = null;
        throw SourceReadError.native(error, 'source-preparation', 'notStarted');
      }
      if (!finished.ok) throw finished.error; return finished.value;
    } finally {slot.release();}
  } finally {lifetime.release();}
}
async function runStructuredSource(owner: LiteratureTraceService, host: NativeHost, store: AppStore, key: string, record: SubmissionRecord, call: ToolCall, resources: PaperContextResources): Promise<{ok: true; value: JsonValue} | {ok: false; error: SourceReadError}> {
  if (resources.packageKey() !== key) throw LiteratureTraceService.error('plugin_host_response_mismatch', '论文上下文纯结果与本次阶段或输入不匹配。');
  let cache = new Cache();
  for (;;) {
    owner.available(); let result; try {result = await attempt(store.clone(), structuredClone(record), structuredClone(call), resources.clone(), cache);} catch (cause) {return {ok: false, error: cause as SourceReadError};}
    cache = result[0]; const step = result[1]; if (!step.ok) return step;
    if (step.value.kind === 'Complete') return {ok: true, value: step.value.value};
    if (step.value.kind === 'Build') cache.prepared = [step.value.capture, await buildContext(owner, host, step.value.capture)];
    else if (step.value.kind === 'Project') {const input = step.value.input, projected = await projectContext(owner, host, key, input); if (projected.ok) cache.projected = [input, projected.value]; else return {ok: false, error: new SourceReadError({kind: 'Data', error: new BoundaryFailure(projected.error, 'source-validation', 'notStarted')})};}
    else cache.digested = [step.value.capture, await digestContext(owner, host, step.value.input)];
  }
}
function available(owner: LiteratureTraceService): void {try {owner.available();} catch (cause) {throw SourceReadError.native(cause as NativeHostError, 'admission', 'notStarted');}}
