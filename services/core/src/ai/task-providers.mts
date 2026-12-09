// Selected package providers for manifest `agent.aiTasks` declarations. Each
// task kind claimed by exactly one package prepares its model prompt via its
// declared read operation and commits model output via its write operation
// outside any Core database transaction.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginAiTask} from '../plugin-data/ai-tasks.mts';
import type {PluginData} from '../plugin-data/declaration.mts';
import {PluginDeclaredError} from '../plugin-data/errors.mts';
import {AiError} from './error.mts';
import type {AiRun} from './model.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {GenerationMessage, GenerationResponse, ProviderUsage} from './provider/model.mts';

const MAX_MESSAGES = 64;
const VALID_ROLES = new Set(['system', 'user']);
const VALID_RESPONSE_FORMATS = new Set(['jsonObject']);
const VALID_TERMINAL_STATUSES = new Set(['completed', 'needs_review', 'partial']);
const HASH_HEX = /^[0-9a-f]{64}$/u;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export interface PluginAiTaskCall {
  readonly packageKey: string;
  readonly capability: string;
  readonly operation: string;
  readonly payload: JsonValue;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}

export type PluginAiTaskRunner = (call: PluginAiTaskCall) => Promise<JsonValue>;

export interface ResolvedAiTaskProvider extends PluginAiTask {
  readonly pluginId: string;
  readonly packageKey: string;
}

export interface PluginAiTaskPrompt {
  readonly messages: readonly GenerationMessage[];
  readonly inputHash: string | null;
  readonly responseFormat: 'jsonObject';
}

export interface PluginAiTaskCommitResult {
  readonly status: 'completed' | 'needs_review' | 'partial';
  readonly outputHash: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

export interface AiTaskProviderResolution {
  readonly providers: AiTaskProviders | null;
  readonly conflicts: readonly string[];
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toJsonInteger(value: bigint | null): number | string | null {
  if (value === null) return null;
  return value >= -9007199254740991n && value <= 9007199254740991n ? Number(value) : value.toString();
}

export function serializeUsageForPlugin(usage: ProviderUsage): JsonValue {
  return {
    inputTokens: toJsonInteger(usage.inputTokens),
    outputTokens: toJsonInteger(usage.outputTokens),
    cacheHitTokens: toJsonInteger(usage.cacheHitTokens),
    cacheMissTokens: toJsonInteger(usage.cacheMissTokens),
  };
}

export function serializeRunForPlugin(run: AiRun): JsonValue {
  return {
    id: run.id,
    taskKind: run.taskKind,
    status: run.status,
    providerId: run.providerId,
    modelId: run.modelId,
    reasoningEffort: run.reasoningEffort,
    pipelineVersion: run.pipelineVersion,
    promptVersion: run.promptVersion,
    outputSchemaVersion: toJsonInteger(run.outputSchemaVersion)!,
    userGoal: run.userGoal,
    scopeHash: run.scopeHash,
    inputItemCount: toJsonInteger(run.inputItemCount)!,
    maxInputTokens: toJsonInteger(run.maxInputTokens)!,
    maxOutputTokens: toJsonInteger(run.maxOutputTokens)!,
    timeoutMs: toJsonInteger(run.timeoutMs)!,
    cloudConsentVersion: run.cloudConsentVersion,
    cloudConsentedAt: run.cloudConsentedAt,
    cancelRequested: run.cancelRequested,
    scopeItems: run.scopeItems.map(item => ({
      id: item.id,
      ordinal: toJsonInteger(item.ordinal)!,
      itemKind: item.itemKind,
      objectId: item.objectId,
      parentObjectId: item.parentObjectId,
      contentSha256: item.contentSha256,
      objectRevision: toJsonInteger(item.objectRevision),
      snapshotHash: item.snapshotHash,
      createdAt: item.createdAt,
    })),
  };
}

export function parseAiTaskPrompt(raw: JsonValue): PluginAiTaskPrompt {
  if (!isObject(raw)) throw new AiError('InvalidInput', '插件 AI 任务准备结果必须是 JSON 对象');
  if (!Array.isArray(raw.messages) || raw.messages.length === 0 || raw.messages.length > MAX_MESSAGES) {
    throw new AiError('InvalidInput', '插件 AI 任务未返回有效提示消息');
  }
  const messages: GenerationMessage[] = raw.messages.map((item, index) => {
    if (!isObject(item) || typeof item.role !== 'string' || !VALID_ROLES.has(item.role)) {
      throw new AiError('InvalidInput', `插件 AI 任务消息角色无效 [${index}]`);
    }
    if (typeof item.content !== 'string' || item.content.trim() === '') {
      throw new AiError('InvalidInput', `插件 AI 任务消息内容无效 [${index}]`);
    }
    return {role: item.role as GenerationMessage['role'], content: item.content};
  });
  let inputHash: string | null = null;
  if (raw.inputHash !== undefined && raw.inputHash !== null) {
    if (typeof raw.inputHash !== 'string' || !HASH_HEX.test(raw.inputHash)) {
      throw new AiError('InvalidInput', '插件 AI 任务输入哈希格式无效');
    }
    inputHash = raw.inputHash;
  }
  let responseFormat: 'jsonObject' = 'jsonObject';
  if (raw.responseFormat !== undefined) {
    if (typeof raw.responseFormat !== 'string' || !VALID_RESPONSE_FORMATS.has(raw.responseFormat)) {
      throw new AiError('InvalidInput', '插件 AI 任务输出格式不支持');
    }
    responseFormat = raw.responseFormat as 'jsonObject';
  }
  return {messages, inputHash, responseFormat};
}

export function parseAiTaskCommitResult(raw: JsonValue): PluginAiTaskCommitResult {
  if (!isObject(raw)) throw new AiError('InvalidInput', '插件 AI 任务提交结果必须是 JSON 对象');
  const statusRaw = raw.status ?? 'completed';
  if (typeof statusRaw !== 'string' || !VALID_TERMINAL_STATUSES.has(statusRaw)) {
    throw new AiError('InvalidInput', '插件 AI 任务提交状态无效');
  }
  let outputHash: string | null = null;
  if (raw.outputHash !== undefined && raw.outputHash !== null) {
    if (typeof raw.outputHash !== 'string' || !HASH_HEX.test(raw.outputHash)) {
      throw new AiError('InvalidInput', '插件 AI 任务输出哈希格式无效');
    }
    outputHash = raw.outputHash;
  }
  const errorCode = optionalBoundedText(raw.errorCode, 128, '错误码');
  const errorMessage = optionalBoundedText(raw.errorMessage, 2000, '错误说明');
  return {
    status: statusRaw as PluginAiTaskCommitResult['status'],
    outputHash,
    errorCode,
    errorMessage,
  };
}

function optionalBoundedText(value: unknown, maxBytes: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || CONTROL.test(value) || Buffer.byteLength(value) > maxBytes) {
    throw new AiError('InvalidInput', `插件 AI 任务${label}无效`);
  }
  return value;
}

export function mapPluginTaskFailure(cause: unknown): AiError {
  if (cause instanceof AiError) return cause;
  if (cause instanceof PluginDeclaredError) {
    return new AiError('InvalidInput', cause.message.trim() === '' ? cause.code : cause.message);
  }
  if (cause instanceof Error && cause.name === 'AbortError') return new AiError('Canceled');
  return new AiError('TemporaryUnavailable');
}

export class AiTaskProviders {
  private constructor(
    private readonly providers: ReadonlyMap<string, ResolvedAiTaskProvider>,
    private readonly runOperation: PluginAiTaskRunner,
  ) {}

  static new(
    packages: readonly Pick<PluginData, 'pluginId' | 'packageKey' | 'aiTasks'>[],
    runOperation: PluginAiTaskRunner,
  ): AiTaskProviderResolution {
    const claimed = new Map<string, ResolvedAiTaskProvider | 'conflict'>();
    const conflicts: string[] = [];
    for (const data of packages) {
      for (const task of data.aiTasks ?? []) {
        const existing = claimed.get(task.kind);
        if (existing === undefined) {
          claimed.set(task.kind, {pluginId: data.pluginId, packageKey: data.packageKey, ...task});
        } else if (existing !== 'conflict' && existing.packageKey !== data.packageKey) {
          claimed.set(task.kind, 'conflict');
          conflicts.push(task.kind);
        }
      }
    }
    const resolved = new Map<string, ResolvedAiTaskProvider>();
    for (const [kind, entry] of claimed) {
      if (entry !== 'conflict') resolved.set(kind, entry);
    }
    return {
      providers: resolved.size > 0 ? new AiTaskProviders(resolved, runOperation) : null,
      conflicts: Object.freeze(conflicts),
    };
  }

  has(kind: string): boolean {
    return this.providers.has(kind);
  }

  provider(kind: string): ResolvedAiTaskProvider | null {
    return this.providers.get(kind) ?? null;
  }

  async prepare(run: AiRun, signal: CancellationSignal): Promise<PluginAiTaskPrompt> {
    const provider = this.providers.get(run.taskKind);
    if (provider === undefined) throw new AiError('InvalidInput', '当前里程碑尚不支持执行该 AI 任务');
    try {
      const raw = await this.runOperation({
        packageKey: provider.packageKey,
        capability: provider.prepare.capability,
        operation: provider.prepare.operation,
        payload: {run: serializeRunForPlugin(run)},
        signal: signal.signal,
      });
      if (signal.isCancelled()) throw new AiError('Canceled');
      return parseAiTaskPrompt(raw);
    } catch (cause) {
      if (signal.isCancelled()) throw new AiError('Canceled');
      throw mapPluginTaskFailure(cause);
    }
  }

  async commit(
    run: AiRun,
    response: GenerationResponse,
    inputHash: string | null,
    outputHash: string,
    signal: CancellationSignal,
  ): Promise<PluginAiTaskCommitResult> {
    const provider = this.providers.get(run.taskKind);
    if (provider === undefined) throw new AiError('InvalidInput', '当前里程碑尚不支持执行该 AI 任务');
    try {
      const raw = await this.runOperation({
        packageKey: provider.packageKey,
        capability: provider.commit.capability,
        operation: provider.commit.operation,
        requestId: `ai-task-commit:${run.id}`,
        payload: {
          run: serializeRunForPlugin(run),
          response: {
            modelId: response.modelId,
            content: response.content,
            usage: serializeUsageForPlugin(response.usage),
          },
          inputHash,
          outputHash,
        },
        signal: signal.signal,
      });
      if (signal.isCancelled()) throw new AiError('Canceled');
      return parseAiTaskCommitResult(raw);
    } catch (cause) {
      if (signal.isCancelled()) throw new AiError('Canceled');
      throw mapPluginTaskFailure(cause);
    }
  }
}
