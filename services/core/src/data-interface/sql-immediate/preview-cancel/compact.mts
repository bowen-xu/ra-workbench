import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../../storage/connection.mts';
import * as queuedCompaction from '../../../agent/repository/input-queue/queued-compaction.mts';
import * as inputQueue from '../../../agent/repository/input-queue.mts';
import * as workspaceSubmission from '../../../agent/workspace-submission.mts';
import {SqlImmediateFailure} from '../types.mts';
import * as receipts from '../receipts.mts';
import {prepareReceiptIdentity} from '../queued-compaction.mts';
import {cancelError, workspaceAgentError} from '../preview-cancel.mts';
import type {CancelPreviewIntent} from './types.mts';
export function frozenScope(db: Connection, command: CancelPreviewIntent): Promise<boolean> {
  return queuedCompaction.frozenScopeIn(db, command.conversationId, command.manuscriptId, command.inputId, command.previewRequestId);
}
export async function checkPrepareProof(db: Connection, command: CancelPreviewIntent, fence: ReadFence): Promise<boolean> {
  let revision;
  try {revision = await workspaceSubmission.readCompactionRevisionIn(db, command.conversationId, command.previewRequestId);}
  catch (cause) {throw cancelError(command, fence, 'queue-cancel-prepare', workspaceAgentError(cause));}
  if (revision === null) return false;
  let row;
  try {row = await db.get('select command_json from agent_input_queue_receipts where request_id=?1 and conversation_id=?2', command.previewRequestId, command.conversationId);}
  catch (cause) {throw receipts.storage(command.requestId, fence, 'queue-cancel-prepare', cause);}
  if (!row) throw new SqlImmediateFailure('Domain', new CatalogError('Conflict'));
  if (typeof row.command_json !== 'string') throw receipts.storage(command.requestId, fence, 'queue-cancel-prepare', new TypeError('queue command is not text'));
  const id = prepareReceiptIdentity(command.previewRequestId, row.command_json);
  await receipts.checkCrossKind(db, command.previewRequestId, fence, 'queue-cancel-prepare');
  if (!await receipts.lookup(db, id, fence, 'queue-cancel-prepare')) throw new SqlImmediateFailure('Domain', new CatalogError('Conflict'));
  return true;
}
export async function cancelIn(tx: Connection, command: CancelPreviewIntent) {
  let revision;
  try {revision = await workspaceSubmission.readCompactionRevisionIn(tx, command.conversationId, command.previewRequestId);} catch (cause) {throw workspaceAgentError(cause);}
  return revision !== null ? queuedCompaction.cancelUnstartedIn(tx, command.conversationId, command.manuscriptId, command.requestId,
    command.expectedQueueRevision, command.inputId, command.previewRequestId)
    : inputQueue.cancelPreviewIn(tx, command.conversationId, command.requestId, command.expectedQueueRevision, command.inputId, command.previewRequestId);
}
