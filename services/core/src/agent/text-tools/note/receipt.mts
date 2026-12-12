// Missing proof and unconfirmed transactions never authorize a second note write.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { TargetResultSerde, type TextChange, type TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../../storage/connection.mts';
import * as journal from '../journal.mts';
import * as patchJournal from '../patch-journal.mts';
import { field, object, jsonText, requireObject } from '../json.mts';
import { TEXT_SQL } from '../original-sql.mts';

export const TargetsSerde = defineSerde<TargetResult[]>({ kind: 'array', item: TargetResultSerde.shape });

export function transactionDetail(record: SubmissionRecord, key: string, phase: string, error: unknown | null): JsonValue {
  const detail = requireObject(error === null ? patchJournal.unavailableReceipt(record, key, null) : patchJournal.targetDiagnostic(record, key, phase, error));
  detail.phase = phase;
  if (error === null)
    detail.safeCause = 'note_transaction_unconfirmed';
  if (key.endsWith(':notes')) {
    patchJournal.callIdentity(detail, record, key.slice(0, -6));
  }
  return detail;
}

export async function lookup(db: Connection, record: SubmissionRecord, key: string, input: string, changes: readonly TextChange[]): Promise<TargetResult[] | null> {
  const unknown = (detail: JsonValue) => {
    patchJournal.report(detail);
    return patchJournal.unknownChanges(changes, detail);
  };
  if (db.inTransaction) {
    return unknown(transactionDetail(record, key, 'note-begin', null));
  }
  let prior: JsonValue | null;
  try {
    prior = await journal.lookupSql(db, record.conversation_id, key, input);
  } catch (cause) {
    if (cause instanceof journal.BeginFailure) {
      if (cause.uncertain()) {
        const detail = cause.detail(record.conversation_id, record.request_id, key);
        patchJournal.targetIdentity(detail, record, key);
        return unknown(detail);
      }
      throw new Error(cause.targetMessage(record, key));
    }
    throw cause;
  }
  if (prior === null)
    return null;
  try {
    if (field(prior, 'status') !== 'unknown') {
      const results = TargetsSerde.decode(encodeJsonValue(field(prior, 'targets') ?? null));
      if (results.length === changes.length && results.every((result, index) => result.path === changes[index]!.path)) {
        return results;
      }
    }
  } catch { }
  return unknown(patchJournal.unavailableReceipt(record, key, null));
}

export async function query(db: Connection, record: SubmissionRecord, key: string): Promise<TargetResult[] | null> {
  if (db.inTransaction) {
    throw new Error(jsonText(transactionDetail(record, key, 'note-begin', null)));
  }
  let row;
  try {
    row = await db.get(TEXT_SQL['note/receipt.rs:query'][0], [record.conversation_id, key]);
  } catch (cause) {
    throw new Error(jsonText(patchJournal.targetDiagnostic(record, key, 'target-query', cause)));
  }
  if (!row)
    return null;
  try {
    if (row.state === 'complete') {
      const value = decodeJsonValue(Buffer.from(String(row.results_json)));
      const results = TargetsSerde.decode(encodeJsonValue(field(value, 'targets') ?? null));
      if (results.length > 0)
        return results;
    }
  } catch { }
  throw new Error(jsonText(patchJournal.unavailableReceipt(record, key, null)));
}
