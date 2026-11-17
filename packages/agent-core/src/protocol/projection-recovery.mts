// Port of protocol/projection_recovery.rs at Workbench c54f796.
import type {ProjectionState} from './projection-types.mts';
export function hasUnknownToolOutcome(state: ProjectionState): boolean {
  return state.turnOrder.some(id => {
    const turn = state.turns.get(id);
    if (turn === undefined) return false;
    if (turn.pendingToolReceipts.size !== 0) return true;
    const recovery = turn.failure?.[1] === 'recovery';
    return [...turn.items.values()].some(call => call.completed && (recovery || turn.outcome !== null && call.accepted)
      && call.kind.type === 'toolCall' && ![...turn.items.values()].some(result => result.completed
        && result.kind.type === 'toolResult' && call.kind.type === 'toolCall' && result.kind.callId === call.kind.callId));
  });
}
