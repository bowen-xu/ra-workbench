import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {QueuePreviewPrepareIntent, PrepareError} from '../../../agent/repository/input-queue/preview-prepare.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import * as receipts from '../receipts.mts';
import {prepareError} from '../preview-prepare.mts';
export function materializationError(command: QueuePreviewPrepareIntent, fence: ReadFence, cause: PrepareError): SqlImmediateFailure {
  if (cause.kind === 'Mutation') return prepareError(command, fence, 'queue-prepare', cause.original);
  if (cause.kind === 'Grants') return new SqlImmediateFailure('Unavailable', diagnostic(command.requestId, fence, 'queue-prepare-grants', 'writing_grants_unavailable'));
  const source = cause.original;
  if (source.kind === 'Storage') return source.original;
  if (source.kind === 'Sql') return receipts.storage(command.requestId, fence, 'queue-prepare-materialize', source.original);
  if (source.kind === 'Unbound') return new SqlImmediateFailure('Domain', new CatalogError('NotFound'));
  let kind = 'Unavailable'; let phase = 'queue-prepare-materialize'; let reason = 'writing_preparation_unavailable';
  if (source.kind === 'Context') {
    phase = 'queue-prepare-context';
    const map: Record<string, readonly [string,string]> = {Conflict: ['Conflict','writing_context_changed'], InvalidInput: ['Invalid','writing_context_invalid'],
      Budget: ['Invalid','writing_context_budget_exceeded'], Unavailable: ['Unavailable','writing_context_source_unavailable']}; [kind, reason] = map[source.original.kind];
  } else if (source.kind === 'Instructions') {
    phase = 'queue-prepare-instructions';
    const map: Record<string, readonly [string,string]> = {Unauthorized: ['Conflict','writing_instructions_unauthorized'], InvalidScope: ['Invalid','writing_instructions_scope_invalid'],
      Budget: ['Invalid','writing_instructions_budget_exceeded'], Encoding: ['Invalid','writing_instructions_encoding_invalid'], UnsupportedPlatform: ['Unavailable','writing_instructions_platform_unsupported'], Unavailable: ['Unavailable','writing_instructions_unavailable']}; [kind, reason] = map[source.original.kind];
  } else if (source.kind === 'Input') {
    phase = 'queue-prepare-input'; const map: Record<string, readonly [string,string]> = {Conflict: ['Conflict','writing_input_changed'], InvalidInput: ['Invalid','writing_input_invalid'], Corrupt: ['Corrupt','writing_input_corrupt']};
    [kind, reason] = map[source.original.kind] ?? ['Unavailable','writing_input_unavailable'];
  } else if (source.kind === 'Model') {phase = 'queue-prepare-model'; reason = 'writing_model_preparation_unavailable';}
  return new SqlImmediateFailure(kind, diagnostic(command.requestId, fence, phase, reason));
}
