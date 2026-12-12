// Original execution_profile/model_transition.rs, c54f796. Previous-model handoff uses the frozen native supplier contract.
import { ModelError, checkModelSignal, type ModelTransport } from '@research-assistant/agent-core/model';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { compaction_strategy as strategies } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { AppStore } from '../../storage/app-store.mts';
import { AgentModelPreparationError, type AgentModelResolver, type AgentHost } from '../model.mts';
import { validate as validateFrozenPolicy, cloneFrozenContextPolicy, type FrozenContextPolicy, type SqliteContextPolicy } from '../repository/context-policy.mts';
import { AgentExecutionMode, executionModeForModel, executionProfileForHost } from '../execution-profile.mts';
import { NativeCompactionPolicy } from './compaction.mts';

export function preparationError(error: AgentModelPreparationError): ModelError {
  switch (error.kind) {
    case 'Transport':
      if (error.modelError === undefined)
        throw error;
      return error.modelError;
    case 'Credentials':
    case 'ChatGptTransportUnavailable': return new ModelError('Authentication');
    case 'Disabled':
    case 'UnsupportedProtocol': return new ModelError('UnsupportedCapability');
    case 'Settings':
    case 'Worker': return new ModelError('Unavailable');
  }
}

export function needsOldModel(previous: FrozenContextPolicy, current: FrozenContextPolicy, active: bigint | null): boolean {
  validateFrozenPolicy(previous);
  validateFrozenPolicy(current);
  if (previous.comp_hash !== null && current.comp_hash !== null && previous.comp_hash !== current.comp_hash) {
    return true;
  }
  if (previous.binding.model.modelId === current.binding.model.modelId)
    return false;
  const old = previous.budget, next = current.budget;
  if (old === null || next === null)
    return false;
  const effective = (budget: strategies.CompactionBudget) => budget.context_window_tokens * BigInt(budget.effective_percent) / 100n;
  if (effective(next) >= effective(old))
    return false;
  if (active === null)
    return false;
  const ninetyPercent = next.context_window_tokens * 90n / 100n;
  const trigger = next.configured_trigger_tokens ?? ((1n << 64n) - 1n);
  const autoLimit = ninetyPercent < trigger ? ninetyPercent : trigger;
  return active >= effective(next) || current.scope === 'total' && active > autoLimit;
}

export function frozenNativePolicy(binding: strategies.CompactionBinding): NativeCompactionPolicy {
  for (const policy of [
    NativeCompactionPolicy.Text,
    NativeCompactionPolicy.ChatGptResponsesV2,
    NativeCompactionPolicy.ChatGptResponsesFullWindow,
  ]) {
    if (ownedValueEqual(policy.binding(binding.model), binding))
      return policy;
  }
  throw new ModelError('UnsupportedCapability');
}

export function allowsHandoff(previous: FrozenContextPolicy, current: FrozenContextPolicy): boolean {
  const source = previous.binding, target = current.binding;
  let sourcePolicy: NativeCompactionPolicy;
  let targetPolicy: NativeCompactionPolicy;
  try {
    sourcePolicy = frozenNativePolicy(source);
    targetPolicy = frozenNativePolicy(target);
  } catch {
    return false;
  }
  const remote = [NativeCompactionPolicy.ChatGptResponsesV2, NativeCompactionPolicy.ChatGptResponsesFullWindow];
  return sourcePolicy === NativeCompactionPolicy.Text && targetPolicy === NativeCompactionPolicy.Text || remote.includes(sourcePolicy) && remote.includes(targetPolicy) && source.model.providerId === 'openai' && target.model.providerId === 'openai' && previous.authentication === 'codex_backend' && current.authentication === 'codex_backend';
}

export class ModelHistory {
  constructor(readonly store: AppStore, readonly models: AgentModelResolver, readonly host: AgentHost) { }
  async select(policy: SqliteContextPolicy, turn: string, model: ModelIdentity, active: bigint | null, signal?: AbortSignal): Promise<strategies.CompactionStrategy | null> {
    checkModelSignal(signal);
    const saved = await policy.previous(turn, model, signal);
    if (saved === null)
      return null;
    checkModelSignal(signal);
    const [record, previous] = saved, current = policy.snapshot();
    if (!needsOldModel(previous, current, active))
      return null;
    if (!allowsHandoff(previous, current)) {
      throw new ModelError('UnsupportedCapability');
    }
    const mode = executionModeForModel(record.input.model, record.input.reasoningEffort);
    let profile;
    try {
      profile = executionProfileForHost(record.input.model, mode, this.host);
    } catch {
      throw new ModelError('UnsupportedCapability');
    }
    profile.compaction_policy = frozenNativePolicy(current.binding);
    profile.max_output_tokens = previous.max_output_tokens;
    profile.context_budget_policy.scope = previous.scope;
    profile.context_budget_policy.configured_trigger_tokens = previous.unknown_window_trigger_tokens;
    profile.comp_hash = previous.comp_hash;
    profile.chat_developer_model = structuredClone(previous.chat_developer_model);
    let prepared;
    try {
      prepared = await this.models.prepare(this.host, {
        providerId: record.input.model.providerId,
        modelId: record.input.model.modelId,
        reasoningEffort: record.input.reasoningEffort,
        serviceTier: record.input.serviceTier,
      });
    } catch (error) {
      if (error instanceof AgentModelPreparationError)
        throw preparationError(error);
      throw error;
    }
    checkModelSignal(signal);
    const producerView = {
      ...cloneFrozenContextPolicy(previous),
      binding: profile.compaction_policy.binding(record.input.model),
    };
    let transport: ModelTransport;
    let strategy: strategies.CompactionStrategy;
    try {
      transport = await profile.transportInner(this.store, record, prepared, null, producerView);
      strategy = profile.compactionStrategy(transport);
    } catch (error) {
      if (error instanceof ModelError)
        throw error;
      if (error instanceof AgentModelPreparationError)
        throw preparationError(error);
      throw error;
    }
    checkModelSignal(signal);
    return PreviousModelStrategy.compose(strategy, transport, current.binding, record.input.reasoningEffort, previous.max_output_tokens, previous.binding.kind !== 'text_summary');
  }
}

export class PreviousModelStrategy extends strategies.CompactionStrategy {
  private constructor(readonly old: strategies.CompactionStrategy, readonly transport: ModelTransport, readonly target: strategies.CompactionBinding, readonly reasoning: string | null, readonly max_output_tokens: number) {
    super();
  }
  static new(old: strategies.CompactionStrategy, transport: ModelTransport, target: strategies.CompactionBinding, reasoning: string | null, maxOutputTokens: number) {
    return this.compose(old, transport, target, reasoning, maxOutputTokens, false);
  }
  static compose(old: strategies.CompactionStrategy, transport: ModelTransport, target: strategies.CompactionBinding, reasoning: string | null, maxOutputTokens: number, remote: boolean): PreviousModelStrategy {
    const source = old.binding();
    try {
      strategies.validateCompactionBinding(source);
      strategies.validateCompactionBinding(target);
    } catch {
      throw new ModelError('InvalidRequest');
    }
    if (maxOutputTokens === 0 || !remote && source.kind !== 'text_summary' || remote && (source.kind === 'text_summary' || source.model.providerId !== 'openai' || target.model.providerId !== 'openai') || target.kind !== source.kind || target.strategy_id !== source.strategy_id || target.state_schema !== source.state_schema) {
      throw new ModelError('UnsupportedCapability');
    }
    return new PreviousModelStrategy(old, transport, structuredClone(target), reasoning, maxOutputTokens);
  }
  override toolOutputPolicy() {
    return this.transport.toolOutputPolicy();
  }
  override textCompactionPrompt() {
    return this.old.textCompactionPrompt();
  }
  override inputAccounting() {
    return this.transport.contextAccounting();
  }
  binding() {
    return structuredClone(this.target);
  }
  override retentionPolicy() {
    return this.old.retentionPolicy();
  }
  override retainedTextPolicy() {
    return this.old.retainedTextPolicy();
  }
  override executionModel() {
    return this.old.executionModel();
  }
  override allowsCurrentModelFallback(error: ModelError) {
    return this.target.kind !== 'text_summary' && this.old.executionModel().modelId !== this.target.model.modelId && [
      "InvalidRequest",
      "UnexpectedStatus",
      "ContextWindowExceeded",
      "UsageLimitReached",
      "ServerOverloaded",
      "InternalServerError",
    ].includes(error.code);
  }
  validateOutput(output: strategies.CompactionOutput) {
    return this.old.validateOutput(output);
  }
  async compact(request: strategies.CompactionRequest, signal?: AbortSignal): Promise<strategies.CompactionCandidate> {
    if (!ownedValueEqual(request.binding, this.target) || !ownedValueEqual(request.source.model, this.target.model)) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    const binding = this.old.binding();
    const source = {
      ...structuredClone(request.source),
      model: structuredClone(binding.model),
      reasoningEffort: this.reasoning,
      maxOutputTokens: Math.min(request.source.maxOutputTokens, this.max_output_tokens),
    };
    const translated = {
      ...request,
      binding,
      source,
    };
    try {
      await this.transport.authorizeRequest(source, signal);
      const candidate = await strategies.prepareCompaction(this.old, translated, signal);
      return { ...candidate, binding: structuredClone(this.target) };
    } catch (error) {
      if (error instanceof ModelError) {
        throw new strategies.CompactionFailure('Model', error);
      }
      throw error;
    }
  }
}
