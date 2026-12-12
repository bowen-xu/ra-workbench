// Original input_queue/startup.rs, c54f796: one construction-time recovery transaction preserves claims and inputs.
import { QueueError } from '@research-assistant/agent-core/input-queue';
import { ConversationId } from '@research-assistant/agent-core/conversation';
import type { Connection } from '../../../storage/connection.mts';
import { QueueStorageError, Snapshot, immediate } from '../input-queue.mts';
import { integer } from '../journal.mts';

export function pauseOnStartup(db: Connection): Promise<bigint> {
  return immediate(db, async () => {
    const rows = await db.all('select conversation_id,revision,snapshot_json from agent_input_queues order by conversation_id');
    let changed = 0n;
    for (const row of rows) {
      let conversation;
      try {
        if (typeof row.conversation_id !== 'string')
          throw new Error();
        conversation = ConversationId.fromUuid(row.conversation_id);
      } catch {
        throw new QueueStorageError('Corrupt');
      }
      if (typeof row.snapshot_json !== 'string') {
        throw new QueueStorageError('Storage');
      }
      const queue = Snapshot.decode(row.snapshot_json, conversation);
      const revision = integer(row.revision);
      if (queue.revision() !== revision)
        throw new QueueStorageError('Corrupt');
      if (queue.paused())
        continue;
      const next = queue.apply(revision, { kind: 'pause' });
      await db.run('update agent_input_queues set revision=?2,snapshot_json=?3 where conversation_id=?1', [row.conversation_id, next.revision(), Snapshot.encode(next)]);
      changed++;
    }
    return changed;
  });
}
