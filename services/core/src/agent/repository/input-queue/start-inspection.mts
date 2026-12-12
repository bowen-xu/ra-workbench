// Original input_queue/start_inspection.rs, c54f796: inspect admission and execution facts without writer lease.
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { ModelIdentity, TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { ReadFence } from '@research-assistant/data-runtime';
import type { Connection } from '../../../storage/connection.mts';
import type { AgentExecutionMode } from '../../execution-profile.mts';
import { executionProfile } from '../../execution-profile.mts';
import * as submissions from '../submissions.mts';
import * as observation from '../submissions/start-observation.mts';
import * as workspaceSubmission from '../../workspace-submission.mts';
import { load, Snapshot, validateAdmissionSnapshot } from '../input-queue.mts';
import { commandFingerprint, FrozenPrepareCommand } from './preview-prepare.mts';

export interface QueueStartIntent {
  readonly inputId: string;
  readonly expectedRevision: bigint;
  readonly conversationId: string;
  readonly resourceId: string;
  readonly requestId: string;
  readonly contextSnapshotId: string;
  readonly model: ModelIdentity;
  readonly mode: AgentExecutionMode;
}
export type Fact = {
  readonly kind: 'Prepared' | 'Admitted';
  readonly record: SubmissionRecord;
} | {
  readonly kind: 'Started';
  readonly turnId: string;
  readonly outcome: TurnOutcome | null;
} | {
  readonly kind: 'Missing';
};

export class InspectionError extends Error {
  constructor(readonly safe_cause: string, readonly sql: unknown | null = null) {
    super(safe_cause, sql === null ? undefined : { cause: sql });
  }
}

async function query<Value>(code: string, body: () => Promise<Value>): Promise<Value> {
  try {
    return await body();
  } catch (error) {
    throw new InspectionError(code, error);
  }
}

export async function inspect(db: Connection, intent: QueueStartIntent, fence: ReadFence): Promise<Fact> {
  const c = intent.conversationId;
  const r = intent.requestId;
  const i = intent.inputId;
  let record;
  try {
    record = await submissions.read(db, c, r);
  } catch {
    throw new InspectionError('queue_start_submission_invalid');
  }
  const rows = await query('queue_start_admission_unavailable', () => db.all('select input_id,conversation_id,request_id,expected_revision,result_json from agent_input_queue_admissions where input_id=?1 or (conversation_id=?2 and request_id=?3)', [i, c, r]));
  if (record === null) {
    const row = await query('queue_start_origin_unavailable', () => db.get("select exists(select 1 from agent_queue_submission_origins where request_id=?1 or input_id=?2) or exists(select 1 from agent_input_queue_previews where request_id=?1 or input_id=?2) or exists(select 1 from agent_items where conversation_id=?3 and json_extract(payload_json,'$.requestId')=?1) or exists(select 1 from agent_input_queues where conversation_id=?3 and json_extract(snapshot_json,'$.preparing')=?2) as present", [r, i, c]));
    if (rows.length === 0 && !row?.present)
      return { kind: 'Missing' };
    throw new InspectionError('queue_start_submission_missing');
  }
  if (record.context_snapshot_id !== intent.contextSnapshotId || !ownedValueEqual(record.input.model, intent.model)) {
    throw new InspectionError('queue_start_intent_mismatch');
  }
  try {
    workspaceSubmission.validateScope(record, intent.resourceId);
  } catch {
    throw new InspectionError('queue_start_scope_mismatch');
  }
  let compact;
  try {
    compact = await workspaceSubmission.readCompactionRevisionIn(db, c, r);
  } catch {
    throw new InspectionError('queue_start_purpose_invalid');
  }
  if (compact !== null)
    throw new InspectionError('queue_start_purpose_mismatch');
  const origin = await query('queue_start_origin_unavailable', () => db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', [c, r]));
  if (origin?.input_id !== i) {
    throw new InspectionError('queue_start_origin_mismatch');
  }
  const started = await history(db, record);
  if (started === null) {
    let profile;
    try {
      profile = executionProfile(intent.model, intent.mode);
    } catch {
      throw new InspectionError('queue_start_mode_mismatch');
    }
    if (record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(record.input.reasoningEffort)) {
      throw new InspectionError('queue_start_mode_mismatch');
    }
  }
  if (rows.length > 1) {
    throw new InspectionError('queue_start_admission_ambiguous');
  }
  const row = rows[0];
  if (row !== undefined) {
    let revision;
    try {
      revision = BigInt(row.expected_revision as bigint);
    } catch (error) {
      throw new InspectionError('queue_start_admission_invalid', error);
    }
    if (row.input_id !== i || row.conversation_id !== c || row.request_id !== r || revision !== intent.expectedRevision) {
      throw new InspectionError('queue_start_admission_mismatch');
    }
    try {
      validateAdmissionSnapshot(String(row.result_json), c, i, revision);
    } catch {
      throw new InspectionError('queue_start_admission_snapshot_invalid');
    }
    return started === null ? { kind: 'Admitted', record } : {
      kind: 'Started',
      turnId: record.turn_id,
      outcome: started.some,
    };
  }
  if (started !== null) {
    throw new InspectionError('queue_start_admission_missing');
  }
  const pointer = await query('queue_start_preview_unavailable', () => db.get('select request_id from agent_input_queue_previews where conversation_id=?1 and input_id=?2', [c, i]));
  let current;
  try {
    current = await load(db, c);
  } catch {
    throw new InspectionError('queue_start_current_queue_invalid');
  }
  if (pointer?.request_id !== r || current.preparing() !== i || !current.inputs().some(input => input.id === i && input.text === record.input.text)) {
    throw new InspectionError('queue_start_original_claim_absent');
  }
  if (intent.expectedRevision > current.revision() || !await typedPreparation(db, intent, fence, current)) {
    throw new InspectionError('queue_start_legacy_preparation_unconfirmed');
  }
  return { kind: 'Prepared', record };
}

async function history(db: Connection, record: SubmissionRecord) {
  try {
    return await observation.observe(db, record, 'regular');
  } catch (error) {
    if (error instanceof observation.ObservationError) {
      if (error.kind === 'Unavailable') {
        throw new InspectionError('queue_start_history_unavailable', error.original);
      }
      if (error.kind === 'InvalidRow') {
        throw new InspectionError('queue_start_history_invalid', error.original);
      }
      throw new InspectionError(error.kind === 'IdentityMismatch' ? 'queue_start_history_identity_mismatch' : error.kind === 'PrefixInvalid' ? 'queue_start_history_prefix_invalid' : 'queue_start_history_invalid');
    }
    throw error;
  }
}

async function typedPreparation(db: Connection, intent: QueueStartIntent, fence: ReadFence, current: InputQueue): Promise<boolean> {
  const row = await query('queue_start_prepare_proof_unavailable', () => db.get("select p.conversation_id,p.command_json,p.result_json,s.version,s.epoch,s.sql_fence_position,s.fingerprint,s.result_json as proof_result from agent_input_queue_receipts p join data_sql_operation_receipts s on s.operation_id=p.request_id and s.kind='agent.queue.preview.prepare' where p.request_id=?1", [intent.requestId]));
  if (row === undefined)
    return false;
  let command, queue;
  try {
    command = FrozenPrepareCommand.decode(String(row.command_json));
    queue = Snapshot.decode(String(row.result_json), intent.conversationId);
  } catch {
    throw new InspectionError('queue_start_prepare_proof_invalid');
  }
  const original = queue.inputs().find(input => input.id === intent.inputId);
  const head = current.inputs().find(input => input.id === intent.inputId);
  const fingerprint = commandFingerprint(String(row.command_json));
  if (row.conversation_id !== intent.conversationId || command.conversation_id !== intent.conversationId || command.resource_id !== intent.resourceId || command.input_id !== intent.inputId || command.request_id !== intent.requestId || command.expected_queue_revision + 1n !== queue.revision() || queue.revision() > intent.expectedRevision || queue.preparing() !== intent.inputId || original === undefined || !ownedValueEqual(original, head) || Number(row.version) !== 1 || row.epoch !== fence.epoch || BigInt(row.sql_fence_position as bigint) > fence.position || !ownedValueEqual(row.fingerprint, fingerprint) || row.proof_result !== 'null') {
    throw new InspectionError('queue_start_prepare_proof_invalid');
  }
  return true;
}
