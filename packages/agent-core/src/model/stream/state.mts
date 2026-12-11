// Private state corresponding to the original model/stream.rs owner.
import type { ModelIdentity } from '../../protocol/index.mts';
import type { ReasoningSummary } from '../reasoning.wire.mts';
import type { ReasoningSummaryDraft } from '../../protocol/reasoning.mts';
import type { AssistantMessage, ToolCallIntent, CompletedModelItem, ModelOutputItem } from '../types.wire.mts';
import type { FinishReason, ModelOutputItemId, ModelUsage } from '../types.mts';
import { ModelError } from '../types.mts';

export interface StreamLimits {
  readonly textBytes: bigint;
  readonly argumentBytes: bigint;
  readonly toolCalls: bigint;
}

export interface PendingCall {
  name: string;
  namespace: string | null;
  json: string;
  complete: boolean;
}

export interface PendingMessage {
  message: AssistantMessage;
  complete: boolean;
}

export interface PendingSummary {
  draft: ReasoningSummaryDraft;
  complete: ReasoningSummary | null;
}

export interface AssemblerState {
  limits: StreamLimits;
  started: readonly [string, ModelIdentity] | null;
  requestedModel: ModelIdentity | null;
  modelObserved: boolean;
  text: string;
  calls: Map<string, PendingCall>;
  callOrder: string[];
  messages: Map<string, PendingMessage>;
  summaries: Map<string, PendingSummary>;
  summaryTextBytes: bigint;
  summaryMetadataBytes: bigint;
  messageIdBytes: bigint;
  outputOrder: ModelOutputItemId[];
  completedOrder: ModelOutputItemId[];
  orderReceived: boolean;
  argumentBytes: bigint;
  usage: ModelUsage;
  completed: FinishReason | null;
  endTurn: boolean | null;
  failed: boolean;
  doneItems: CompletedModelItem[];
  nativeBytes: bigint;
}
export const USIZE_MAX = (1n << 64n) - 1n;

export function checkedAdd(left: bigint, right: bigint): bigint {
  const value = left + right;
  if (value > USIZE_MAX || value < 0n)
    throw new ModelError('BudgetExceeded');
  return value;
}

export function checkedReplace(total: bigint, old: bigint, next: bigint): bigint {
  if (total < old)
    throw new ModelError('BudgetExceeded');
  return checkedAdd(total - old, next);
}

export function itemKey(item: ModelOutputItemId): string {
  return item.kind + '\0' + item.id;
}

export function sameOrder(left: readonly ModelOutputItemId[], right: readonly ModelOutputItemId[]): boolean {
  return left.length === right.length && left.every((item, index) => item.kind === right[index]?.kind && item.id === right[index]?.id);
}

export function readItem(state: AssemblerState, id: ModelOutputItemId): ModelOutputItem {
  if (id.kind === 'reasoningSummary') {
    const value = state.summaries.get(id.id)?.complete;
    if (value == null)
      throw new ModelError('InvalidStream');
    return { type: 'reasoningSummary', ...structuredClone(value) };
  }
  if (id.kind === 'message') {
    const value = state.messages.get(id.id);
    if (value === undefined || !value.complete)
      throw new ModelError('InvalidStream');
    return { type: 'message', ...structuredClone(value.message) };
  }
  const call = state.calls.get(id.id);
  if (call === undefined || !call.complete)
    throw new ModelError('InvalidStream');
  const value: ToolCallIntent = {
    callId: id.id,
    name: call.name,
    namespace: call.namespace,
    rawArgumentsJson: call.json,
  };
  return { type: 'toolCall', ...value };
}

export function recordNormalized(state: AssemblerState, id: ModelOutputItemId): void {
  state.doneItems.push({
    canonicalItemId: null,
    normalized: readItem(state, id),
    native: null,
  });
}
