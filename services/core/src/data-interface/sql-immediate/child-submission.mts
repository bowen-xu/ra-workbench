import {CatalogError} from '@research-assistant/agent-core/conversation';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import type {ConversationBinding} from '@research-assistant/agent-core/conversation';
import type {Database} from '../database.mts';
import {parseUuid} from '../operation-identity.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import {admissionError, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
export interface ChildSubmissionInspection {readonly epoch: string; readonly record: readonly [string, string] | null;}

export async function inspectChildSubmission(database: Database, parent: string, child: string, request: string,
  binding: ConversationBinding): Promise<ChildSubmissionInspection> {
  const nil = '00000000-0000-0000-0000-000000000000';
  if ([parent, child, request].includes(nil)) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  const owner = database.owner; if (!owner) throw unmanaged(request);
  return owner.inspectionGuard(async snapshot => database.raw.run<ChildSubmissionInspection>(async connection => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (connection.inTransaction || snapshot.blocked || snapshot.closed) throw new SqlImmediateFailure('RecoveryRequired', diagnostic(request, fence, 'child-submission-status', 'submission_owner_unconfirmed'));
    fence = await receipts.statusFence(connection, request, fence, snapshot.accepted.position);
    if (snapshot.accepted.position !== fence.position) throw new SqlImmediateFailure('RecoveryRequired', diagnostic(request, fence, 'child-submission-status', 'submission_pending_history_unconfirmed'));
    let row: Record<string, unknown> | undefined;
    try {row = await connection.get('select exists(select 1 from agent_conversation_bindings where conversation_id=?1 and resource_kind=?3 and resource_id=?4) as parent_bound, exists(select 1 from agent_conversation_bindings where conversation_id=?2 and resource_kind=?3 and resource_id=?4) as child_bound, (select turn_id from agent_submissions where conversation_id=?2 and request_id=?5) as turn, (select context_snapshot_id from agent_submissions where conversation_id=?2 and request_id=?5) as context', parent, child, binding.kind, binding.resourceId, request);}
    catch (cause) {throw receipts.storage(request, fence, 'child-submission-status', cause);}
    if (row?.parent_bound !== 1 || row.child_bound !== 1) throw new SqlImmediateFailure('Conflict', diagnostic(request, fence, 'child-submission-binding', 'submission_binding_changed'));
    if (row.turn === null && row.context === null) return {epoch: fence.epoch, record: null};
    try {
      if (typeof row.turn !== 'string' || typeof row.context !== 'string') throw new Error('invalid');
      return {epoch: fence.epoch, record: [parseUuid(row.turn), parseUuid(row.context)]};
    } catch {throw new SqlImmediateFailure('Corrupt', diagnostic(request, fence, 'child-submission-status', 'submission_identity_invalid'));}
  })).catch(cause => {if (!(cause instanceof DataRuntimeError)) throw cause; throw admissionError(request, cause);});
}
