// Original service/shutdown.rs: permanent admission closure, retryable authoritative reconciliation.
import { randomUUID } from 'node:crypto';
import { DurableConversation, SessionError } from '@research-assistant/agent-core/session';
import { StoreError } from '@research-assistant/agent-core/conversation';
import { AgentServiceError, freshLease, nowMs, type AgentSessionService } from '../service.mts';

export async function shutdown(this: AgentSessionService): Promise<void> {
  let mcpFailure: {
    cause: unknown;
  } | null = null;
  try {
    await this.clearMcpRuntime();
  } catch (cause) {
    mcpFailure = { cause };
  }
  try {
    if (process.platform !== 'win32')
      this.processRegistry.beginShutdown();
    await this.taskRegistry.shutdown();
    if (process.platform !== 'win32')
      await this.processRegistry.shutdown();
  } catch (cause) {
    throw new AgentServiceError('Unavailable', cause);
  }
  const slots = [...this.sessions].map(([id, slot]) => [id, slot.retain()] as const);
  try {
    for (const [id, slot] of slots) {
      const guard = await slot.lock();
      try {
        let session = guard.owner.value;
        if (session === null || session.needsRecovery()) {
          this.clearOwner(guard.owner);
          try {
            session = await DurableConversation.resume(this.store, freshLease(id));
            guard.owner.value = session;
          } catch (cause) {
            if (cause instanceof SessionError && cause.original instanceof StoreError && cause.original.code === 'NotFound') {
              continue;
            }
            throw cause;
          }
        }
        try {
          await this.checkLegacyRecovery(id, session);
        } catch (cause) {
          if (cause instanceof AgentServiceError && cause.kind === 'LegacyMigrationIncomplete') {
            this.clearOwner(guard.owner);
            continue;
          }
          throw cause;
        }
        const receipt = await session.interruptRecoveredTurn(randomUUID(), nowMs());
        if (receipt)
          this.notify(id, receipt);
        this.clearOwner(guard.owner);
      } finally {
        guard.release();
      }
    }
  } finally {
    for (const [, slot] of slots)
      slot[Symbol.dispose]();
  }
  this.invalidateAllAcceptedHistory();
  await this.invalidateHistorySnapshots(null);
  if (mcpFailure !== null) {
    throw new AgentServiceError('Unavailable', mcpFailure.cause);
  }
}
