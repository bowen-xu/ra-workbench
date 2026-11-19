import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../../storage/connection.mts';
import type {ReadIntent, QueuedCompactionState} from '../../../agent/repository/input-queue/queued-compaction.mts';
import {parseUuid} from '../../operation-identity.mts';
import {parse, stringify} from '../../../runtime/uuid.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import * as receipts from '../receipts.mts';
import {business, frozenScope, cancelError} from '../preview-cancel.mts';
import {checkPrepareProof} from './compact.mts';
import {identity} from './types.mts';
import type {CancelPreviewIntent, QueuePreviewRetirement} from './types.mts';
export async function readRetirementIn(db: Connection, command: ReadIntent, state: QueuedCompactionState, fence: ReadFence): Promise<QueuePreviewRetirement | null> {
  const request = state.record.request_id; const phase = 'queue-retirement-read';
  const invalid = (reason: string) => new SqlImmediateFailure('Corrupt', diagnostic(request, fence, phase, reason));
  let candidates;
  try {candidates = await db.all("select request_id,command_json from agent_input_queue_receipts\n         where conversation_id=?1 and json_extract(command_json,'$[2][0]')='cancelPreview'\n         and json_extract(command_json,'$[2][1]')=?2 and json_extract(command_json,'$[2][2]')=?3 limit 2", command.conversationId, command.inputId, request);}
  catch (cause) {throw receipts.storage(request, fence, phase, cause);}
  const [candidate] = candidates;
  if (!candidate) return null; if (candidates.length !== 1) throw invalid('queue_retirement_ambiguous');
  if (typeof candidate.command_json !== 'string' || typeof candidate.request_id !== 'string') throw receipts.storage(request, fence, phase, new TypeError('queue retirement columns are not text'));
  let decoded;
  try {decoded = decodeJsonValue(Buffer.from(candidate.command_json));
    if (!Array.isArray(decoded) || decoded.length !== 3 || decoded[0] !== 1n || typeof decoded[1] !== 'bigint' || decoded[1] < 0n || decoded[1] > 0xffffffffffffffffn
      || !Array.isArray(decoded[2]) || decoded[2].length !== 3 || decoded[2][0] !== 'cancelPreview'
      || typeof decoded[2][1] !== 'string' || typeof decoded[2][2] !== 'string'
      || parseUuid(decoded[2][1]) !== command.inputId || parseUuid(decoded[2][2]) !== request) throw new Error('invalid');}
  catch {throw invalid('queue_retirement_command_invalid');}
  let operation; try {operation = stringify(parse(candidate.request_id));} catch {throw invalid('queue_retirement_operation_invalid');}
  const intent: CancelPreviewIntent = {conversationId: command.conversationId, manuscriptId: command.manuscriptId, requestId: operation,
    expectedQueueRevision: decoded[1], inputId: command.inputId, previewRequestId: request};
  const id = identity(intent); await receipts.checkCrossKind(db, intent.requestId, fence, phase);
  const receipt = await receipts.lookup(db, id, fence, phase);
  if (!receipt) throw new SqlImmediateFailure('RecoveryRequired', diagnostic(intent.requestId, fence, phase, 'queue_retirement_sql_proof_missing'));
  let queue; try {queue = await business(db, intent);} catch (cause) {throw cancelError(intent, fence, phase, cause);}
  if (!queue) throw invalid('queue_retirement_business_missing');
  if (state.current || state.outcome !== null) throw invalid('queue_retirement_scope_invalid');
  let scoped; try {scoped = await frozenScope(db, intent);} catch (cause) {throw cancelError(intent, fence, phase, cause);}
  if (!scoped || !await checkPrepareProof(db, intent, fence)) throw invalid('queue_retirement_scope_invalid');
  return {intent, queue, receipt};
}
