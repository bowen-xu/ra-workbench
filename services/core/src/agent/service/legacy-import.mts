// Original service/legacy_import.rs: one writer remains held through archive/finalization.
import { randomUUID } from 'node:crypto';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { EventPayload } from '@research-assistant/agent-core/protocol';
import { SessionError } from '@research-assistant/agent-core/session';
import { AgentServiceError, type AgentSessionService } from '../service.mts';
import type { SlotHandle, SlotGuard } from '../service-slot.mts';

export class LegacyImportGuard implements Disposable {
  private disposed = false;
  constructor(private readonly slot: SlotHandle, private readonly owner: SlotGuard) { }
  [Symbol.dispose](): void {
    if (!this.disposed) {
      this.disposed = true;
      this.owner.release();
      this.slot[Symbol.dispose]();
    }
  }
}

export async function commitFreshLegacyImport(this: AgentSessionService, id: ConversationId, payloads: readonly EventPayload[]): Promise<LegacyImportGuard> {
  const slot = this.slot(id, false), guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (!session)
      throw new AgentServiceError('NotOpen');
    if (session.needsRecovery() || session.projection().seq() !== 0n) {
      throw new SessionError('RecoveryRequired');
    }
    for (let i = 0; i < payloads.length; i += 450) {
      await this.commitPayloadsOwned(id, randomUUID(), payloads.slice(i, i + 450), session);
    }
    return new LegacyImportGuard(slot, guard);
  } catch (cause) {
    guard.release();
    slot[Symbol.dispose]();
    throw cause;
  }
}

export async function holdLegacyFinalization(this: AgentSessionService, id: ConversationId, expected: bigint): Promise<LegacyImportGuard> {
  const slot = this.slot(id, true), guard = await slot.lock();
  try {
    const session = guard.owner.value;
    if (session && (session.needsRecovery() || session.projection().seq() !== expected)) {
      throw new SessionError('RecoveryRequired');
    }
    return new LegacyImportGuard(slot, guard);
  } catch (cause) {
    guard.release();
    slot[Symbol.dispose]();
    throw cause;
  }
}
