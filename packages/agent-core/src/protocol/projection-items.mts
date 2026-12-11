// Item branches moved from protocol/projection.rs at Workbench c54f796.
import type { TurnProjection } from './projection-types.mts';
import { invalidTransition, required } from './projection-types.mts';
import type { EventPayload } from './event.wire.mts';
import { ReasoningSummaryDraft } from './reasoning.mts';
import { activeAttempt, reasoningProgress } from './projection-reasoning.mts';
import { accept, placeOutput } from './projection-acceptance.mts';

export function applyItemEvent(turn: TurnProjection, payload: EventPayload): boolean {
  switch (payload.type) {
    case 'itemStarted': {
      const { kind, itemId } = payload;
      const modelAttempt = kind.type === 'reasoningSummary' ? activeAttempt(turn) ?? invalidTransition()
        : kind.type === 'assistantMessage' ? activeAttempt(turn) : null;
      if (kind.type === 'providerNative' || kind.type === 'hookPrompt') {
        invalidTransition();
      }
      if (kind.type === 'toolCall' && [...turn.items.values()].some(item => item.kind.type === 'toolCall'
        && (item.kind.callId === kind.callId || kind.providerCallId !== null && item.kind.providerCallId === kind.providerCallId))) {
        invalidTransition();
      }
      if (kind.type === 'toolResult') {
        const hasCall = [...turn.items.values()].some(item => item.completed && item.kind.type === 'toolCall' && item.kind.callId === kind.callId);
        const hasResult = [...turn.items.values()].some(item => item.kind.type === 'toolResult' && item.kind.callId === kind.callId);
        if (!hasCall || hasResult)
          invalidTransition();
      }
      placeOutput(turn, itemId, modelAttempt);
      turn.items.set(itemId, {
        kind: structuredClone(kind),
        phase: null,
        nativePhase: null,
        source: null,
        accepted: false,
        text: '',
        reasoningDraft: kind.type === 'reasoningSummary' ? new ReasoningSummaryDraft() : null,
        modelAttemptId: modelAttempt,
        completed: false,
        interrupted: false,
      });
      return true;
    }
    case 'textDelta': {
      const item = required(turn.items.get(payload.itemId));
      if (item.completed || item.interrupted || ['contextCompaction', 'providerNative', 'reasoningSummary'].includes(item.kind.type)) {
        invalidTransition();
      }
      item.text += payload.text;
      return true;
    }
    case 'reasoningSummaryPartAdded':
      reasoningProgress(required(turn.items.get(payload.itemId)), activeAttempt(turn), payload.summaryIndex, null);
      return true;
    case 'reasoningSummaryDelta':
      reasoningProgress(required(turn.items.get(payload.itemId)), activeAttempt(turn), payload.summaryIndex, payload.text);
      return true;
    case 'itemAccepted':
      accept(turn, payload.itemId, payload.kind, payload.text, payload.phase, payload.source);
      return true;
    case 'itemPhaseChanged': {
      const item = required(turn.items.get(payload.itemId));
      if (item.completed || item.interrupted || item.kind.type !== 'assistantMessage' || item.phase !== null) {
        invalidTransition();
      }
      item.phase = payload.phase;
      if (payload.native)
        item.nativePhase = payload.phase;
      return true;
    }
    case 'modelOutputOrder': {
      const start = turn.itemOrder.length - payload.itemIds.length;
      if (start < 0)
        invalidTransition();
      const existing = new Set(turn.itemOrder.slice(start));
      const ordered = new Set(payload.itemIds);
      if (existing.size !== ordered.size || [...existing].some(id => !ordered.has(id)) || ordered.size !== payload.itemIds.length
        || payload.itemIds.some(id => {
          const item = turn.items.get(id);
          return turn.orderedOutputItems.has(id) || item === undefined || !item.completed || item.interrupted
            || item.source !== null || !['assistantMessage', 'toolCall'].includes(item.kind.type);
        })) {
        invalidTransition();
      }
      turn.itemOrder.splice(start, payload.itemIds.length, ...payload.itemIds);
      for (const id of payload.itemIds)
        turn.orderedOutputItems.add(id);
      return true;
    }
    case 'itemCompleted': {
      const item = required(turn.items.get(payload.itemId));
      if (item.completed || item.interrupted || item.kind.type === 'reasoningSummary') {
        invalidTransition();
      }
      item.completed = true;
      return true;
    }
    default: return false;
  }
}
