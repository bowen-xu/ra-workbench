// Original input_queue/history_rewrite.rs, c54f796: fence stale queue revisions without losing pending input.
import { QueueError } from '@research-assistant/agent-core/input-queue';
import type { Connection } from '../../../storage/connection.mts';
import { integer } from '../journal.mts';
import { QueueStorageError, Snapshot, load, requireOpen } from '../input-queue.mts';

export async function requireStartableIn(db: Connection, conversation: string, request: string): Promise<void> {
  try {
    if (integer((await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_queue_submission_origins') as present"))?.present) === 0n) {
      return;
    }
    const queued = integer((await db.get('select exists(select 1 from agent_queue_submission_origins where conversation_id=?1 and request_id=?2) as present', [conversation, request]))?.present) !== 0n;
    if (queued && (await load(db, conversation)).paused()) {
      throw QueueStorageError.fromQueue(new QueueError('Conflict'));
    }
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    throw new QueueStorageError('Storage');
  }
}

export async function pauseIn(db: Connection, conversation: string): Promise<void> {
  await requireOpen(db, conversation);
  const queue = await load(db, conversation);
  let next;
  try {
    next = queue.apply(queue.revision(), { kind: 'pause' });
  } catch (cause) {
    if (cause instanceof QueueError)
      throw QueueStorageError.fromQueue(cause);
    throw cause;
  }
  try {
    await db.run('insert into agent_input_queues(conversation_id,revision,snapshot_json) values(?1,?2,?3)\n         on conflict(conversation_id) do update set revision=excluded.revision,snapshot_json=excluded.snapshot_json', [conversation, next.revision(), Snapshot.encode(next)]);
  } catch (cause) {
    if (cause instanceof QueueStorageError)
      throw cause;
    throw new QueueStorageError('Storage');
  }
}
