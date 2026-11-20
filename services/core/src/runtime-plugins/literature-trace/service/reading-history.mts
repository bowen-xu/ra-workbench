import {traceRuntimeError} from '../service-error.mts';
// Original literature_trace/service/reading_history.rs. Original reads/archive surround finite Native projections.
import {isDeepStrictEqual} from 'node:util';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape, readShape, type SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {ReadingHistoryInputV1 as Input, ReadingHistoryDecisionV1 as Decision, ReadingHistoryRequestV1 as Request} from '@research-assistant/workbench-backend-sdk/reading-history';
import {PaperAiReadingSessionSummarySerde, PaperAiReadingSessionDetailSerde, PaperAiReadingTurnDebugDataSerde} from '@research-assistant/workbench-backend-sdk/reading-history/contracts';
import {AiError} from '../../../ai/error.mts';
import type {DecisionOrigin} from '../../../ai/structured-resource-validation/flow.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import {BoundaryFailure} from '../../../hbs-storage/boundary.mts';
import {runMut as guarded} from '../../../data-interface/guarded-transaction.mts';
import {RuntimePluginError} from '../../index.mts';
import {ai as sourceFailure} from '../../literature-context/failure.mts';
import * as history from '../../literature-reading-history/index.mts';
import {nativeWire, sourceWire, workerFailure} from '../../literature-reading-history/failure.mts';
import {ReadingHistoryResources} from '../../literature-reading-history/resources.mts';
import {NativeHostError} from '../../native/diagnostics.mts';
import type {NativeHost} from '../../native/transport.mts';
import {OwnedTask} from '../../native/owned-task.mts';
import * as package_ from '../../native/package.mts';
import {LiteratureTraceService} from '../service.mts';
import {prepareReadingBootstrap} from './paper-prepare.mts';
export interface DecidedHistory {readonly input: Input; readonly decision: Decision; readonly origin: DecisionOrigin}
type WireResult = SerdeResult<JsonValue, JsonValue>;
export async function readingHistory(owner: LiteratureTraceService, store: AppStore, key: string, request: Request): Promise<WireResult> {
  if (request.kind === 'bootstrap') {
    try {return {Ok: await prepareReadingBootstrap(owner, store, key, request.paperId, request.attachmentIds)};}
    catch (cause) {
      if (cause !== null && typeof cause === 'object' && !Array.isArray(cause)
        && (Object.getPrototypeOf(cause) === Object.prototype || Object.getPrototypeOf(cause) === null)
        && 'code' in cause && typeof cause.code === 'string' && 'message' in cause && typeof cause.message === 'string') {
        try {return {Err: readShape({kind: 'json'}, cause) as JsonValue};} catch {return {Err: nativeWire(traceError('plugin_host_source_worker_unsettled', '旧阅读历史操作未确认完成。').package(key))};}
      }
      return {Err: nativeWire(traceError('plugin_host_source_worker_unsettled', '旧阅读历史操作未确认完成。').package(key))};
    }
  }
  const task = new OwnedTask(() => readingHistoryOwned(owner, store, key, request));
  try {return await task.take();} catch {return {Err: nativeWire(LiteratureTraceService.error('plugin_host_source_worker_unsettled', '旧阅读历史操作未确认完成。').package(key))};}
}
async function readingHistoryOwned(owner: LiteratureTraceService, store: AppStore, key: string, request: Request): Promise<WireResult> {
  try {
    owner.available(); const lifetime = await owner.doiOperations.read();
    try {
      owner.available();
      const resourcesTask = new OwnedTask(async () => {
        try {const selected = await package_.acceptReadingHistory(owner.catalog, key); let resources; try {resources = await ReadingHistoryResources.load(owner.catalog, selected);} catch (cause) {if (!(cause instanceof RuntimePluginError)) throw cause; throw traceRuntimeError(cause).package(key);} return {Ok: resources} as const;}
        catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: cause} as const;}
      });
      let loaded; try {loaded = await resourcesTask.take();} catch {return {Err: nativeWire(LiteratureTraceService.error('plugin_host_source_worker_unsettled', '旧阅读历史资源读取未确认完成。'))};} if ('Err' in loaded) return {Err: nativeWire(loaded.Err)}; const resources = loaded.Ok;
      if (process.platform === 'win32') return {Err: nativeWire(LiteratureTraceService.error('plugin_host_platform_unsupported', '此平台尚未提供文献宿主。'))};
      const slot = await owner.hostMutex.acquire();
      try {
        let result: SerdeResult<WireResult, NativeHostError>;
        try {
          const host = await owner.ensureHost(key); let initial: Input;
          if (request.kind === 'debug') {
            const probe = new OwnedTask(async () => {let guard; try {guard = await store.connection();} catch (cause) {return {Err: sourceFailure(AiError.fromStorage(cause))} as const;} await guard.close(); return {Ok: undefined} as const;});
            let checked; try {checked = await probe.take();} catch {throw LiteratureTraceService.error('plugin_host_source_worker_unsettled', '旧阅读存储检查未确认完成。');}
            if ('Err' in checked) result = {Ok: {Err: sourceWire(checked.Err, key, null)}};
            else {initial = {kind: 'debugIdentity', turnId: request.turnId}; result = {Ok: await finishReadingHistory(owner, host, store, resources, key, initial)};}
          } else {
            try {initial = await capture(store, resources, request); result = {Ok: await finishReadingHistory(owner, host, store, resources, key, initial)};}
            catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; result = {Ok: {Err: sourceWire(cause, key, null)}};}
          }
        } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; result = {Err: cause};}
        try {return await owner.finishDomain(result);} catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: nativeWire(cause)};}
      } finally {slot.release();}
    } finally {lifetime.release();}
  } catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; return {Err: nativeWire(cause)};}
}
// Same original stage continuation, separated from the two initial-capture branches in Node.
async function finishReadingHistory(owner: LiteratureTraceService, host: NativeHost, store: AppStore, resources: ReadingHistoryResources, key: string, initial: Input): Promise<WireResult> {
  let decided = await readingHistoryStage(owner, host, key, initial); owner.available();
  if (decided.decision.kind === 'debugIdentity') {
    let input; try {input = await capture(store, resources, {kind: 'debug', turnId: decided.decision.turnId});} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; return {Err: sourceWire(cause, key, decided.origin)};}
    decided = await readingHistoryStage(owner, host, key, input); owner.available();
  }
  switch (decided.decision.kind) {
    case 'list': return {Ok: writeShape({kind: 'array', item: PaperAiReadingSessionSummarySerde.shape}, decided.decision.sessions)};
    case 'session': return {Ok: writeShape(PaperAiReadingSessionDetailSerde.shape, decided.decision.session)};
    case 'debugRecord': return {Ok: writeShape(PaperAiReadingTurnDebugDataSerde.shape, decided.decision.data)};
    case 'archive': try {return {Ok: await archive(store, resources, decided.decision.sessionId)};} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; return {Err: sourceWire(cause, key, decided.origin)};}
    case 'rejected': {const error = LiteratureTraceService.error('invalid_input', decided.decision.message).package(key); error.instanceId = decided.origin.instanceId; error.requestId = decided.origin.nativeRequestId; return {Err: nativeWire(error)};}
    default: throw host.error('plugin_host_response_mismatch', '旧阅读历史阶段种类不匹配。');
  }
}
export async function readingHistoryStage(owner: LiteratureTraceService, host: NativeHost, key: string, input: Input): Promise<DecidedHistory> {
  owner.available(); const expected = structuredClone(input); owner.available(); const before = host.requestIdentity(); let output;
  try {try {output = await host.catalogCall({kind: 'projectReadingHistory', input}, 60_000, owner.stopped.signal);} catch (cause) {if (owner.stopped.signal.aborted) throw LiteratureTraceService.error('plugin_host_stopping', '应用正在关闭旧阅读历史操作。'); throw cause;}}
  catch (cause) {if (!(cause instanceof NativeHostError)) throw cause; const identity = host.requestIdentity(); if (identity !== null && !isDeepStrictEqual(before, identity)) {cause.instanceId = identity[0]; cause.requestId = identity[1];} else cause.requestId = null; throw cause;}
  if (output.kind !== 'readingHistory') throw host.error('plugin_host_response_mismatch', '旧阅读历史结果种类不匹配。');
  if (!isDeepStrictEqual(output.input, expected) || !decisionMatches(output.input, output.decision)) throw host.error('plugin_host_response_mismatch', '旧阅读历史结果与本次输入不匹配。');
  const identity = host.requestIdentity(); if (identity === null) throw host.error('plugin_host_response_mismatch', '旧阅读历史结果缺少本次身份。'); return {input: output.input, decision: output.decision, origin: {packageKey: key, instanceId: identity[0], nativeRequestId: identity[1]}};
}
function decisionMatches(input: Input, decision: Decision): boolean {
  if (decision.kind === 'rejected') return true;
  if (input.kind === 'list' && decision.kind === 'list') return input.rows.length === decision.sessions.length && input.rows.every((row, index) => row.id === decision.sessions[index]?.id && row.paperId === decision.sessions[index]?.paperId);
  if (input.kind === 'session' && input.summary !== null && decision.kind === 'session') return input.summary.id === decision.session.summary.id && input.summary.paperId === decision.session.summary.paperId && input.turns.length === decision.session.turns.length && input.turns.every((row, index) => row.id === decision.session.turns[index]?.id && row.sessionId === decision.session.turns[index]?.sessionId);
  if (input.kind === 'debugRecord' && input.row !== null && decision.kind === 'debugRecord') return input.row.turnId === decision.data.turnId;
  if (input.kind === 'bootstrapSources' && (decision.kind === 'historyRequired' || decision.kind === 'bootstrap') || input.kind === 'bootstrapHistory' && decision.kind === 'bootstrap' || input.kind === 'bootstrapSnapshot' && decision.kind === 'bootstrap') return true;
  if (input.kind === 'debugIdentity' && decision.kind === 'debugIdentity') return trim(input.turnId) === decision.turnId;
  if (input.kind === 'archive' && decision.kind === 'archive') return trim(input.sessionId) === decision.sessionId;
  if (input.kind === 'bootstrapHistory' && input.workflow !== null && decision.kind === 'snapshotRequired') return input.workflow.contextSnapshotId === decision.contextSnapshotId; return false;
}
function trim(value: string): string {return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');}
async function capture(store: AppStore, resources: ReadingHistoryResources, request: Request): Promise<Input> {
  const task = new OwnedTask(async () => {let db; try {db = await store.connection();} catch (cause) {return {Err: sourceFailure(AiError.fromStorage(cause))} as const;}
    try {try {return {Ok: await history.capture(db.raw, resources, request)} as const;} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; return {Err: cause} as const;}} finally {await db.close();}
  }); let result; try {result = await task.take();} catch {throw workerFailure(false);} if ('Err' in result) throw result.Err; return result.Ok;
}
async function archive(store: AppStore, resources: ReadingHistoryResources, id: string): Promise<boolean> {
  const task = new OwnedTask(async () => {let guard; try {guard = await store.connection();} catch (cause) {return {Err: sourceFailure(AiError.fromStorage(cause))} as const;}
    try {return await guarded(guard, async db => {
      let result: SerdeResult<boolean, BoundaryFailure<AiError>>; try {result = {Ok: await history.archive(db, resources, id)};} catch (cause) {if (!(cause instanceof BoundaryFailure)) throw cause; result = {Err: cause};}
      const unknown = db.inTransaction; if (unknown) {const error = 'Err' in result ? result.Err : sourceFailure(new AiError('TemporaryUnavailable')); error.outcome = 'unknown'; result = {Err: error};} return {value: result, unknown};
    });} finally {await guard.close();}
  }); let result; try {result = await task.take();} catch {throw workerFailure(true);} if ('Err' in result) throw result.Err; return result.Ok;
}
