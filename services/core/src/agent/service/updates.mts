// Original service/updates.rs: bounded long polling of accepted records, SQL resync only on gaps.
import { StoreError, type ConversationId } from '@research-assistant/agent-core/conversation';
import { AgentServiceError, type AgentSessionService, type CommitNotice } from '../service.mts';
import { NoticeError, type NoticeReceiver } from '../service-slot.mts';
import { idle, type AcceptedHistoryUpdate } from './accepted-history.mts';

function acquire(service: AgentSessionService, after: bigint, waitMs: number): () => void {
  if (waitMs > 30000 || after > 9007199254740991n) {
    throw new StoreError('InvalidPage');
  }
  if (service.updateWaiters === 128)
    throw new AgentServiceError('Capacity');
  service.updateWaiters++;
  return () => {
    service.updateWaiters--;
  };
}

export async function waitAcceptedInner(this: AgentSessionService, id: ConversationId, after: bigint, deadline: number, notices: NoticeReceiver<CommitNotice>, signal?: AbortSignal): Promise<AcceptedHistoryUpdate> {
  for (;;) {
    signal?.throwIfAborted();
    const update = this.acceptedHistory.read(id, after);
    if (update !== null)
      return update;
    if (performance.now() >= deadline)
      return idle();
    for (;;) {
      try {
        const notice = await notices.recv(deadline, signal);
        if (notice === null)
          return idle();
        if (notice.conversation_id === id)
          break;
        if (performance.now() >= deadline)
          return idle();
      } catch (cause) {
        if (signal?.aborted)
          throw cause;
        if (cause instanceof NoticeError && cause.kind === 'Lagged')
          break;
        throw new AgentServiceError('Unavailable', cause);
      }
    }
  }
}

export async function waitForAcceptedHistory(this: AgentSessionService, id: ConversationId, after: bigint, waitMs: number, signal?: AbortSignal): Promise<AcceptedHistoryUpdate> {
  const release = acquire(this, after, waitMs);
  try {
    using notices = this.subscribe();
    const deadline = performance.now() + waitMs;
    return await this.waitAcceptedInner(id, after, deadline, notices, signal);
  } finally {
    release();
  }
}

export async function waitForHistory(this: AgentSessionService, id: ConversationId, after: bigint, waitMs: number, signal?: AbortSignal): Promise<bigint | null> {
  const release = acquire(this, after, waitMs);
  try {
    using notices = this.subscribe();
    const deadline = performance.now() + waitMs;
    if (this.acceptedHistory.watermark(id) === null) {
      const page = await this.readSince(id, after, 1, signal);
      this.observeHistorySnapshot(id, page.durable_count);
    }
    const update = await this.waitAcceptedInner(id, after, deadline, notices, signal);
    if (update.resync_required) {
      const page = await this.readSince(id, after, 1, signal);
      this.observeHistorySnapshot(id, page.durable_count);
      return page.durable_count > after ? page.durable_count : null;
    }
    return update.watermark;
  } finally {
    release();
  }
}
