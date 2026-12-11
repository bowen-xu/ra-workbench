// Original service/payloads.rs: the caller retains the same exclusive session owner.
import { AgentEvent, type EventPayload } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import { SessionError, type DurableConversation, type CommittedBatch } from '@research-assistant/agent-core/session';
import { AgentServiceError, nowMs, type AgentSessionService } from '../service.mts';

export async function commitPayloadsOwned(this: AgentSessionService, id: ConversationId, requestId: string, payloads: readonly EventPayload[], session: DurableConversation, signal?: AbortSignal): Promise<CommittedBatch> {
  try {
    if (payloads.length === 0 || payloads.length > 500) {
      throw new SessionError('InvalidBatch');
    }
    const timestamp = nowMs();
    let seq = session.projection().seq();
    const events = payloads.map(payload => {
      if (seq === 0xffffffffffffffffn)
        throw new SessionError('InvalidBatch');
      seq++;
      try {
        return AgentEvent.new(id, seq, timestamp, requestId, payload);
      } catch {
        throw new SessionError('InvalidBatch');
      }
    });
    const receipt = await session.commit(events, signal);
    this.notify(id, receipt);
    return receipt;
  } catch (cause) {
    if (cause instanceof SessionError)
      throw new AgentServiceError('Session', cause);
    throw cause;
  }
}
