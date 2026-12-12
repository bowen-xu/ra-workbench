// Original input_queue/stop.rs, c54f796: stale turn cannot pause its successor.
import { QueueError } from '@research-assistant/agent-core/input-queue';
import { decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { QueueStorageError, requireOpen, load, Snapshot } from '../input-queue.mts';

export async function pauseForTurnChecked(db: Connection, conversation: string, turn: string): Promise<boolean> {
  if (isNilUuid(conversation) || isNilUuid(turn)) {
    throw QueueStorageError.fromQueue(new QueueError('Invalid'));
  }
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      await requireOpen(db, conversation);
      const row = await db.get("select payload_json from agent_items where conversation_id=?1\n         and json_extract(payload_json,'$.payload.type') in ('turnStarted','turnFinished') order by ordinal desc limit 1", [conversation]);
      if (row === undefined)
        return false;
      let event;
      try {
        if (typeof row.payload_json !== 'string')
          throw new Error();
        event = decodeAgentEvent(row.payload_json);
      } catch {
        throw new QueueStorageError('Corrupt');
      }
      if (event.conversationId() !== conversation) {
        throw new QueueStorageError('Corrupt');
      }
      const payload = event.payload();
      if (payload.type !== 'turnStarted' || payload.turnId !== turn)
        return false;
      const q = await load(db, conversation);
      if (q.paused())
        return true;
      const next = q.apply(q.revision(), { kind: 'pause' });
      await db.run('insert into agent_input_queues(conversation_id,revision,snapshot_json) values(?1,?2,?3)\n        on conflict(conversation_id) do update set revision=excluded.revision,snapshot_json=excluded.snapshot_json', [conversation, next.revision(), Snapshot.encode(next)]);
      await db.exec('COMMIT');
      return true;
    } finally {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original early-return Transaction Drop. */
          /* Original early-return Transaction Drop. */
        }
      }
    }
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    if (cause instanceof QueueError)
      throw QueueStorageError.fromQueue(cause);
    throw new QueueStorageError('Storage');
  }
}
