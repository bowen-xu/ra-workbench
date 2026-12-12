// Original submissions/history.rs, c54f796: inherited turns read their immutable source submission.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { HistoricalTurnInput, SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { read, type SqliteSubmissionStore } from '../submissions.mts';

const uuid = (value: unknown): string => {
  try {
    return stringifyUuid(parseUuid(String(value)));
  } catch {
    throw new SubmissionError('Corrupt');
  }
};

export async function historicalInput(store: SqliteSubmissionStore, conversation: string, turn: string): Promise<HistoricalTurnInput> {
  if (isNilUuid(conversation) || isNilUuid(turn)) {
    throw new SubmissionError('InvalidInput');
  }
  return store.run(async (db) => {
    await db.exec('BEGIN DEFERRED');
    try {
      const record = await readHistoricalRecord(db, conversation, turn);
      const result = HistoricalTurnInput.fromRecord(conversation, record);
      await db.exec('COMMIT');
      return result;
    } catch (error) {
      await db.exec('ROLLBACK');
      throw error;
    }
  });
}

export async function readHistoricalRecord(db: Connection, conversation: string, turn: string): Promise<SubmissionRecord> {
  if (isNilUuid(conversation) || isNilUuid(turn)) {
    throw new SubmissionError('InvalidInput');
  }
  const direct = await readTurn(db, conversation, turn);
  if (direct !== null)
    return direct;
  let source;
  try {
    source = await db.get('select source_conversation_id,context_snapshot_id from agent_fork_turn_sources where conversation_id=?1 and turn_id=?2', [conversation, turn]);
  } catch {
    throw new SubmissionError('Unavailable');
  }
  if (source === undefined)
    throw new SubmissionError('NotFound');
  const origin = uuid(source.source_conversation_id);
  if (isNilUuid(origin) || origin === conversation) {
    throw new SubmissionError('Corrupt');
  }
  const record = await readTurn(db, origin, turn);
  if (record === null || record.context_snapshot_id !== source.context_snapshot_id) {
    throw new SubmissionError('Corrupt');
  }
  return record;
}

async function readTurn(db: Connection, conversation: string, turn: string): Promise<SubmissionRecord | null> {
  let row;
  try {
    row = await db.get('select request_id from agent_submissions where conversation_id=?1 and turn_id=?2', [conversation, turn]);
  } catch {
    throw new SubmissionError('Unavailable');
  }
  if (row === undefined)
    return null;
  const record = await read(db, conversation, uuid(row.request_id));
  if (record === null)
    throw new SubmissionError('Corrupt');
  return record;
}
