import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {InputQueue} from '@research-assistant/agent-core/input-queue';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import * as writingSubmission from '../../agent/writing-submission.mts';
import {SqlMutationError, SqlImmediateFailure, diagnostic} from './types.mts';
import {executeSql} from './kernel.mts';
import * as receipts from './receipts.mts';
import * as compact from './preview-cancel/compact.mts';
import {identity} from './preview-cancel/types.mts';
import type {CancelPreviewIntent} from './preview-cancel/types.mts';
export * from './preview-cancel/types.mts';
export function cancelError(command: CancelPreviewIntent, fence: ReadFence, phase: string, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof SqlMutationError)) throw cause;
  if (cause.kind === 'Sql') return receipts.storage(command.requestId, fence, phase, cause.original);
  if (!(cause.original instanceof CatalogError)) throw cause.original;
  if (cause.original.code === 'Corrupt') return new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, phase, 'queue_cancel_state_corrupt'));
  return new SqlImmediateFailure('Domain', cause.original);
}
export function writingError(cause: writingSubmission.WritingSubmissionError): SqlMutationError {
  const kind = cause.kind === 'Unbound' || (cause.kind === 'Input' && cause.original.kind === 'Conflict') ? 'Conflict'
    : cause.kind === 'Input' && ['Corrupt','InvalidInput'].includes(cause.original.kind) ? cause.original.kind : 'Unavailable';
  return new SqlMutationError('Domain', new CatalogError(kind));
}
export async function frozenScope(db: Connection, command: CancelPreviewIntent): Promise<boolean> {
  let record;
  try {record = await submissions.read(db, command.conversationId, command.previewRequestId);}
  catch (cause) {throw new SqlMutationError('Domain', new CatalogError(cause.kind === 'Corrupt' ? 'Corrupt' : 'Unavailable'));}
  if (!record) return false;
  try {writingSubmission.validateScope(record, command.manuscriptId);} catch (cause) {throw writingError(cause);}
  let revision;
  try {revision = await writingSubmission.readCompactionRevisionIn(db, command.conversationId, command.previewRequestId);} catch (cause) {throw writingError(cause);}
  return revision !== null ? compact.frozenScope(db, command) : true;
}
export function business(db: Connection, command: CancelPreviewIntent): Promise<InputQueue | null> {
  return inputQueue.readCancelPreviewReceipt(db, command.conversationId, command.requestId, command.expectedQueueRevision, command.inputId, command.previewRequestId);
}
export async function cancelQueuePreview(database: Database, command: CancelPreviewIntent): Promise<readonly [InputQueue, import('./types.mts').SqlImmediateReceipt]> {
  const id = identity(command); let queue: InputQueue | undefined;
  const receipt = await executeSql(database, command.requestId, async (tx, fence) => {
    await receipts.checkState(tx, command.requestId, fence, 'queue-cancel'); await receipts.checkCrossKind(tx, command.requestId, fence, 'queue-cancel');
    const prior = await receipts.lookup(tx, id, fence, 'queue-cancel');
    try {await writingSubmission.checkBinding(tx, command.conversationId, command.manuscriptId);}
    catch (cause) {throw cancelError(command, fence, 'queue-cancel-authorize', cause.kind === 'Unbound' ? new SqlMutationError('Domain', new CatalogError('NotFound')) : writingError(cause));}
    try {if (!await frozenScope(tx, command)) throw new SqlImmediateFailure('Domain', new CatalogError('Conflict'));}
    catch (cause) {if (cause instanceof SqlImmediateFailure) throw cause; throw cancelError(command, fence, 'queue-cancel-scope', cause);}
    const isCompact = await compact.checkPrepareProof(tx, command, fence);
    let saved;
    try {saved = await business(tx, command);} catch (cause) {throw cancelError(command, fence, 'queue-cancel-replay', cause);}
    if (isCompact && saved && !prior) throw new SqlImmediateFailure('Domain', new CatalogError('Conflict'));
    if (prior) {
      if (!saved) throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-cancel-replay', 'queue_cancel_business_receipt_missing'));
      queue = saved; return prior;
    }
    try {queue = saved ?? await compact.cancelIn(tx, command);} catch (cause) {throw cancelError(command, fence, 'queue-cancel', cause);}
    return receipts.insert(tx, id, fence);
  });
  if (!queue) throw new Error('successful cancel transaction sets its queue'); return [queue, receipt];
}
