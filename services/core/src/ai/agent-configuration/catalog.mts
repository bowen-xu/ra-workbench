// Original core/ai/agent_configuration/catalog.rs, Workbench c54f796.
import type { AppHandle } from '../../runtime/app-handle.mts';
import type { ChatGptCredentialSource } from '../../agent/authentication/index.mts';
import { AuthenticationError } from '../../agent/authentication/index.mts';
import { AgentModelPreparationError, type AgentModelResolver, type PreparedAgentModel } from '../agent-configuration.mts';
import { CodexModelCatalog } from '../codex-model-catalog/index.mts';
import { cachePath } from '../model-metadata.mts';
import { AiError } from '../error.mts';

export function codexCatalogVersions(resolver: AgentModelResolver, refresh: boolean) {
  if (!resolver.codexCatalog)
    throw new AiError('TemporaryUnavailable');
  return resolver.codexCatalog.versions(refresh);
}

export function selectCodexCatalogVersion(resolver: AgentModelResolver, version: string) {
  if (!resolver.codexCatalog)
    throw new AiError('TemporaryUnavailable');
  return resolver.codexCatalog.selectVersion(version);
}

export function withContextMetadata(resolver: AgentModelResolver, app: AppHandle): AgentModelResolver {
  resolver.contextMetadata = cachePath(app);
  resolver.codexCatalog = resolver.chatgpt ? CodexModelCatalog.fromApp(app, resolver.chatgpt) : null;
  return resolver;
}

export async function chatgptModels(resolver: AgentModelResolver, refresh: boolean) {
  if (!resolver.codexCatalog)
    throw new AiError('TemporaryUnavailable');
  return (await resolver.codexCatalog.load(refresh)).providerModels();
}

export async function invalidateChatgptModels(resolver: AgentModelResolver) {
  await resolver.codexCatalog?.invalidate();
}

export async function resolveCatalog(resolver: AgentModelResolver, prepared: PreparedAgentModel): Promise<void> {
  if (!prepared.isChatgpt())
    return;
  if (!resolver.codexCatalog) {
    throw new AgentModelPreparationError('ChatGptTransportUnavailable');
  }
  let snapshot;
  try {
    snapshot = await resolver.codexCatalog.load(false);
  } catch (cause) {
    throw new AgentModelPreparationError(cause instanceof AiError && cause.code() === 'authentication' ? 'Credentials' : 'Settings');
  }
  const model = snapshot.model(prepared.model.modelId);
  if (!model)
    throw new AgentModelPreparationError('Settings');
  prepared.contextWindow = model.window() === null ? null : { tokens: model.window()!, source: 'provider_catalog' };
  prepared.catalogBudgetValue = [model.effective_context_window_percent, model.auto_compact_token_limit];
  prepared.catalogTruncationPolicyValue = model.truncation_policy;
  prepared.catalogCapabilities = model.capabilities();
  const scope = snapshot.accountScope();
  if (scope !== null && prepared.authentication.kind === 'ChatGpt') {
    prepared.authentication = {
      kind: 'ChatGpt',
      source: new CatalogAccountCredentials(prepared.authentication.source, scope),
    };
  }
  if (prepared.serviceTier() === 'fast' && !model.descriptor(false).supportsFastMode) {
    throw new AgentModelPreparationError('Settings');
  }
}

export class CatalogAccountCredentials implements ChatGptCredentialSource {
  constructor(private readonly source: ChatGptCredentialSource, private readonly scope: string) { }
  async acquire() {
    const lease = await this.source.acquire();
    lease.check();
    if (lease.scopeId() !== this.scope)
      throw new AuthenticationError('Revoked');
    return lease;
  }
}
