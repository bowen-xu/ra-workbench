import {CatalogError} from '@research-assistant/agent-core/conversation';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import type {ReadFence} from '@research-assistant/data-runtime';
import {PrepareError} from '../../../agent/repository/input-queue/preview-prepare.mts';
import type {QueuePreviewPrepareIntent} from '../../../agent/repository/input-queue/preview-prepare.mts';
import {InstructionReadError} from '../../../agent/instructions.mts';
import {isWorkspaceContextError, type WorkspaceContextError} from '../../../agent/workspace-context.mts';
import {WorkspaceStorageError, WorkspaceSubmissionError} from '../../../agent/workspace-submission.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import type {SqlFailureKind} from '../types.mts';
import * as receipts from '../receipts.mts';
import {prepareError} from '../preview-prepare.mts';

type Classification = readonly [SqlFailureKind, string];
const CONTEXT: Record<WorkspaceContextError, Classification> = {
  conflict: ['Conflict', 'writing_context_changed'], invalidInput: ['Invalid', 'writing_context_invalid'],
  budget: ['Invalid', 'writing_context_budget_exceeded'], unavailable: ['Unavailable', 'writing_context_source_unavailable'],
};
const INSTRUCTIONS: Record<InstructionReadError['kind'], Classification> = {
  Unauthorized: ['Conflict', 'writing_instructions_unauthorized'], InvalidScope: ['Invalid', 'writing_instructions_scope_invalid'],
  Budget: ['Invalid', 'writing_instructions_budget_exceeded'], Encoding: ['Invalid', 'writing_instructions_encoding_invalid'],
  UnsupportedPlatform: ['Unavailable', 'writing_instructions_platform_unsupported'], Unavailable: ['Unavailable', 'writing_instructions_unavailable'],
};
const INPUT: Record<SubmissionError['code'], Classification> = {
  Conflict: ['Conflict', 'writing_input_changed'], InvalidInput: ['Invalid', 'writing_input_invalid'], Corrupt: ['Corrupt', 'writing_input_corrupt'],
  NotFound: ['Unavailable', 'writing_input_unavailable'], Unavailable: ['Unavailable', 'writing_input_unavailable'],
};
/** Original finite preparation failures; unexpected values retain their identity. */
export function materializationError(command: QueuePreviewPrepareIntent, fence: ReadFence, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof PrepareError)) throw cause;
  if (cause.kind === 'Mutation') return prepareError(command, fence, 'queue-prepare', cause.original);
  if (cause.kind === 'Grants') return new SqlImmediateFailure('Unavailable', diagnostic(command.requestId, fence, 'queue-prepare-grants', 'writing_grants_unavailable'));
  const source = cause.original;
  if (!(source instanceof WorkspaceSubmissionError)) throw source;
  if (source.kind === 'Storage') {
    if (!(source.original instanceof WorkspaceStorageError)) throw source.original;
    return source.original.intoInner();
  }
  if (source.kind === 'Sql') return receipts.storage(command.requestId, fence, 'queue-prepare-materialize', source.original);
  if (source.kind === 'Unbound') return new SqlImmediateFailure('Domain', new CatalogError('NotFound'));
  let kind: SqlFailureKind = 'Unavailable', phase = 'queue-prepare-materialize', reason = 'writing_preparation_unavailable';
  if (source.kind === 'Context') {
    if (!isWorkspaceContextError(source.original)) throw source.original;
    phase = 'queue-prepare-context'; [kind, reason] = CONTEXT[source.original];
  } else if (source.kind === 'Instructions') {
    if (!(source.original instanceof InstructionReadError)) throw source.original;
    phase = 'queue-prepare-instructions'; [kind, reason] = INSTRUCTIONS[source.original.kind];
  } else if (source.kind === 'Input') {
    if (!(source.original instanceof SubmissionError)) throw source.original;
    phase = 'queue-prepare-input'; [kind, reason] = INPUT[source.original.code];
  } else if (source.kind === 'Model') {phase = 'queue-prepare-model'; reason = 'writing_model_preparation_unavailable';}
  return new SqlImmediateFailure(kind, diagnostic(command.requestId, fence, phase, reason));
}
