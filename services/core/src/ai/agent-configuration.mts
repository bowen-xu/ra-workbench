// Original core/ai/agent_configuration.rs, Workbench c54f796.
import type { Connection } from '../storage/connection.mts';
import type { AppStore } from '../storage/app-store.mts';
import type { SharedDatabase } from '../data-interface/database.mts';
import { WorkerRetention } from '../agent/repository/catalog/worker-retention.mts';
import { waitOwned } from '../runtime-plugins/native/owned-task.mts';
import type { ChatGptCredentialSource } from '../agent/authentication/index.mts';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { ModelError, type ModelCapabilities } from '@research-assistant/agent-core/model';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { CompactionHookFactory, HookWorkspaceHandle, PreparedCompactionHooks } from '../agent/compaction-hook-factory.mts';
import type { HookContextBudget } from '../agent/compaction-hook-spill.mts';
import { NativeHookFactory } from '../agent/compaction-hook-config/native.mts';
import type { HookConsentService } from '../agent/compaction-hook-commands.mts';
import type { StopTarget } from '../agent/stop-hook-process.mts';
import type { AgentExecutionProfile } from '../agent/execution-profile.mts';
import { ChatTransport } from '../agent/model/chat-transport.mts';
import { ResponsesTransport, type ResponsesReceiptSink } from '../agent/model/responses-transport.mts';
import type { ChatRequestPolicy, OutputTokenParameter } from '../agent/model.mts';
import { JsonCredentialStore, type ProviderSecret } from './credential.mts';
import { resolveModelSelection, getConfiguration, validateBaseUrl } from './llm-configuration.mts';
import { cachedExactContextWindow, type ResolvedContextWindow } from './model-metadata.mts';
import type { CodexModelCatalog, TruncationPolicy } from './codex-model-catalog/index.mts';
import * as catalog from './agent-configuration/catalog.mts';
import * as preview from './agent-configuration/preview.mts';
import { integer, text, type SqlRow } from './sql-values.mts';

export const AgentHost = {
  General: 'General',
  Writing: 'Writing',
  Reading: 'Reading',
  Review: 'Review',
  Notes: 'Notes',
} as const;
export type AgentHost = 'General' | 'Writing' | 'Reading' | 'Review' | 'Notes';

function route(host: AgentHost): string {
  return {
    General: 'research_chat',
    Writing: 'workspace_agent',
    Reading: 'source_reading_chat',
    Review: 'source_review_agent',
    Notes: 'note_agent',
  }[host];
}

export interface AgentModelSelection {
  providerId: string;
  modelId: string;
  reasoningEffort: string | null;
  serviceTier: string | null;
}

export class AgentModelPreparationError extends Error {
  constructor(readonly kind: 'Settings' | 'Disabled' | 'Credentials' | 'ChatGptTransportUnavailable' | 'UnsupportedProtocol' | 'Worker' | 'Transport', readonly modelError?: ModelError) {
    super(modelError?.message ?? ({
      Settings: 'agent model settings are unavailable',
      Disabled: 'agent model provider is disabled',
      Credentials: 'agent model credentials are unavailable',
      ChatGptTransportUnavailable: 'ChatGPT credential source is unavailable',
      UnsupportedProtocol: 'agent model protocol is unsupported',
      Worker: 'agent model preparation worker is unavailable',
      Transport: 'model transport unavailable',
    }[kind]));
  }
}
export type PreparedAuthentication = {
  kind: 'ApiKey';
  secret: ProviderSecret;
} | {
  kind: 'ChatGpt';
  source: ChatGptCredentialSource;
} | {
  kind: 'Preview';
  prepared: preview.PreparedPreview;
};

export class AgentModelResolver {
  preview: preview.ModelFactory | null = null;
  compactionHooks: CompactionHookFactory | null = null;
  nativeHooks: NativeHookFactory | null = null;
  chatgpt: ChatGptCredentialSource | null = null;
  contextMetadata: string | null = null;
  codexCatalog: CodexModelCatalog | null = null;
  constructor(readonly connection: SharedDatabase, readonly credentials: JsonCredentialStore) { }
  clone() {
    return this;
  }
  static fromAppStore(store: AppStore, credentials: JsonCredentialStore) {
    return new AgentModelResolver(store.sharedAgentConnection(), credentials);
  }
  withChatgpt(source: ChatGptCredentialSource) {
    this.chatgpt = source;
    return this;
  }
  withCompactionHooks(factory: CompactionHookFactory) {
    this.compactionHooks = factory;
    return this;
  }
  withNativeCompactionHooks(settings: HookConsentService) {
    this.nativeHooks = new NativeHookFactory(settings);
    return this;
  }
  prepareCompactionHooks(host: AgentHost, record: SubmissionRecord) {
    return this.prepareCompactionHooksWithWorkspace(host, record, null);
  }
  prepareCompactionHooksWithWorkspace(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceHandle) {
    return this.prepareHooks(host, record, workspace, null);
  }
  async prepareCompactionHooksForProfile(host: AgentHost, record: SubmissionRecord, profile: AgentExecutionProfile, workspace: HookWorkspaceHandle) {
    let budget;
    try {
      budget = profile.hookContextBudget(record.input.model);
    } catch {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    return this.prepareHooks(host, record, workspace, budget);
  }
  async prepareStopHooks(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceHandle, target: StopTarget) {
    return this.nativeHooks ? this.nativeHooks.prepareStopTarget(host, record, workspace, target) : null;
  }
  private async prepareHooks(host: AgentHost, record: SubmissionRecord, workspace: HookWorkspaceHandle, budget: HookContextBudget | null): Promise<PreparedCompactionHooks> {
    try {
      if (this.compactionHooks)
        return await this.compactionHooks.prepare(host, record);
      if (process.platform === 'darwin' && this.nativeHooks) {
        return await this.nativeHooks.prepare(host, record, workspace, budget);
      }
      return null;
    } catch (cause) {
      throw new AgentModelPreparationError('Transport', cause as ModelError);
    }
  }
  prepare(host: AgentHost, selection: AgentModelSelection | null, signal?: AbortSignal) {
    return this.prepareRetained(host, selection, undefined, signal);
  }
  async prepareRetained(host: AgentHost, selection: AgentModelSelection | null, retention?: WorkerRetention, signal?: AbortSignal): Promise<PreparedAgentModel> {
    signal?.throwIfAborted();
    selection = structuredClone(selection);
    if (this.preview) {
      const result = await waitOwned(Promise.resolve(this.preview(host, selection)), signal);
      signal?.throwIfAborted();
      return result;
    }
    const database = this.connection;
    const credentials = this.credentials.clone();
    const chatgpt = this.chatgpt;
    const metadata = this.contextMetadata;
    // Rust prepare() supplies a default retention owner; Database owns SQL, not workers.
    await using temporaryRetention = retention === undefined ? new WorkerRetention() : null;
    const worker = retention ?? temporaryRetention;
    if (worker === null)
      throw new AgentModelPreparationError('Worker');
    let prepared: PreparedAgentModel;
    try {
      prepared = await worker.spawn(async () => {
        let connection;
        try {
          connection = await database.lock();
        } catch {
          throw new AgentModelPreparationError('Settings');
        }
        await using guard = connection;
        const result = await prepare(guard.raw, credentials, host, selection, chatgpt);
        if (metadata !== null && !result.isChatgpt()) {
          result.contextWindow = await cachedExactContextWindow(metadata, result.model);
        }
        return result;
      }, signal);
    } catch (cause) {
      if (signal?.aborted)
        throw signal.reason;
      if (cause instanceof AgentModelPreparationError)
        throw cause;
      throw new AgentModelPreparationError('Worker');
    }
    signal?.throwIfAborted();
    await waitOwned(catalog.resolveCatalog(this, prepared), signal);
    signal?.throwIfAborted();
    return prepared;
  }
  codexCatalogVersions(refresh: boolean) {
    return catalog.codexCatalogVersions(this, refresh);
  }
  selectCodexCatalogVersion(version: string) {
    return catalog.selectCodexCatalogVersion(this, version);
  }
  withContextMetadata(app: import('../runtime/app-handle.mts').AppHandle) {
    catalog.withContextMetadata(this, app);
    return this;
  }
  chatgptModels(refresh: boolean) {
    return catalog.chatgptModels(this, refresh);
  }
  invalidateChatgptModels() {
    return catalog.invalidateChatgptModels(this);
  }
}

export class PreparedAgentModel {
  contextWindow: ResolvedContextWindow | null = null;
  catalogBudgetValue: readonly [number, bigint | null] | null = null;
  catalogTruncationPolicyValue: TruncationPolicy | null = null;
  catalogCapabilities: ModelCapabilities | null = null;
  constructor(readonly model: ModelIdentity, readonly reasoningEffortValue: string | null, readonly serviceTierValue: string | null, readonly baseUrl: string, readonly timeoutMs: bigint, public authentication: PreparedAuthentication) { }
  identity() {
    return this.model;
  }
  reasoningEffort() {
    return this.reasoningEffortValue;
  }
  serviceTier() {
    return this.serviceTierValue;
  }
  isChatgpt() {
    return this.authentication.kind === 'ChatGpt' || this.authentication.kind === 'Preview';
  }
  catalogBudget() {
    return this.catalogBudgetValue;
  }
  catalogTruncationPolicy() {
    return this.catalogTruncationPolicyValue;
  }
  contextWindowTokens(): bigint | null {
    return this.contextWindow && this.contextWindow.tokens >= 0n ? this.contextWindow.tokens : null;
  }
  intoChatgptTransport(capabilities: ModelCapabilities, receipts: ResponsesReceiptSink): ResponsesTransport {
    const declared = this.catalogCapabilities;
    if (!declared) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    capabilities = {
      ...capabilities,
      vision: capabilities.vision && declared.vision,
      reasoningEfforts: capabilities.reasoningEfforts.filter(effort => declared.reasoningEfforts.includes(effort)),
    };
    if (this.reasoningEffortValue !== null && !capabilities.reasoningEfforts.includes(this.reasoningEffortValue)) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    if (this.authentication.kind === 'Preview') {
      return preview.transport(this.authentication.prepared, this.model, this.timeoutMs, this.serviceTierValue, capabilities, receipts);
    }
    if (this.authentication.kind !== 'ChatGpt') {
      throw new AgentModelPreparationError('UnsupportedProtocol');
    }
    return ResponsesTransport.chatgpt({
      credential_scope_id: '00000000-0000-0000-0000-000000000000',
      provider_id: this.model.providerId,
      timeout: this.timeoutMs,
      service_tier: this.serviceTierValue,
      capabilities,
    }, this.authentication.source, receipts);
  }
  intoChatTransport(capabilities: ModelCapabilities, tokenParameter: OutputTokenParameter) {
    return this.intoChatTransportWithPolicy(capabilities, tokenParameter, 'ProviderDefault');
  }
  intoChatTransportWithPolicy(capabilities: ModelCapabilities, tokenParameter: OutputTokenParameter, requestPolicy: ChatRequestPolicy) {
    if (this.reasoningEffortValue !== null && !capabilities.reasoningEfforts.includes(this.reasoningEffortValue)) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    if (this.authentication.kind !== 'ApiKey') {
      throw new AgentModelPreparationError('UnsupportedProtocol');
    }
    const authorization = 'Bearer ' + this.authentication.secret.expose();
    try {
      new Headers({ authorization });
    } catch {
      throw new AgentModelPreparationError('Credentials');
    }
    try {
      return ChatTransport.new({
        request_policy: requestPolicy,
        provider_id: this.model.providerId,
        base_url: this.baseUrl,
        timeout: this.timeoutMs,
        capabilities,
        output_token_parameter: tokenParameter,
      }, authorization);
    } catch (cause) {
      if (cause instanceof ModelError) {
        throw new AgentModelPreparationError('Transport', cause);
      }
      throw cause;
    }
  }
}

const MIN_TIMEOUT_MS = 1000n;
const MAX_TIMEOUT_MS = 300_000n;

function validateSelectionOverrides(
  providerId: string,
  reasoningEffort: string | null,
  serviceTier: string | null,
): void {
  if (serviceTier !== null && (providerId !== 'openai' || !['fast', 'default'].includes(serviceTier))) {
    throw new AgentModelPreparationError('Settings');
  }
  if (
    reasoningEffort !== null &&
    (reasoningEffort.length === 0 ||
      Buffer.byteLength(reasoningEffort) > 1024 ||
      rustTrim(reasoningEffort) !== reasoningEffort ||
      reasoningEffort.includes('\0'))
  ) {
    throw new AgentModelPreparationError('Settings');
  }
}

async function prepareOpenAiChatGptModel(
  connection: Connection,
  chatgpt: ChatGptCredentialSource | null,
  selected: { readonly providerId: string; readonly modelId: string },
  reasoningEffort: string | null,
  serviceTier: string | null,
): Promise<PreparedAgentModel> {
  if (!chatgpt) {
    throw new AgentModelPreparationError('ChatGptTransportUnavailable');
  }

  let row: SqlRow | undefined;
  try {
    row = (await connection.get(
      "select enabled,timeout_ms,base_url from llm_provider_configs where provider_id='openai'",
    )) as SqlRow | undefined;
  } catch {
    throw new AgentModelPreparationError('Settings');
  }

  if (!row || integer(row, 'enabled') === 0n) {
    throw new AgentModelPreparationError('Disabled');
  }
  const timeout = integer(row, 'timeout_ms');
  if (timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS || rustTrim(text(row, 'base_url')) !== '') {
    throw new AgentModelPreparationError('Settings');
  }

  return new PreparedAgentModel(
    { providerId: selected.providerId, modelId: selected.modelId, revision: null },
    reasoningEffort,
    serviceTier,
    '',
    timeout,
    { kind: 'ChatGpt', source: chatgpt },
  );
}

async function prepareOpenAiCompatibleModel(
  connection: Connection,
  credentials: JsonCredentialStore,
  selected: { readonly providerId: string; readonly modelId: string },
  reasoningEffort: string | null,
  serviceTier: string | null,
): Promise<PreparedAgentModel> {
  let configuration;
  try {
    configuration = await getConfiguration(connection, credentials);
  } catch {
    throw new AgentModelPreparationError('Settings');
  }

  const provider = configuration.providers.find(value => value.providerId === selected.providerId);
  if (!provider) {
    throw new AgentModelPreparationError('Settings');
  }
  if (!provider.enabled) {
    throw new AgentModelPreparationError('Disabled');
  }
  if (
    provider.protocol !== 'openai-compatible' ||
    provider.authMode !== 'api-key' ||
    !provider.modelKinds.includes('text')
  ) {
    throw new AgentModelPreparationError('UnsupportedProtocol');
  }

  try {
    validateBaseUrl(provider.providerId, provider.baseUrl);
  } catch {
    throw new AgentModelPreparationError('Settings');
  }
  if (provider.timeoutMs < MIN_TIMEOUT_MS || provider.timeoutMs > MAX_TIMEOUT_MS) {
    throw new AgentModelPreparationError('Settings');
  }

  let secret;
  try {
    secret = await credentials.resolve(provider.providerId);
  } catch {
    throw new AgentModelPreparationError('Credentials');
  }

  return new PreparedAgentModel(
    { providerId: provider.providerId, modelId: selected.modelId, revision: null },
    reasoningEffort,
    serviceTier,
    provider.baseUrl,
    provider.timeoutMs,
    { kind: 'ApiKey', secret },
  );
}

async function prepare(
  connection: Connection,
  credentials: JsonCredentialStore,
  host: AgentHost,
  selection: AgentModelSelection | null,
  chatgpt: ChatGptCredentialSource | null,
): Promise<PreparedAgentModel> {
  const serviceTier = selection?.serviceTier ?? null;
  const overrideEffort = selection?.reasoningEffort ?? null;

  let selected;
  try {
    selected = await resolveModelSelection(
      connection,
      route(host),
      selection
        ? {
            providerId: selection.providerId,
            modelId: selection.modelId,
            reasoningEffort: selection.reasoningEffort,
          }
        : null,
    );
  } catch {
    throw new AgentModelPreparationError('Settings');
  }

  const reasoningEffort = overrideEffort ?? selected.reasoningEffort;
  validateSelectionOverrides(selected.providerId, reasoningEffort, serviceTier);

  if (selected.providerId === 'openai') {
    return prepareOpenAiChatGptModel(connection, chatgpt, selected, reasoningEffort, serviceTier);
  }
  return prepareOpenAiCompatibleModel(connection, credentials, selected, reasoningEffort, serviceTier);
}
