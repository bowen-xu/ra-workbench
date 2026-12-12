// Original catalog/archive.rs, c54f796: full history validation precedes fresh archive admission, replay precedes export.
import { v4 as newUuid } from '../../../runtime/uuid.mts';
import { CatalogError, CatalogMutationError, validateArchive as validateCommand, type ArchiveConversation, type ArchiveProof, type ArchiveStatus, type ConversationId, type ConversationBinding } from '@research-assistant/agent-core/conversation';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../../storage/connection.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { SqlImmediateDiagnostic, SqlImmediateFailure, SqlMutationError } from '../../../data-interface/sql-immediate/types.mts';
import * as creation from './creation.mts';
import { ChildCleanupIntent } from '../../../data-interface/sql-immediate/child-cleanup.mts';
import type { ChildSubmissionIntent } from '../../../data-interface/sql-immediate/child-submission-write.mts';
import type { ChildSubmissionInspection } from '../../../data-interface/sql-immediate/child-submission.mts';
import { summaryColumns, decode, type SqliteConversationCatalog } from '../catalog.mts';
import { SnapshotExportError } from './export.mts';
import { validateMutation, proof, status, runWorker, workerFailure } from './mutation.mts';

export class ValidatedArchive {
  private constructor(readonly value: ArchiveConversation) { }
  command(): ArchiveConversation {
    return this.value;
  }
  static fromValidated(command: ArchiveConversation): ValidatedArchive {
    return new ValidatedArchive(command);
  }
}

export async function prepareChildSubmission(owner: SqliteConversationCatalog, intent: ChildSubmissionIntent): Promise<SubmissionRecord> {
  const operation = intent.operation();
  const target = await childSubmissionTarget(owner, intent, operation);
  const prepared = await runWorker(owner, operation, true, 'child-submission-worker', 'child_submission_worker_result_unknown', () => owner.connection.prepareChildSubmission(intent, target));
  if (prepared.replayed) {
    throw workerFailure(operation, true, 'child-submission-replay', 'child_submission_requires_reconciliation');
  }
  return prepared.record;
}
/** A kind a package provides has its target confirmed by the package before the transaction; a target it does not have fails as the lookup inside the transaction did. */
async function childSubmissionTarget(owner: SqliteConversationCatalog, intent: ChildSubmissionIntent, operation: string): Promise<boolean> {
  let confirmed: boolean;
  try {
    confirmed = await creation.confirmTarget(owner, intent.binding);
  } catch (cause) {
    const missing = cause instanceof CatalogError && cause.code === 'NotFound';
    if (!(cause instanceof CatalogError))
      throw cause;
    throw new SqlImmediateFailure(missing ? 'Conflict' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, 'child-submission-binding', missing ? 'child_submission_target_unavailable' : 'child_submission_target_unconfirmed'));
  }
  return confirmed;
}

export function inspectChildSubmission(owner: SqliteConversationCatalog, parent: ConversationId, child: ConversationId, request: string, binding: ConversationBinding): Promise<ChildSubmissionInspection> {
  return runWorker(owner, request, false, 'child-submission-status-worker', 'submission_status_worker_failed', () => owner.connection.inspectChildSubmission(parent, child, request, binding));
}

export async function prepareChildCleanup(owner: SqliteConversationCatalog, intent: ChildCleanupIntent, requireAbsent: boolean): Promise<void> {
  await runWorker(owner, ChildCleanupIntent.preparationId(intent.archive.id, intent.requestId), true, 'child-cleanup-prepare-worker', 'cleanup_prepare_worker_result_unknown', () => requireAbsent ? owner.connection.prepareUnsubmittedChildCleanup(intent) : owner.connection.prepareChildCleanup(intent));
}

export function inspectChildCleanup(owner: SqliteConversationCatalog, child: ConversationId) {
  return runWorker(owner, child, false, 'child-cleanup-status-worker', 'cleanup_status_worker_failed', () => owner.connection.inspectChildCleanup(child));
}

export async function archiveOwned(owner: SqliteConversationCatalog, command: ArchiveConversation): Promise<ArchiveProof> {
  validateMutation(() => validateCommand(command));
  const replay = await runWorker(owner, command.operation_id, false, 'archive-replay-worker', 'archive_replay_worker_failed', () => owner.connection.archiveReplay(command));
  if (replay !== null)
    return proof(command.id, replay);
  const prepared = await validateArchive(owner, command);
  const receipt = await runWorker(owner, command.operation_id, true, 'archive-worker', 'archive_worker_result_unknown', () => owner.connection.archiveConversation(prepared));
  return proof(command.id, receipt);
}

export async function validateArchive(owner: SqliteConversationCatalog, command: ArchiveConversation): Promise<ValidatedArchive> {
  validateMutation(() => validateCommand(command));
  if (command.archived) {
    let snapshot;
    try {
      snapshot = await owner.exportSnapshot(command.id);
    } catch (cause) {
      throw new CatalogMutationError(new CatalogError(cause instanceof SnapshotExportError && cause.code === 'NotFound' ? 'NotFound' : cause instanceof SnapshotExportError && cause.code === 'TooLarge' ? 'TooLarge' : cause instanceof SnapshotExportError && cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable'));
    }
    if (snapshot.watermark !== command.expected_watermark) {
      throw new CatalogMutationError(new CatalogError('Conflict'));
    }
    if (snapshot.turns.some(turn => turn.outcome === null)) {
      throw new CatalogMutationError(new CatalogError('Busy'));
    }
  }
  return ValidatedArchive.fromValidated(command);
}

export async function inspectArchive(owner: SqliteConversationCatalog, command: ArchiveConversation): Promise<ArchiveStatus> {
  validateMutation(() => validateCommand(command));
  const value = await runWorker(owner, command.operation_id, false, 'archive-status-worker', 'archive_status_worker_failed', () => owner.connection.archiveStatus(command));
  return status(command.id, value);
}

export async function checkArchiveIn(db: Connection, command: ArchiveConversation): Promise<void> {
  try {
    validateCommand(command);
    const row = await db.get('select durable_count from agent_conversations where id=?1', [command.id]);
    if (row === undefined)
      throw new CatalogError('NotFound');
    const durable = BigInt(row.durable_count as bigint);
    if (durable < 0n || durable > 9007199254740991n)
      throw new CatalogError('Corrupt');
    if (command.archived && command.expected_watermark !== durable) {
      throw new CatalogError('Conflict');
    }
  } catch (cause) {
    throw new SqlMutationError(cause instanceof CatalogError ? 'Domain' : 'Sql', cause);
  }
}

export async function archiveIn(db: Connection, command: ArchiveConversation, at: string): Promise<void> {
  await checkArchiveIn(db, command);
  try {
    await db.run('update agent_conversations set archived=?2,updated_at=?3 where id=?1 and archived<>?2', [command.id, command.archived ? 1 : 0, at]);
  } catch (cause) {
    throw new SqlMutationError('Sql', cause);
  }
}

export async function archiveLegacyForTests(owner: SqliteConversationCatalog, id: ConversationId, archived: boolean) {
  if (owner.connection.logged() || isNilUuid(id)) {
    throw new CatalogError('InvalidInput');
  }
  let expected: bigint | null = null;
  if (archived) {
    let snapshot;
    try {
      snapshot = await owner.exportSnapshot(id);
    } catch (cause) {
      if (!(cause instanceof SnapshotExportError))
        throw cause;
      throw new CatalogError(cause.code === 'NotFound' ? 'NotFound' : cause.code === 'TooLarge' ? 'TooLarge' : cause.code === 'Corrupt' ? 'Corrupt' : 'Unavailable');
    }
    if (snapshot.turns.some(turn => turn.outcome === null)) {
      throw new CatalogError('Busy');
    }
    expected = snapshot.watermark;
  }
  return owner.run(db => changeIn(db, id, archived, expected));
}

export async function changeIn(db: Connection, id: ConversationId, archived: boolean, expected: bigint | null) {
  try {
    await db.exec('BEGIN IMMEDIATE');
    const command = {
      operation_id: newUuid(),
      id,
      archived,
      expected_watermark: expected,
    };
    const clock = await db.get("select strftime('%Y-%m-%dT%H:%M:%fZ','now') as at");
    if (clock === undefined)
      throw new CatalogError('Unavailable');
    await archiveIn(db, command, String(clock.at));
    const row = await db.get(`select ${summaryColumns} from agent_conversations where id=?1`, [id]);
    if (row === undefined)
      throw new CatalogError('Unavailable');
    const result = decode(row);
    await db.exec('COMMIT');
    return result;
  } catch (cause) {
    try {
      await db.exec('ROLLBACK');
    } catch { }
    throw cause instanceof SqlMutationError ? cause.kind === 'Domain' ? cause.original : new CatalogError('Unavailable') : cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}
