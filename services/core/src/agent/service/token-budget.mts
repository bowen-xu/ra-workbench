// Original service/token_budget.rs: exclusive session token-window publication.
import { checkpoint_store, token_budget } from '@research-assistant/agent-core/context';
import { SessionError, type DurableConversation } from '@research-assistant/agent-core/session';
import { StoreError } from '@research-assistant/agent-core/conversation';
import type { AgentCancellation } from '../cancellation.mts';
import type { AgentSessionService } from '../service.mts';
import { waitOwned } from '../../runtime-plugins/native/owned-task.mts';
import { SqliteContextCheckpointStore } from '../repository/context-window-store.mts';
import type { WindowIdentity } from '../repository/context-windows/identity.mts';
import type { FragmentBatch } from '../repository/context-fragments.mts';

export async function initialWindowMetadata(this: AgentSessionService, conversation: string, turn: string, signal: AgentCancellation): Promise<string> {
  const identity = await this.prepareTokenBudgetWindow(conversation, turn);
  if (identity.number !== 0n) {
    throw new checkpoint_store.CheckpointStoreError('Conflict');
  }
  if (this.compactionDb === null) {
    throw new checkpoint_store.CheckpointStoreError('Unavailable');
  }
  const store = new SqliteContextCheckpointStore(this.compactionDb);
  let history;
  try {
    history = await this.open(conversation);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Unavailable');
  }
  const saved = await store.initialMetadata(conversation, identity.current, history.seq());
  if (saved !== null)
    return saved;
  // No slot lock across external memory I/O. Retain and cancel the real operation owner.
  if (signal.isCancelled()) {
    throw new checkpoint_store.CheckpointStoreError('Canceled');
  }
  let hint: string | null;
  try {
    hint = await waitOwned(this.threadHint(conversation), signal.signalOwner.signal);
  } catch (cause) {
    if (signal.isCancelled()) {
      throw new checkpoint_store.CheckpointStoreError('Canceled');
    }
    throw cause;
  }
  let retained;
  try {
    retained = this.slot(conversation, false);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Inactive');
  }
  using slot = retained;
  const guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session)
      throw new checkpoint_store.CheckpointStoreError('Inactive');
    const current = await this.restoreTokenBudgetWindowOwned(session, conversation, turn);
    if (current.number !== identity.number || current.first !== identity.first || current.previous !== identity.previous || current.current !== identity.current) {
      throw new checkpoint_store.CheckpointStoreError('Conflict');
    }
    const message = new token_budget.TokenBudgetContext({
      conversation_id: conversation,
      first_window_id: identity.first,
      previous_window_id: null,
      window_id: identity.current,
      thread_hint: hint,
    }).intoMessage();
    if (message.kind !== 'developer') {
      throw new checkpoint_store.CheckpointStoreError('Invalid');
    }
    return await store.recordInitialMetadata({
      conversation,
      window: identity.current,
      boundary: session.projection().seq(),
      turn,
      body: message.text,
    }, signal);
  } finally {
    guard.release();
  }
}

export async function threadHint(this: AgentSessionService, conversation: string): Promise<string | null> {
  if (process.platform === 'win32')
    return null;
  await using runtime = await this.mcpRuntime();
  return runtime === null ? null : await runtime.threadHint(conversation);
}

export async function contextFragments(this: AgentSessionService, conversation: string, window: string | null, after: bigint): Promise<Map<string, string[]>> {
  if (this.compactionDb === null)
    return new Map();
  const batches = await new SqliteContextCheckpointStore(this.compactionDb).contextFragments(conversation, window, after);
  const fragments = new Map<string, string[]>();
  for (const batch of batches) {
    fragments.set(batch.anchor_item_id, [...(fragments.get(batch.anchor_item_id) ?? []), ...batch.fragments]);
  }
  return fragments;
}

export async function tokenBudgetDecision(this: AgentSessionService, conversation: string, turn: string, policy: token_budget.TokenBudgetPolicy, status: token_budget.TokenBudgetStatus, needsFollowUp: boolean): Promise<token_budget.TokenBudgetDecision> {
  let retained;
  try {
    retained = this.slot(conversation, false);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Inactive');
  }
  using slot = retained;
  const guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session)
      throw new checkpoint_store.CheckpointStoreError('Inactive');
    const identity = await this.restoreTokenBudgetWindowOwned(session, conversation, turn);
    let prepared;
    try {
      prepared = session.preparePostSamplingTokenBudget(turn, identity.current, policy, status, needsFollowUp);
    } catch {
      throw new checkpoint_store.CheckpointStoreError('Conflict');
    }
    const decision = prepared.decision();
    const fragments = [
      ...(decision.reminder === null ? [] : [decision.reminder]),
      ...(decision.fallback === null ? [] : [decision.fallback]),
    ];
    if (fragments.length === 0) {
      try {
        return session.commitPostSamplingTokenBudget(turn, prepared);
      } catch {
        throw new checkpoint_store.CheckpointStoreError('Conflict');
      }
    }
    const history = session.projection(), projected = history.turn(turn);
    if (!projected)
      throw new checkpoint_store.CheckpointStoreError('Inactive');
    const anchor = [...projected.itemOrder].reverse().find(id => {
      const item = projected.items.get(id);
      return item?.completed && (item.kind.type === 'assistantMessage' || typeof item.kind === 'object' && item.kind.type === 'toolResult');
    });
    if (!anchor)
      throw new checkpoint_store.CheckpointStoreError('Invalid');
    const batch: FragmentBatch = {
      conversation_id: conversation,
      window_id: identity.current,
      boundary_seq: history.seq(),
      turn_id: turn,
      anchor_item_id: anchor,
      fragments,
    };
    if (this.compactionDb === null) {
      throw new checkpoint_store.CheckpointStoreError('Unavailable');
    }
    const store = new SqliteContextCheckpointStore(this.compactionDb);
    let persistenceError: unknown;
    try {
      return await session.persistPostSamplingTokenBudget(turn, prepared, async () => {
        try {
          await store.recordContextFragments(batch);
        } catch (cause) {
          persistenceError = cause;
          throw new SessionError('Storage', new StoreError('Unavailable'));
        }
      });
    } catch {
      throw persistenceError ?? new checkpoint_store.CheckpointStoreError('Unavailable');
    }
  } finally {
    guard.release();
  }
}

export async function prepareTokenBudgetWindow(this: AgentSessionService, conversation: string, turn: string): Promise<WindowIdentity> {
  let retained;
  try {
    retained = this.slot(conversation, false);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Inactive');
  }
  using slot = retained;
  const guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session)
      throw new checkpoint_store.CheckpointStoreError('Inactive');
    return await this.restoreTokenBudgetWindowOwned(session, conversation, turn);
  } finally {
    guard.release();
  }
}

export async function restoreTokenBudgetWindowOwned(this: AgentSessionService, session: DurableConversation, conversation: string, turn: string): Promise<WindowIdentity> {
  if (session.needsRecovery() || session.projection().activeTurn() !== turn) {
    throw new checkpoint_store.CheckpointStoreError('Inactive');
  }
  if (this.compactionDb === null) {
    throw new checkpoint_store.CheckpointStoreError('Unavailable');
  }
  const identity = await new SqliteContextCheckpointStore(this.compactionDb).windowIdentity(conversation);
  try {
    session.restoreTokenBudgetWindow(turn, identity.number, identity.first, identity.previous, identity.current);
  } catch {
    throw new checkpoint_store.CheckpointStoreError('Conflict');
  }
  return identity;
}
