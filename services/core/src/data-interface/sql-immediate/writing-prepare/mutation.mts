import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../../storage/connection.mts';
import type {WritingContextReader} from '../../../agent/writing-context.mts';
import * as writingSubmission from '../../../agent/writing-submission.mts';
import * as submissions from '../../../agent/repository/submissions.mts';
import {freezeGrantsSql} from '../../../agent/skills/steering.mts';
import {PrepareRequestSerde} from '../../../agent/writing-commands.mts';
import {Flow} from '../../../ai/structured-resource-validation.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import * as receipts from '../receipts.mts';
import {authorize} from '../writing-prepare.mts';
import type {WritingPrepareIntent, WritingPrepareSource} from './types.mts';

export function materializationError(command: WritingPrepareIntent, fence: ReadFence, cause: writingSubmission.WritingSubmissionError): SqlImmediateFailure {
  if (cause.kind === 'Storage') return cause.original;
  if (cause.kind === 'Sql') return receipts.storage(command.operation(), fence, 'writing-prepare-materialize', cause.original);
  let classification = 'Unavailable'; let reason = 'writing_preparation_unavailable';
  if (cause.kind === 'Unbound') {classification = 'Invalid'; reason = 'writing_binding_unavailable';}
  else if (cause.kind === 'Context') {
    const values: Record<string, readonly [string, string]> = {Conflict: ['Conflict','writing_context_changed'], InvalidInput: ['Invalid','writing_context_invalid'],
      Budget: ['Invalid','writing_context_budget_exceeded'], Unavailable: ['Unavailable','writing_context_source_unavailable']};
    const selected = values[cause.original.kind]; if (selected) [classification, reason] = selected;
  } else if (cause.kind === 'Input') {
    const values: Record<string, readonly [string, string]> = {Conflict: ['Conflict','writing_input_changed'], InvalidInput: ['Invalid','writing_input_invalid'], Corrupt: ['Corrupt','writing_input_corrupt']};
    const selected = values[cause.original.kind]; if (selected) [classification, reason] = selected;
  } else if (cause.kind === 'Instructions') {
    const values: Record<string, readonly [string, string]> = {Unauthorized: ['Conflict','writing_instructions_unauthorized'], InvalidScope: ['Invalid','writing_instructions_scope_invalid'],
      Budget: ['Invalid','writing_instructions_budget_exceeded'], Encoding: ['Invalid','writing_instructions_encoding_invalid']};
    const selected = values[cause.original.kind]; if (selected) [classification, reason] = selected;
    else reason = 'writing_instructions_unavailable';
  }
  return new SqlImmediateFailure(classification, diagnostic(command.operation(), fence, 'writing-prepare-materialize', reason));
}
export async function prepareIn(transaction: Connection, command: WritingPrepareIntent, source: WritingPrepareSource,
  fence: ReadFence, writing?: WritingContextReader): Promise<SubmissionRecord> {
  try {
    const wire = source.request.wireRequest();
    if (!Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(PrepareRequestSerde.encode(wire)))).equals(Buffer.from(encodeCanonicalJsonValue(decodeJsonValue(PrepareRequestSerde.encode(command.request)))))) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
    await authorize(transaction, command, fence);
    try {await writingSubmission.checkCompactionPrepareIn(transaction, command.conversation(), command.operation(), command.request.text, command.compactRevision);}
    catch (cause) {throw materializationError(command, fence, cause);}
    let input;
    try {input = await writingSubmission.materializeSubmissionWithContext(transaction, source.store, source.request, source.model, writing);}
    catch (flow) {if (flow instanceof Flow) throw flow.mapError(cause => materializationError(command, fence, cause)); throw flow;}
    let record: SubmissionRecord;
    try {record = await submissions.insertInSql(transaction, command.conversation(), command.operation(), input);}
    catch (cause) {
      if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'writing-prepare-record', cause.original);
      throw materializationError(command, fence, new writingSubmission.WritingSubmissionError('Input', cause.original));
    }
    try {writingSubmission.validateScope(record, command.manuscript());}
    catch {throw new SqlImmediateFailure('Invalid', diagnostic(command.operation(), fence, 'writing-prepare-scope', 'writing_context_scope_invalid'));}
    try {await freezeGrantsSql(transaction, source.store, record);}
    catch (cause) {
      if (cause.kind === 'Sql') throw receipts.storage(command.operation(), fence, 'writing-prepare-grants', cause.original);
      throw new SqlImmediateFailure('Unavailable', diagnostic(command.operation(), fence, 'writing-prepare-grants', 'writing_grants_unavailable'));
    }
    try {await writingSubmission.freezeCompactionIn(transaction, record, command.compactRevision);}
    catch (cause) {throw materializationError(command, fence, cause);}
    return record;
  } catch (cause) {if (cause instanceof Flow) throw cause; throw Flow.original(cause);}
}
