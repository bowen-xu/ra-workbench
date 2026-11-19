import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {DataRuntimeError, type ReadFence} from '@research-assistant/data-runtime';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import type {TurnOutcome} from '@research-assistant/agent-core/protocol';
import type {Database} from '../database.mts';
import type {StartRequest} from '../../agent/reading-start.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {observe, ObservationError} from '../../agent/repository/submissions/start-observation.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import {statusFence} from './receipts.mts';
export type PaperStartInspection = {readonly kind: 'started'; readonly turnId: string; readonly outcome: TurnOutcome | null}
  | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export async function inspectPaperStart(database: Database, request: StartRequest): Promise<PaperStartInspection> {
  const uncertain = (fence: ReadFence | undefined, cause: string): PaperStartInspection => ({kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'paper-start-status', cause)});
  const owner = database.owner; if (!owner) return uncertain(undefined, 'paper_start_owner_unmanaged');
  try {return await owner.inspectionGuard(async (snapshot): Promise<PaperStartInspection> => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const sql = await database.raw.acquire().catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; return null;});
    if (sql === null) return uncertain(cached, 'sql_mutex_poisoned');
    try {
      const connection = sql.value; if (connection.inTransaction) return uncertain(cached, 'sql_transaction_open');
      let fence: ReadFence;
      try {fence = await statusFence(connection, request.requestId, cached, snapshot.accepted.position);}
      catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; const detail = cause.diagnostic(); return detail ? {kind: 'unconfirmed', detail} : uncertain(cached, 'paper_start_fence_unconfirmed');}
      let record;
      try {record = await submissions.readSql(connection, request.conversationId, request.requestId);}
      catch (cause) {
        if (!(cause instanceof SqlRepositoryError)) throw cause;
        if (cause.kind === 'Sql') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'paper-start-status', 'paper_start_submission_unavailable').sqlite(cause.original)};
        if (!(cause.original instanceof SubmissionError)) throw cause.original;
        return uncertain(fence, 'paper_start_submission_invalid');
      }
      if (!record) return uncertain(fence, 'paper_start_submission_unconfirmed');
      if (record.context_snapshot_id !== request.contextSnapshotId || record.input.model.providerId !== request.model.providerId
        || record.input.model.modelId !== request.model.modelId || record.input.model.revision !== request.model.revision) return uncertain(fence, 'paper_start_intent_mismatch');
      let scope;
      try {scope = await connection.get('select turn_id,paper_id,paper_context_snapshot_id from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', request.conversationId, request.requestId);}
      catch (cause) {return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'paper-start-status', 'paper_start_scope_unavailable').sqlite(cause)};}
      if (!scope || scope.turn_id !== record.turn_id || scope.paper_id !== request.paperId || scope.paper_context_snapshot_id !== request.paperContextSnapshotId) return uncertain(fence, 'paper_start_scope_unconfirmed');
      try {
        const outcome = await observe(connection, record, 'regular');
        return outcome === null ? uncertain(fence, 'paper_start_worker_unconfirmed') : {kind: 'started', turnId: record.turn_id, outcome: outcome.some};
      } catch (cause) {
        if (!(cause instanceof ObservationError)) throw cause;
        if (cause.kind === 'Unavailable' || cause.kind === 'InvalidRow') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'paper-start-status', 'paper_start_history_unavailable').sqlite(cause.original)};
        return uncertain(fence, 'paper_start_history_invalid');
      }
    } finally {sql.release();}
  });} catch (cause) {if (!(cause instanceof DataRuntimeError)) throw cause; return uncertain(undefined, 'paper_start_owner_unavailable');}
}
