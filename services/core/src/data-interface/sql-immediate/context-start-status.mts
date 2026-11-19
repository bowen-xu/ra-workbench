import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {DataRuntimeError, type ReadFence} from '@research-assistant/data-runtime';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import type {TurnOutcome} from '@research-assistant/agent-core/protocol';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Database} from '../database.mts';
import type {Request} from '../../agent/context-session/start.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import * as startObservation from '../../agent/repository/submissions/start-observation.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {integer} from '../../agent/repository/journal.mts';
import * as receipts from './receipts.mts';
import {checkContextQueueAdmission} from './context-queue-admission.mts';
import {settled, TaskSettlement} from './task-settlement.mts';
export type ContextStartInspection = {readonly kind: 'admitted'; readonly record: SubmissionRecord}
  | {readonly kind: 'started'; readonly turnId: string; readonly outcome: TurnOutcome | null; readonly ownerSettled: boolean}
  | {readonly kind: 'legacySettled'; readonly turnId: string; readonly outcome: TurnOutcome}
  | {readonly kind: 'legacyObservedCandidate'; readonly turnId: string; readonly outcome: TurnOutcome | null; readonly fence: ReadFence}
  | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
/** Read the immutable admission and exact start history without another worker. */
export async function inspectContextStart(database: Database, request: Request): Promise<ContextStartInspection> {
  const uncertain = (fence: ReadFence | undefined, cause: string): ContextStartInspection => ({kind: 'unconfirmed',
    detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'context-start-status', cause)});
  const detail = (error: unknown, fence: ReadFence, fallback: string): ContextStartInspection => {
    if (!(error instanceof SqlImmediateFailure)) throw error;
    const observed = error.diagnostic();
    return observed ? {kind: 'unconfirmed', detail: observed.clone(request.requestId)} : uncertain(fence, fallback);
  };
  const owner = database.owner; if (!owner) return uncertain(undefined, 'context_start_owner_unmanaged');
  try {return await owner.inspectionGuard(async snapshot => database.raw.run<ContextStartInspection>(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (db.inTransaction) return uncertain(fence, 'sql_transaction_open');
    try {fence = await receipts.statusFence(db, request.requestId, fence, snapshot.accepted.position);}
    catch (cause) {return detail(cause, fence, 'context_start_fence_unconfirmed');}
    let record;
    try {record = await submissions.readSql(db, request.conversationId, request.requestId);}
    catch (cause) {
      if (!(cause instanceof SqlRepositoryError)) throw cause;
      if (cause.kind === 'Sql') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'context-start-status', 'context_start_submission_unavailable').sqlite(cause.original)};
      if (!(cause.original instanceof SubmissionError)) throw cause.original;
      return uncertain(fence, 'context_start_submission_invalid');
    }
    if (!record) return uncertain(fence, 'context_start_submission_unconfirmed');
    if (record.context_snapshot_id !== request.contextSnapshotId) return uncertain(fence, 'context_start_intent_mismatch');
    let origin, revision: bigint | undefined;
    try {origin = await db.get('select o.input_id as origin_input,p.input_id as preview_input,a.expected_revision,a.result_json from agent_queue_submission_origins o left join agent_input_queue_previews p on p.input_id=o.input_id and p.conversation_id=o.conversation_id and p.request_id=o.request_id left join agent_input_queue_admissions a on a.input_id=o.input_id and a.conversation_id=o.conversation_id and a.request_id=o.request_id where o.conversation_id=?1 and o.request_id=?2', request.conversationId, request.requestId);}
    catch (cause) {return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'context-start-status', 'context_start_queue_unavailable').sqlite(cause)};}
    if (origin) {
      try {
        if (typeof origin.origin_input !== 'string' || !(origin.preview_input === null || typeof origin.preview_input === 'string')
          || !(origin.result_json === null || typeof origin.result_json === 'string')) throw new Error('invalid queue origin row');
        if (origin.expected_revision !== null) {revision = integer(origin.expected_revision); if (revision < 0n) throw new Error('negative queue revision');}
      } catch (cause) {return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'context-start-status', 'context_start_queue_unavailable').sqlite(cause)};}
    }
    let legacy = false; let admitted = false;
    if (!origin && !request.queue) {
      try {
        const evidence = await db.get('select exists(select 1 from agent_input_queue_previews where conversation_id=?1 and request_id=?2) or exists(select 1 from agent_input_queue_admissions where conversation_id=?1 and request_id=?2) as present', request.conversationId, request.requestId);
        if (evidence?.present !== 0) return uncertain(fence, 'context_start_queue_unconfirmed');
      } catch {return uncertain(fence, 'context_start_queue_unconfirmed');}
    } else if (origin && request.queue && typeof origin.preview_input === 'string' && revision !== undefined && typeof origin.result_json === 'string'
      && origin.origin_input === request.queue.inputId && origin.preview_input === origin.origin_input && revision === request.queue.expectedRevision) {
      try {legacy = !await checkContextQueueAdmission(db, fence, request);} catch (cause) {return detail(cause, fence, 'context_start_admission_intent_unconfirmed');}
      try {inputQueue.validateAdmissionSnapshot(origin.result_json, request.conversationId, request.queue.inputId, revision);}
      catch {return uncertain(fence, 'context_start_queue_snapshot_invalid');} admitted = true;
    } else return uncertain(fence, 'context_start_queue_unconfirmed');
    let observation;
    try {observation = await startObservation.observe(db, record, 'regular');}
    catch (cause) {
      if (!(cause instanceof startObservation.ObservationError)) throw cause;
      if (cause.kind === 'Unavailable' || cause.kind === 'InvalidRow') return {kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(request.requestId, fence, 'context-start-status', 'context_start_history_unavailable').sqlite(cause.original)};
      return uncertain(fence, 'context_start_history_invalid');
    }
    // The outer option is the existence of a start, inner is its terminal outcome.
    if (observation !== null) {
      const outcome = observation.some; let ownerSettled = false;
      if (outcome !== null && !snapshot.blocked && !snapshot.closed && snapshot.accepted.position === fence.position) {
        try {ownerSettled = await settled(db, fence, new TaskSettlement(request.conversationId, request.requestId, record.turn_id));}
        catch (cause) {return detail(cause, fence, 'task_settlement_unconfirmed');}
      }
      if (legacy) {
        if (outcome !== null && ownerSettled) return {kind: 'legacySettled', turnId: record.turn_id, outcome};
        if (!snapshot.blocked && !snapshot.closed && snapshot.accepted.position === fence.position) return {kind: 'legacyObservedCandidate', turnId: record.turn_id, outcome, fence};
        return uncertain(fence, 'context_start_admission_intent_unconfirmed');
      }
      return {kind: 'started', turnId: record.turn_id, outcome, ownerSettled};
    }
    if (admitted && !legacy && snapshot.accepted.position === fence.position && !snapshot.blocked && !snapshot.closed) return {kind: 'admitted', record};
    return uncertain(fence, 'context_start_worker_unconfirmed');
  }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; return uncertain({epoch: snapshot.accepted.epoch, position: snapshot.materialized}, 'sql_mutex_poisoned');}));} catch (cause) {if (!(cause instanceof DataRuntimeError)) throw cause; return uncertain(undefined, 'context_start_owner_unavailable');}
}
