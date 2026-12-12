// Port of protocol/projection_acceptance.rs at Workbench c54f796.
import type { TurnProjection, ItemProjection } from './projection-types.mts';
import { invalidTransition, required, sameValue } from './projection-types.mts';
import type { ItemKind, AssistantMessagePhase, CanonicalItemSource } from './event.wire.mts';
import { NativeItemData } from './native-item.mts';
import { validateSummaryParts } from './reasoning.mts';

function belongsToAttempt(turn: TurnProjection, result: ItemProjection, attemptId: string): boolean {
  return result.kind.type === 'toolResult' && [...turn.items.values()].some(item => item.kind.type === 'toolCall'
    && result.kind.type === 'toolResult' && item.kind.callId === result.kind.callId && item.source?.attemptId === attemptId);
}

export function placeOutput(turn: TurnProjection, itemId: string, attemptId: string | null): void {
  turn.itemOrder = turn.itemOrder.filter(id => id !== itemId);
  let before: number | undefined;
  if (attemptId !== null && turn.attempts.get(attemptId)?.interleavedToolResults) {
    const position = turn.itemOrder.findIndex(id => {
      const item = turn.items.get(id);
      return item !== undefined && belongsToAttempt(turn, item, attemptId);
    });
    if (position >= 0)
      before = position;
  }
  turn.itemOrder.splice(before ?? turn.itemOrder.length, 0, itemId);
}

export function reorderedResults(turn: TurnProjection, itemId: string): string[] {
  const item = turn.items.get(itemId);
  if (item === undefined)
    return [];
  const attemptId = item.source?.attemptId ?? item.modelAttemptId;
  if (attemptId === null || !turn.attempts.get(attemptId)?.interleavedToolResults) {
    return [];
  }
  const position = turn.itemOrder.indexOf(itemId);
  if (position < 0)
    return [];
  return turn.itemOrder.slice(position + 1).filter(id => {
    const value = turn.items.get(id);
    return value !== undefined && belongsToAttempt(turn, value, attemptId);
  });
}
/** All checks precede replacement, canonical ordering and accepted-state mutation. */
export function accept(turn: TurnProjection, itemId: string, kind: ItemKind, text: string, phase: AssistantMessagePhase | null, source: CanonicalItemSource | null): void {
  const old = turn.items.get(itemId);
  const replacingSummary = old?.kind.type === 'reasoningSummary' && kind.type === 'reasoningSummary';
  const draftAttempt = old?.modelAttemptId ?? null;
  if (replacingSummary && source !== null && draftAttempt !== null && draftAttempt !== source.attemptId) {
    invalidTransition();
  }
  if (kind.type === 'assistantMessage' && old !== undefined && source !== null && draftAttempt !== source.attemptId) {
    invalidTransition();
  }
  const replacingAssistant = kind.type === 'assistantMessage' && old?.kind.type === 'assistantMessage'
    && source !== null && old.modelAttemptId === source.attemptId;
  if (old !== undefined && (old.completed || old.interrupted
    || !replacingSummary && !replacingAssistant && (!sameValue(old.kind, kind) || old.text !== text)
    || !replacingAssistant && old.nativePhase !== null && phase !== null && old.nativePhase !== phase)) {
    invalidTransition();
  }
  if (source !== null) {
    const attempt = required(turn.attempts.get(source.attemptId));
    const previous = [...turn.items.values()].flatMap(item => item.source === null ? [] : [item.source])
      .filter(value => value.attemptId === source.attemptId);
    if (attempt.outcome !== null || attempt.responseId === null || previous.length !== source.ordinal
      || previous.some(value => source.providerItemId !== null && value.providerItemId === source.providerItemId)
      || !['assistantMessage', 'reasoningSummary', 'toolCall', 'providerNative'].includes(kind.type)) {
      invalidTransition();
    }
  }
  switch (kind.type) {
    case 'toolCall':
      if ([...turn.items].some(([id, item]) => id !== itemId && item.kind.type === 'toolCall'
        && (item.kind.callId === kind.callId || kind.providerCallId !== null && item.kind.providerCallId === kind.providerCallId))) {
        invalidTransition();
      }
      break;
    case 'toolResult': {
      const hasCall = [...turn.items.values()].some(item => item.completed && item.kind.type === 'toolCall' && item.kind.callId === kind.callId);
      const hasResult = [...turn.items].some(([id, item]) => id !== itemId && item.kind.type === 'toolResult' && item.kind.callId === kind.callId);
      if (!hasCall || hasResult)
        invalidTransition();
      break;
    }
    case 'assistantMessage': break;
    case 'hookPrompt':
      if (old !== undefined || text !== '' || phase !== null || source !== null) {
        invalidTransition();
      }
      break;
    case 'reasoningSummary':
      if (phase !== null || !validateSummaryParts(text, kind.parts)) {
        invalidTransition();
      }
      break;
    case 'providerNative': {
      let native: NativeItemData;
      try {
        native = NativeItemData.fromJson(source?.providerDataJson ?? '');
      } catch {
        invalidTransition();
      }
      if (text !== '' || phase !== null || native.itemType !== kind.itemType || ['message', 'function_call'].includes(kind.itemType)) {
        invalidTransition();
      }
      break;
    }
    default: invalidTransition();
  }
  const nativePhase = phase ?? old?.nativePhase ?? null;
  const finalPhase = phase ?? old?.phase ?? null;
  turn.items.set(itemId, {
    kind: structuredClone(kind),
    text,
    reasoningDraft: null,
    modelAttemptId: kind.type === 'reasoningSummary' || kind.type === 'assistantMessage' ? source?.attemptId ?? draftAttempt : null,
    phase: finalPhase,
    nativePhase,
    source: structuredClone(source),
    accepted: true,
    completed: true,
    interrupted: false,
  });
  if (source !== null || !turn.itemOrder.includes(itemId)) {
    placeOutput(turn, itemId, source?.attemptId ?? null);
  }
}
