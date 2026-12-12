// Original input_queue/restore.rs, c54f796: derive original provenance and pause state from durable receipts.
import { QueueError, type QueueEdit } from '@research-assistant/agent-core/input-queue';
import type { Connection } from '../../../storage/connection.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { integer } from '../journal.mts';
import { Snapshot, QueueStorageError } from '../input-queue.mts';

const conflict = () => SqlRepositoryError.domain(QueueStorageError.fromQueue(new QueueError('Conflict')));

export async function restoreOriginSql(db: Connection, conversation: string, edit: QueueEdit): Promise<QueueEdit> {
  if (edit.kind !== 'restore')
    return edit;
  try {
    if (integer((await db.get("select exists(select 1 from agent_input_queue_receipts where conversation_id=?1 and json_extract(command_json,'$[2][0]')='remove' and json_extract(command_json,'$[2][1]')=?2) as present", [conversation, edit.sourceId]))?.present) === 0n) {
      throw conflict();
    }
    const source = await db.get("select result_json from agent_input_queue_receipts where conversation_id=?1 and exists(select 1 from json_each(result_json,'$.inputs') where json_extract(value,'$[0]')=?2) order by json_extract(result_json,'$.revision') desc limit 1", [conversation, edit.sourceId]);
    if (source === undefined)
      throw conflict();
    if (typeof source.result_json !== 'string') {
      throw new Error('Invalid column type');
    }
    let queue;
    try {
      queue = Snapshot.decode(source.result_json, conversation);
    } catch (cause) {
      if (cause instanceof QueueStorageError)
        throw SqlRepositoryError.domain(cause);
      throw cause;
    }
    const original = queue.inputs().find(item => item.id === edit.sourceId);
    if (original === undefined)
      throw conflict();
    return {
      ...edit,
      input: { ...edit.input, origin: structuredClone(original.origin) },
      paused: queue.inputPaused(edit.sourceId),
    };
  } catch (cause) {
    if (cause instanceof SqlRepositoryError)
      throw cause;
    throw SqlRepositoryError.sql(cause instanceof Error ? cause : new Error(String(cause)));
  }
}
