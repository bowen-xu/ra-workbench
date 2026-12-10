import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import * as queue from '../../agent/repository/input-queue/preview-prepare.mts';
import type {WorkspaceContextReader} from '../../agent/workspace-context.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {SqlImmediateFailure, SqlMutationError, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlImmediateDiagnostic} from './types.mts';
import {executeSql, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
import {SourcePause} from './workspace-source.mts';
import {materializationError} from './preview-prepare/materialization-error.mts';
export type {QueuePreviewPrepareIntent, QueuePreviewPrepareSource, QueuePreviewPrepared} from '../../agent/repository/input-queue/preview-prepare.mts';
export type QueuePreviewPrepareStatus = {readonly kind: 'committed'; readonly state: queue.QueuePreviewPrepared; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'notFound'} | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export function identity(command: queue.QueuePreviewPrepareIntent): ReceiptIdentity {
  let frozen;
  try {frozen = queue.command(command);} catch (cause) {
    if (!(cause instanceof SqlMutationError)) throw cause;
    if (cause.kind === 'Domain') {
      if (!(cause.original instanceof CatalogError)) throw cause.original;
      throw new SqlImmediateFailure('Domain', cause.original);
    }
    throw new Error('command encoding performs no SQL', {cause});
  }
  return {operationId: command.requestId, kind: 'agent.queue.preview.prepare', version: 1, fingerprint: Buffer.from(queue.commandFingerprint(frozen))};
}
export function prepareError(command: queue.QueuePreviewPrepareIntent, fence: ReadFence, phase: string, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof SqlMutationError)) throw cause;
  if (cause.kind === 'Sql') return receipts.storage(command.requestId, fence, phase, cause.original);
  if (!(cause.original instanceof CatalogError)) throw cause.original;
  if (cause.original.code === 'Corrupt') return corrupt(command, fence, phase, 'queue_prepare_state_corrupt');
  return new SqlImmediateFailure('Domain', cause.original);
}
export function corrupt(command: queue.QueuePreviewPrepareIntent, fence: ReadFence, phase: string, cause: string): SqlImmediateFailure {
  return new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, phase, cause));
}
export async function replay(db: Connection, command: queue.QueuePreviewPrepareIntent, fence: ReadFence,
  receipt: SqlImmediateReceipt | undefined): Promise<readonly [queue.QueuePreviewPrepared, SqlImmediateReceipt] | null> {
  try {await queue.authorize(db, command);} catch (cause) {throw prepareError(command, fence, 'queue-prepare-authorize', cause);}
  let saved; try {saved = await queue.readIn(db, command);} catch (cause) {throw prepareError(command, fence, 'queue-prepare-replay', cause);}
  if (receipt && saved.kind === 'Prepared') return [saved.value, receipt];
  if (!receipt && saved.kind === 'Missing') {
    try {await queue.requireFresh(db, command);} catch (cause) {throw prepareError(command, fence, 'queue-prepare-eligibility', cause);}
    return null;
  }
  if (!receipt && saved.kind === 'Legacy') throw new SqlImmediateFailure('Conflict', diagnostic(command.requestId, fence, 'queue-prepare-replay', 'legacy_prepare_without_intent_proof'));
  throw corrupt(command, fence, 'queue-prepare-replay', 'queue_and_sql_receipts_disagree');
}
export async function replayQueuePreviewPrepare(database: Database, command: queue.QueuePreviewPrepareIntent): Promise<queue.QueuePreviewPrepared | null> {
  const id = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.requestId);
  return owner.materializeGuard(async admission => database.raw.run(async db => {
    const fence = admission.fence();
    if (db.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(command.requestId, fence, 'queue-prepare-replay', 'sql_transaction_already_open'));}
    try {
      await receipts.checkState(db, command.requestId, fence, 'queue-prepare-replay');
      await receipts.checkCrossKind(db, command.requestId, fence, 'queue-prepare-replay');
      const prior = await receipts.lookup(db, id, fence, 'queue-prepare-replay');
      return (await replay(db, command, fence, prior))?.[0] ?? null;
    } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
  }));
}
export async function prepareQueuePreview(database: Database, command: queue.QueuePreviewPrepareIntent,
  source: queue.QueuePreviewPrepareSource): Promise<queue.QueuePreviewPrepared> {
  try {return await prepareQueuePreviewContext(database, command, source);} catch (flow) {if (flow instanceof Flow && flow.kind === 'fail') throw flow.failure.error; throw flow;}
}
export async function prepareQueuePreviewContext(database: Database, command: queue.QueuePreviewPrepareIntent,
  source: queue.QueuePreviewPrepareSource, writing?: WorkspaceContextReader): Promise<queue.QueuePreviewPrepared> {
  let id; try {id = identity(command);} catch (cause) {throw Flow.original(cause);}
  let result: queue.QueuePreviewPrepared | undefined; const pause = new SourcePause(command.requestId, 'queue-preview-source-pause');
  const executed = executeSql(database, command.requestId, async (tx, fence) => {
    await receipts.checkState(tx, command.requestId, fence, 'queue-prepare'); await receipts.checkCrossKind(tx, command.requestId, fence, 'queue-prepare');
    const prior = await receipts.lookup(tx, id, fence, 'queue-prepare'); const saved = await replay(tx, command, fence, prior);
    if (saved) {result = saved[0]; return saved[1];}
    const prepared = (writing ? queue.prepareWithContextIn(tx, command, source, writing) : queue.prepareIn(tx, command, source).catch(cause => {throw Flow.original(cause);}))
      .catch((flow: unknown) => {if (!(flow instanceof Flow)) throw flow; throw flow.mapError((cause: unknown) => materializationError(command, fence, cause));});
    result = await pause.capture(prepared, fence); return receipts.insert(tx, id, fence);
  });
  return pause.finish(executed.then(() => {if (!result) throw new Error('successful prepare transaction sets its result'); return result;}));
}
