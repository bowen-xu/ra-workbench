import {Failure} from '../../../ai/structured-resource-validation/flow.mts';
import {traceRuntimeError} from '../service-error.mts';
// Original service/paper_preview.rs. Ordered snapshot consumers on the existing Core and host owners.
import {traceError} from '../service-error.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape, type SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import {validatePaperContextRequest, type PaperContextPreview, type PaperContextRequest} from '@research-assistant/workbench-backend-sdk/paper-context-preview';
import type {AppStore} from '../../../storage/app-store.mts';
import * as readingSources from '../../../agent/reading-sources.mts';
import type {ReadingNeed} from '../../../agent/reading-context.mts';
import {PreviewResources} from '../../literature-context/preview.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import {Error} from './paper-preview/failure.mts';
import * as package_ from '../../native/package.mts';
import type {LiteratureTraceService} from '../service.mts';
import {Reader, attempt} from './paper-preview/reader.mts';
import {previewContextStage} from './structured-source/calls.mts';
// The preparation, replay and status of a reading submission are no longer operations of this
// host: the package's own backend prepares them (plan 5.18, third step, third item).
export type Operation = {kind: 'preview'; request: PaperContextRequest} | {kind: 'turnSources'; request: readingSources.Request};
export type Output = {kind: 'preview'; value: PaperContextPreview} | {kind: 'turnSources'; value: readingSources.Response};
export type Step = {kind: 'complete'; output: Output} | {kind: 'need'; need: ReadingNeed};
export async function previewPaperContext(owner: LiteratureTraceService, store: AppStore, key: string, request: PaperContextRequest): Promise<SerdeResult<PaperContextPreview, JsonValue>> {
  try {validatePaperContextRequest(request);} catch {return {Err: Error.domain('invalidInput').intoWire()};} let output; try {output = await paperSnapshotOperation(owner, store, key, {kind: 'preview', request});} catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause.intoWireWithPackage(key)};} return output.kind === 'preview' ? {Ok: output.value} : {Err: Error.mismatch().intoWire()};
}
export async function previewAnalysisContextInOperation(owner: LiteratureTraceService, store: AppStore, key: string, request: PaperContextRequest): Promise<PaperContextPreview> {
  try {validatePaperContextRequest(request);} catch {throw Error.domain('invalidInput').intoAnalysisAi(key);} let output; try {output = await paperSnapshotInOperation(owner, store, key, {kind: 'preview', request});} catch (cause) {if (!(cause instanceof Error)) throw cause; throw cause.intoAnalysisAi(key);} if (output.kind !== 'preview') throw Error.mismatch().intoAnalysisAi(key); return output.value;
}
export async function readPaperTurnSources(owner: LiteratureTraceService, store: AppStore, key: string, request: readingSources.Request): Promise<SerdeResult<readingSources.Response, JsonValue>> {
  try {readingSources.validateRequest(request);} catch (cause) {return {Err: writeShape(readingSources.ErrorSerde.shape, cause)};} let output; try {output = await paperSnapshotOperation(owner, store, key, {kind: 'turnSources', request});} catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause.intoWireWithPackage(key)};} return output.kind === 'turnSources' ? {Ok: output.value} : {Err: Error.mismatch().intoWire()};
}
async function paperSnapshotOperation(owner: LiteratureTraceService, store: AppStore, key: string, operation: Operation): Promise<Output> {const task = new OwnedTask(async () => {try {return {Ok: await paperSnapshotOwned(owner, store, key, operation)} as const;} catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw Error.unsettled();} if ('Err' in result) throw result.Err; return result.Ok;}
async function paperSnapshotOwned(owner: LiteratureTraceService, store: AppStore, key: string, operation: Operation): Promise<Output> {try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw new Error('Native', cause);} const lifetime = await owner.doiOperations.read(); try {return await paperSnapshotInOperation(owner, store, key, operation);} finally {lifetime.release();}}
async function paperSnapshotInOperation(owner: LiteratureTraceService, store: AppStore, key: string, operation: Operation): Promise<Output> {
  try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw new Error('Native', cause);} let sourceCapture: readingSources.SourceCapture | null = null;
  if (operation.kind === 'turnSources') {
    const task = new OwnedTask(async () => {let guard; try {guard = await store.connection();} catch {return {Err: Error.sources(new readingSources.Error('Unavailable'))} as const;} try {try {return {Ok: await readingSources.captureSources(guard.raw, operation.request)} as const;} catch (cause) {if (!(cause instanceof Failure)) throw cause; return {Err: Error.sourceFailure(cause)} as const;}} finally {await guard.close();}}); let result; try {result = await task.take();} catch {throw Error.sources(new readingSources.Error('Unavailable'));} if ('Err' in result) throw result.Err; sourceCapture = result.Ok;
  }
  let resources: PreviewResources | null = null; try {resources = await paperPreviewResources(owner, key);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw new Error('Native', cause);} if (process.platform === 'win32') throw new Error('Native', traceError('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'));
  const slot = await owner.hostMutex.acquire(); try {try {owner.available();} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; throw new Error('Native', cause);} let result: SerdeResult<SerdeResult<Output, Error>, NativeHostError>;
    try {await owner.ensureHost(key); let reader = resources === null ? Reader.pending() : Reader.new(resources); reader.sourceCapture = sourceCapture;
      const run = async (): Promise<SerdeResult<Output, Error>> => {for (;;) {let attempted; try {attempted = await attempt(store, operation, reader);} catch (cause) {if (!(cause instanceof Error)) throw cause; return {Err: cause};} reader = attempted[0]; const stepResult = attempted[1]; if ('Err' in stepResult) return stepResult; const step = stepResult.Ok; if (step.kind === 'complete') return {Ok: step.output}; const need = step.need;
        if (need.kind === 'resources') {owner.available(); reader.resources = await paperPreviewResources(owner, key);}
        else {const host = await owner.ensureHost(key), decision = await previewContextStage(owner, host, structuredClone(need.capture.input)), identity = host.requestIdentity(); if (identity === null) throw traceError('plugin_host_response_mismatch', '论文预览缺少本次纯决定身份。'); reader.push(need.capture, decision, {packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]});}
      }}; result = {Ok: await run()};
    } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause};}
    const beforeExchange = 'Err' in result && result.Err.requestId === null; let finished; try {finished = await owner.finishDomain(result);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; if (beforeExchange) cause.requestId = null; throw new Error('Native', cause);} if ('Err' in finished) throw finished.Err; return finished.Ok;
  } finally {slot.release();}
}
async function paperPreviewResources(owner: LiteratureTraceService, key: string): Promise<PreviewResources> {const task = new OwnedTask(async () => {try {const selected = await package_.acceptPaperContextPreview(owner.catalog, key); try {return {Ok: await PreviewResources.load(owner.catalog, selected)} as const;} catch (cause) {throw traceRuntimeError(cause).package(key);}} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}}); let result; try {result = await task.take();} catch {throw traceError('plugin_host_resource_worker_unsettled', '论文快照资源检查未确认完成。');} if ('Err' in result) throw result.Err; return result.Ok;}
