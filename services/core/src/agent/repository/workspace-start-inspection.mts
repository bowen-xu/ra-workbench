import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
// Original repository/workspace_start_inspection, c54f796: frozen ordinary/manual starts need no live files or credentials.
import type { ModelIdentity, TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import { SqlRepositoryError } from './sql-error.mts';
import { anchorWorkspaceId } from '../workspace-scope.mts';
import { readSql } from './submissions/sql.mts';
import * as observation from './submissions/start-observation.mts';
import * as workspaceSubmission from '../workspace-submission.mts';

export interface Intent {
  readonly conversationId: string;
  readonly resourceId: string;
  readonly requestId: string;
  readonly contextSnapshotId: string;
  readonly model: ModelIdentity;
  readonly compactRevision: bigint | null;
}
export type Fact = {
  readonly kind: 'Prepared';
  readonly record: SubmissionRecord;
} | {
  readonly kind: 'Started';
  readonly turnId: string;
  readonly outcome: TurnOutcome | null;
} | {
  readonly kind: 'Missing';
};

export class WorkspaceStartError extends Error {
  constructor(readonly safe_cause: string, readonly sql: unknown | null = null) {
    super(safe_cause, sql === null ? undefined : { cause: sql });
  }
}

async function query<T>(code: string, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    throw new WorkspaceStartError(code, error);
  }
}

export async function inspect(db: Connection, intent: Intent): Promise<Fact> {
  const c = intent.conversationId, r = intent.requestId;
  let record;
  try {
    record = await readSql(db, c, r);
  } catch (error) {
    if (error instanceof SqlRepositoryError && error.kind === 'Sql') {
      throw new WorkspaceStartError('workspace_start_submission_unavailable', error.original);
    }
    throw new WorkspaceStartError('workspace_start_submission_invalid');
  }
  if (record === null) {
    const row = await query('workspace_start_origin_unavailable', () => db.get("select exists(select 1 from data_sql_operation_receipts where operation_id=?1) or exists(select 1 from agent_items where conversation_id=?2 and json_extract(payload_json,'$.requestId')=?1) or exists(select 1 from agent_queue_submission_origins where conversation_id=?2 and request_id=?1) or exists(select 1 from agent_conversation_deletions where conversation_id=?2) as present", [r, c]));
    if (row?.present) {
      throw new WorkspaceStartError('workspace_start_submission_missing');
    }
    return { kind: 'Missing' };
  }
  if (record.context_snapshot_id !== intent.contextSnapshotId || !ownedValueEqual(record.input.model, intent.model)) {
    throw new WorkspaceStartError('workspace_start_intent_mismatch');
  }
  try {
    workspaceSubmission.validateScope(record, intent.resourceId);
  } catch {
    throw new WorkspaceStartError('workspace_start_scope_mismatch');
  }
  const frozenWorkspace = record.input.context.some(source => {
    if (['note', 'readingNote'].includes(source.kind) || source.anchor === null) {
      return false;
    }
    try {
      const anchor = decodeJsonValue(Buffer.from(source.anchor));
      return isJsonObject(anchor) && anchor.supplementalContext !== true && anchorWorkspaceId(anchor, source.kind === 'retrieval' ? undefined : source.kind) === intent.resourceId;
    } catch {
      return false;
    }
  });
  if (!frozenWorkspace) {
    throw new WorkspaceStartError('workspace_start_scope_unconfirmed');
  }
  if ((await query('workspace_start_origin_unavailable', () => db.get('select exists(select 1 from agent_queue_submission_origins where conversation_id=?1 and request_id=?2) as present', [c, r])))?.present) {
    throw new WorkspaceStartError('workspace_start_queue_origin_mismatch');
  }
  const saved = await query('workspace_start_purpose_unavailable', () => db.get('select expected_revision from agent_compaction_preparations where conversation_id=?1 and request_id=?2', [c, r]));
  const revision = saved === undefined ? null : BigInt(saved.expected_revision as bigint);
  if (revision !== intent.compactRevision || intent.compactRevision !== null && rustTrim(record.input.text) !== '/compact') {
    throw new WorkspaceStartError('workspace_start_purpose_mismatch');
  }
  let observed;
  try {
    observed = await observation.observe(db, record, intent.compactRevision === null ? 'regular' : 'compact');
  } catch (error) {
    if (!(error instanceof observation.ObservationError))
      throw error;
    if (error.kind === 'Unavailable') {
      throw new WorkspaceStartError('workspace_start_history_unavailable', error.original);
    }
    if (error.kind === 'InvalidRow') {
      throw new WorkspaceStartError('workspace_start_history_invalid', error.original);
    }
    throw new WorkspaceStartError(error.kind === 'IdentityMismatch' ? 'workspace_start_history_identity_mismatch' : error.kind === 'PrefixInvalid' ? 'workspace_start_history_prefix_invalid' : 'workspace_start_history_invalid');
  }
  return observed === null ? { kind: 'Prepared', record } : {
    kind: 'Started',
    turnId: record.turn_id,
    outcome: observed.some,
  };
}
