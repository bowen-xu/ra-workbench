// Original core/ai/run_tasks.rs. Preserve every original stage, evidence validation and candidate publication boundary.
import type { AppHandle } from '../runtime/app-handle.mts';
import type { AppStore } from '../storage/app-store.mts';
import type { JsonCredentialStore } from './credential.mts';
import type { AiProviderSettings, AiRun } from './model.mts';
import type { SequenceCounter } from './task-registry.mts';
import type { CancellationSignal } from './provider/cancellation.mts';
import type { GenerationMessage, GenerationRequest, GenerationResponse } from './provider/model.mts';
import type { AiTaskProviders, ResolvedAiTaskProvider } from './task-providers.mts';
import { generationSettings } from './llm-configuration.mts';
import { getProviderSettings } from './settings-repository.mts';
import { AiError } from './error.mts';
import { beginStage, completeStage, emitProgress, generateStage, hashText, usageTuple, validateDiagnostic, elapsedMs, now } from './run-manager.mts';
import * as state from './run-state-repository.mts';
import { stringifyJson } from './sql-values.mts';

export interface RunTaskContext {
  readonly app: AppHandle;
  readonly store: AppStore;
  readonly credentials: JsonCredentialStore;
  readonly run: AiRun;
  readonly signal: CancellationSignal;
  readonly sequence: SequenceCounter;
}

export async function executeDiagnostic(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter): Promise<void> {
  const context = {
    app,
    store,
    credentials,
    run,
    signal,
    sequence,
  };
  let previousHash: string | null = run.scopeHash;
  for (const stageKind of ['resolving_scope', 'retrieving', 'extracting_evidence']) {
    previousHash = await completePlaceholderStage(context, stageKind, previousHash);
  }
  const settings = await loadSettings(store, credentials, run.providerId, run.modelId);
  const request = requestFor(run, settings, [
    {
      role: 'system',
      content: 'Return only a JSON diagnostic object. Do not use tools.',
    },
    {
      role: 'user',
      content: 'Return {"kind":"provider_diagnostic_v1","ok":true}. This request contains no research content.',
    },
  ]);
  const response = await generate(context, settings, previousHash, request);
  const outputHash = hashText(response.content);
  const started = now();
  const stage = await beginStage(store, run.id, 'validating', outputHash);
  try {
    validateDiagnostic(response.content);
  } catch (cause) {
    const error = asAi(cause);
    await failTaskStage(store, stage, error, started);
    throw error;
  }
  await completeStage(store, stage, hashText(`validated:${outputHash}`), null, started);
  emitProgress(app, run.id, sequence);
  await finishRun(store, run, 'partial', 'candidate_pipeline_pending', 'provider 与运行骨架验证完成；该诊断不产生研究候选', usageTuple(response.usage));
}

export async function executeProvidedAiTask(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, signal: CancellationSignal, sequence: SequenceCounter, providers: AiTaskProviders, provider: ResolvedAiTaskProvider): Promise<void> {
  const context = {
    app,
    store,
    credentials,
    run,
    signal,
    sequence,
  };
  const prepareStarted = now();
  const prepareStage = await beginStage(store, run.id, provider.stages.prepare, run.scopeHash);
  if (signal.isCancelled()) {
    const error = new AiError('Canceled');
    await failTaskStage(store, prepareStage, error, prepareStarted);
    throw error;
  }
  let prompt;
  try {
    prompt = await providers.prepare(run, signal);
  } catch (cause) {
    const error = asAi(cause);
    await failTaskStage(store, prepareStage, error, prepareStarted);
    throw error;
  }
  const preparedHash = prompt.inputHash ?? hashText(stringifyJson(prompt.messages.map(message => ({ role: message.role, content: message.content }))));
  await completeStage(store, prepareStage, preparedHash, null, prepareStarted);
  emitProgress(app, run.id, sequence);
  const settings = await loadSettings(store, credentials, run.providerId, run.modelId);
  const request = requestFor(run, settings, prompt.messages);
  const response = await generate(context, settings, preparedHash, request);
  const responseHash = hashText(response.content);
  const commitStarted = now();
  const commitStage = await beginStage(store, run.id, provider.stages.commit, responseHash);
  if (signal.isCancelled()) {
    const error = new AiError('Canceled');
    await failTaskStage(store, commitStage, error, commitStarted);
    throw error;
  }
  let committed;
  try {
    committed = await providers.commit(run, response, preparedHash, responseHash, signal);
  } catch (cause) {
    const error = asAi(cause);
    await failTaskStage(store, commitStage, error, commitStarted);
    throw error;
  }
  await completeStage(store, commitStage, committed.outputHash ?? responseHash, null, commitStarted);
  emitProgress(app, run.id, sequence);
  await finishRun(store, run, committed.status, committed.errorCode, committed.errorMessage, usageTuple(response.usage));
}

export async function completePlaceholderStage(context: RunTaskContext, stageKind: string, inputHash: string | null): Promise<string> {
  const started = now();
  const stageId = await beginStage(context.store, context.run.id, stageKind, inputHash);
  if (context.signal.isCancelled()) {
    const error = new AiError('Canceled');
    await failTaskStage(context.store, stageId, error, started);
    throw error;
  }
  const outputHash = hashText(`${context.run.scopeHash}:${stageKind}`);
  await completeStage(context.store, stageId, outputHash, null, started);
  emitProgress(context.app, context.run.id, context.sequence);
  return outputHash;
}

export function loadSettings(store: AppStore, credentials: JsonCredentialStore, providerId: string, modelId: string): Promise<AiProviderSettings> {
  return store.query(db => providerId === 'fixture-generation' ? getProviderSettings(db, credentials, providerId) : generationSettings(db, credentials, providerId, modelId));
}

export function generate(context: RunTaskContext, settings: AiProviderSettings, inputHash: string | null, request: GenerationRequest): Promise<GenerationResponse> {
  return generateStage({
    app: context.app,
    store: context.store,
    credentials: context.credentials,
    providerId: settings.providerId,
    baseUrl: settings.baseUrl,
    reasoningEffort: context.run.reasoningEffort,
    runId: context.run.id,
    signal: context.signal,
    sequence: context.sequence,
  }, inputHash, request);
}

export function requestFor(run: AiRun, settings: AiProviderSettings, messages: readonly GenerationMessage[]): GenerationRequest {
  if (run.maxOutputTokens < 0n || run.maxOutputTokens > 4294967295n) {
    throw new AiError('InvalidInput', '输出预算无效');
  }
  if (run.timeoutMs < 0n || run.timeoutMs > 18446744073709551615n) {
    throw new AiError('InvalidInput', '超时设置无效');
  }
  return {
    modelId: run.modelId,
    messages,
    maxOutputTokens: Number(run.maxOutputTokens),
    thinkingMode: settings.thinkingMode === 'enabled' ? 'enabled' : 'disabled',
    responseFormat: 'jsonObject',
    timeoutMs: run.timeoutMs,
  };
}

export async function failTaskStage(store: AppStore, stageId: string, error: AiError, started: bigint): Promise<void> {
  if (error.kind === 'GenerationStorageUnknown' || error.kind === 'RunTerminalUnknown') {
    return;
  }
  await store.query(db => state.failStage(db, stageId, error.code(), error.userMessage(), elapsedMs(started)));
}

export async function finishRun(store: AppStore, run: AiRun, status: string, errorCode: string | null, errorMessage: string | null, usage: readonly [bigint, bigint, bigint, bigint]): Promise<void> {
  await store.blocking(async (owner) => {
    await using guard = await owner.connection();
    await state.finishRunGuarded(guard, run.id, status, errorCode, errorMessage, usage);
  });
}

function asAi(cause: unknown): AiError {
  return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
}
