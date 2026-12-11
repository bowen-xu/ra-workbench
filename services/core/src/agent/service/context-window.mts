// Original service/context_window.rs: journal admission and replacement share the slot.
import { checkpoint_store, token_budget, type checkpoint } from '@research-assistant/agent-core/context';
import type { AgentCancellation } from '../cancellation.mts';
import { AgentServiceError, type AgentSessionService } from '../service.mts';
import { SqliteContextCheckpointStore } from '../repository/context-window-store.mts';

export async function newContextRequest(this: AgentSessionService, conversation: string, turn: string, consume: boolean): Promise<boolean> {
  using slot = this.slot(conversation, false);
  const guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session)
      throw new AgentServiceError('NotOpen');
    if (consume)
      return session.takeNewContextWindowRequest(turn);
    session.requestNewContextWindow(turn);
    return false;
  } finally {
    guard.release();
  }
}

export async function takeCompactSessionStart(this: AgentSessionService, conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
  return this.compactionDb === null ? null : new SqliteContextCheckpointStore(this.compactionDb).takePendingSessionStart(conversation);
}

export async function installContextCheckpoint(this: AgentSessionService, checkpoint: checkpoint.ContextCheckpoint, expected: bigint, cancellation: AgentCancellation): Promise<checkpoint_store.CheckpointInstallation> {
  let held;
  try {
    held = this.slot(checkpoint.conversation_id, false);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Inactive');
  }
  using slot = held;
  const guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session || session.needsRecovery() || session.projection().activeTurn() !== checkpoint.turn_id) {
      throw new checkpoint_store.CheckpointStoreError('Inactive');
    }
    if (session.projection().seq() !== expected) {
      throw new checkpoint_store.CheckpointStoreError('Conflict');
    }
    if (this.compactionDb === null) {
      throw new checkpoint_store.CheckpointStoreError('Unavailable');
    }
    const identity = session.hasTokenBudgetWindow() || checkpoint.binding.kind === 'reset_window' ? await this.restoreTokenBudgetWindowOwned(session, checkpoint.conversation_id, checkpoint.turn_id) : null;
    if (identity?.first === checkpoint.window_id) {
      throw new checkpoint_store.CheckpointStoreError('Invalid');
    }
    if (identity !== null && identity.current !== checkpoint.window_id && identity.previous !== checkpoint.window_id) {
      try {
        const candidate = token_budget.TokenBudgetWindow.restore(identity.number, identity.first, identity.previous, identity.current);
        candidate.advance(checkpoint.window_id);
      } catch {
        throw new checkpoint_store.CheckpointStoreError('Invalid');
      }
    }
    const installed = await new SqliteContextCheckpointStore(this.compactionDb).installOwned(checkpoint, expected, cancellation);
    if (installed.kind === 'installed') {
      if (identity !== null) {
        try {
          session.advanceTokenBudgetWindow(checkpoint.turn_id, identity.current, checkpoint.window_id);
        } catch {
          throw new checkpoint_store.CheckpointStoreError('Invalid');
        }
      }
      session.clearNewContextWindowRequest();
    }
    return installed;
  } finally {
    guard.release();
  }
}
