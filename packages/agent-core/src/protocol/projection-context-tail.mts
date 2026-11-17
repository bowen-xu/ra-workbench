// Port of protocol/projection_context_tail.rs production methods at Workbench c54f796.
import type {ProjectionState} from './projection-types.mts';
import {cloneState, invalidTransition, required} from './projection-types.mts';
import {hasUnknownToolOutcome} from './projection-recovery.mts';
export function contextTail(state: ProjectionState, watermark: bigint): ProjectionState {
  if (watermark > state.seq || state.activeTurn !== null || hasUnknownToolOutcome(state)) invalidTransition();
  const tail = cloneState(state);
  for (const turn of tail.turns.values()) {
    for (const itemId of turn.itemOrder) {
      const [start, last] = required(state.itemSequences.get(itemId));
      if (start <= watermark && last > watermark) invalidTransition();
    }
    for (const id of turn.items.keys()) {
      const range = state.itemSequences.get(id);
      if (range === undefined || range[1] <= watermark) turn.items.delete(id);
    }
    turn.itemOrder = turn.itemOrder.filter(id => turn.items.has(id));
    for (const item of turn.items.values()) {
      if (item.kind.type === 'toolResult' && ![...turn.items.values()].some(call => call.kind.type === 'toolCall'
        && item.kind.type === 'toolResult' && call.kind.callId === item.kind.callId)) invalidTransition();
    }
  }
  return tail;
}
export function turnStartedAfter(state: ProjectionState, turnId: string, watermark: bigint): boolean {
  const seq = state.turnStartSequences.get(turnId);
  return seq !== undefined && seq > watermark;
}
