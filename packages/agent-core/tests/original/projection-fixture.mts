// Helpers translated from the original projection inline tests; not a replacement projection.
import {AgentEvent, ConversationProjection} from '../../src/protocol/index.mts';
import type {EventPayload, ItemKind} from '../../src/protocol/index.mts';
export const uuid = (value: number): string => {
  const hex = BigInt(value).toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
let next = 100;
export const nextId = (): string => uuid(next++);
export const model = {providerId: 'fixture', modelId: 'model', revision: null} as const;
export function emit(history: ConversationProjection, payload: EventPayload): AgentEvent {
  const event = AgentEvent.new(history.conversationId(), history.seq() + 1n, 1n, uuid(20), payload);
  history.apply(event); return event;
}
export function start(history: ConversationProjection, turnId: string): void {
  emit(history, {type: 'turnStarted', taskKind: 'regular', turnId, contextSnapshotId: nextId(), model});
}
export function item(history: ConversationProjection, turnId: string, itemId: string, kind: ItemKind, text: string): void {
  emit(history, {type: 'itemStarted', turnId, itemId, kind});
  emit(history, {type: 'textDelta', turnId, itemId, text});
  emit(history, {type: 'itemCompleted', turnId, itemId});
}
