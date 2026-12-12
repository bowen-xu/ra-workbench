// Original closed patch-owner diagnostics; arbitrary backend text never becomes recovery evidence.
import { RunError, ToolOutcomeDiagnostic } from '@research-assistant/agent-core/runner';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { TargetResult } from '@research-assistant/agent-core/text-patch/backend';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field, object, parseJson } from './json.mts';

const identifier = (value: string) => value !== '' && Buffer.byteLength(value) <= 1024 && /^[A-Za-z0-9_\-.:/]*$/u.test(value);

export function ownedDetail(record: SubmissionRecord, value: JsonValue | undefined): RunError | null {
  const code = field(value, 'code');
  const phase = field(value, 'phase');
  const safeCause = field(value, 'safeCause');
  const delivery = code === 'TEXT_PATCH_DELIVERY_UNCONFIRMED';
  const deliveryPhase = phase === 'note-delivery-read' || phase === 'note-delivery-publish';
  const deliveryCause = [
    "note_delivery_read_failed",
    "note_delivery_owner_unavailable",
    "note_delivery_receipt_missing",
    "note_delivery_snapshot_invalid",
    "note_delivery_publish_failed",
    "note_delivery_transaction_unconfirmed",
  ].includes(safeCause as string);
  if (delivery !== deliveryPhase || delivery !== deliveryCause)
    return null;
  const effect = code === 'TEXT_PATCH_EFFECT_UNCONFIRMED';
  const effectPhase = [
    "structured-create",
    "structured-read",
    "structured-write",
    "structured-scope",
    "structured-query",
  ].includes(phase as string);
  if (effect !== effectPhase || effect !== (safeCause === 'structured_effect_unconfirmed')) {
    return null;
  }
  if (!['TEXT_PATCH_JOURNAL_UNCONFIRMED', 'TEXT_PATCH_EFFECT_UNCONFIRMED', 'TEXT_PATCH_DELIVERY_UNCONFIRMED'].includes(code as string) || field(value, 'conversationId') !== record.conversation_id || field(value, 'requestId') !== record.request_id || ![
    "target-progress",
    "target-terminal",
    "target-query",
    "call-progress",
    "call-terminal",
    "call-recovery",
    "journal-begin-read",
    "legacy-terminal",
    "legacy-recovery",
    "structured-create",
    "structured-read",
    "structured-write",
    "structured-scope",
    "structured-query",
    "note-delivery-read",
    "note-delivery-publish",
    "note-begin",
    "note-commit",
    "note-rollback",
  ].includes(phase as string) || ![
    "journal_receipt_missing",
    "journal_sql_failed",
    "journal_owner_unavailable",
    "target_receipt_unavailable",
    "journal_result_invalid",
    "structured_effect_unconfirmed",
    "note_delivery_read_failed",
    "note_delivery_owner_unavailable",
    "note_delivery_receipt_missing",
    "note_delivery_snapshot_invalid",
    "note_delivery_publish_failed",
    "note_delivery_transaction_unconfirmed",
    "note_transaction_unconfirmed",
  ].includes(safeCause as string)) {
    return null;
  }
  const original = object(value ?? null);
  if (!original || Object.keys(original).some(key => ![
    "code",
    "conversationId",
    "requestId",
    "turnId",
    "contextSnapshotId",
    "callId",
    "callRequestId",
    "targetRequestId",
    "journalRequestId",
    "phase",
    "sqliteCode",
    "sqliteExtendedCode",
    "safeCause",
  ].includes(key))) {
    return null;
  }
  const fields = { ...original };
  for (const [key, known] of [['turnId', record.turn_id], ['contextSnapshotId', record.context_snapshot_id]] as const) {
    if (fields[key] !== undefined && fields[key] !== null && fields[key] !== known)
      return null;
    if (!Object.hasOwn(fields, key))
      fields[key] = known;
  }
  for (const key of ['callId', 'callRequestId', 'targetRequestId', 'journalRequestId']) {
    if (typeof fields[key] === 'string' && !identifier(fields[key]))
      delete fields[key];
  }
  try {
    return new RunError('ToolOutcomeUnknownDiagnostic', ToolOutcomeDiagnostic.tryFromValue(fields));
  } catch {
    return null;
  }
}

export function detailError(record: SubmissionRecord, value: JsonValue) {
  return ownedDetail(record, value) ?? new RunError('ToolOutcomeUnknown');
}

export function queryDetail(record: SubmissionRecord, key: string, value: JsonValue): JsonValue | null {
  const target = field(value, 'targetRequestId');
  if (target !== undefined && target !== null ? target !== key : field(value, 'journalRequestId') !== key) {
    return null;
  }
  const error = ownedDetail(record, value);
  return error?.code === 'ToolOutcomeUnknownDiagnostic' ? error.diagnostic?.toValue() ?? null : null;
}

export function outcomeError(record: SubmissionRecord, result: JsonValue, targets: readonly TargetResult[]) {
  let error = ownedDetail(record, field(result, 'storageFailure'));
  if (error)
    return error;
  const details = field(result, 'additionalStorageFailures');
  if (Array.isArray(details)) {
    for (const detail of details) {
      error = ownedDetail(record, detail);
      if (error)
        return error;
    }
  }
  for (const target of targets.filter(target => target.status === 'unknown')) {
    if (Buffer.byteLength(target.message) <= 8 * 1024) {
      try {
        error = ownedDetail(record, parseJson(target.message));
        if (error)
          return error;
      } catch { }
    }
  }
  return new RunError('ToolOutcomeUnknown');
}
