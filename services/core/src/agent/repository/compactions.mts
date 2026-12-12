// Original repository/compactions.rs, c54f796: derived summaries never replace the journal.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import type { compaction } from '@research-assistant/agent-core/context';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';

export class CompactionStorageError extends Error {
  constructor(readonly code: 'Storage' | 'Invalid') {
    super(code === 'Storage' ? 'compaction storage unavailable' : 'invalid compaction identity or record');
  }
}
export type State = 'projected' | 'summarized' | 'failed';

export interface Record {
  readonly id: string;
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly projection: compaction.CompactionRecord;
  readonly summary_text: string | null;
  readonly state: State;
}

export async function insert(db: Connection, record: Record): Promise<void> {
  validate(record);
  try {
    await db.exec('BEGIN IMMEDIATE');
    const p = record.projection;
    await db.run('insert into agent_compactions(id,conversation_id,turn_id,history_sha256,original_message_count,retained_message_count,omitted_message_count,original_bytes,retained_bytes,summary_input,summary_text,state) values(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)', [
      record.id,
      record.conversation_id,
      record.turn_id,
      p.history_sha256,
      BigInt.asIntN(64, p.original_message_count),
      BigInt.asIntN(64, p.retained_message_count),
      BigInt.asIntN(64, p.omitted_message_count),
      BigInt.asIntN(64, p.original_bytes),
      BigInt.asIntN(64, p.retained_bytes),
      p.summary_input,
      record.summary_text,
      record.state,
    ]);
    await db.exec('COMMIT');
  } catch {
    await db.exec('ROLLBACK');
    throw new CompactionStorageError('Storage');
  }
}

export async function read(db: Connection, conversation_id: string, id: string): Promise<Record | null> {
  if (isNilUuid(conversation_id) || isNilUuid(id)) {
    throw new CompactionStorageError('Invalid');
  }
  try {
    const row = await db.get('select turn_id,history_sha256,original_message_count,retained_message_count,omitted_message_count,original_bytes,retained_bytes,summary_input,summary_text,state from agent_compactions where id=?1 and conversation_id=?2', [id, conversation_id]);
    if (row === undefined)
      return null;
    if (!['projected', 'summarized', 'failed'].includes(String(row.state))) {
      throw new Error();
    }
    const unsigned = (value: unknown): bigint => {
      const n = BigInt(value as bigint);
      if (n < 0n)
        throw new Error();
      return n;
    };
    return {
      id,
      conversation_id,
      turn_id: stringifyUuid(parseUuid(String(row.turn_id))),
      projection: {
        history_sha256: String(row.history_sha256),
        original_message_count: unsigned(row.original_message_count),
        retained_message_count: unsigned(row.retained_message_count),
        omitted_message_count: unsigned(row.omitted_message_count),
        original_bytes: unsigned(row.original_bytes),
        retained_bytes: unsigned(row.retained_bytes),
        summary_input: String(row.summary_input),
      },
      summary_text: row.summary_text === null ? null : String(row.summary_text),
      state: row.state as State,
    };
  } catch {
    throw new CompactionStorageError('Storage');
  }
}

export function validate(record: Record): void {
  const p = record.projection;
  if ([record.id, record.conversation_id, record.turn_id].some(isNilUuid) || p.retained_message_count === 0n || !/^[0-9a-fA-F]{64}$/u.test(p.history_sha256) || p.retained_message_count > p.original_message_count || p.omitted_message_count + p.retained_message_count > p.original_message_count || record.summary_text !== null && utf8Length(record.summary_text) > 2n * 1024n * 1024n) {
    throw new CompactionStorageError('Invalid');
  }
  if (record.state === 'summarized' ? record.summary_text === null || rustTrim(record.summary_text) === '' : record.summary_text !== null) {
    throw new CompactionStorageError('Invalid');
  }
}
export { CompactionStorageError as Error };
