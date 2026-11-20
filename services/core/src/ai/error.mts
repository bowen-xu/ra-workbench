import {ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import {readShape, defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
// Original core/ai/error.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {StorageError} from '../storage/error.mts';
import {NativeHostError, NativeHostErrorSerde} from '../runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../runtime-plugins/native/profile.mts';
import {KnowledgeError} from './knowledge-contracts.mts';
import type {GenerationStorageUnknown} from './generation-storage-failure.mts';
export type AiErrorKind = 'GenerationStorageUnknown' | 'Storage' | 'Database' | 'PluginDatabase' | 'NativeWorkflow' | 'RunCreationUnknown'
  | 'RunTerminalConflict' | 'RunTerminalUnknown' | 'Knowledge' | 'CapabilityUnavailable' | 'InvalidInput' | 'Validation' | 'CredentialMissing'
  | 'CredentialInvalid' | 'CredentialPermissions' | 'CredentialFileType' | 'CredentialIo' | 'CredentialLocation' | 'TemporaryUnavailable'
  | 'Timeout' | 'Canceled' | 'Provider' | 'ToolOutcomeDiagnostic' | 'CodexVersion' | 'Model';
export interface AiFailureDetails {
  readonly code?: string; readonly failure?: NativeHostError; readonly runId?: string; readonly phase?: string; readonly safeCause?: string;
  readonly priorCode?: string | null; readonly sqliteCode?: string | null; readonly sqliteExtendedCode?: number | null;
  readonly path?: string; readonly message?: string; readonly cause?: Error | string;
}
type Detail = string | Error | ToolOutcomeDiagnostic | AiFailureDetails | KnowledgeError | GenerationStorageUnknown;
const PROVIDER_MESSAGES: Readonly<Record<string, string>> = {
  authentication: '模型服务认证失败；请核对当前服务的登录状态、凭据和访问权限', insufficient_balance: 'provider 账户余额不足；请检查账户后重试',
  rate_limited: 'provider 请求频率受限；请稍后重试', invalid_request: 'provider 拒绝了请求参数；请检查当前模型 ID、endpoint 和任务设置',
  invalid_response: 'provider 返回了无法解析的响应；本次结果未被采用', tool_outcome_unknown: '工具执行结果尚未确认；请核对原请求，避免重复执行',
  temporary_unavailable: 'provider 暂时不可用；请稍后重试', forbidden_tool_call: 'provider 返回了当前有界任务禁止的工具调用；本次结果未被采用',
  truncated_output: 'provider 输出达到长度限制，未采用不完整结果', content_filtered: 'provider 未返回可用内容；本次结果未被采用',
};
const option = (value: unknown): string => value === undefined || value === null ? 'None' : `Some(${typeof value === 'string' ? JSON.stringify(value) : String(value)})`;
function fields(detail: Detail | undefined): AiFailureDetails {return typeof detail === 'object' && detail !== null && !(detail instanceof Error) && !(detail instanceof ToolOutcomeDiagnostic) ? detail : {};}
function display(kind: AiErrorKind, detail: Detail | undefined): string {
  const value = typeof detail === 'string' ? detail : detail instanceof Error ? detail.message : '', data = fields(detail);
  switch (kind) {
    case 'GenerationStorageUnknown': case 'Storage': case 'Knowledge': return value;
    case 'Database': case 'PluginDatabase': return 'AI 运行数据保存失败';
    case 'NativeWorkflow': return String(data.failure);
    case 'RunCreationUnknown': case 'RunTerminalUnknown': return `AI 运行${kind === 'RunCreationUnknown' ? '创建结果' : ` ${data.runId} 的终态结果`}尚未确认，请重启应用后核对原运行${kind === 'RunCreationUnknown' ? ` ${data.runId}` : ''}；阶段：${data.phase}；原因：${data.safeCause}；SQLite：${option(data.sqliteCode)} / ${option(data.sqliteExtendedCode)}；原错误码：${option(data.priorCode)}`;
    case 'RunTerminalConflict': return `AI 运行 ${typeof detail === 'string' ? detail : data.runId} 不再处于可结束状态，请核对已有终态`;
    case 'CapabilityUnavailable': return `当前构建未提供所需能力：${value}`;
    case 'InvalidInput': return value;
    case 'Validation': return `${data.path}: ${data.message}`;
    case 'CredentialMissing': return '没有配置该 provider 的本地凭据';
    case 'CredentialInvalid': return '本地凭据文件格式无效；原文件未被修改';
    case 'CredentialPermissions': return '本地凭据文件权限不安全；请限制为仅当前用户可读写';
    case 'CredentialFileType': return '本地凭据路径不是普通文件';
    case 'CredentialIo': return '本地凭据文件操作失败'; case 'CredentialLocation': return '无法定位本地凭据目录';
    case 'TemporaryUnavailable': return 'provider 暂时不可用'; case 'Timeout': return 'provider 请求超时'; case 'Canceled': return 'AI 运行已取消';
    case 'Provider': return 'provider 请求失败';
    case 'ToolOutcomeDiagnostic': return `工具执行结果尚未确认：${String(detail)}`;
    case 'CodexVersion': case 'Model': return String(data.cause);
  }
}
export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, readonly detail?: Detail) {super(display(kind, detail), detail instanceof Error ? {cause: detail} : undefined); this.name = 'AiError';}
  nativeWorkflowFailure(): NativeHostError {
    const detail = this.detail;
    if (this.kind !== 'NativeWorkflow' || typeof detail !== 'object' || detail === null
      || !('failure' in detail) || !(detail.failure instanceof NativeHostError)) throw this;
    return detail.failure;
  }
  get databaseError(): Error | undefined {return this.kind === 'Database' && this.detail instanceof Error ? this.detail : undefined;}
  get knowledgeError(): KnowledgeError | undefined {return this.kind === 'Knowledge' ? this.detail as KnowledgeError : undefined;}
  static fromDatabase(cause: unknown): AiError {if (!(cause instanceof Error)) throw cause; return new AiError('Database', cause);}
  static fromStorage(cause: unknown): AiError {if (!(cause instanceof StorageError)) throw cause; return new AiError('Storage', cause);}
  static fromKnowledge(cause: unknown): AiError {if (!(cause instanceof KnowledgeError)) throw cause; return new AiError('Knowledge', cause);}
  static fromAnalysisWorkflow(error: unknown): AiError {
    if (typeof error === 'object' && error !== null && 'kind' in error) {
      if (error.kind === 'invalidInput' && 'message' in error && typeof error.message === 'string') return new AiError('InvalidInput', error.message);
      if (error.kind === 'temporaryUnavailable') return new AiError('TemporaryUnavailable');
    }
    throw error;
  }
  static fromCandidateValidation(error: CandidateValidationError): AiError {
    return error.kind === 'invalidInput' ? new AiError('InvalidInput', error.detail) : new AiError('Validation', error.detail);
  }
  code(): string {
    switch (this.kind) {
      case 'GenerationStorageUnknown': case 'RunCreationUnknown': return 'data_operation_outcome_unknown';
      case 'NativeWorkflow': case 'CodexVersion': case 'Model': return fields(this.detail).code ?? '';
      case 'RunTerminalConflict': return 'ai_run_terminal_conflict'; case 'RunTerminalUnknown': return 'ai_run_terminal_outcome_unknown';
      case 'Storage': case 'Database': case 'PluginDatabase': return 'storage_error';
      case 'Knowledge': return ['Storage', 'Database', 'SemanticIndex'].includes(this.knowledgeError?.kind ?? '') ? 'storage_error' : 'invalid_input';
      case 'CapabilityUnavailable': return 'capability_unavailable'; case 'InvalidInput': case 'Validation': return 'invalid_input';
      case 'CredentialMissing': return 'credential_missing'; case 'CredentialInvalid': return 'credential_invalid';
      case 'CredentialPermissions': return 'credential_permissions'; case 'CredentialFileType': return 'credential_file_type';
      case 'CredentialIo': case 'CredentialLocation': return 'credential_io'; case 'TemporaryUnavailable': return 'temporary_unavailable';
      case 'Timeout': return 'timeout'; case 'Canceled': return 'canceled'; case 'Provider': return String(this.detail);
      case 'ToolOutcomeDiagnostic': return 'tool_outcome_unknown';
    }
  }
  userMessage(): string {
    const data = fields(this.detail);
    if (this.kind === 'NativeWorkflow' && data.failure !== undefined) {
      const failure = data.failure, parts = [failure.code];
      for (const [name, value] of [['package', failure.packageKey], ['instance', failure.instanceId], ['request', failure.requestId], ['operation', failure.operationId]]) if (value !== null && value !== undefined) parts.push(`${name}=${value}`);
      return `${failure.message}（${parts.join('，')}）`;
    }
    if (this.kind === 'RunCreationUnknown') {
      const parts = [`阶段：${data.phase}`, `原因：${data.safeCause}`];
      for (const [label, value] of [['原错误码', data.priorCode], ['SQLite', data.sqliteCode], ['SQLite 扩展码', data.sqliteExtendedCode]]) if (value !== null && value !== undefined) parts.push(`${label}：${value}`);
      return `AI 运行创建结果尚未确认，请重启应用后核对原运行 ${data.runId}（${parts.join('；')}）`;
    }
    if (this.kind === 'ToolOutcomeDiagnostic') return `${PROVIDER_MESSAGES.tool_outcome_unknown}（${String(this.detail)}）`;
    if (this.kind === 'CodexVersion') return String(data.cause);
    if (this.kind === 'Model') return `${new AiError('Provider', data.code).userMessage()}（${String(data.cause)}）`;
    if (this.kind === 'Storage' || this.kind === 'Database') return 'AI 运行数据保存失败，请重试；若持续失败请检查本地存储状态';
    if (this.kind === 'Knowledge' && ['Storage', 'Database', 'SemanticIndex'].includes(this.knowledgeError?.kind ?? '')) return '知识晋升失败，请重试；若持续失败请检查本地存储状态';
    if (this.kind === 'CredentialIo' || this.kind === 'CredentialLocation') return '本地凭据文件无法安全读写；原文件未被修改';
    if (this.kind === 'Provider') return PROVIDER_MESSAGES[String(this.detail)] ?? 'provider 请求失败；请检查设置或稍后重试';
    return this.message;
  }
}
function isWireObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export class AiCommandError extends Error {
  private constructor(readonly errorCode: string, message: string, private readonly details: Readonly<Record<string, JsonValue>>,
    private readonly serialization: {kind: 'native'; failure: NativeHostError | null} | {kind: 'workflow'}) {super(message); this.name = 'AiCommandError';}
  static from(error: unknown): AiCommandError {if (!(error instanceof AiError || error instanceof StorageError)) throw error;
    const value = error instanceof AiError ? error : AiError.fromStorage(error), failure = value.kind === 'NativeWorkflow' ? fields(value.detail).failure : undefined;
    return new AiCommandError(failure?.code ?? value.code(), value.userMessage(), failure === undefined ? {} : {nativeFailure: failure.toJSON()}, {kind: 'native', failure: failure ?? null});
  }
  static fromAnalysisWorkflow(input: unknown): AiCommandError {
    let value: JsonValue;
    try {value = readShape({kind: 'json'}, input) as JsonValue;} catch {value = null;}
    if (!isWireObject(value) || typeof value.code !== 'string' || typeof value.message !== 'string') {
      return AiCommandError.from(new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure: NativeHostError.forProfile(NativeProfile.NoteTraceDecision,
        'plugin_host_response_mismatch', 'Core 论文分析错误缺少规范代码或说明。')}));
    }
    const {code, message, ...details} = value; return new AiCommandError(code, message, details, {kind: 'workflow'});
  }
  code(): string {return this.errorCode;}
  toJSON(): Readonly<Record<string, JsonValue>> {return {code: this.errorCode, message: this.message, ...this.details};}
  /** Retain the original Native/AnalysisWorkflow Serialize branch and its field types. */
  toWireValue(): JsonValue {
    const fields = {code: {shape: {kind: 'string'}}, message: {shape: {kind: 'string'}}} as const;
    if (this.serialization.kind === 'native') return writeShape({kind: 'struct', denyUnknown: false, fields: {
      ...fields, nativeFailure: {shape: {kind: 'option', item: NativeHostErrorSerde.shape}, skipNone: true},
    }}, {code: this.errorCode, message: this.message, nativeFailure: this.serialization.failure});
    return writeShape({kind: 'struct', denyUnknown: false, fields: {
      ...fields, details: {shape: {kind: 'map', item: {kind: 'json'}}, flatten: true},
    }}, {code: this.errorCode, message: this.message, details: this.details});
  }
}
export const AiCommandErrorSerde = defineSerde<AiCommandError>({kind: 'custom',
  read() {throw new Error('AI command errors are serialize-only');},
  write(value) {if (!(value instanceof AiCommandError)) throw new TypeError('AI command error required'); return value.toWireValue();},
});
