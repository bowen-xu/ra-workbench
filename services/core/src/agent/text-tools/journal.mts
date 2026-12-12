// Original SQL read-scope audit and call identity journal; absent/invalid receipts retain unknown outcome.
import { createHash } from 'node:crypto';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { TextSnapshotSerde, type TextSnapshot } from '@research-assistant/agent-core/text-patch/backend';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import { TEXT_SQL } from './original-sql.mts';
import { object, jsonText, parseJson, JournalRowMissing } from './json.mts';
import * as patchJournal from './patch-journal.mts';

const uuid = defineSerde<string>({ kind: 'uuid' });

export async function remember(db: Connection, record: SubmissionRecord, snapshot: TextSnapshot) {
  const sql = TEXT_SQL['journal.rs:remember'];
  const row = await db.get(sql[0], record.conversation_id, record.request_id, snapshot.path, snapshot.version);
  if (!row)
    throw new JournalRowMissing();
  if (Object.values(row)[0] !== 0 && Object.values(row)[0] !== 0n)
    return;
  await db.run(sql[1], record.conversation_id, record.request_id, snapshot.path, snapshot.version, new TextDecoder().decode(TextSnapshotSerde.encode(snapshot)));
}

export class BeginFailure extends Error {
  constructor(readonly kind: 'Lookup' | 'Insert' | 'Conflict' | 'Corrupt', readonly original?: unknown) {
    super(kind);
  }
  uncertain() {
    return this.kind === 'Lookup' || this.kind === 'Corrupt';
  }
  detail(conversation: string, request: string | null, key: string): JsonValue {
    if (request === null) {
      try {
        request = uuid.decode(encodeJsonValue(key.split(':')[0] ?? ''));
      } catch { }
    }
    if (this.kind === 'Lookup') {
      return patchJournal.sqlDiagnostic(conversation, request, key, 'journal-begin-read', this.original);
    }
    if (this.kind === 'Insert') {
      return patchJournal.prewriteDiagnostic(conversation, key, 'journal-begin-insert', this.original);
    }
    return {
      code: this.uncertain() ? 'TEXT_PATCH_JOURNAL_UNCONFIRMED' : 'TEXT_PATCH_IDENTITY_CONFLICT',
      conversationId: conversation,
      requestId: request,
      journalRequestId: key,
      phase: 'journal-begin-read',
      sqliteCode: null,
      sqliteExtendedCode: null,
      safeCause: this.uncertain() ? 'journal_result_invalid' : 'patch_identity_reused',
    };
  }
  callMessage(record: SubmissionRecord, key: string) {
    const detail = this.detail(record.conversation_id, record.request_id, key);
    patchJournal.callIdentity(detail, record, key);
    return jsonText(detail);
  }
  targetMessage(record: SubmissionRecord, key: string) {
    const detail = this.detail(record.conversation_id, record.request_id, key);
    patchJournal.targetIdentity(detail, record, key);
    return jsonText(detail);
  }
}

export async function lookupSql(db: Connection, conversation: string, request: string, input: string) {
  const hash = createHash('sha256').update(input).digest('hex');
  let row;
  try {
    row = await db.get(TEXT_SQL['journal.rs:lookup_sql'][0], conversation, request);
  } catch (cause) {
    throw new BeginFailure('Lookup', cause);
  }
  if (!row)
    return null;
  const values = Object.values(row);
  if (values.some(value => typeof value !== 'string')) {
    throw new BeginFailure('Lookup', new TypeError('Invalid column type: expected TEXT'));
  }
  const [old, state, raw] = values as string[];
  if (old !== hash)
    throw new BeginFailure('Conflict');
  let result: JsonValue;
  try {
    result = parseJson(raw!);
  } catch {
    throw new BeginFailure('Corrupt');
  }
  const value = object(result);
  if (value === null)
    throw new BeginFailure('Corrupt');
  if (state !== 'complete') {
    value.status = 'unknown';
    value.message = 'Original call did not finish; inspect each target. Do not replay completed or unknown writes.';
  }
  return value;
}

export async function insertSql(db: Connection, conversation: string, request: string, input: string) {
  const hash = createHash('sha256').update(input).digest('hex');
  try {
    const inserted = await db.run(TEXT_SQL['journal.rs:insert_sql'][0], conversation, request, hash);
    if (inserted.changes !== 1)
      throw new JournalRowMissing();
  } catch (cause) {
    throw new BeginFailure('Insert', cause);
  }
}

export async function beginSql(db: Connection, conversation: string, request: string, input: string) {
  const prior = await lookupSql(db, conversation, request, input);
  if (prior === null)
    await insertSql(db, conversation, request, input);
  return prior;
}

export async function recordSql(db: Connection, conversation: string, request: string, result: JsonValue, complete: boolean) {
  const updated = await db.run(TEXT_SQL['journal.rs:record_sql'][0], conversation, request, jsonText(result), complete ? 'complete' : 'running');
  if (updated.changes !== 1)
    throw new JournalRowMissing();
}
