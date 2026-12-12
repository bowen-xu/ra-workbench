// The failures of a preparation of one of the queue's families that a package performed, as
// the family's own transaction stated the same failures while Core ran the preparation
// itself (plan 5.18, fourth step): the queue preview kept the materialization's phases and
// causes and the queue's domain answers; the queued compaction stated every refusal of the
// materialization as the domain's answer and kept a failure of its records as the SQL
// layer's. A package reports a refusal with its class, the phase and the cause of the step
// and — for the queue's own records (`domainCode`) — the code Core's operation raised. A
// refusal of the record's content that the participant reports with its own names is stated
// for the preview as the preview's materialization stated the same refusal.
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { isJsonObject } from '@research-assistant/agent-core/primitives';
import type { ReadFence } from '@research-assistant/data-runtime';
import { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import type { SqlFailureKind } from '../../data-interface/sql-immediate/types.mts';
import { materializationError as previewMaterialization } from '../../data-interface/sql-immediate/preview-prepare/materialization-error.mts';
import { failure as queuedCompactionFailure } from '../../data-interface/sql-immediate/queued-compaction.mts';
import { PrepareError } from '../../agent/repository/input-queue/preview-prepare.mts';
import type { QueuePreviewPrepareIntent } from '../../agent/repository/input-queue/preview-prepare.mts';
import { writing } from '../../agent/repository/input-queue/queued-compaction.mts';
import { PluginDataError, PluginDeclaredError } from '../../plugin-data/errors.mts';
import { InstructionReadError } from '../instructions.mts';
import { WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { blockOwner } from '../kind-submission.mts';

export type QueueFamily = 'preview' | 'compaction';
const KINDS: Readonly<Record<string, SqlFailureKind>> = {
  corrupt: 'Corrupt',
  conflict: 'Conflict',
  invalid: 'Invalid',
  unavailable: 'Unavailable',
};
const CODES: ReadonlySet<string> = new Set<CatalogError['code']>([
  "InvalidInput",
  "NotFound",
  "Conflict",
  "Busy",
  "TooLarge",
  "Unavailable",
  "Corrupt",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const corruptCause = (family: QueueFamily): string => family === 'preview' ? 'queue_prepare_state_corrupt' : 'queued_compaction_state_corrupt';
/** The step of the queue preview's own materialization that gave a refusal with this cause. */
const previewPhase = (cause: string): string => cause.startsWith('workspace_context_') ? 'queue-prepare-context' : cause.startsWith('workspace_instructions_') ? 'queue-prepare-instructions'
  : cause.startsWith('workspace_input_') ? 'queue-prepare-input' : cause === 'workspace_model_preparation_unavailable' ? 'queue-prepare-model'
    : cause === 'workspace_grants_unavailable' || cause === 'submission_grants_unavailable' ? 'queue-prepare-grants' : 'queue-prepare-materialize';
/** The queue preview's statement of a refusal of the record's content that Core's participant
 * reports with its neutral names: what the preview's own materialization stated for the same
 * refusal while Core materialized the submission itself. */
const PREVIEW_RECORD: Readonly<Record<string, readonly [SqlFailureKind, string, string]>> = {
  submission_empty: ['Conflict', 'queue-prepare-context', 'workspace_context_changed'],
  submission_context_invalid: ['Unavailable', 'queue-prepare-materialize', 'workspace_preparation_unavailable'],
  submission_grants_unavailable: ['Unavailable', 'queue-prepare-grants', 'workspace_grants_unavailable'],
};
/** The failure of a queue family's preparation that a package performed. A refusal the
 * package declared is the family's own failure for the same refusal: the queue's records
 * refused with the domain's code, corrupt records the failure that blocks the data owner,
 * the materialization's refusals with the class and the cause the package reports — at the
 * steps the queue preview's materialization named them, or as the queued compaction's
 * domain answer — and a failure of the SQL layer with the codes SQLite gave. A field Core
 * cannot read as one of these is not kept. Anything that is not the package's declared
 * refusal says nothing about what was written: it is `Unknown`, or `Unavailable` when the
 * plugin machinery states that the operation did not take place, as a worker that failed was. */
export function queueFailure(family: QueueFamily, operation: string, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof PluginDeclaredError)) {
    const unknown = !(cause instanceof PluginDataError) || cause.outcome === 'unknown';
    return new SqlImmediateFailure(unknown ? 'Unknown' : 'Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, family === 'preview' ? 'queue-prepare-package' : 'queued-compact-prepare-package', unknown ? 'plugin_operation_outcome_unknown' : 'plugin_operation_unavailable'));
  }
  const details = isJsonObject(cause.details) ? cause.details : {};
  const text = (field: string): string | undefined => typeof details[field] === 'string' ? details[field] as string : undefined;
  const domainCode = text('domainCode');
  if (domainCode !== undefined) {
    // The queue's own records refused, as Core's operation reported it. A code Core cannot read as one of the domain's is the domain's `Unavailable`, as the queue's own statement answered a queue error it could not name.
    if (domainCode === 'Corrupt') {
      return new SqlImmediateFailure('Corrupt', SqlImmediateDiagnostic.forOperation(operation, undefined, 'queue-prepare', corruptCause(family)));
    }
    return new SqlImmediateFailure('Domain', new CatalogError(CODES.has(domainCode) ? domainCode as CatalogError['code'] : 'Unavailable'));
  }
  // A scope the package does not confirm is the queue's `NotFound`, and a request it refuses `InvalidInput`, as the authorizations inside the queue's transactions gave them.
  if (cause.code === 'unbound') {
    return new SqlImmediateFailure('Domain', new CatalogError('NotFound'));
  }
  if (cause.code === 'invalid_input') {
    return new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  }
  const kind = KINDS[cause.code];
  if (kind === undefined) {
    return new SqlImmediateFailure('Unavailable', SqlImmediateDiagnostic.forOperation(operation, undefined, 'queue-prepare', 'workspace_preparation_unavailable'));
  }
  const safeCause = text('safeCause') ?? 'workspace_preparation_unavailable';
  const reported = text('phase');
  const epoch = text('epoch');
  const fence = text('sqlFence');
  const sqliteCode = text('sqliteCode');
  const extended = details.sqliteExtendedCode;
  const code = typeof sqliteCode === 'string' && /^(?:[A-Z][A-Za-z]*|SQLITE_[A-Z_]+)$/u.test(sqliteCode) ? sqliteCode : undefined;
  const extendedCode = typeof extended === 'number' && Number.isInteger(extended) && extended >= -2147483648 && extended <= 2147483647 ? extended : undefined;
  const sql = code !== undefined || extendedCode !== undefined;
  // A step of the queue Core's participant ran keeps the phase and the cause it reported.
  const queueStep = reported !== undefined && reported.startsWith('queue-prepare');
  if (family === 'compaction' && !queueStep && !sql) {
    // The queued compaction's own transaction stated a refusal of the materialization as the domain's answer, a changed or invalid input apart.
    if (kind === 'Corrupt') {
      return new SqlImmediateFailure('Corrupt', SqlImmediateDiagnostic.forOperation(operation, undefined, 'queue-prepare', corruptCause(family)));
    }
    const domain = kind === 'Conflict' && safeCause === 'workspace_input_changed' ? 'Conflict' : kind === 'Invalid' && safeCause === 'workspace_input_invalid' ? 'InvalidInput' : 'Unavailable';
    return new SqlImmediateFailure('Domain', new CatalogError(domain));
  }
  // The preview states a refusal of the record's content as its own materialization stated the same refusal: the participant's neutral names by its table, a package's own names at the step each cause belongs to.
  const [stated, at, causeOf] = family === 'preview' && !queueStep ? PREVIEW_RECORD[safeCause] ?? [kind, previewPhase(safeCause), safeCause]
    : [kind, reported ?? (family === 'preview' ? 'queue-prepare-materialize' : 'queue-prepare'), safeCause];
  const detail = new SqlImmediateDiagnostic(operation, epoch !== undefined && UUID.test(epoch) ? epoch : null, fence !== undefined && /^[0-9]+$/u.test(fence) ? fence : null, at, causeOf);
  // A failure of the SQL layer keeps the codes SQLite gave, wherever the package named it.
  if (code !== undefined)
    detail.sqliteCode = code;
  if (extendedCode !== undefined)
    detail.sqliteExtendedCode = extendedCode;
  return new SqlImmediateFailure(stated, detail);
}
/** Asks the package for the preparation of a queue family through the retained workers. Its
 * refusal is the family's own failure for the same refusal; corrupt records block the data
 * owner, as the family's own transaction did when it found its records corrupt. */
export async function askQueue(self: WorkspaceSubmissionService, family: QueueFamily, operation: string, spawn: <T>(job: () => Promise<T>) => Promise<T>, ask: () => Promise<unknown>): Promise<void> {
  try {
    await spawn(ask);
  } catch (cause) {
    const failure = queueFailure(family, operation, cause);
    if (failure.kind === 'Corrupt')
      await blockOwner(self.store);
    throw failure;
  }
}
/** A failure of Core's own steps of a routed preparation of a queue family — the
 * configuration directory's user layer and application skills, the statement of the request
 * — as the family's own transaction classified the same failure inside its materialization:
 * the preparation's own error as it was, an instruction source as the instruction layer's
 * refusal, anything else a preparation that is unavailable. */
export function ownQueueFailure(family: QueueFamily, operation: string, cause: unknown): SqlImmediateFailure {
  if (cause instanceof SqlImmediateFailure)
    return cause;
  const error = cause instanceof WorkspaceSubmissionError ? cause : cause instanceof InstructionReadError ? new WorkspaceSubmissionError('Instructions', cause) : new WorkspaceSubmissionError('Unavailable');
  // The family's own statement of the failure, which its transaction gave inside its fence; these steps ran outside any transaction, so the statement names no epoch and no fence.
  const stated = family === 'preview'
    ? previewMaterialization({ requestId: operation } as QueuePreviewPrepareIntent, { epoch: '', position: 0n } as ReadFence, new PrepareError('Materialization', error))
    : queuedCompactionFailure(operation, { epoch: '', position: 0n } as ReadFence, 'queue-prepare', writing(error));
  const detail = stated.diagnostic();
  return detail === undefined ? stated : new SqlImmediateFailure(stated.kind, SqlImmediateDiagnostic.forOperation(operation, undefined, detail.phase, detail.safeCause));
}
