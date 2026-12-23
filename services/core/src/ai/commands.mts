// Original core/ai/commands.rs, Workbench c54f796. Desktop command state is passed explicitly.
import type { AppHandle } from '../runtime/app-handle.mts';
import type { AppStore } from '../storage/app-store.mts';
import type { AgentModelResolver } from '../agent/model.mts';
import type { JsonCredentialStore } from './credential.mts';
import type { AiRunManager } from './index.mts';
import type { CodexAppServerManager } from './codex-app-server.mts';
import type { AiTaskSpecDraft, AiRun, LlmProviderConfigDraft, LlmModelRouteDraft } from './model.mts';
import * as llm from './llm-configuration.mts';
import * as runs from './run-repository.mts';
import { RunHistoryReader } from './run-history.mts';
import { insertPluginAiRunGuarded, previewPluginAiTask } from './plugin-task-admission.mts';
import { aiTaskRegistry } from './task-registry.mts';
import * as states from './run-state-repository.mts';
import { enrichModels, providerLimitsCachePath } from './model-metadata.mts';
import {
  fetchProviderModelsWithCache,
  invalidateProviderModelCatalogCache,
  resolveProviderModelCatalogCacheDir,
} from './provider/model-catalog-cache.mts';
import { AiError, AiCommandError } from './error.mts';

async function command<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (cause) {
    throw cause instanceof AiCommandError ? cause : AiCommandError.from(cause);
  }
}

export function getLlmConfiguration(store: AppStore, credentials: JsonCredentialStore) {
  return command(() => store.query(db => llm.getConfiguration(db, credentials)));
}

export function saveLlmProviderConfig(store: AppStore, credentials: JsonCredentialStore, draft: LlmProviderConfigDraft) {
  return command(async () => {
    const saved = await store.query(db => llm.saveProvider(db, credentials, draft));
    await invalidateProviderModelCatalogCache(draft.providerId);
    return saved;
  });
}

export function saveLlmModelRoutes(store: AppStore, credentials: JsonCredentialStore, drafts: readonly LlmModelRouteDraft[]) {
  return command(() => store.query(db => llm.saveRoutes(db, credentials, drafts)));
}

export function fetchLlmProviderModels(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, providerId: string, models: AgentModelResolver, refresh: boolean | null) {
  return command(async () => {
    const authMode = await store.clone().blocking(local => local.query(async db => {
      const entry = llm.catalog().providers.find(provider => provider.id === providerId);
      if (entry === undefined) {
        throw new AiError('InvalidInput', '未知 LLM Provider');
      }
      const stored = (await llm.loadStoredProviders(db)).get(providerId);
      return llm.resolveProviderTransportSpec(entry, stored?.authMode ?? null, stored?.protocol ?? null).authMode;
    }));
    if (authMode === 'chatgpt-login')
      return models.chatgptModels(refresh ?? false);
    const [provider, credential] = await store.clone().blocking(local => local.query(db => llm.providerForModelFetch(db, credentials.clone(), providerId)));
    const result = await fetchProviderModelsWithCache({
      cacheDir: resolveProviderModelCatalogCacheDir(app),
      provider,
      credential,
      refresh: refresh ?? false,
      fetcher: () => llm.fetchModels(provider, credential, {
        providerLimitsCacheFile: providerLimitsCachePath(app),
      }),
    });
    return enrichModels(app, result);
  });
}

export function getChatgptAccountStatus(codex: CodexAppServerManager) {
  return command(async () => {
    try {
      return await codex.accountStatus();
    } catch (cause) {
      if (cause instanceof AiError && (cause.kind === 'InvalidInput' || cause.kind === 'TemporaryUnavailable')) {
        return {
          runtimeAvailable: false,
          configured: false,
          authType: '',
          email: null,
          planType: null,
        };
      }
      throw cause;
    }
  });
}

export function startChatgptLogin(codex: CodexAppServerManager) {
  return command(() => codex.startLogin());
}

export function cancelChatgptLogin(codex: CodexAppServerManager, loginId: string) {
  return command(async () => {
    await codex.cancelLogin(loginId);
    return true;
  });
}

export function logoutChatgpt(codex: CodexAppServerManager, models: AgentModelResolver) {
  return command(async () => {
    await codex.logout();
    await models.invalidateChatgptModels();
    return true;
  });
}

export function setAiCredential(credentials: JsonCredentialStore, providerId: string, apiKey: string) {
  return command(async () => {
    const summary = await credentials.set(providerId, apiKey);
    await invalidateProviderModelCatalogCache(providerId);
    return summary;
  });
}

export function deleteAiCredential(credentials: JsonCredentialStore, providerId: string) {
  return command(async () => {
    const summary = await credentials.delete(providerId);
    await invalidateProviderModelCatalogCache(providerId);
    return summary;
  });
}

function isPluginProvidedAiTask(store: AppStore, kind: string): boolean {
  return typeof store.aiTasks === 'function' && (store.aiTasks()?.has(kind) ?? false) && !aiTaskRegistry.has(kind);
}

export function previewAiTask(store: AppStore, credentials: JsonCredentialStore, draft: AiTaskSpecDraft) {
  return command(async () => {
    if (isPluginProvidedAiTask(store, draft.taskKind)) {
      return store.clone().blocking(local => local.query(db => previewPluginAiTask(db, credentials.clone(), draft)));
    }
    return store.clone().blocking(local => local.query(db => runs.previewTask(db, credentials.clone(), draft)));
  });
}

export function startAiRun(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, manager: AiRunManager, draft: AiTaskSpecDraft) {
  return command(async () => {
    if (!isSupportedAiTask(draft.taskKind, store)) {
      throw new AiError('InvalidInput', '当前里程碑尚不支持执行该 AI 任务');
    }
    if (isPluginProvidedAiTask(store, draft.taskKind)) {
      const run = await store.clone().blocking(async (local) => {
        await using db = await local.connection();
        return insertPluginAiRunGuarded(db, credentials.clone(), draft);
      });
      return registerAndSpawn(app, store.clone(), credentials.clone(), manager.clone(), run);
    }
    const run = await store.clone().blocking(async (local) => {
      await using db = await local.connection();
      return runs.insertRunGuarded(db, credentials.clone(), draft, null);
    });
    return registerAndSpawn(app, store.clone(), credentials.clone(), manager.clone(), run);
  });
}

export async function registerAndSpawn(app: AppHandle, store: AppStore, credentials: JsonCredentialStore, manager: AiRunManager, run: AiRun): Promise<AiRun> {
  let signal;
  try {
    signal = await manager.register(run.id);
  } catch (cause) {
    const error = cause as AiError;
    await store.clone().blocking(async (local) => {
      await using db = await local.connection();
      await states.finishRunGuarded(db, run.id, 'failed', error.code(), '该 AI 运行已启动或运行 ID 无效', null);
    });
    throw error;
  }
  manager.spawn(app, store, credentials, run, signal);
  return run;
}

export function isSupportedAiTask(kind: string, store?: AppStore): boolean {
  return kind === 'provider_diagnostic' || aiTaskRegistry.has(kind) || (typeof store?.aiTasks === 'function' ? (store.aiTasks()?.has(kind) ?? false) : false);
}

export function getAiRun(store: AppStore, manager: AiRunManager, runId: string) {
  return command(async () => {
    const error = manager.terminalUnknown(runId);
    if (error)
      throw error;
    return store.query(db => runs.getRun(db, runId));
  });
}

export function getLatestAiRun(store: AppStore, taskKind: string, scopeObjectId: string) {
  return command(async () => {
    const kind = taskKind.trim(), parent = scopeObjectId.trim();
    if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u.test(kind) || parent.length === 0) {
      throw new AiError('InvalidInput', '任务类型或对象标识无效');
    }
    return store.query(db => new RunHistoryReader(db).latestForParent(kind, parent));
  });
}

export function cancelAiRun(store: AppStore, manager: AiRunManager, runId: string) {
  return command(async () => {
    const requested = await store.query(db => states.requestCancel(db, runId));
    const signaled = await manager.cancel(runId);
    return requested || signaled;
  });
}
