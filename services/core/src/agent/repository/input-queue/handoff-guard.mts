// Original input_queue/handoff_guard.rs, c54f796: persistent steering handoff owns the input across windows.
import { QueueError, type QueueEdit } from '@research-assistant/agent-core/input-queue';
import type { Connection } from '../../../storage/connection.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { integer } from '../journal.mts';
import { QueueStorageError } from '../input-queue.mts';

export async function requireUnclaimed(db: Connection, conversation: string, input: string): Promise<void> {
  try {
    const exists = integer((await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_steering_handoffs') as present"))?.present) !== 0n;
    if (!exists) {
      if (integer((await db.get('select exists(select 1 from schema_migrations where version=220) as present'))?.present) !== 0n) {
        throw SqlRepositoryError.domain(new QueueStorageError('Corrupt'));
      }
      return;
    }
    if (integer((await db.get('select exists(select 1 from agent_steering_handoffs where conversation_id=?1 and queue_input_id=?2) as present', [conversation, input]))?.present) !== 0n) {
      throw SqlRepositoryError.domain(QueueStorageError.fromQueue(new QueueError('Busy')));
    }
  } catch (cause) {
    if (cause instanceof SqlRepositoryError)
      throw cause;
    throw SqlRepositoryError.sql(cause instanceof Error ? cause : new Error(String(cause)));
  }
}

export async function requireEditUnclaimed(db: Connection, conversation: string, edit: QueueEdit): Promise<void> {
  const input = edit.kind === 'update' || edit.kind === 'remove' || edit.kind === 'prepare' || edit.kind === 'admitted' ? edit.id : edit.kind === 'restore' ? edit.sourceId : null;
  if (input !== null)
    await requireUnclaimed(db, conversation, input);
}
