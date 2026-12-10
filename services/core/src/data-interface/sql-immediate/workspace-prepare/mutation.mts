import {decodeJsonValue, encodeCanonicalJsonValue, JsonWireError} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../../storage/connection.mts';
import type {WorkspaceContextReader} from '../../../agent/workspace-context.mts';
import * as workspaceSubmission from '../../../agent/workspace-submission.mts';
import {wireRequest} from '../../../agent/workspace-submission/prepare-owned.mts';
import {SqlRepositoryError} from '../../../agent/repository/sql-error.mts';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {InstructionReadError} from '../../../agent/instructions.mts';
import {isWorkspaceContextError, type WorkspaceContextError} from '../../../agent/workspace-context.mts';
import * as submissions from '../../../agent/repository/submissions.mts';
import {freezeGrantsSql} from '../../../agent/skills/steering.mts';
import {PrepareRequestSerde} from '../../../agent/workspace-submission-commands.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import type {SqlFailureKind} from '../types.mts';
import * as receipts from '../receipts.mts';
import {authorize} from '../workspace-prepare.mts';
import type {WorkspacePrepareIntent, WorkspacePrepareSource} from './types.mts';

/** The classification of a preparation that did not materialize. `fence` is absent for a refusal before any transaction, as the worker failures are. */
export function materializationError(command: WorkspacePrepareIntent, fence: ReadFence | undefined, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) throw cause;
  if (cause.kind === 'Storage') {if (!(cause.original instanceof workspaceSubmission.WorkspaceStorageError)) throw cause.original; return cause.original.intoInner();}
  if (cause.kind === 'Sql') return receipts.storage(command.operation(), fence, 'workspace-prepare-materialize', cause.original);
  let classification: SqlFailureKind = 'Unavailable'; let reason = 'workspace_preparation_unavailable';
  if (cause.kind === 'Unbound') {classification = 'Invalid'; reason = 'workspace_binding_unavailable';}
  else if (cause.kind === 'Context') {
    if (!isWorkspaceContextError(cause.original)) throw cause.original;
    const values: Record<WorkspaceContextError, readonly [SqlFailureKind, string]> = {conflict: ['Conflict','workspace_context_changed'], invalidInput: ['Invalid','workspace_context_invalid'],
      budget: ['Invalid','workspace_context_budget_exceeded'], unavailable: ['Unavailable','workspace_context_source_unavailable']};
    [classification, reason] = values[cause.original];
  } else if (cause.kind === 'Input') {
    if (!(cause.original instanceof SubmissionError)) throw cause.original;
    const values: Partial<Record<SubmissionError['code'], readonly [SqlFailureKind, string]>> = {Conflict: ['Conflict','workspace_input_changed'], InvalidInput: ['Invalid','workspace_input_invalid'], Corrupt: ['Corrupt','workspace_input_corrupt']};
    const selected = values[cause.original.code]; if (selected) [classification, reason] = selected;
  } else if (cause.kind === 'Instructions') {
    if (!(cause.original instanceof InstructionReadError)) throw cause.original;
    const values: Partial<Record<InstructionReadError['kind'], readonly [SqlFailureKind, string]>> = {Unauthorized: ['Conflict','workspace_instructions_unauthorized'], InvalidScope: ['Invalid','workspace_instructions_scope_invalid'],
      Budget: ['Invalid','workspace_instructions_budget_exceeded'], Encoding: ['Invalid','workspace_instructions_encoding_invalid']};
    const selected = values[cause.original.kind]; if (selected) [classification, reason] = selected;
    else reason = 'workspace_instructions_unavailable';
  }
  return new SqlImmediateFailure(classification, diagnostic(command.operation(), fence, 'workspace-prepare-materialize', reason));
}
export async function prepareIn(transaction: Connection, command: WorkspacePrepareIntent, source: WorkspacePrepareSource,
  fence: ReadFence, writing?: WorkspaceContextReader): Promise<SubmissionRecord> {
  try {
    const wire = wireRequest(source.request);
    let matches: boolean;
    try {matches = Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(PrepareRequestSerde.encode(wire)))).equals(Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(PrepareRequestSerde.encode(command.request)))));}
    catch (cause) {if (!(cause instanceof SerdeError) && !(cause instanceof JsonWireError)) throw cause; throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
    if (!matches) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
    await authorize(transaction, command, fence);
    try {await workspaceSubmission.checkCompactionPrepareIn(transaction, command.conversation(), command.operation(), command.request.text, command.compactRevision);}
    catch (cause) {throw materializationError(command, fence, cause);}
    let input;
    try {input = await workspaceSubmission.materializeSubmissionWithContext(transaction, source.store, source.request, source.model, writing ?? null, source.confirmed);}
    catch (flow) {if (flow instanceof Flow) throw flow.mapError(cause => materializationError(command, fence, cause)); throw flow;}
    let record: SubmissionRecord;
    try {record = await submissions.insertInSql(transaction, command.conversation(), command.operation(), input);}
    catch (cause) {
      if (!(cause instanceof SqlRepositoryError)) throw cause;
      if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'workspace-prepare-record', cause.original);
      throw materializationError(command, fence, new workspaceSubmission.WorkspaceSubmissionError('Input', cause.original));
    }
    try {workspaceSubmission.validateScope(record, command.workspaceResource());}
    catch (cause) {if (!(cause instanceof workspaceSubmission.WorkspaceSubmissionError)) throw cause; throw new SqlImmediateFailure('Invalid', diagnostic(command.operation(), fence, 'workspace-prepare-scope', 'workspace_context_scope_invalid'));}
    try {await freezeGrantsSql(transaction, source.store, record);}
    catch (cause) {
      if (!(cause instanceof SqlRepositoryError)) throw cause;
      if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'workspace-prepare-grants', cause.original);
      throw new SqlImmediateFailure('Unavailable', diagnostic(command.operation(), fence, 'workspace-prepare-grants', 'workspace_grants_unavailable'));
    }
    try {await workspaceSubmission.freezeCompactionIn(transaction, record, command.compactRevision);}
    catch (cause) {throw materializationError(command, fence, cause);}
    return record;
  } catch (cause) {if (cause instanceof Flow) throw cause; throw Flow.original(cause);}
}
