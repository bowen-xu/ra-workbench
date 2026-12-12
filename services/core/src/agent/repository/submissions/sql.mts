// Original submissions/sql.rs, c54f796: admission SQL retains domain versus SQLite errors.
import { v4 as newUuid, parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { SubmissionError, SubmissionInputSerde, validateSubmissionInput, validateSubmissionInputWithImageReferences, validateImageReferences, type SubmissionInput, type SubmissionRecord, type SubmissionImageReference } from '@research-assistant/agent-core/submission';
import { ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { SqlRepositoryError as E } from '../sql-error.mts';

const domain = (kind: ConstructorParameters<typeof SubmissionError>[0]): E<SubmissionError> => E.domain(new SubmissionError(kind));

function sql(error: unknown): never {
  throw error instanceof E ? error : E.sql(error);
}

export async function insertInSql(tx: Connection, conversation: string, request: string, input: SubmissionInput): Promise<SubmissionRecord> {
  try {
    validateSubmissionInput(input);
  } catch (error) {
    throw E.domain(error as SubmissionError);
  }
  return insertValidatedSql(tx, conversation, request, input);
}

export async function ensureNoChildCleanup(tx: Connection, conversation: string): Promise<void> {
  try {
    const row = await tx.get("select exists(select 1 from sqlite_master where type='table' and name='agent_child_cleanup_intents') as has_table, exists(select 1 from schema_migrations where version=219) as migrated");
    if (!row?.has_table) {
      if (row?.migrated)
        throw domain('Unavailable');
      return;
    }
    if ((await tx.get('select exists(select 1 from agent_child_cleanup_intents where child_id=?1) as pending', [conversation]))?.pending) {
      throw domain('Conflict');
    }
  } catch (error) {
    sql(error);
  }
}

export async function insertValidatedSql(tx: Connection, conversation: string, request: string, input: SubmissionInput): Promise<SubmissionRecord> {
  try {
    await ensureNoChildCleanup(tx, conversation);
    const old = await readSql(tx, conversation, request);
    if (old !== null) {
      if (ownedValueEqual(old.input, input))
        return old;
      throw domain('Conflict');
    }
    if (!(await tx.get('select exists(select 1 from agent_conversations where id=?1) as present', [conversation]))?.present) {
      throw domain('NotFound');
    }
    const turn_id = newUuid(), context_snapshot_id = newUuid();
    let json: string;
    try {
      json = new TextDecoder().decode(SubmissionInputSerde.encode(input));
    } catch {
      throw domain('InvalidInput');
    }
    await tx.run('insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,?5)', [conversation, request, turn_id, context_snapshot_id, json]);
    return {
      conversation_id: conversation,
      request_id: request,
      turn_id,
      context_snapshot_id,
      input,
    };
  } catch (error) {
    return sql(error);
  }
}

export interface ObservedSubmission {
  readonly record: SubmissionRecord;
  readonly input_json: string;
}

export async function readSql(db: Connection, conversation: string, request: string): Promise<SubmissionRecord | null> {
  return (await readSqlObserved(db, conversation, request))?.record ?? null;
}

export async function readSqlObserved(db: Connection, conversation: string, request: string): Promise<ObservedSubmission | null> {
  try {
    const raw = await db.get('select turn_id,context_snapshot_id,schema_version,input_json from agent_submissions where conversation_id=?1 and request_id=?2', [conversation, request]);
    if (raw === undefined)
      return null;
    if (raw.schema_version !== 1 && raw.schema_version !== 1n || typeof raw.input_json !== 'string') {
      throw domain('Corrupt');
    }
    let input: SubmissionInput;
    try {
      input = SubmissionInputSerde.decode(Buffer.from(raw.input_json));
    } catch {
      throw domain('Corrupt');
    }
    const images = rustTrim(input.text) === '' ? await readImagesSql(db, conversation, request) : [];
    try {
      validateSubmissionInputWithImageReferences(input, images);
    } catch {
      throw domain('Corrupt');
    }
    let turn_id: string;
    let context_snapshot_id: string;
    try {
      turn_id = stringifyUuid(parseUuid(String(raw.turn_id)));
      context_snapshot_id = stringifyUuid(parseUuid(String(raw.context_snapshot_id)));
    } catch {
      throw domain('Corrupt');
    }
    return {
      record: {
        conversation_id: conversation,
        request_id: request,
        turn_id,
        context_snapshot_id,
        input,
      },
      input_json: raw.input_json,
    };
  } catch (error) {
    return sql(error);
  }
}

export async function readImagesSql(db: Connection, conversation: string, request: string): Promise<SubmissionImageReference[]> {
  try {
    const rows = await db.all('select source_id,content_sha256,media_type,byte_size,ordinal from agent_submission_images where conversation_id=?1 and request_id=?2 order by ordinal', [conversation, request]);
    const refs = rows.map(row => ({
      source_id: String(row.source_id),
      content_sha256: String(row.content_sha256),
      media_type: String(row.media_type),
      byte_size: BigInt(row.byte_size as bigint),
      ordinal: Number(row.ordinal),
    }));
    try {
      validateImageReferences(refs);
    } catch {
      throw domain('Corrupt');
    }
    return refs;
  } catch (error) {
    return sql(error);
  }
}
