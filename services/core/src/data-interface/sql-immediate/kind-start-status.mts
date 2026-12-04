import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {DataRuntimeError, type ReadFence} from '@research-assistant/data-runtime';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import type {ModelIdentity, TurnOutcome} from '@research-assistant/agent-core/protocol';
import type {Database} from '../database.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {observe, ObservationError} from '../../agent/repository/submissions/start-observation.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import {statusFence} from './receipts.mts';
/** What a start request states of Core's own records: the saved submission, and the
 * context snapshot and the model it was prepared for. Whether the request is about the
 * scope the submission was saved under is the providing package's answer, not an
 * inspection of records (agent/kind-start/status.mts asks it). */
export interface StartIntent {readonly conversationId: string; readonly requestId: string; readonly contextSnapshotId: string; readonly model: ModelIdentity}
export type StartInspection = {readonly kind: 'started'; readonly turnId: string; readonly outcome: TurnOutcome | null}
  | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export async function inspectSubmissionStart(database: Database, request: StartIntent): Promise<StartInspection> {
  const uncertain = (fence: ReadFence | undefined, cause: string): StartInspection => ({kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'submission-start-status', cause)});
  const owner = database.owner; if (!owner) return uncertain(undefined, 'submission_start_owner_unmanaged');
  try {return await owner.inspectionGuard(async (snapshot): Promise<StartInspection> => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const sql = await database.raw.acquire().catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; return null;});
    if (sql === null) return uncertain(cached, 'sql_mutex_poisoned');
    try {
      const connection = sql.value; if (connection.inTransaction) return uncertain(cached, 'sql_transaction_open');
      let fence: ReadFence;
      try {fence = await statusFence(connection, request.requestId, cached, snapshot.accepted.position);}
      catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; const detail = cause.diagnostic(); return detail ? {kind: 'unconfirmed', detail} : uncertain(cached, 'submission_start_fence_unconfirmed');}
      let record;
      try {record = await submissions.readSql(connection, request.conversationId, request.requestId);}
      catch (cause) {
        if (!(cause instanceof SqlRepositoryError)) throw cause;
        if (cause.kind === 'Sql') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'submission-start-status', 'submission_start_submission_unavailable').sqlite(cause.original)};
        if (!(cause.original instanceof SubmissionError)) throw cause.original;
        return uncertain(fence, 'submission_start_submission_invalid');
      }
      if (!record) return uncertain(fence, 'submission_start_submission_unconfirmed');
      if (record.context_snapshot_id !== request.contextSnapshotId || record.input.model.providerId !== request.model.providerId
        || record.input.model.modelId !== request.model.modelId || record.input.model.revision !== request.model.revision) return uncertain(fence, 'submission_start_intent_mismatch');
      try {
        const outcome = await observe(connection, record, 'regular');
        return outcome === null ? uncertain(fence, 'submission_start_worker_unconfirmed') : {kind: 'started', turnId: record.turn_id, outcome: outcome.some};
      } catch (cause) {
        if (!(cause instanceof ObservationError)) throw cause;
        if (cause.kind === 'Unavailable' || cause.kind === 'InvalidRow') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'submission-start-status', 'submission_start_history_unavailable').sqlite(cause.original)};
        return uncertain(fence, 'submission_start_history_invalid');
      }
    } finally {sql.release();}
  });} catch (cause) {if (!(cause instanceof DataRuntimeError)) throw cause; return uncertain(undefined, 'submission_start_owner_unavailable');}
}
