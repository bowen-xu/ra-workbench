// Port of protocol/projection_rollback.rs at Workbench c54f796.
// Codex user-boundary rollback, e363b08c, Apache-2.0. Physical journal is append-only; tools are never undone.
import type { ProjectionState } from './projection-types.mts';
import { invalidTransition } from './projection-types.mts';
import { hasUnknownToolOutcome } from './projection-recovery.mts';

export function rollback(state: ProjectionState, lastTurn: string, userTurns: number): void {
  if (state.activeTurn !== null || hasUnknownToolOutcome(state) || state.turnOrder.at(-1) !== lastTurn || userTurns === 0) {
    invalidTransition();
  }
  let remaining = userTurns;
  let cut: number | undefined;
  for (let index = state.turnOrder.length - 1; index >= 0; index--) {
    const id = state.turnOrder[index];
    const turn = id === undefined ? undefined : state.turns.get(id);
    if (turn !== undefined && [...turn.items.values()].some(item => item.kind.type === 'userMessage')) {
      remaining--;
      if (remaining === 0) {
        cut = index;
        break;
      }
    }
  }
  if (cut === undefined)
    invalidTransition();
  for (const id of state.turnOrder.splice(cut))
    state.turns.delete(id); // Keep all historical identity indexes, including removed turns/items.
}
