// Original literature_hbs/failure.rs, Workbench c54f796.
import {BoundaryFailure, type HbsOutcome} from '../../hbs-storage/boundary.mts';
import {NativeHostError, NativeProfile} from '../native/index.mts';
import {safeMessage} from './native-message.mts';
import type {NativeFailure} from './failure.wire.mts';
export {NativeFailureSerde} from './failure.wire.mts';
export type {NativeFailure} from './failure.wire.mts';
type Mutable<T> = {-readonly [K in keyof T]: T[K]};
function empty(kind: string, phase: string, outcome: HbsOutcome, code: string): Mutable<NativeFailure> {
  return {kind, phase, outcome, pluginId: 'literature_library', code, packageKey: null,
    instanceId: null, nativeRequestId: null, operationId: null, exitCode: null, signal: null,
    dataError: null, databaseError: null, rollbackError: null, terminationError: null};
}
export class HbsOperationError extends Error {
  private constructor(readonly value: {kind: 'boundary'; boundary: BoundaryFailure} | {kind: 'native'; error: NativeHostError; phase: string; outcome: HbsOutcome}) {super(value.kind === 'boundary' ? value.boundary.failure.error : value.error.message); this.name = 'HbsOperationError';}
  static boundary(boundary: BoundaryFailure): HbsOperationError {return new HbsOperationError({kind: 'boundary', boundary});}
  static Boundary(boundary: BoundaryFailure): HbsOperationError {return this.boundary(boundary);}
  static native(error: NativeHostError, phase: string, outcome: HbsOutcome): HbsOperationError {return new HbsOperationError({kind: 'native', error, phase, outcome});}
  static unknown(): HbsOperationError {return this.native(NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'structured_hbs_worker_unsettled', '结构化 HBS 操作未确认结算，禁止自动重放。'), 'execution', 'unknown');}
  intoWire(): [string, NativeFailure | null] {
    if (this.value.kind === 'native') {
      const {error, phase, outcome} = this.value, cause = safeMessage(error.message);
      const diagnostic = empty('technical', phase, outcome, error.code);
      Object.assign(diagnostic, {packageKey: error.packageKey, instanceId: error.instanceId, nativeRequestId: error.requestId,
        operationId: error.operationId, exitCode: error.exitCode, signal: error.signal, dataError: error.dataError,
        terminationError: error.terminationError});
      return [cause === null ? `MODEL_STORAGE_ERROR：${diagnostic.code}；原内容与保存请求已保留。` : `MODEL_STORAGE_ERROR：${cause}`, diagnostic];
    }
    const {boundary} = this.value, {cause, error} = boundary.failure;
    if (cause.kind === 'original' && boundary.rollbackError === null && boundary.outcome !== 'unknown' && boundary.outcome !== 'committed') return [error, null];
    let diagnostic: Mutable<NativeFailure>;
    switch (cause.kind) {
      case 'original': diagnostic = empty('technical', boundary.phase, boundary.outcome, localPostcommitCause(error)?.[0] ?? 'structured_hbs_settlement_unknown'); break;
      case 'nativeRejection': diagnostic = empty('pureRejected', boundary.phase, boundary.outcome, 'invalid_input'); Object.assign(diagnostic, cause.origin); break;
      case 'sourceData': diagnostic = empty('sourceData', boundary.phase, boundary.outcome, cause.error.code); diagnostic.packageKey = cause.error.packageKey; diagnostic.dataError = cause.error; break;
      case 'sourceDatabase': diagnostic = empty('sourceData', boundary.phase, boundary.outcome, cause.error.code); diagnostic.databaseError = cause.error; break;
      case 'sourceReadUnavailable': diagnostic = empty('sourceData', boundary.phase, boundary.outcome, 'structured_hbs_source_unavailable'); break;
    }
    diagnostic.rollbackError = boundary.rollbackError;
    return [diagnostic.kind === 'pureRejected' ? error : safeBoundaryMessage(error, diagnostic.kind), diagnostic];
  }
}
function safeBoundaryMessage(original: string, kind: string): string {
  const local = localPostcommitCause(original); if (local !== null) return `MODEL_STORAGE_ERROR：${local[0]}：${local[1]}`;
  const first = original.split('：')[0]!, context = ['MODEL_INVALID_DOCUMENT', 'MODEL_INVALID_BASELINE', 'MODEL_RECOVERY_INVALID', 'MODEL_STORAGE_ERROR', 'MODEL_NOT_FOUND', 'MODEL_VERSION_CONFLICT'].includes(first) ? first : null;
  const summary = kind === 'sourceData' ? '结构化操作的数据访问失败。' : '结构化操作未能按原请求完成；请核对结算诊断。';
  return context === null ? `MODEL_STORAGE_ERROR：${summary}` : `MODEL_STORAGE_ERROR：${context}；${summary}`;
}
function localPostcommitCause(original: string): [string, string] | null {
  switch (original) {
    case 'MODEL_STORAGE_ERROR：not_found：找不到结构化资源': return ['not_found', '找不到结构化资源'];
    case 'MODEL_STORAGE_ERROR：storage_error：结构化资源存储不可用': return ['storage_error', '结构化资源存储不可用'];
    case 'MODEL_STORAGE_ERROR：invalid_input：结构化资源存储格式无效': return ['invalid_input', '结构化资源存储格式无效'];
    default: return null;
  }
}
