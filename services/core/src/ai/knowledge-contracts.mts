// Original core/ai/knowledge_contracts.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {StorageError} from '../storage/error.mts';
import {NativeHostError, NativeProfile} from '../runtime-plugins/native/index.mts';
import {VectorError} from '../semantic-engine/error.mts';
import {AiError, AiCommandError} from './error.mts';
export type SemanticIndexErrorKind = 'InvalidInput' | 'EngineLoad' | 'EngineAbiMismatch' | 'EngineProtocol' | 'EngineOperation' | 'Database' | 'Storage' | 'WorkerUnavailable' | 'Canceled' | 'Provider';
export class SemanticIndexError extends Error {
  constructor(readonly kind: SemanticIndexErrorKind, readonly detail: string | Error = '') {
    const text = String(detail instanceof Error ? detail.message : detail);
    super(kind === 'InvalidInput' ? `语义向量索引输入无效：${text}` : kind === 'EngineLoad' ? `必需的语义引擎动态库无法加载：${text}`
      : kind === 'EngineAbiMismatch' ? '语义引擎 ABI 不兼容' : kind === 'EngineProtocol' ? `语义引擎协议响应无效：${text}` : kind === 'EngineOperation' ? `语义引擎操作失败：${text}`
      : kind === 'Database' ? '语义向量索引控制平面数据库操作失败' : kind === 'Storage' ? '语义向量索引本地存储不可用'
      : kind === 'WorkerUnavailable' ? '语义向量索引后台任务不可用' : kind === 'Canceled' ? '语义向量任务已取消' : `embedding provider 调用失败：${text}`, detail instanceof Error ? {cause: detail} : undefined);
    this.name = 'SemanticIndexError';
  }
  static fromVector(error: unknown): SemanticIndexError {if (!(error instanceof VectorError)) throw error;return new SemanticIndexError(error.kind, error.detail);}
  static fromDatabase(error: unknown): SemanticIndexError {if (!(error instanceof Error)) throw error; return new SemanticIndexError('Database', error);}
  static fromStorage(error: unknown): SemanticIndexError {if (!(error instanceof StorageError)) throw error; return new SemanticIndexError('Storage', error);}
  override toString(): string {return this.message;}
}
export type KnowledgeErrorKind = 'Storage' | 'Database' | 'SemanticIndex' | 'InvalidInput' | 'NotFound' | 'RevisionConflict';
export class KnowledgeError extends Error {
  readonly currentRevision: bigint | null;
  constructor(readonly kind: KnowledgeErrorKind, readonly detail: string | Error | bigint = '') {
    super(kind === 'Storage' ? (detail instanceof Error ? detail.message : String(detail)) : kind === 'Database' ? `知识数据库操作失败：${String(detail instanceof Error ? detail.message : detail)}`
      : kind === 'SemanticIndex' ? '语义索引控制状态保存失败' : kind === 'InvalidInput' ? String(detail) : kind === 'NotFound' ? '找不到研究对象或来源锚点' : `对象版本冲突；当前版本为 ${String(detail)}`,
    detail instanceof Error ? {cause: detail} : undefined);
    this.name = 'KnowledgeError'; this.currentRevision = kind === 'RevisionConflict' && typeof detail === 'bigint' ? detail : null;
  }
  get databaseError(): Error | undefined {return this.kind === 'Database' && this.detail instanceof Error ? this.detail : undefined;}
  static fromStorage(error: unknown): KnowledgeError {if (!(error instanceof StorageError)) throw error; return new KnowledgeError('Storage', error);}
  static fromDatabase(error: unknown): KnowledgeError {if (!(error instanceof Error)) throw error; return new KnowledgeError('Database', error);}
  static fromSemanticIndex(error: unknown): KnowledgeError {if (!(error instanceof SemanticIndexError)) throw error;return new KnowledgeError('SemanticIndex', error);}
  override toString(): string {return this.message;}
}
export interface ConceptRetrievalContext {readonly traceId: string; readonly contextText: string}
export type ConceptRetrievalErrorKind = 'InvalidInput' | 'NotFound' | 'Expired' | 'QueryMismatch' | 'AlreadyConsumed' | 'Database' | 'Storage' | 'SemanticIndex' | 'Provider' | 'WorkerUnavailable' | 'Canceled';
export class ConceptRetrievalError extends Error {
  constructor(readonly kind: ConceptRetrievalErrorKind, readonly detail: string | Error = '') {
    const messages: Record<Exclude<ConceptRetrievalErrorKind, 'InvalidInput'>, string> = {NotFound: '找不到概念网络检索预览', Expired: '概念网络检索预览已过期，请重新预览',
      QueryMismatch: '概念网络检索预览与当前问题不匹配', AlreadyConsumed: '概念网络检索预览已经被使用', Database: '概念网络数据库操作失败', Storage: '概念网络本地存储不可用',
      SemanticIndex: '概念语义索引不可用', Provider: '查询 embedding provider 暂时不可用', WorkerUnavailable: '概念网络检索后台任务不可用', Canceled: '概念网络检索已取消'};
    super(kind === 'InvalidInput' ? String(detail) : messages[kind], detail instanceof Error ? {cause: detail} : undefined); this.name = 'ConceptRetrievalError';
  }
  override toString(): string {return this.message;}
}
export class KnowledgeCommandError extends Error {
  private constructor(readonly code: string, message: string, readonly currentRevision: bigint | null) {super(message); this.name = 'KnowledgeCommandError';}
  static from(error: unknown): KnowledgeCommandError {if (!(error instanceof KnowledgeError || error instanceof StorageError)) throw error;
    if (error instanceof StorageError && error.kind === 'QueryWorker') return new KnowledgeCommandError('db_query_worker_failed', `阅读记录查询工作线程失败：${String(error.cause)}`, null);
    const value = error instanceof StorageError ? KnowledgeError.fromStorage(error) : error;
    const storage = ['Storage', 'Database', 'SemanticIndex'].includes(value.kind);
    return new KnowledgeCommandError(storage ? 'storage_error' : value.kind === 'NotFound' ? 'not_found' : value.kind === 'RevisionConflict' ? 'revision_conflict' : 'invalid_input',
      storage ? '知识数据保存失败，请重试；若持续失败请检查本地存储状态' : value.message, value.currentRevision);
  }
  intoNative(): NativeHostError {const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, this.code, this.message); error.currentRevision = this.currentRevision; return error;}
  toJSON(): Readonly<Record<string, JsonValue>> {return {code: this.code, message: this.message, ...(this.currentRevision === null ? {} : {currentRevision: this.currentRevision})};}
}
export class CaptureTechnicalError {
  private constructor(readonly error: AiCommandError, readonly currentRevision: bigint | null) {}
  static from(error: unknown): CaptureTechnicalError {if (!(error instanceof AiError)) throw error;
    const detail = typeof error.detail === 'object' && error.detail !== null && 'failure' in error.detail ? error.detail.failure : undefined;
    return new CaptureTechnicalError(AiCommandError.from(error), error.kind === 'NativeWorkflow' ? detail?.currentRevision ?? null : null);
  }
  toJSON(): Readonly<Record<string, JsonValue>> {return {...this.error.toJSON(), ...(this.currentRevision === null ? {} : {currentRevision: this.currentRevision})};}
}
export type CaptureCommandError = KnowledgeCommandError | CaptureTechnicalError;
export const CaptureCommandError = {from(error: unknown): CaptureCommandError {if (!(error instanceof AiError)) throw error;
  return error.kind === 'Knowledge' ? KnowledgeCommandError.from(error.knowledgeError as KnowledgeError) : CaptureTechnicalError.from(error);
}};
export type KnowledgeRouteError = NativeHostError;
export const KnowledgeRouteError = {from(error: unknown): KnowledgeRouteError {if (!(error instanceof NativeHostError)) throw error; return error;}};
