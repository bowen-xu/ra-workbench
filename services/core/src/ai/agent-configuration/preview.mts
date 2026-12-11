// Original development-data dependency injection in core/ai/agent_configuration/preview.rs.
import { dirname, join } from 'node:path';
import type { AppStore } from '../../storage/app-store.mts';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { ModelError, type ModelCapabilities } from '@research-assistant/agent-core/model';
import { JsonCredentialStore } from '../credential.mts';
import { AgentModelResolver, PreparedAgentModel, AgentModelPreparationError, type AgentHost, type AgentModelSelection } from '../agent-configuration.mts';
import { ResponsesTransport, type PreviewResponsesWire, type ResponsesReceiptSink } from '../../agent/model/responses-transport.mts';
import { bundledSnapshot } from '../codex-model-catalog/index.mts';
import { AgentExecutionMode, executionProfile } from '../../agent/execution-profile.mts';

export type ModelFactory = (host: AgentHost, selection: AgentModelSelection | null) => PreparedAgentModel | Promise<PreparedAgentModel>;

export interface PreparedPreview {
  wire: PreviewResponsesWire;
  account: string;
}

export function resolverForPreview(store: AppStore, factory: ModelFactory): AgentModelResolver {
  const root = dirname(store.contentDirectory());
  if (root === store.contentDirectory()) {
    throw new AgentModelPreparationError('Settings');
  }
  const resolver = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(root, 'configuration/disabled-preview-credentials.json')));
  resolver.preview = factory;
  return resolver;
}

export async function preparedForPreview(model: ModelIdentity, reasoningEffort: string | null, serviceTier: string | null, capabilities: ModelCapabilities, wire: PreviewResponsesWire, account: string): Promise<PreparedAgentModel> {
  if (model.providerId !== 'openai' || model.modelId.trim() === '' || account === '00000000-0000-0000-0000-000000000000') {
    throw new AgentModelPreparationError('Settings');
  }
  const prepared = new PreparedAgentModel(model, reasoningEffort, serviceTier, '', 120000n, { kind: 'Preview', prepared: { wire, account } });
  prepared.catalogTruncationPolicyValue = (await bundledSnapshot()).model(model.modelId)?.truncation_policy ?? null;
  prepared.catalogCapabilities = capabilities;
  return prepared;
}

export function transport(prepared: PreparedPreview, model: ModelIdentity, timeoutMs: bigint, serviceTier: string | null, capabilities: ModelCapabilities, receipts: ResponsesReceiptSink): ResponsesTransport {
  try {
    return ResponsesTransport.preview({
      credential_scope_id: prepared.account,
      provider_id: model.providerId,
      timeout: timeoutMs,
      service_tier: serviceTier,
      capabilities,
    }, prepared.wire, receipts);
  } catch (cause) {
    if (cause instanceof ModelError) {
      throw new AgentModelPreparationError('Transport', cause);
    }
    throw cause;
  }
}

export function capabilitiesFixture(model: ModelIdentity): ModelCapabilities {
  let capabilities;
  try {
    capabilities = executionProfile(model, AgentExecutionMode.ChatGptDefault).capabilities;
  } catch {
    throw new AgentModelPreparationError('Settings');
  }
  return {
    ...capabilities,
    reasoningEfforts: capabilities.reasoningEfforts.filter(effort => ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)),
  };
}
