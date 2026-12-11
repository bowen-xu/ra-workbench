// Original service/rollback.rs: task admission and durable session serialize rollback.
import { AgentEvent, type EventPayload } from '@research-assistant/agent-core/protocol';
import { HistoryQuery, StoreError, type ConversationId } from '@research-assistant/agent-core/conversation';
import { DurableConversation, SessionError, type CommittedBatch } from '@research-assistant/agent-core/session';
import { AgentServiceError, freshLease, nowMs, type AgentSessionService } from '../service.mts';

export interface ConversationRollbackRequest {
  conversation_id: ConversationId;
  request_id: string;
  expected_watermark: bigint;
  expected_last_turn: string;
  user_turns: number;
}

export async function rollbackConversation(this: AgentSessionService, request: ConversationRollbackRequest): Promise<CommittedBatch> {
  try {
    if (request.request_id === '00000000-0000-0000-0000-000000000000' || request.expected_last_turn === '00000000-0000-0000-0000-000000000000' || request.user_turns === 0 || request.expected_watermark >= 9007199254740991n) {
      throw new SessionError('InvalidBatch');
    }
    // Eager job owns admission/guard through completion; abandoning the waiter cannot drop it.
    const worker = rollbackOwned.call(this, request);
    return await worker;
  } catch (cause) {
    if (cause instanceof SessionError)
      throw new AgentServiceError('Session', cause);
    if (cause instanceof StoreError)
      throw new AgentServiceError('Storage', cause);
    throw cause;
  }
}

async function rollbackOwned(this: AgentSessionService, request: ConversationRollbackRequest): Promise<CommittedBatch> {
  const id = request.conversation_id;
  let reservation;
  try {
    reservation = this.taskRegistry.reserveIdle(id);
  } catch (cause) {
    throw new AgentServiceError(['Active', 'Capacity'].includes((cause as {
      kind: string;
    }).kind) ? 'Active' : 'Unavailable', cause);
  }
  using admission = reservation;
  using slot = this.slot(id, true);
  const guard = await slot.lock();
  try {
    guard.owner.value ??= await DurableConversation.resume(this.store, freshLease(id));
    const session = guard.owner.value;
    if (session.needsRecovery() || session.projection().hasUnknownToolOutcome()) {
      throw new SessionError('RecoveryRequired');
    }
    if (session.projection().activeTurn() !== null) {
      throw new AgentServiceError('Active');
    }
    const payload: EventPayload = {
      type: 'conversationRolledBack',
      turnId: request.expected_last_turn,
      userTurns: request.user_turns,
    };
    if (session.projection().seq() !== request.expected_watermark) {
      if (session.projection().seq() > request.expected_watermark) {
        const page = await this.store.history(HistoryQuery.new(id, request.expected_watermark, 1));
        const event = page.items[0];
        const savedPayload = event?.payload();
        if (event?.requestId() === request.request_id && savedPayload?.type === 'conversationRolledBack' && savedPayload.turnId === request.expected_last_turn && savedPayload.userTurns === request.user_turns) {
          return { watermark: event.seq(), events: [event.clone()] };
        }
      }
      throw new AgentServiceError('RollbackConflict');
    }
    let event;
    try {
      event = AgentEvent.new(id, request.expected_watermark + 1n, nowMs(), request.request_id, payload);
    } catch {
      throw new SessionError('InvalidBatch');
    }
    const receipt = await session.commit([event]);
    this.notify(id, receipt);
    return receipt;
  } finally {
    guard.release();
  }
}
