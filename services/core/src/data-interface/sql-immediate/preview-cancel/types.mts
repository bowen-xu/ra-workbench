import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {InputQueue} from '@research-assistant/agent-core/input-queue';
import {SqlImmediateFailure, SqlImmediateDiagnostic} from '../types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlImmediateDiagnostic as Diagnostic} from '../types.mts';
export const CANCEL_PREVIEW_KIND = 'agent.queue.preview.cancel';
export interface CancelPreviewIntent {readonly conversationId: string; readonly manuscriptId: string; readonly requestId: string;
  readonly expectedQueueRevision: bigint; readonly inputId: string; readonly previewRequestId: string;}
export type QueuePreviewCancelStatus = {readonly kind: 'committed'; readonly queue: InputQueue; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'notFound'} | {readonly kind: 'unconfirmed'; readonly detail: Diagnostic};
export interface QueuePreviewRetirement {readonly intent: CancelPreviewIntent; readonly queue: InputQueue; readonly receipt: SqlImmediateReceipt;}
export function identity(command: CancelPreviewIntent): ReceiptIdentity {
  if ([command.conversationId, command.manuscriptId, command.requestId, command.inputId, command.previewRequestId].includes('00000000-0000-0000-0000-000000000000')
    || command.expectedQueueRevision >= 9007199254740991n) throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.requestId, undefined, 'validate', 'invalid_queue_cancel_identity'));
  let bytes;
  try {bytes = encodeJsonValue({kind: CANCEL_PREVIEW_KIND, version: 1n, operation: command.requestId, conversation: command.conversationId,
    workspaceResource: command.manuscriptId, input: command.inputId, preview: command.previewRequestId, queue_revision: command.expectedQueueRevision});}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(command.requestId, undefined, 'validate', 'queue_cancel_encoding_failed'));}
  return {operationId: command.requestId, kind: CANCEL_PREVIEW_KIND, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
