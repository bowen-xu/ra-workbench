// Original tasks/reservation.rs: exclusive non-running lifecycle operations share admission.
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { AgentTaskRegistry, TaskRegistryError, MAX_TASKS } from '../tasks.mts';

export class IdleReservation implements Disposable {
  private disposed = false;
  constructor(readonly registry: AgentTaskRegistry, readonly id: ConversationId) { }
  [Symbol.dispose](): void {
    if (this.disposed)
      return;
    this.disposed = true;
    this.registry.state.reservations.delete(this.id);
    this.registry.state.batchReservations.delete(this.id);
    for (const notify of [...this.registry.reservationWaiters])
      notify();
  }
}

export async function waitForReservations(this: AgentTaskRegistry): Promise<void> {
  for (;;) {
    let resolve!: () => void;
    const changed = new Promise<void>(done => {
      resolve = done;
    });
    this.reservationWaiters.add(resolve);
    try {
      if (this.state.reservations.size === 0)
        return;
      await changed;
    } finally {
      this.reservationWaiters.delete(resolve);
    }
  }
}

export function reserveIdle(this: AgentTaskRegistry, id: ConversationId): IdleReservation {
  return reserveIdleOwned(this, id, false);
}

export function reserveIdleForBatch(this: AgentTaskRegistry, id: ConversationId): IdleReservation {
  return reserveIdleOwned(this, id, true);
}

export function reserveIdleOwned(registry: AgentTaskRegistry, id: ConversationId, batch: boolean): IdleReservation {
  const state = registry.state;
  if (state.closing)
    throw new TaskRegistryError('Closing');
  AgentTaskRegistry.retainFinished(state);
  if (state.tasks.has(id) || state.reservations.has(id)) {
    throw new TaskRegistryError('Active');
  }
  if (!batch && state.tasks.size + Math.max(0, state.reservations.size - state.batchReservations.size) >= MAX_TASKS) {
    throw new TaskRegistryError('Capacity');
  }
  state.reservations.add(id);
  if (batch)
    state.batchReservations.add(id);
  return new IdleReservation(registry, id);
}
