// Original service/legacy_recovery.rs: unfinished import is never a recovered model task.
import { StoreError, type ConversationId } from '@research-assistant/agent-core/conversation';
import type { DurableConversation } from '@research-assistant/agent-core/session';
import { AgentServiceError, type AgentSessionService } from '../service.mts';

export async function checkLegacyRecovery(this: AgentSessionService, id: ConversationId, session: DurableConversation): Promise<void> {
  if (session.projection().seq() !== 0n)
    await this.ensureNoLegacyImport(id);
}

export async function ensureNoLegacyImport(this: AgentSessionService, id: ConversationId): Promise<void> {
  if (this.compactionDb === null)
    return;
  let guard;
  try {
    guard = await this.compactionDb.lock();
  } catch {
    throw new AgentServiceError('Storage', new StoreError('Persistence', { diagnostic: `legacy_recovery_admission_failed conversation_id=${id}` }));
  }
  let pending: boolean;
  try {
    try {
      const row = await guard.raw.get('select exists(select 1 from agent_legacy_import_recovery_guards where conversation_id=?1) as present', [id]);
      pending = BigInt(row?.present as bigint) !== 0n;
    } catch (cause) {
      throw new AgentServiceError('Storage', new StoreError('Persistence', {
        diagnostic: `legacy_recovery_query_failed conversation_id=${id} sqlite_code=${String((cause as {
          code?: string;
        }).code)}`,
      }));
    }
  } finally {
    await guard.close();
  }
  if (pending)
    throw new AgentServiceError('LegacyMigrationIncomplete', id);
}
