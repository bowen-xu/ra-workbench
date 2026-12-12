// Original service/compaction_hooks.rs: audit writes are awaited through cancellation.
import type { CompactionHookRequest, CompactionHookResult, CompactionHookNotification, CompactionHookOutcome } from '@research-assistant/agent-core/context/compaction-hooks';
import { AgentServiceError, type AgentSessionService } from '../service.mts';
import * as audit from '../repository/compaction-hook-audit.mts';
import * as context from '../repository/compaction-hook-audit/context.mts';
import * as handlers from '../repository/compaction-hook-audit/handlers.mts';

export async function compactHookContexts(this: AgentSessionService, conversation: string): Promise<context.ContextBatch[]> {
  if (this.compactionDb === null)
    return [];
  const guard = await this.compactionDb.lock();
  try {
    return await context.readCurrent(guard.raw, conversation);
  } catch (cause) {
    throw new AgentServiceError('Unavailable', cause);
  } finally {
    await guard.close();
  }
}

export async function recordCompactionHookResult(this: AgentSessionService, request: CompactionHookRequest, result: CompactionHookResult, records: [string, CompactionHookOutcome | null][]): Promise<void> {
  if (this.compactionDb === null)
    throw new AgentServiceError('Unavailable');
  const now = BigInt(Date.now());
  if (now < 0n || now > 0x7fffffffffffffffn) {
    throw new AgentServiceError('Unavailable');
  }
  const guard = await this.compactionDb.lock();
  try {
    await context.recordResultWithHandlers(guard.raw, request, result, now, records);
  } catch (cause) {
    throw new AgentServiceError('Unavailable', cause);
  } finally {
    await guard.close();
  }
}

export async function recordCompactionHook(this: AgentSessionService, request: CompactionHookRequest, notification: CompactionHookNotification, handlerIds: string[]): Promise<void> {
  if (this.compactionDb === null)
    throw new AgentServiceError('Unavailable');
  const now = BigInt(Date.now());
  if (now < 0n || now > 0x7fffffffffffffffn) {
    throw new AgentServiceError('Unavailable');
  }
  const guard = await this.compactionDb.lock();
  try {
    const db = guard.raw;
    await db.exec('BEGIN IMMEDIATE');
    try {
      await audit.record(db, request, notification, now);
      const row = await db.get('select last_insert_rowid() as id');
      await handlers.record(db, BigInt(row!.id as bigint), handlerIds.map(id => [id, null]));
      await db.exec('COMMIT');
    } finally {
      if (db.inTransaction)
        await db.exec('ROLLBACK');
    }
  } catch (cause) {
    throw new AgentServiceError('Unavailable', cause);
  } finally {
    await guard.close();
  }
}
