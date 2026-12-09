// Original core/ai/mod.rs, Workbench c54f796. Shared owners retain their original namespaces.
export * as commands from './commands.mts';
export * as credential from './credential.mts';
export * as embedding from './embedding.mts';
export * as paper_reading_source from './paper-reading-source.mts';
export * as error from './error.mts';
export * as model from './model.mts';
export * as provider from './provider/index.mts';
export {cancelAiRun, cancelChatgptLogin, deleteAiCredential, fetchLlmProviderModels, getAiCredentialSummary, getAiRun, getChatgptAccountStatus, getLlmConfiguration, listAiCandidates, logoutChatgpt, previewAiTask, recordAiEvidenceInspection, reviseAiCandidate, saveLlmModelRoutes, saveLlmProviderConfig, setAiCredential, startAiRun, startChatgptLogin, } from './commands.mts';
export {EmbeddingAccess, EmbeddingCallError, PreparedEmbedding} from './embedding.mts';
export {AgentModelResolver} from './agent-configuration.mts';
export {CodexAppServerManager} from './codex-app-server.mts';
export {JsonCredentialStore, ProviderSecret} from './credential.mts';
export {validateBaseUrl} from './llm-configuration.mts';
export {CancellationSignal, ProviderError} from './provider/index.mts';
export {AiRunManager} from './run-manager.mts';
export {seedExistingContext as seedExistingStructuredContext} from './structured-generation.mts';
export {authorizedPages, freezeStructuredSources, frozenValue, restrictItems} from './structured-sources.mts';
import type {Connection} from '../storage/connection.mts';
import type {DatabaseGuard} from '../data-interface/index.mts';
import {StoreError} from '@research-assistant/agent-core/conversation';
import {reconcileOnStartupGuarded} from '../agent/repository/legacy-ai-runs.mts';
import {finishRunGuarded} from './run-state-repository.mts';
import type {JsonCredentialStore, ProviderSecret} from './credential.mts';
import {getProviderSettings} from './settings-repository.mts';
import {AiError} from './error.mts';
export async function reconcileLegacyRunsOnStartup(guard: DatabaseGuard): Promise<bigint> {
  try {return await reconcileOnStartupGuarded(guard);} catch (cause) {
    if (cause instanceof AiError && cause.kind === 'RunTerminalUnknown') throw new StoreError('Persistence', {diagnostic: cause.code() + ': ' + cause.userMessage()});
    throw new StoreError('Unavailable');
  }
}
export async function finishReconciledRunGuarded(guard: DatabaseGuard, runId: string, status: string): Promise<void> {
  await finishRunGuarded(guard, runId, status, 'reconciled_shared_turn', '共享 Agent 回合已完成，旧运行状态已恢复', null);
}
export interface EmbeddingProviderConfiguration {readonly baseUrl: string; readonly modelId: string; readonly timeoutMs: bigint; readonly credential: ProviderSecret}
export async function resolveEmbeddingProviderConfiguration(connection: Connection, credentials: JsonCredentialStore): Promise<EmbeddingProviderConfiguration> {
  const settings = await getProviderSettings(connection, credentials, 'qwen-embedding');
  if (!settings.enabled || settings.providerKind !== 'embedding') throw new AiError('InvalidInput', '请先启用 embedding provider');
  return {baseUrl: settings.baseUrl, modelId: settings.modelId, timeoutMs: settings.timeoutMs, credential: await credentials.resolve('qwen-embedding')};
}
