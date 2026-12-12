// Port of protocol/projection.rs at Workbench c54f796. Journal replay grants no tool permissions.
import type { AgentEvent } from './event.mts';
import type { EventPayload } from './event.wire.mts';
import type { ConversationId } from '../conversation/identity.mts';
import type { ApplyResult, ProjectionState, TurnProjection } from './projection-types.mts';
import { cloneState, invalidTransition, ProjectionError, required, sameValue } from './projection-types.mts';
import { applyAttemptEvent } from './projection-attempts.mts';
import { applyItemEvent } from './projection-items.mts';
import { reorderedResults } from './projection-acceptance.mts';
import { hasUnknownToolOutcome } from './projection-recovery.mts';
import { rollback } from './projection-rollback.mts';
import { contextTail, turnStartedAfter } from './projection-context-tail.mts';

export type { ApplyResult, ItemProjection, ModelAttemptProjection, TurnProjection } from './projection-types.mts';
export { ProjectionError } from './projection-types.mts';

export class ConversationProjection {
  #state: ProjectionState;
  constructor(conversationId: ConversationId) {
    this.#state = {
      conversationId,
      seq: 0n,
      activeTurn: null,
      turnOrder: [],
      turns: new Map(),
      turnStartSequences: new Map(),
      itemSequences: new Map(),
    };
  }
  static new(conversationId: ConversationId): ConversationProjection {
    return new ConversationProjection(conversationId);
  }
  clone(): ConversationProjection {
    const copy = new ConversationProjection(this.#state.conversationId);
    copy.#state = cloneState(this.#state);
    return copy;
  }
  equals(other: ConversationProjection): boolean {
    return sameValue(this.#state, other.#state);
  }
  seq(): bigint {
    return this.#state.seq;
  }
  conversationId(): ConversationId {
    return this.#state.conversationId;
  }
  turnOrder(): readonly string[] {
    return this.#state.turnOrder;
  }
  turn(id: string): TurnProjection | undefined {
    return this.#state.turns.get(id);
  }
  activeTurn(): string | null {
    return this.#state.activeTurn;
  }
  hasUnknownToolOutcome(): boolean {
    return hasUnknownToolOutcome(this.#state);
  }
  contextTail(watermark: bigint): ConversationProjection {
    const tail = new ConversationProjection(this.#state.conversationId);
    tail.#state = contextTail(this.#state, watermark);
    return tail;
  }
  turnStartedAfter(turnId: string, watermark: bigint): boolean {
    return turnStartedAfter(this.#state, turnId, watermark);
  }
  protected rollback(lastTurn: string, userTurns: number): void {
    rollback(this.#state, lastTurn, userTurns);
  }
  /** Replay immutable events; duplicate sequence values are ignored and gaps require readSince recovery. */
  apply(event: AgentEvent): ApplyResult {
    const state = this.#state;
    const seq = event.seq();
    const payload = event.payload();
    if (event.conversationId() !== state.conversationId) {
      throw new ProjectionError('WrongConversation');
    }
    if (seq <= state.seq)
      return 'alreadyApplied';
    if (seq !== state.seq + 1n) {
      throw new ProjectionError('Gap', { expected: state.seq + 1n, received: seq });
    }
    if (payload.type === 'conversationRolledBack') {
      this.rollback(payload.turnId, payload.userTurns);
      state.seq = seq;
      return 'applied';
    }
    const turnId = payload.turnId;
    if (payload.type === 'turnStarted') {
      if (state.activeTurn !== null || hasUnknownToolOutcome(state) || state.turnStartSequences.has(turnId)) {
        invalidTransition();
      }
      state.turnOrder.push(turnId);
      state.turns.set(turnId, {
        taskKind: payload.taskKind,
        contextSnapshotId: payload.contextSnapshotId,
        model: structuredClone(payload.model),
        phase: 'preparing',
        outcome: null,
        failure: null,
        itemOrder: [],
        pendingToolReceipts: new Set(),
        childCreationIntents: new Map(),
        childSubmissionRequests: new Map(),
        orderedOutputItems: new Set(),
        items: new Map(),
        inputTokens: null,
        outputTokens: null,
        attemptOrder: [],
        attempts: new Map(),
      });
      state.activeTurn = turnId;
    } else {
      if (state.activeTurn !== turnId)
        invalidTransition();
      if (payload.type === 'childCreationPrepared' && [...state.turns.values()].some(turn => [...turn.childCreationIntents.values()].some(intent => intent.id === payload.childId || intent.operation_id === payload.operationId))) {
        invalidTransition();
      }
      if (payload.type === 'itemStarted' && state.itemSequences.has(payload.itemId)) {
        invalidTransition();
      }
      if (payload.type === 'itemAccepted' && state.itemSequences.has(payload.itemId) && !state.turns.get(turnId)?.items.has(payload.itemId)) {
        invalidTransition();
      }
      const turn = required(state.turns.get(turnId));
      if (turn.failure !== null && payload.type !== 'turnFinished') {
        invalidTransition();
      }
      if (!applyAttemptEvent(turn, payload) && !applyItemEvent(turn, payload)) {
        this.#applyTurnEvent(turn, payload);
      }
    }
    this.#recordSequences(payload, seq);
    state.seq = seq;
    return 'applied';
  }
  #applyTurnEvent(turn: TurnProjection, payload: EventPayload): void {
    switch (payload.type) {
      case 'childCreationPrepared': {
        if (turn.childCreationIntents.has(payload.callId) || [...turn.childCreationIntents.values()].some(intent => intent.id === payload.childId || intent.operation_id === payload.operationId)
          || ![...turn.items.values()].some(item => item.accepted && item.completed && item.kind.type === 'toolCall'
            && item.kind.callId === payload.callId && item.kind.name === 'research_spawn_subtask'
            && item.kind.namespace === null && item.kind.providerCallId !== null)
          || [...turn.items.values()].some(item => item.kind.type === 'toolResult' && item.kind.callId === payload.callId)) {
          invalidTransition();
        }
        turn.childCreationIntents.set(payload.callId, {
          operation_id: payload.operationId,
          id: payload.childId,
          binding: structuredClone(payload.binding),
        });
        if (payload.submissionRequestId !== null) {
          turn.childSubmissionRequests.set(payload.callId, payload.submissionRequestId);
        }
        return;
      }
      case 'toolReceiptPending':
        if (turn.pendingToolReceipts.has(payload.callId) || ![...turn.items.values()].some(item => item.completed
          && item.kind.type === 'toolCall' && item.kind.callId === payload.callId)
          || [...turn.items.values()].some(item => item.kind.type === 'toolResult' && item.kind.callId === payload.callId)) {
          invalidTransition();
        }
        turn.pendingToolReceipts.add(payload.callId);
        return;
      case 'toolReceiptConfirmed':
        if (!turn.pendingToolReceipts.has(payload.callId) || ![...turn.items.values()].some(item => item.completed
          && item.kind.type === 'toolResult' && item.kind.callId === payload.callId)) {
          invalidTransition();
        }
        turn.pendingToolReceipts.delete(payload.callId);
        return;
      case 'usage':
        if (payload.inputTokens !== null && turn.inputTokens !== null && payload.inputTokens < turn.inputTokens
          || payload.outputTokens !== null && turn.outputTokens !== null && payload.outputTokens < turn.outputTokens) {
          invalidTransition();
        }
        turn.inputTokens = payload.inputTokens;
        turn.outputTokens = payload.outputTokens;
        return;
      case 'turnFailed':
        if (turn.failure !== null)
          invalidTransition();
        turn.failure = [payload.error, payload.category];
        return;
      case 'turnFinished': {
        const items = [...turn.items.values()];
        if (turn.failure !== null && payload.outcome !== 'failed')
          invalidTransition();
        if (payload.outcome === 'completed' && (turn.pendingToolReceipts.size !== 0
          || [...turn.attempts.values()].some(attempt => attempt.outcome === null)
          || items.some(item => !(item.completed || item.interrupted && ['assistantMessage', 'reasoningSummary'].includes(item.kind.type)))
          || items.some(item => item.kind.type === 'toolCall' && !items.some(result => result.completed
            && result.kind.type === 'toolResult' && item.kind.type === 'toolCall' && result.kind.callId === item.kind.callId)))) {
          invalidTransition();
        }
        for (const item of items)
          if (!item.completed)
            item.interrupted = true;
        for (const attempt of turn.attempts.values()) {
          if (attempt.outcome === null)
            attempt.outcome = payload.outcome;
        }
        turn.outcome = payload.outcome;
        this.#state.activeTurn = null;
        return;
      }
      default: invalidTransition();
    }
  }
  #recordSequences(payload: EventPayload, seq: bigint): void {
    const state = this.#state;
    const updateLast = (id: string): void => {
      const range = state.itemSequences.get(id);
      if (range !== undefined)
        range[1] = seq;
    };
    switch (payload.type) {
      case 'turnStarted':
        state.turnStartSequences.set(payload.turnId, seq);
        break;
      case 'itemStarted':
      case 'itemAccepted': {
        if (payload.type === 'itemStarted' || !state.itemSequences.has(payload.itemId)) {
          state.itemSequences.set(payload.itemId, [seq, seq]);
        } else {
          updateLast(payload.itemId);
        }
        const turn = state.turns.get(payload.turnId);
        if (turn !== undefined) {
          for (const id of reorderedResults(turn, payload.itemId))
            updateLast(id);
        }
        break;
      }
      case 'textDelta':
      case 'reasoningSummaryPartAdded':
      case 'reasoningSummaryDelta':
      case 'itemPhaseChanged':
      case 'itemCompleted':
        updateLast(payload.itemId);
        break;
      case 'modelOutputOrder':
        for (const id of payload.itemIds)
          updateLast(id);
        break;
      case 'turnFinished':
        for (const [id, item] of state.turns.get(payload.turnId)?.items ?? []) {
          if (item.interrupted)
            updateLast(id);
        }
        break;
      default: break;
    }
  }
}
