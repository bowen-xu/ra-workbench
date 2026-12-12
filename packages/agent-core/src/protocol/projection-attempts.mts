// Model-attempt branches moved from protocol/projection.rs at Workbench c54f796.
import type { TurnProjection } from './projection-types.mts';
import { invalidTransition, required } from './projection-types.mts';
import type { EventPayload, TurnPhase } from './event.wire.mts';

export function allowedPhase(from: TurnPhase, to: TurnPhase): boolean {
  return from === to || from === 'preparing' && ['runningModel', 'awaitingInput'].includes(to)
    || from === 'runningModel' && ['runningTools', 'awaitingInput', 'awaitingApproval'].includes(to)
    || from === 'runningTools' && ['runningModel', 'awaitingInput', 'awaitingApproval'].includes(to)
    || ['awaitingInput', 'awaitingApproval'].includes(from) && ['runningModel', 'runningTools'].includes(to);
}

export function applyAttemptEvent(turn: TurnProjection, payload: EventPayload): boolean {
  switch (payload.type) {
    case 'modelRequestStarted':
      if (turn.phase !== 'runningModel' || turn.attempts.has(payload.attemptId)
        || [...turn.attempts.values()].some(attempt => attempt.outcome === null)) {
        invalidTransition();
      }
      turn.attemptOrder.push(payload.attemptId);
      turn.attempts.set(payload.attemptId, {
        interleavedToolResults: false,
        requestedModel: structuredClone(payload.model),
        actualModel: null,
        responseId: null,
        outcome: null,
        inputTokens: null,
        outputTokens: null,
        failureCategory: null,
      });
      return true;
    case 'modelOutputInterleavingStarted': {
      if ([...turn.items.values()].some(item => item.modelAttemptId === payload.attemptId || item.source?.attemptId === payload.attemptId)) {
        invalidTransition();
      }
      const attempt = required(turn.attempts.get(payload.attemptId));
      if (attempt.outcome !== null || attempt.responseId !== null || attempt.interleavedToolResults) {
        invalidTransition();
      }
      attempt.interleavedToolResults = true;
      return true;
    }
    case 'modelResponseStarted': {
      const attempt = required(turn.attempts.get(payload.attemptId));
      if (attempt.outcome !== null || attempt.responseId !== null
        || payload.model !== null && attempt.requestedModel.providerId !== payload.model.providerId) {
        invalidTransition();
      }
      attempt.responseId = payload.responseId;
      attempt.actualModel = structuredClone(payload.model);
      return true;
    }
    case 'modelIdentityObserved': {
      const attempt = required(turn.attempts.get(payload.attemptId));
      if (attempt.outcome !== null || attempt.responseId === null || attempt.requestedModel.providerId !== payload.model.providerId) {
        invalidTransition();
      }
      attempt.actualModel = structuredClone(payload.model);
      return true;
    }
    case 'modelRequestFinished':
    case 'modelCompactionFinished': {
      const attempt = required(turn.attempts.get(payload.attemptId));
      const standalone = payload.type === 'modelCompactionFinished';
      if (attempt.outcome !== null || standalone === (attempt.responseId !== null)) {
        invalidTransition();
      }
      attempt.outcome = 'completed';
      attempt.inputTokens = payload.inputTokens;
      attempt.outputTokens = payload.outputTokens;
      return true;
    }
    case 'modelRequestFailed': {
      const attempt = required(turn.attempts.get(payload.attemptId));
      if (attempt.outcome !== null)
        invalidTransition();
      attempt.outcome = 'failed';
      attempt.failureCategory = payload.category;
      for (const item of turn.items.values()) {
        if (!item.completed && (item.kind.type === 'assistantMessage'
          || item.kind.type === 'reasoningSummary' && item.modelAttemptId === payload.attemptId)) {
          item.interrupted = true;
        }
      }
      return true;
    }
    case 'phaseChanged':
      if (!allowedPhase(turn.phase, payload.phase))
        invalidTransition();
      turn.phase = payload.phase;
      return true;
    default: return false;
  }
}
