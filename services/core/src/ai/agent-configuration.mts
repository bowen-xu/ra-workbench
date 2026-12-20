// Original core/ai/agent_configuration.rs, Workbench c54f796.
import { createHash } from 'node:crypto';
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
import {
  catalog as providerCatalog,
  loadStoredProviders,
  resolveModelSelection,
  resolveProviderTransportSpec,
  validateBaseUrl,
} from './llm-configuration.mts';
import { cachedExactModelLimits, type ResolvedContextWindow } from './model-metadata.mts';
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
      if (this.nativeHooks) {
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
          const limits = await cachedExactModelLimits(metadata, result.model);
          result.contextWindow = limits.contextWindow;
          result.outputLimit = limits.outputTokenLimit;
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

export type AgentTransportProtocol = 'openai-responses' | 'openai-chat';

export function resolveAgentTransportProtocol(protocol: string): AgentTransportProtocol {
  switch (protocol) {
    case 'codex-cli':
    case 'openai-responses':
      return 'openai-responses';
    case 'openai-compatible':
    case 'openai-chat':
      return 'openai-chat';
    default:
      throw new AgentModelPreparationError('UnsupportedProtocol');
  }
}

function platformCredentialScopeId(providerId: string, baseUrl: string, apiKey: string): string {
  const bytes = Buffer.from(
    createHash('sha256')
      .update(`platform-responses-scope:1:${providerId}:${rustTrim(baseUrl)}:${apiKey}`)
      .digest()
      .subarray(0, 16),
  );
  // Stamp RFC 4122 version 5 and variant 10xx so it is always a valid non-nil UUID.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export class PreparedAgentModel {
  contextWindow: ResolvedContextWindow | null = null;
  outputLimit: bigint | null = null;
  catalogBudgetValue: readonly [number, bigint | null] | null = null;
  catalogTruncationPolicyValue: TruncationPolicy | null = null;
  catalogCapabilities: ModelCapabilities | null = null;
  readonly transportProtocol: AgentTransportProtocol;
  constructor(
    readonly model: ModelIdentity,
    readonly reasoningEffortValue: string | null,
    readonly serviceTierValue: string | null,
    readonly baseUrl: string,
    readonly timeoutMs: bigint,
    public authentication: PreparedAuthentication,
    transportProtocol?: AgentTransportProtocol,
  ) {
    this.transportProtocol =
      transportProtocol ??
      (authentication.kind === 'ChatGpt' || authentication.kind === 'Preview'
        ? 'openai-responses'
        : 'openai-chat');
  }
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
  usesResponsesProtocol() {
    return this.transportProtocol === 'openai-responses' || this.isChatgpt();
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
  outputTokenLimit(): bigint | null {
    return this.outputLimit !== null && this.outputLimit > 0n ? this.outputLimit : null;
  }
  intoResponsesTransport(capabilities: ModelCapabilities, receipts: ResponsesReceiptSink): ResponsesTransport {
    if (this.isChatgpt()) {
      return this.intoChatgptTransport(capabilities, receipts);
    }
    if (this.authentication.kind !== 'ApiKey' || this.transportProtocol !== 'openai-responses') {
      throw new AgentModelPreparationError('UnsupportedProtocol');
    }
    if (this.reasoningEffortValue !== null && !capabilities.reasoningEfforts.includes(this.reasoningEffortValue)) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    const rawSecret = this.authentication.secret.expose();
    const authorization = 'Bearer ' + rawSecret;
    try {
      new Headers({ authorization });
    } catch {
      throw new AgentModelPreparationError('Credentials');
    }
    try {
      return ResponsesTransport.platform(
        {
          credential_scope_id: platformCredentialScopeId(this.model.providerId, this.baseUrl, rawSecret),
          provider_id: this.model.providerId,
          timeout: this.timeoutMs,
          service_tier: this.serviceTierValue,
          capabilities,
        },
        this.baseUrl,
        authorization,
        receipts,
      );
    } catch (cause) {
      if (cause instanceof ModelError) {
        throw new AgentModelPreparationError('Transport', cause);
      }
      throw cause;
    }
  }
  intoChatgptTransport(capabilities: ModelCapabilities, receipts: ResponsesReceiptSink): ResponsesTransport {
    const declared = this.catalogCapabilities;
    if (!declared) {
      throw new AgentModelPreparationError('Transport', new ModelError('UnsupportedCapability'));
    }
    capabilities = {
      ...capabilities,
      vision: capabilities.vision && declared.vision,
      parallelTools: capabilities.parallelTools && declared.parallelTools,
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
    if (this.authentication.kind !== 'ApiKey' || this.transportProtocol !== 'openai-chat') {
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

async function prepareConfiguredModel(
  connection: Connection,
  credentials: JsonCredentialStore,
  chatgpt: ChatGptCredentialSource | null,
  selected: { readonly providerId: string; readonly modelId: string },
  reasoningEffort: string | null,
  serviceTier: string | null,
): Promise<PreparedAgentModel> {
  let entry;
  let storedMap;
  try {
    entry = providerCatalog().providers.find(value => value.id === selected.providerId);
    storedMap = await loadStoredProviders(connection);
  } catch {
    throw new AgentModelPreparationError('Settings');
  }
  if (!entry || !entry.modelKinds.includes('text')) {
    throw new AgentModelPreparationError('Settings');
  }
  const stored = storedMap.get(entry.id);
  if (!stored || !stored.enabled) {
    throw new AgentModelPreparationError('Disabled');
  }
  if (stored.timeoutMs < MIN_TIMEOUT_MS || stored.timeoutMs > MAX_TIMEOUT_MS) {
    throw new AgentModelPreparationError('Settings');
  }

  let spec;
  try {
    spec = resolveProviderTransportSpec(entry, stored.authMode, stored.protocol);
  } catch {
    throw new AgentModelPreparationError('UnsupportedProtocol');
  }
  const transportProtocol = resolveAgentTransportProtocol(spec.protocol);

  if (spec.authMode === 'chatgpt-login') {
    if (!chatgpt) {
      throw new AgentModelPreparationError('ChatGptTransportUnavailable');
    }
    if (rustTrim(stored.baseUrl) !== '') {
      throw new AgentModelPreparationError('Settings');
    }
    return new PreparedAgentModel(
      { providerId: selected.providerId, modelId: selected.modelId, revision: null },
      reasoningEffort,
      serviceTier,
      '',
      stored.timeoutMs,
      { kind: 'ChatGpt', source: chatgpt },
      transportProtocol,
    );
  }

  const effectiveBaseUrl = rustTrim(stored.baseUrl) === '' ? (spec.defaultBaseUrls[0] ?? '') : rustTrim(stored.baseUrl);
  try {
    validateBaseUrl(entry.id, effectiveBaseUrl);
  } catch {
    throw new AgentModelPreparationError('Settings');
  }

  let secret;
  try {
    secret = await credentials.resolve(entry.id);
  } catch {
    throw new AgentModelPreparationError('Credentials');
  }

  return new PreparedAgentModel(
    { providerId: entry.id, modelId: selected.modelId, revision: null },
    reasoningEffort,
    serviceTier,
    effectiveBaseUrl,
    stored.timeoutMs,
    { kind: 'ApiKey', secret },
    transportProtocol,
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

  return prepareConfiguredModel(connection, credentials, chatgpt, selected, reasoningEffort, serviceTier);
}
