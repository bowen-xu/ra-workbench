// Original progress/terminal/recovery storage boundary. Once effects start, missing receipts remain unknown.
import { ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { TextChange, TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { StorageError } from '../../storage/error.mts';
import type { DatabaseGuard } from '../../data-interface/database.mts';
import { SafeDatabaseError } from '../../runtime-plugins/native/safe-database-error.mts';
import { DataError } from '../../data-interface/error.mts';
import type { TextTools } from './index.mts';
import { recordSql } from './journal.mts';
import { queryDetail } from './patch-diagnostic.mts';
import { object, field, parseJson, jsonText, sameJson, JournalRowMissing } from './json.mts';

export type CallSave = 'progress' | 'terminal' | 'recovery';
const phase = (stage: CallSave) => ({
  progress: 'call-progress',
  terminal: 'call-terminal',
  recovery: 'call-recovery',
} as const)[stage];

export class SaveFailure extends Error {
  constructor(readonly kind: 'Definite' | 'Unknown', readonly value: string | JsonValue) {
    super(typeof value === 'string' ? value : jsonText(value));
  }
  intoResult() {
    if (this.kind === 'Definite')
      throw new Error(this.value as string);
    return this.value as JsonValue;
  }
}
const Uuid = defineSerde<string>({ kind: 'uuid' });

export function identity(conversation: string, request: string | null, key: string): JsonValue {
  if (request === null) {
    try {
      request = Uuid.decode(encodeJsonValue(key.split(':')[0] ?? ''));
    } catch { }
  }
  return {
    code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED',
    conversationId: conversation,
    requestId: request,
    callId: null,
    callRequestId: null,
    targetRequestId: null,
    journalRequestId: key,
  };
}

export function sqlDiagnostic(conversation: string, request: string | null, key: string, phase: string, error: unknown): JsonValue {
  const value = object(identity(conversation, request, key))!;
  const safe = SafeDatabaseError.sql(phase, error);
  return {
    ...value,
    phase,
    sqliteCode: safe.sqliteCode,
    sqliteExtendedCode: safe.sqliteExtendedCode === null ? null : BigInt(safe.sqliteExtendedCode),
    safeCause: error instanceof JournalRowMissing ? 'journal_receipt_missing' : 'journal_sql_failed',
  };
}

export function prewriteDiagnostic(conversation: string, key: string, phase: string, error: unknown) {
  return {
    ...object(sqlDiagnostic(conversation, null, key, phase, error))!,
    code: 'TEXT_PATCH_JOURNAL_UNAVAILABLE',
  };
}

export function callIdentity(value: JsonValue, record: SubmissionRecord, key: string) {
  const fields = object(value);
  if (!fields)
    throw new TypeError('expected diagnostic object');
  fields.callRequestId = key;
  fields.callId = key.startsWith(record.request_id + ':') ? key.slice(record.request_id.length + 1) : null;
}

export function targetIdentity(value: JsonValue, record: SubmissionRecord, key: string) {
  const fields = object(value);
  if (!fields)
    throw new TypeError('expected diagnostic object');
  fields.targetRequestId = key;
  if (key.endsWith(':notes')) {
    callIdentity(value, record, key.slice(0, -6));
  } else {
    const at = key.lastIndexOf(':file:'), index = at < 0 ? '' : key.slice(at + 6);
    if (/^\+?\d+$/u.test(index) && BigInt(index) <= (1n << 64n) - 1n) {
      callIdentity(value, record, key.slice(0, at));
    }
  }
}

export function callDiagnostic(record: SubmissionRecord, key: string, phase: string, error: unknown) {
  const value = sqlDiagnostic(record.conversation_id, record.request_id, key, phase, error);
  callIdentity(value, record, key);
  return value;
}

export function targetDiagnostic(record: SubmissionRecord, key: string, phase: string, error: unknown) {
  const value = sqlDiagnostic(record.conversation_id, record.request_id, key, phase, error);
  targetIdentity(value, record, key);
  return value;
}

export function unavailableReceipt(record: SubmissionRecord, key: string, error: string | null): JsonValue {
  if (error !== null && Buffer.byteLength(error) <= 8 * 1024) {
    try {
      const detail = queryDetail(record, key, parseJson(error));
      if (detail !== null)
        return detail;
    } catch { }
  }
  const value: Record<string, JsonValue> = {
    ...object(identity(record.conversation_id, record.request_id, key))!,
    targetRequestId: key,
    phase: 'target-query',
    sqliteCode: null,
    sqliteExtendedCode: null,
    safeCause: 'target_receipt_unavailable',
  };
  targetIdentity(value, record, key);
  if (error !== null) {
    try {
      const detail = parseJson(error);
      const extended = field(detail, 'sqliteExtendedCode');
      if (field(detail, 'code') === 'TEXT_PATCH_JOURNAL_UNCONFIRMED' && field(detail, 'conversationId') === record.conversation_id && field(detail, 'requestId') === record.request_id && field(detail, 'journalRequestId') === key && typeof extended === 'bigint' && extended >= -2147483648n && extended <= 2147483647n) {
        const safe = SafeDatabaseError.sql('target-query', { errno: Number(extended) });
        value.sqliteCode = safe.sqliteCode;
        value.sqliteExtendedCode = extended;
      }
    } catch { }
  }
  return value;
}

function sqlOwner(error: unknown) {
  if (!(error instanceof StorageError))
    throw error;
  if (error.kind === 'Database')
    return error.cause;
  if (error.kind === 'DataInterface' && error.cause instanceof DataError && error.cause.kind === 'Sql') {
    return error.cause.cause;
  }
  return null;
}

export function queryOwnerDiagnostic(record: SubmissionRecord, key: string, error: unknown) {
  const cause = sqlOwner(error);
  return cause === null ? unavailableReceipt(record, key, null) : targetDiagnostic(record, key, 'target-query', cause);
}

export function ownerDiagnostic(record: SubmissionRecord, key: string, phase: string, error: unknown) {
  const cause = sqlOwner(error);
  if (cause !== null)
    return callDiagnostic(record, key, phase, cause);
  const value = {
    ...object(identity(record.conversation_id, record.request_id, key))!,
    phase,
    sqliteCode: null,
    sqliteExtendedCode: null,
    safeCause: 'journal_owner_unavailable',
  };
  callIdentity(value, record, key);
  return value;
}

export function unknownChanges(changes: readonly TextChange[], detail: JsonValue): TargetResult[] {
  return changes.map(change => ({
    path: change.path,
    name: null,
    status: 'unknown',
    message: jsonText(detail),
    changeId: null,
    generation: null,
  }));
}

export function unknown(value: JsonValue, detail: JsonValue): JsonValue {
  const fields = object(value);
  if (!fields)
    throw new TypeError('expected patch result object');
  fields.status = 'unknown';
  if (!Object.hasOwn(fields, 'storageFailure')) {
    fields.storageFailure = detail;
  } else if (!sameJson(fields.storageFailure!, detail)) {
    if (!Object.hasOwn(fields, 'additionalStorageFailures')) {
      fields.additionalStorageFailures = [];
    }
    const values = fields.additionalStorageFailures;
    if (Array.isArray(values) && !values.some(value => sameJson(value, detail))) {
      values.push(detail);
    }
  }
  return value;
}

export function uncertainTargets(results: TargetResult[], detail: JsonValue) {
  for (const [index, result] of results.entries()) {
    if (['applied', 'proposed', 'unknown'].includes(result.status)) {
      results[index] = {
        ...result,
        status: 'unknown',
        message: jsonText(detail),
      };
    }
  }
}

export function failure(value: JsonValue, detail: JsonValue, uncertain: boolean) {
  if (uncertain) {
    report(detail);
    return new SaveFailure('Unknown', unknown(structuredClone(value), detail));
  }
  const fields = object(detail);
  if (!fields)
    throw new TypeError('expected failure detail');
  fields.code = 'TEXT_PATCH_JOURNAL_UNAVAILABLE';
  return new SaveFailure('Definite', jsonText(detail));
}

export function report(detail: JsonValue) {
  try {
    const safe = ToolOutcomeDiagnostic.tryFromValue(detail);
    console.error(`Agent patch receipt requires recovery: ${safe}`);
  } catch {
    console.error('Agent patch receipt requires recovery: safe diagnostic unavailable');
  }
}

export async function savePatchCall(owner: TextTools, key: string, input: JsonValue, results: readonly TargetResult[], stage: CallSave): Promise<DatabaseGuard> {
  let original: JsonValue | null = null;
  for (const result of results.filter(result => result.status === 'unknown')) {
    if (Buffer.byteLength(result.message) > 8 * 1024)
      continue;
    try {
      const detail = parseJson(result.message);
      const target = field(detail, 'targetRequestId');
      if (typeof target !== 'string')
        continue;
      const suffix = target.startsWith(key + ':file:') ? target.slice(key.length + 6) : '';
      if (target !== key + ':notes' && (!/^\+?\d+$/u.test(suffix) || BigInt(suffix) > (1n << 64n) - 1n)) {
        continue;
      }
      original = queryDetail(owner.record, target, detail);
      if (original !== null)
        break;
    } catch { }
  }
  const value = original === null ? input : unknown(structuredClone(input), original);
  const uncertain = stage === 'recovery' || results.some(result => ['applied', 'proposed', 'unknown'].includes(result.status));
  let db: DatabaseGuard;
  try {
    db = await owner.store.connection();
  } catch (cause) {
    throw failure(value, ownerDiagnostic(owner.record, key, phase(stage), cause), uncertain);
  }
  let retained = false;
  try {
    if (db.raw.inTransaction) {
      db.requireRecovery();
      const detail = unavailableReceipt(owner.record, key, null);
      callIdentity(detail, owner.record, key);
      object(detail)!.phase = phase(stage);
      object(detail)!.safeCause = 'note_transaction_unconfirmed';
      throw failure(value, detail, true);
    }
    const complete = stage !== 'progress' && field(value, 'status') !== 'unknown' && !results.some(result => result.status === 'unknown');
    try {
      await recordSql(db.raw, owner.record.conversation_id, key, value, complete);
    } catch (cause) {
      throw failure(value, callDiagnostic(owner.record, key, phase(stage), cause), uncertain);
    }
    retained = true;
    return db;
  } finally {
    if (!retained)
      await db.close();
  }
}
