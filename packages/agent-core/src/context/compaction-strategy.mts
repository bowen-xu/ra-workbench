// Original provider-neutral compaction boundary, c54f796; Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import type { ModelIdentity } from '../protocol/index.mts';
import { ModelError, type ModelRequest, type ModelUsage } from '../model/types.mts';
import type { ToolOutputPolicy } from '../model/tool-output.mts';
import type { ContextAccounting } from './accounting.mts';
import type { AutoCompactionScope } from './accounting.wire.mts';
import type { RetainedTextPolicy } from './retained-text.mts';
import { CompactionOutputSerde } from './compaction-strategy.wire.mts';
import type { CompactionBinding, CompactionBudget, CompactionKind, CompactionOutput, CompactionPhase } from './compaction-strategy.wire.mts';
import { hasControl, isNilUuid, isJsonObject, rustTrim, utf8Length } from '../primitives.mts';

export type { CompactionBinding, CompactionBudget, CompactionKind, CompactionOutput, CompactionPhase } from './compaction-strategy.wire.mts';
export { CompactionBindingSerde, CompactionBudgetSerde, CompactionKindSerde, CompactionOutputSerde, CompactionPhaseSerde } from './compaction-strategy.wire.mts';
const MESSAGES = {
  InvalidBinding: 'invalid compaction strategy binding',
  Incompatible: 'compaction strategy is incompatible with the frozen model',
  InvalidBudget: 'invalid compaction budget',
  InvalidOutput: 'invalid compaction output',
  OutputBudget: 'compaction output exceeds its storage budget',
} as const;

export class CompactionFailure extends Error {
  constructor(readonly code: keyof typeof MESSAGES | 'Model', readonly modelError?: ModelError) {
    super(code === 'Model' ? modelError?.message : MESSAGES[code], modelError === undefined ? undefined : { cause: modelError });
    this.name = 'CompactionFailure';
  }
}

export function validateCompactionBinding(binding: CompactionBinding): void {
  if (rustTrim(binding.model.providerId) === '' || rustTrim(binding.model.modelId) === '' || rustTrim(binding.strategy_id) === ''
    || utf8Length(binding.strategy_id) > 256n || hasControl(binding.strategy_id) || binding.state_schema === 0) {
    throw new CompactionFailure('InvalidBinding');
  }
}

export function sameCompactionBinding(a: CompactionBinding, b: CompactionBinding): boolean {
  return a.model.providerId === b.model.providerId && a.model.modelId === b.model.modelId && a.model.revision === b.model.revision
    && a.strategy_id === b.strategy_id && a.state_schema === b.state_schema && a.kind === b.kind;
}

export function compactionLimits(budget: CompactionBudget): readonly [bigint, bigint] {
  return compactionLimitsForScope(budget, 'total');
}

export function compactionLimitsForScope(budget: CompactionBudget, scope: AutoCompactionScope): readonly [bigint, bigint] {
  if (budget.context_window_tokens === 0n || budget.effective_percent === 0 || budget.effective_percent > 100
    || budget.configured_trigger_tokens === 0n) {
    throw new CompactionFailure('InvalidBudget');
  }
  const scale = (percent: number): bigint => budget.context_window_tokens * BigInt(percent) / 100n;
  const hard = scale(budget.effective_percent);
  if (hard === 0n)
    throw new CompactionFailure('InvalidBudget');
  const configured = budget.configured_trigger_tokens ?? (1n << 64n) - 1n;
  const trigger = scope === 'body_after_prefix' && budget.configured_trigger_tokens !== null ? configured
    : configured < scale(90) ? configured : scale(90);
  if (trigger === 0n)
    throw new CompactionFailure('InvalidBudget');
  return [trigger, hard];
}

export function shouldCompact(budget: CompactionBudget, activeTokens: bigint): boolean {
  const [trigger, hard] = compactionLimits(budget);
  return activeTokens >= trigger || activeTokens >= hard;
}

export interface CompactionRequest {
  readonly operation_id: string;
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly history_revision: bigint;
  readonly phase: CompactionPhase;
  readonly binding: CompactionBinding;
  readonly source: ModelRequest;
  readonly max_result_bytes: bigint;
}

export interface CompactionCandidate {
  readonly binding: CompactionBinding;
  readonly credential_scope_id: string | null;
  readonly output: CompactionOutput;
  readonly usage: ModelUsage;
  readonly response_id: string | null;
}
export type CompactionFuture<T> = Promise<T>;
export type CompactionRetention = 'recentUserText' | 'recentUserMessages' | 'providerWindow' | 'resetWindow';
export abstract class CompactionStrategy {
  toolOutputPolicy(): ToolOutputPolicy | null {
    return null;
  }
  textCompactionPrompt(): string | null {
    return null;
  }
  inputAccounting(): ContextAccounting | null {
    return null;
  }
  abstract binding(): CompactionBinding;
  executionModel(): ModelIdentity {
    return structuredClone(this.binding().model);
  }
  allowsCurrentModelFallback(_error: ModelError): boolean {
    return false;
  }
  acceptsBinding(stored: CompactionBinding): boolean {
    return sameCompactionBinding(stored, this.binding());
  }
  retentionPolicy(): CompactionRetention | null {
    return this.binding().kind === 'text_summary' ? 'recentUserText' : null;
  }
  retainedTextPolicy(): RetainedTextPolicy | null {
    return null;
  }
  abstract validateOutput(output: CompactionOutput): void;
  validateStoredOutput(_binding: CompactionBinding, output: CompactionOutput): void {
    this.validateOutput(output);
  }
  abstract compact(request: CompactionRequest, signal?: AbortSignal): Promise<CompactionCandidate>;
}

export async function prepareCompaction(strategy: CompactionStrategy, request: CompactionRequest, signal?: AbortSignal): Promise<CompactionCandidate> {
  checkCompactionSignal(signal);
  validateCompactionBinding(request.binding);
  if (isNilUuid(request.operation_id) || isNilUuid(request.conversation_id) || isNilUuid(request.turn_id)
    || request.max_result_bytes === 0n) {
    throw new CompactionFailure('InvalidBudget');
  }
  const source = request.source.model, model = request.binding.model;
  if (!sameCompactionBinding(request.binding, strategy.binding()) || source.providerId !== model.providerId
    || source.modelId !== model.modelId || source.revision !== model.revision) {
    throw new CompactionFailure('Incompatible');
  }
  const binding = structuredClone(request.binding);
  const maxBytes = request.max_result_bytes;
  const candidate = await strategy.compact(request, signal);
  checkCompactionSignal(signal);
  if (!sameCompactionBinding(candidate.binding, binding)) {
    throw new CompactionFailure('Incompatible');
  }
  const validScope = ['text_summary', 'reset_window'].includes(binding.kind) ? candidate.credential_scope_id === null
    : candidate.credential_scope_id !== null && !isNilUuid(candidate.credential_scope_id);
  if (!validScope)
    throw new CompactionFailure('Incompatible');
  validateCompactionOutput(candidate.output, binding.kind, maxBytes);
  strategy.validateOutput(candidate.output);
  return candidate;
}

export function validateCompactionOutput(output: CompactionOutput, kind: CompactionKind, maxBytes: bigint): void {
  const valid = output.kind === kind && (output.kind === 'remote_opaque' ? isJsonObject(output.value) && Object.keys(output.value).length !== 0
    : output.kind === 'remote_window' ? output.value.every(isJsonObject) : true);
  if (!valid)
    throw new CompactionFailure('InvalidOutput');
  let bytes: bigint;
  try {
    bytes = BigInt(CompactionOutputSerde.encode(output).length);
  } catch {
    throw new CompactionFailure('InvalidOutput');
  }
  if (bytes > maxBytes)
    throw new CompactionFailure('OutputBudget');
}

export function drainSteerAfterCompaction(phase: CompactionPhase, modelNeedsFollowUp: boolean): boolean {
  return phase === 'mid_turn' && !modelNeedsFollowUp;
}

export function checkCompactionSignal(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CompactionFailure('Model', new ModelError('Canceled'));
  }
}
