// Original note_queue_admission.rs, c54f796: frozen source authorization and durable queue admission.
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../storage/index.mts';
import type { Connection } from '../storage/connection.mts';
import { Scope, authorizeScope } from './note-queue.mts';
import { observeNoteSessionTargetFromStore, type NoteSessionTargetObservation } from '../notes/linked-source-questions.mts';
import { CommandError, type Confirmation } from './queue-contract.mts';
import { validateRecord } from './note-submission.mts';
import type { SourceReceipt } from './note-submission/source.mts';
import * as inputQueue from './repository/input-queue.mts';
import { read } from './repository/submissions.mts';

export class Error extends globalThis.Error {
  constructor(readonly kind: 'ConfirmationMismatch' | 'Queue' | 'RecoveryRequired', readonly original: CommandError | null = null) {
    super(kind);
  }
}

export async function checkOrigin(store: AppStore, receipt: SourceReceipt, expected: SubmissionRecord, queue: Confirmation | null): Promise<void> {
  if (queue !== null && (isNilUuid(queue.inputId) || queue.expectedRevision >= 9007199254740991n)) {
    throw new Error('Queue', new CommandError('Invalid'));
  }
  let observed: NoteSessionTargetObservation | undefined;
  try {
    observed = await observeNoteSessionTargetFromStore(store, { kind: receipt.resource.kind, id: receipt.resource.id() });
  } catch {
    throw new Error('RecoveryRequired');
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('RecoveryRequired');
  }
  const db = guard.raw;
  let active = false;
  try {
    try {
      await db.exec('BEGIN DEFERRED');
      active = true;
    } catch {
      throw new Error('RecoveryRequired');
    }
    let record;
    try {
      record = await authorizeRecord(db, receipt, observed);
    } catch (cause) {
      throw new Error('Queue', CommandError.from(cause));
    }
    if (!ownedValueEqual(record, expected))
      throw new Error('ConfirmationMismatch');
    let origin;
    try {
      const row = await db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', [receipt.conversationId, receipt.requestId]);
      origin = row === undefined ? null : row.input_id;
      if (row !== undefined && typeof origin !== 'string') {
        throw new Error('RecoveryRequired');
      }
    } catch {
      throw new Error('RecoveryRequired');
    }
    if (origin === null && queue === null || typeof origin === 'string' && queue !== null && origin === queue.inputId) {
      return;
    }
    throw new Error('ConfirmationMismatch');
  } finally {
    if (active) {
      try {
        await db.exec('ROLLBACK');
      } catch { /* Original read transaction drops without committing. */
        /* Original read transaction drops without committing. */
      }
    }
    await guard.close();
  }
}

export async function admit(store: AppStore, receipt: SourceReceipt, expected: SubmissionRecord, queue: Confirmation): Promise<void> {
  let observed: NoteSessionTargetObservation | undefined;
  try {
    observed = await observeNoteSessionTargetFromStore(store, { kind: receipt.resource.kind, id: receipt.resource.id() });
  } catch {
    throw new Error('RecoveryRequired');
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('RecoveryRequired');
  }
  try {
    let record;
    try {
      [record] = await inputQueue.admitChecked(guard.raw, receipt.conversationId, receipt.requestId, queue.expectedRevision, queue.inputId, expected.input, async (db) => {
        if (!ownedValueEqual(await authorizeRecord(db, receipt, observed), expected)) {
          throw new inputQueue.QueueStorageError('Corrupt');
        }
      });
    } catch (cause) {
      throw new Error('Queue', CommandError.from(cause));
    }
    if (!ownedValueEqual(record, expected))
      throw new Error('ConfirmationMismatch');
  } finally {
    await guard.close();
  }
}

export async function authorizeRecord(db: Connection, receipt: SourceReceipt, observed?: NoteSessionTargetObservation): Promise<SubmissionRecord> {
  await authorizeScope(Scope.from(receipt.resource), db, receipt.conversationId, observed);
  let record;
  try {
    record = await read(db, receipt.conversationId, receipt.requestId);
  } catch {
    throw new inputQueue.QueueStorageError('Corrupt');
  }
  if (record === null)
    throw new inputQueue.QueueStorageError('Closed');
  try {
    validateRecord(record, receipt.resource);
  } catch {
    throw new inputQueue.QueueStorageError('Closed');
  }
  return record;
}
