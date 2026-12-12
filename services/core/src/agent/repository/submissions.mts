import { SqlRepositoryError } from './sql-error.mts';
// Original repository/submissions.rs, c54f796: durable frozen admission on the journal Database.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import { SubmissionStore, SubmissionError, ImageMaterializer, validateSubmissionInput, validateSubmissionInputWithImageReferences, validateSubmissionImages, type SubmissionInput, type SubmissionRecord, type SubmissionImageReference, type SubmissionImage } from '@research-assistant/agent-core/submission';
import { contentAsync as evidenceContent } from '@research-assistant/agent-core/user-input/evidence';
import type { UserInput } from '@research-assistant/agent-api';
import { validateSteeringInput, type SteeringInput } from '@research-assistant/agent-core/steering';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { Database } from '../../data-interface/database.mts';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/app-store.mts';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
import * as evidenceImages from '../evidence-images.mts';
import * as steeringResources from './steering/resources.mts';
import * as sql from './submissions/sql.mts';
import * as images from './submissions/images.mts';
import * as history from './submissions/history.mts';

export { readHistoricalRecord } from './submissions/history.mts';
export { insertInWithImages, insertWithImagesSql } from './submissions/images.mts';
export { insertInSql, readSql, readSqlObserved, type ObservedSubmission } from './submissions/sql.mts';
export * as startObservation from './submissions/start-observation.mts';
const unavailable = (): SubmissionError => new SubmissionError('Unavailable');
const corrupt = (): SubmissionError => new SubmissionError('Corrupt');
const uuid = (value: unknown): string => {
  try {
    return stringifyUuid(parseUuid(String(value)));
  } catch {
    throw corrupt();
  }
};

async function transaction<T>(db: Connection, immediate: boolean, operation: () => Promise<T>): Promise<T> {
  try {
    await db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED');
  } catch {
    throw unavailable();
  }
  try {
    const result = await operation();
    await db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.exec('ROLLBACK');
    } catch { /* Preserve the operation failure, as dropping the original transaction does. */
      /* Preserve the operation failure, as dropping the original transaction does. */
    }
    throw error;
  }
}

export class SqliteSubmissionStore extends SubmissionStore {
  readonly connection: Database;
  evidenceStore: AppStore | null = null;
  constructor(connection: Database | Connection) {
    super();
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  static forApp(store: AppStore): SqliteSubmissionStore {
    const value = new SqliteSubmissionStore(store.sharedAgentConnection());
    value.evidenceStore = store;
    return value;
  }
  async run<T>(operation: (db: Connection) => Promise<T>): Promise<T> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw unavailable();
    }
    try {
      return await operation(guard.raw);
    } finally {
      await guard.close();
    }
  }
  latestForConversation(conversation: string): Promise<SubmissionRecord> {
    return this.run(async (db) => {
      let row;
      try {
        row = await db.get('select request_id from agent_submissions where conversation_id=?1 order by rowid desc limit 1', [conversation]);
      } catch {
        throw unavailable();
      }
      if (row === undefined)
        throw new SubmissionError('NotFound');
      return await read(db, conversation, uuid(row.request_id)) ?? (() => {
        throw new SubmissionError('NotFound');
      })();
    });
  }
  override async evidenceContent(input: readonly UserInput[]) {
    const store = this.evidenceStore;
    return evidenceContent(structuredClone(input), image => {
      if (store === null)
        throw unavailable();
      return evidenceImages.read(store, image);
    });
  }
  override getImageReferences(conversation: string, request: string): Promise<SubmissionImageReference[]> {
    return this.run(async (db) => {
      if (await read(db, conversation, request) === null) {
        throw new SubmissionError('NotFound');
      }
      return readImageManifest(db, conversation, request);
    });
  }
  override getHistorySteering(conversation: string, turn: string): Promise<SteeringInput[]> {
    return this.run(async (db) => {
      const record = await history.readHistoricalRecord(db, conversation, turn);
      let rows;
      try {
        rows = await db.all('select input_id,text from agent_steering_inputs where turn_id=?1 order by ordinal', [turn]);
      } catch {
        throw unavailable();
      }
      const result: SteeringInput[] = [];
      for (const row of rows) {
        const input_id = uuid(row.input_id);
        let resources;
        try {
          resources = await steeringResources.read(db, input_id);
        } catch {
          throw corrupt();
        }
        const [user_input, skill_instructions] = resources;
        const input: SteeringInput = {
          scope: { conversation_id: record.conversation_id, turn_id: turn },
          input_id,
          text: String(row.text),
          user_input,
          skill_instructions,
        };
        try {
          validateSteeringInput(input);
        } catch {
          throw corrupt();
        }
        result.push(input);
      }
      return result;
    });
  }
  override getHistoryInput(conversation: string, turn: string) {
    return history.historicalInput(this, conversation, turn);
  }
  override getByTurn(conversation: string, turn: string): Promise<SubmissionRecord> {
    return this.run(async (db) => {
      let row;
      try {
        row = await db.get('select request_id from agent_submissions where conversation_id = ?1 and turn_id = ?2', [conversation, turn]);
      } catch {
        throw unavailable();
      }
      if (row === undefined)
        throw new SubmissionError('NotFound');
      const record = await read(db, conversation, uuid(row.request_id));
      if (record === null)
        throw new SubmissionError('NotFound');
      return record;
    });
  }
  override async put(conversation: string, request: string, input: SubmissionInput): Promise<SubmissionRecord> {
    validateSubmissionInput(input);
    return this.run(db => transaction(db, true, () => insertIn(db, conversation, request, input)));
  }
  putWithImages(conversation: string, request: string, input: SubmissionInput, values: readonly SubmissionImage[]): Promise<SubmissionRecord> {
    return this.run(db => transaction(db, true, () => images.insertInWithImages(db, conversation, request, input, values)));
  }
  override get(conversation: string, request: string): Promise<SubmissionRecord> {
    return this.run(async (db) => {
      const record = await read(db, conversation, request);
      if (record === null)
        throw new SubmissionError('NotFound');
      return record;
    });
  }
}
/** Reify the original repository Result error before erasing its SQL cause at this boundary. */
export function submissionRepositoryError(cause: unknown): SubmissionError {
  if (!(cause instanceof SqlRepositoryError))
    throw cause;
  if (cause.kind === 'Sql')
    return unavailable();
  if (!(cause.original instanceof SubmissionError))
    throw cause;
  return cause.original;
}

export async function insertIn(tx: Connection, conversation: string, request: string, input: SubmissionInput): Promise<SubmissionRecord> {
  validateSubmissionInput(input);
  return insertValidated(tx, conversation, request, input);
}

export async function insertValidated(tx: Connection, conversation: string, request: string, input: SubmissionInput): Promise<SubmissionRecord> {
  try {
    return await sql.insertValidatedSql(tx, conversation, request, input);
  } catch (error) {
    throw submissionRepositoryError(error);
  }
}

export async function retryFrozenIn(tx: Connection, conversation: string, source: string, retry: string): Promise<SubmissionRecord> {
  if (isNilUuid(conversation) || isNilUuid(source) || isNilUuid(retry) || source === retry) {
    throw new SubmissionError('InvalidInput');
  }
  const previous = await read(tx, conversation, source);
  if (previous === null)
    throw new SubmissionError('NotFound');
  const refs = await readImageManifest(tx, conversation, source);
  validateSubmissionInputWithImageReferences(previous.input, refs);
  const record = await insertValidated(tx, conversation, retry, previous.input);
  try {
    await tx.run('insert into agent_submission_images(\n            conversation_id,request_id,source_id,content_sha256,media_type,byte_size,ordinal\n         ) select conversation_id,?1,source_id,content_sha256,media_type,byte_size,ordinal\n           from agent_submission_images\n          where conversation_id=?2 and request_id=?3', [retry, conversation, source]);
  } catch {
    throw unavailable();
  }
  return record;
}

export async function read(db: Connection, conversation: string, request: string): Promise<SubmissionRecord | null> {
  try {
    return await sql.readSql(db, conversation, request);
  } catch (error) {
    throw submissionRepositoryError(error);
  }
}

export async function insertImageManifest(db: Connection, conversation: string, request: string, values: readonly SubmissionImage[]): Promise<void> {
  validateSubmissionImages(values);
  for (const [ordinal, image] of values.entries()) {
    if (createHash('sha256').update(image.bytes).digest('hex') !== image.sha256) {
      throw new SubmissionError('InvalidInput');
    }
    try {
      await db.run('insert into agent_submission_images(conversation_id,request_id,source_id,content_sha256,media_type,byte_size,ordinal) values(?1,?2,?3,?4,?5,?6,?7)', [
        conversation,
        request,
        image.source_id,
        image.sha256,
        image.media_type,
        BigInt(image.bytes.length),
        ordinal,
      ]);
    } catch {
      throw unavailable();
    }
  }
}

export async function readImageManifest(db: Connection, conversation: string, request: string): Promise<SubmissionImageReference[]> {
  try {
    return await sql.readImagesSql(db, conversation, request);
  } catch (error) {
    throw submissionRepositoryError(error);
  }
}

export async function materializeImageManifest(root: string, refs: readonly SubmissionImageReference[]): Promise<SubmissionImage[]> {
  try {
    root = await realpath(root);
  } catch {
    throw unavailable();
  }
  const result: SubmissionImage[] = [];
  for (const reference of refs) {
    if (reference.media_type !== 'image/png' || reference.content_sha256.length !== 64) {
      throw corrupt();
    }
    const hash = reference.content_sha256;
    let directory: Directory;
    try {
      directory = await Directory.root(root);
    } catch {
      throw unavailable();
    }
    try {
      for (const part of ['ai-reading-images', hash.slice(0, 2), hash.slice(2, 4)]) {
        try {
          const next = await directory.child(part);
          await directory.close();
          directory = next;
        } catch {
          throw corrupt();
        }
      }
      let file;
      try {
        file = await directory.configFile(`${hash}.png`);
      } catch {
        throw unavailable();
      }
      if (file === null)
        throw corrupt();
      try {
        if ((await file.stat({ bigint: true })).size !== reference.byte_size) {
          throw corrupt();
        }
        const bytes = await readBoundedFile(file, reference.byte_size + 1n);
        if (createHash('sha256').update(bytes).digest('hex') !== hash || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
          throw corrupt();
        }
        result.push({
          source_id: reference.source_id,
          media_type: reference.media_type,
          sha256: hash,
          bytes,
        });
      } catch (cause) {
        if (cause instanceof SubmissionError)
          throw cause;
        throw unavailable();
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
  }
  return result;
}

export class AppImageMaterializer extends ImageMaterializer {
  readonly connection: Database;
  constructor(readonly store: AppStore) {
    super();
    this.connection = store.sharedAgentConnection();
  }
  async historicalImages(conversation: string, turn: string, required: readonly string[] | null): Promise<SubmissionImage[]> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw unavailable();
    }
    let refs: SubmissionImageReference[];
    try {
      refs = await transaction(guard.raw, false, async () => {
        const record = await history.readHistoricalRecord(guard.raw, conversation, turn);
        let values = await readImageManifest(guard.raw, record.conversation_id, record.request_id);
        if (required !== null) {
          values = values.filter(image => required.includes(image.content_sha256));
        }
        return values;
      });
    } finally {
      await guard.close();
    }
    if (refs.length === 0)
      return [];
    return this.materializeReferences(refs);
  }
  private async materializeReferences(refs: readonly SubmissionImageReference[]): Promise<SubmissionImage[]> {
    let lease;
    try {
      lease = await this.store.contentRead();
    } catch {
      throw unavailable();
    }
    try {
      return await materializeImageManifest(this.store.contentDirectory(), refs);
    } finally {
      await lease.release();
    }
  }
  override materializeHistory(conversation: string, turn: string) {
    return this.historicalImages(conversation, turn, null);
  }
  override materializeHistoryImages(conversation: string, turn: string, required: readonly string[]) {
    return this.historicalImages(conversation, turn, required);
  }
  override async materialize(conversation: string, request: string): Promise<SubmissionImage[]> {
    let guard;
    try {
      guard = await this.connection.lock();
    } catch {
      throw unavailable();
    }
    let refs;
    try {
      refs = await readImageManifest(guard.raw, conversation, request);
    } finally {
      await guard.close();
    }
    return this.materializeReferences(refs);
  }
}
