// Original core/ai/run_manager.rs. Original shared Agent admission and retry policy remain authoritative.
import { createHash } from 'node:crypto';
import { normalizeUuid } from '@research-assistant/agent-core/conversation';
import { ModelError } from '@research-assistant/agent-core/model';
import { decideRetry, type RetryPolicy } from '@research-assistant/agent-core/resilience';
import type { AppHandle } from '../runtime/app-handle.mts';
import type { AppStore } from '../storage/app-store.mts';
import { AgentHost, AgentModelResolver } from '../agent/model.mts';
import { AgentSessionService } from '../agent/service.mts';
import * as bindings from '../agent/repository/legacy-ai-runs.mts';
import type { JsonCredentialStore } from './credential.mts';
import type { AiProviderSettings, AiProviderTestResult, AiRun } from './model.mts';
import type { SequenceCounter } from './task-registry.mts';
import { AiError } from './error.mts';
import { CancellationSignal, FixtureGenerationProvider, QwenEmbeddingProvider, SharedResponsesGenerationProvider } from './provider/index.mts';
import { ProviderError, ProviderErrorKind, type GenerationRequest, type GenerationResponse, type ProviderUsage } from './provider/model.mts';
import * as state from './run-state-repository.mts';
import { executeDiagnostic, executeProvidedAiTask } from './run-tasks.mts';
import { usesSharedAgentCompatibility } from './run-repository.mts';
import { callPreparedText, callPreparedTextSubmission, mapModelError } from './shared-model-transport.mts';
import { providerInput, providerError as sharedProviderError } from './shared-responses.mts';
import { parseJson, field, text, type SqlRow } from './sql-values.mts';
import { OwnedDelay, withTimeout } from './owned-call.mts';
import { aiTaskRegistry, type AiTaskRegistry } from './task-registry.mts';
import { failStage } from './run-manager/lifecycle.mts';

export { AiRunManager } from './run-manager/lifecycle.mts';
const I64_MAX = (1n << 63n) - 1n, U64_MAX = (1n << 64n) - 1n;
export const now = (): bigint => process.hrtime.bigint();

async function testGenerationProvider(settings: AiProviderSettings, credentials: JsonCredentialStore, models: AgentModelResolver): Promise<AiProviderTestResult> {
  if (settings.timeoutMs < 0n || settings.timeoutMs > U64_MAX) {
    throw new AiError('InvalidInput', '超时设置无效');
  }
  const request: GenerationRequest = {
    modelId: settings.modelId,
    messages: [{
        role: 'user',
        content: 'Return only {"kind":"provider_diagnostic_v1","ok":true}. No research content is included.',
      }],
    maxOutputTokens: 64,
    thinkingMode: 'disabled',
    responseFormat: 'jsonObject',
    timeoutMs: settings.timeoutMs,
  };
  let response: GenerationResponse;
  try {
    response = await generateOnce(settings.providerId, settings.baseUrl, credentials, models, null, request, new CancellationSignal());
  } catch (cause) {
    throw providerError(cause as ProviderError);
  }
  validateDiagnostic(response.content);
  return {
    providerId: settings.providerId,
    modelId: response.modelId,
    reachable: true,
    message: '连通性验证通过；测试未包含文献或笔记内容',
  };
}

async function testEmbeddingProvider(settings: AiProviderSettings, credentials: JsonCredentialStore): Promise<AiProviderTestResult> {
  if (settings.providerId !== 'qwen-embedding') {
    throw new AiError('InvalidInput', '未知 embedding provider');
  }
  const provider = new QwenEmbeddingProvider(settings.baseUrl, await credentials.resolve(settings.providerId));
  let response;
  if (settings.timeoutMs < 0n || settings.timeoutMs > U64_MAX) {
    throw new AiError('InvalidInput', '超时设置无效');
  }
  try {
    response = await provider.embed({
      modelId: settings.modelId,
      inputs: ['provider connectivity check; no research content'],
      dimension: 64n,
      timeoutMs: settings.timeoutMs,
    }, new CancellationSignal());
  } catch (cause) {
    throw providerError(cause as ProviderError);
  }
  return {
    providerId: settings.providerId,
    modelId: response.modelId,
    reachable: true,
    message: '连通性验证通过；测试未包含文献、概念或笔记内容',
  };
}

export async function testProviderConnection(settings: AiProviderSettings, credentials: JsonCredentialStore, models: AgentModelResolver): Promise<AiProviderTestResult> {
  if (!settings.enabled)
    throw new AiError('InvalidInput', '请先启用并保存 provider');
  if (settings.providerKind === 'embedding') {
    return testEmbeddingProvider(settings, credentials);
  }
  if (settings.providerKind !== 'generation') {
    throw new AiError('InvalidInput', '未知 provider 类型');
  }
  return testGenerationProvider(settings, credentials, models);
}
aiTaskRegistry.register({
  taskKind: 'provider_diagnostic',
  usesSharedAgentCompatibility: false,
  execute: executeDiagnostic,
});

export async function executeRun(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter, registry: AiTaskRegistry = aiTaskRegistry): Promise<void> {
  const registration = registry.get(run.taskKind);
  if (registration !== undefined) {
    return registration.execute(app, store, credentials, run, signal, sequence);
  }
  const aiTasks = typeof store.aiTasks === 'function' ? store.aiTasks() : null;
  const provider = aiTasks?.provider(run.taskKind) ?? null;
  if (aiTasks !== null && provider !== null) {
    return executeProvidedAiTask(app, store, credentials, run, signal, sequence, aiTasks, provider);
  }
  throw new AiError('InvalidInput', '当前里程碑尚不支持执行该 AI 任务');
}

export function emitProgress(app: AppHandle, runId: string, sequence: SequenceCounter): void {
  try {
    void app.emit('ai-run-progress', { runId, sequence: sequence.fetchAdd(1n) + 1n }).catch(ignoreProgressFailure);
  } catch { /* Original emit is best effort. */
    /* Original emit is best effort. */
  }
}

export function beginStage(store: AppStore, runId: string, kind: string, inputHash: string | null): Promise<string> {
  return store.query(db => state.beginStage(db, runId, kind, inputHash));
}

function toOptionalI64(value: bigint | null): bigint | null {
  return value !== null && value <= I64_MAX ? value : null;
}

export async function completeStage(store: AppStore, stageId: string, outputHash: string | null, usage: ProviderUsage | null, started: bigint): Promise<void> {
  await store.query(db => state.completeStage(db, stageId, {
    outputHash,
    inputTokens: toOptionalI64(usage?.inputTokens ?? null),
    outputTokens: toOptionalI64(usage?.outputTokens ?? null),
    durationMs: elapsedMs(started),
  }));
}

export interface GenerationStageContext {
  readonly app: AppHandle;
  readonly store: AppStore;
  readonly credentials: JsonCredentialStore;
  readonly providerId: string;
  readonly baseUrl: string;
  readonly reasoningEffort: string | null;
  readonly runId: string;
  readonly signal: CancellationSignal;
  readonly sequence: SequenceCounter;
}

export async function generateStage(context: GenerationStageContext, inputHash: string | null, request: GenerationRequest): Promise<GenerationResponse> {
  const found = await legacySharedBinding(context.store, context.runId);
  const binding = ['openai', 'deepseek'].includes(context.providerId) ? found : null;
  if (binding === null && ['openai', 'deepseek'].includes(context.providerId) && await legacyRunRequiresSharedBinding(context.store, context.runId)) {
    throw new AiError('TemporaryUnavailable');
  }
  const policy: RetryPolicy = {
    max_attempts: 2,
    base_delay_ms: 250n,
    max_delay_ms: 2000n,
  };
  for (let attempt = 0; attempt < policy.max_attempts; attempt++) {
    const started = now();
    const stageId = await beginStage(context.store, context.runId, 'generating', inputHash);
    let response: GenerationResponse;
    try {
      response = binding === null ? await generateOnce(context.providerId, context.baseUrl, context.credentials, context.app.tryState('AgentModelResolver'), context.reasoningEffort, request, context.signal)
        : await generateSharedText(context.app, context.store, context.providerId, context.reasoningEffort, request, context.signal, binding);
    } catch (cause) {
      const error = cause as ProviderError;
      await failStage(context.store, stageId, error, started);
      emitProgress(context.app, context.runId, context.sequence);
      const delay = binding === null ? legacyRetryDelay(policy, error, attempt) : null;
      if (delay !== null) {
        const waited = await context.signal.race(new OwnedDelay(delay));
        if (!waited.ok)
          throw new AiError('Canceled');
        continue;
      }
      throw providerError(error);
    }
    await completeStage(context.store, stageId, hashText(response.content), response.usage, started);
    emitProgress(context.app, context.runId, context.sequence);
    return response;
  }
  throw new AiError('TemporaryUnavailable');
}

async function legacySharedBinding(store: AppStore, runId: string): Promise<bindings.Binding | null> {
  try {
    const id = normalizeUuid(runId);
    return await store.query(db => bindings.read(db, id));
  } catch {
    return null;
  }
}

async function legacyRunRequiresSharedBinding(store: AppStore, runId: string): Promise<boolean> {
  let id: string;
  try {
    id = normalizeUuid(runId);
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  return store.query(async (db) => {
    const row = await db.get('select task_kind from ai_runs where id = ?1', [id]) as SqlRow | undefined;
    return row !== undefined && usesSharedAgentCompatibility(text(row, 'task_kind'));
  });
}

async function generateSharedText(app: AppHandle, store: AppStore, providerId: string, reasoningEffort: string | null, request: GenerationRequest, signal: CancellationSignal, binding: bindings.Binding): Promise<GenerationResponse> {
  let prepared;
  try {
    prepared = await app.state('AgentModelResolver').prepare(AgentHost.Review, {
      providerId,
      modelId: request.modelId,
      reasoningEffort,
      serviceTier: null,
    });
  } catch {
    throw new ProviderError('InvalidRequest');
  }
  const sessions = app.tryState('AgentSessionService');
  if (sessions == null)
    throw new ProviderError('TemporaryUnavailable');
  let response;
  try {
    response = await callPreparedTextSubmission(store.clone(), sessions, prepared, providerInput(request), binding.conversation_id, binding.request_id, signal);
  } catch (cause) {
    throw sharedProviderError(cause);
  }
  return {
    modelId: request.modelId,
    content: response.content,
    usage: {
      inputTokens: toU64(response.inputTokens),
      outputTokens: toU64(response.outputTokens),
      cacheHitTokens: null,
      cacheMissTokens: null,
    },
  };
}

async function generateOnce(providerId: string, _baseUrl: string, _credentials: JsonCredentialStore, models: AgentModelResolver | null, reasoningEffort: string | null, request: GenerationRequest, signal: CancellationSignal): Promise<GenerationResponse> {
  switch (providerId) {
    case 'fixture-generation': return FixtureGenerationProvider.default().generate(request, signal);
    case 'deepseek':
    case 'qwen':
    case 'gemini': {
      if (models === null)
        throw new ProviderError('InvalidRequest');
      let prepared;
      try {
        prepared = await models.prepare(AgentHost.Review, {
          providerId,
          modelId: request.modelId,
          reasoningEffort,
          serviceTier: null,
        });
      } catch {
        throw new ProviderError('InvalidRequest');
      }
      let response;
      try {
        response = await withTimeout(request.timeoutMs, child => callPreparedText(prepared, providerInput(request), true, request.maxOutputTokens, child), () => new ProviderError('Timeout'), signal);
      } catch (cause) {
        if (cause instanceof ProviderError)
          throw cause;
        throw sharedProviderError(cause);
      }
      return {
        modelId: request.modelId,
        content: response.content,
        usage: {
          inputTokens: toU64(response.inputTokens),
          outputTokens: toU64(response.outputTokens),
          cacheHitTokens: null,
          cacheMissTokens: null,
        },
      };
    }
    case 'openai':
      if (models === null)
        throw new ProviderError('InvalidRequest');
      return new SharedResponsesGenerationProvider(models, reasoningEffort).generate(request, signal);
    default: throw new ProviderError('InvalidRequest');
  }
}

export function validateDiagnostic(content: string): void {
  let value;
  try {
    value = parseJson(content);
  } catch {
    throw new AiError('InvalidInput', 'provider 返回的结构化结果无效');
  }
  if (field(value, 'kind') !== 'provider_diagnostic_v1' || field(value, 'ok') !== true) {
    throw new AiError('InvalidInput', 'provider 诊断结果不符合 schema');
  }
}

export function providerError(error: ProviderError): AiError {
  if (error.modelError !== null)
    return mapModelError(error.modelError);
  return error.kind === 'Canceled' ? new AiError('Canceled') : error.kind === 'Timeout' ? new AiError('Timeout') : new AiError('Provider', ProviderErrorKind.code(error.kind));
}

export function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function elapsedMs(started: bigint): bigint {
  const elapsed = (now() - started) / 1000000n;
  return elapsed > I64_MAX ? I64_MAX : elapsed;
}

export function legacyRetryDelay(policy: RetryPolicy, error: ProviderError, completedAttempts: number): bigint | null {
  const kind = error.kind === 'RateLimited' ? 'RateLimited' : ['TemporaryUnavailable', 'Timeout'].includes(error.kind) ? 'Unavailable' : 'InvalidRequest';
  const decision = decideRetry(policy, new ModelError(kind), completedAttempts + 1);
  if (decision.kind !== 'retry')
    return null;
  const floor = error.retryAfterMs === null ? 0n : error.retryAfterMs < policy.max_delay_ms ? error.retryAfterMs : policy.max_delay_ms;
  return decision.delay_ms > floor ? decision.delay_ms : floor;
}

function toU64(value: bigint | null): bigint | null {
  return value !== null && value >= 0n && value <= U64_MAX ? value : null;
}

export function usageTuple(usage: ProviderUsage): readonly [bigint, bigint, bigint, bigint] {
  return [
    toI64(usage.inputTokens),
    toI64(usage.outputTokens),
    toI64(usage.cacheHitTokens),
    toI64(usage.cacheMissTokens),
  ];
}

function toI64(value: bigint | null): bigint {
  if (value !== null && value > I64_MAX) {
    throw new AiError('InvalidInput', 'provider 用量超出支持范围');
  }
  return value ?? 0n;
}

function ignoreProgressFailure(): void {
  /* Original progress delivery is best effort. */
}
