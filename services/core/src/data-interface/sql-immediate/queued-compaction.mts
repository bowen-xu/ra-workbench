import {createHash} from 'node:crypto';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import * as queue from '../../agent/repository/input-queue/queued-compaction.mts';
import type {WorkspaceContextReader} from '../../agent/workspace-context.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {SqlImmediateFailure, SqlMutationError, diagnostic} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import {admissionError, executeSql, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
import {SourcePause} from './workspace-source.mts';
import {readRetirementIn} from './preview-cancel/retirement.mts';
const PREPARE = 'agent.queue.compaction.prepare'; const SETTLE = 'agent.queue.compaction.settle';
export function prepareReceiptIdentity(operation: string, command: string): ReceiptIdentity {return identity(operation, PREPARE, command);}
function identity(operationId: string, kind: string, command: string): ReceiptIdentity {
  return {operationId, kind, version: 1, fingerprint: createHash('sha256').update(`${kind}:1:${command}`).digest()};
}
/** The failure of a queued compaction's preparation as Core's own operation reported it; the participant that settles a preparation a package materializes reports the same (as `queuedCompactionFailure`). */
export function failure(operation: string, fence: ReadFence, phase: string, error: unknown): SqlImmediateFailure {
  if (!(error instanceof SqlMutationError)) throw error;
  if (error.kind === 'Sql') return receipts.storage(operation, fence, phase, error.original);
  if (!(error.original instanceof CatalogError)) throw error.original;
  if (error.original.code === 'Corrupt') return new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, phase, 'queued_compaction_state_corrupt'));
  return new SqlImmediateFailure('Domain', error.original);
}
function initial(error: unknown): never {
  if (!(error instanceof SqlMutationError)) throw error;
  if (error.kind === 'Domain') {
    if (!(error.original instanceof CatalogError)) throw error.original;
    throw new SqlImmediateFailure('Domain', error.original);
  }
  throw new Error('command encoding performs no SQL', {cause: error});
}
export async function replayQueuedCompactionPrepare(database: Database, command: queue.PrepareIntent): Promise<queue.QueuedCompactionState | null> {
  let frozen; try {frozen = queue.prepareCommand(command);} catch (cause) {initial(cause);}
  const id = prepareReceiptIdentity(command.requestId, frozen); const owner = database.owner; if (!owner) throw unmanaged(command.requestId);
  try {return await owner.materializeGuard(async admission => database.raw.run(async db => {
    const fence = admission.fence();
    if (db.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(command.requestId, fence, 'queue-prepare-replay', 'sql_transaction_already_open'));}
    try {
      await receipts.checkState(db, command.requestId, fence, 'queue-prepare-replay'); await receipts.checkCrossKind(db, command.requestId, fence, 'queue-prepare-replay');
      const receipt = await receipts.lookup(db, id, fence, 'queue-prepare-replay'); let saved;
      try {saved = await queue.replayIn(db, command);} catch (cause) {throw failure(command.requestId, fence, 'queue-prepare-replay', cause);}
      if (receipt && saved) return saved; if (!receipt && !saved) return null;
      throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-prepare-replay', 'queue_and_sql_receipts_disagree'));
    } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') admission.block(); throw cause;}
  }));} catch (cause) {
    // A prior unknown SQL outcome blocks the physical coordinator before this
    // replay can acquire a guard. Preserve the public immediate-operation
    // RecoveryRequired classification instead of leaking DataRuntimeError.
    if (cause instanceof SqlImmediateFailure) throw cause;
    throw admissionError(command.requestId, cause);
  }
}
export async function prepareQueuedCompaction(database: Database, command: queue.PrepareIntent, source: queue.PrepareSource): Promise<queue.QueuedCompactionState> {
  try {return await prepareQueuedCompactionContext(database, command, source);} catch (flow) {if (flow instanceof Flow && flow.kind === 'fail') throw flow.failure.error; throw flow;}
}
export async function prepareQueuedCompactionContext(database: Database, command: queue.PrepareIntent, source: queue.PrepareSource,
  writing?: WorkspaceContextReader): Promise<queue.QueuedCompactionState> {
  let frozen; try {frozen = queue.prepareCommand(command);} catch (cause) {try {initial(cause);} catch (failure) {throw Flow.original(failure);}}
  const id = prepareReceiptIdentity(command.requestId, frozen); let result: queue.QueuedCompactionState | undefined;
  const pause = new SourcePause(command.requestId, 'queued-compaction-source-pause');
  const executed = executeSql(database, command.requestId, async (tx, fence) => {
    await receipts.checkState(tx, command.requestId, fence, 'queue-prepare'); await receipts.checkCrossKind(tx, command.requestId, fence, 'queue-prepare');
    const prior = await receipts.lookup(tx, id, fence, 'queue-prepare'); let saved;
    try {saved = await queue.replayIn(tx, command);} catch (cause) {throw failure(command.requestId, fence, prior ? 'queue-prepare-replay' : 'queue-prepare', cause);}
    if (prior) {
      if (!saved) throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-prepare', 'queue_receipt_missing'));
      result = saved; return prior;
    }
    if (saved) throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-prepare', 'sql_receipt_missing'));
    let previousRetirement = null;
    if (command.previousRequestId !== null) {
      const read: queue.ReadIntent = {conversationId: command.conversationId, manuscriptId: command.manuscriptId, inputId: command.inputId, requestId: command.previousRequestId};
      let priorState; try {priorState = await queue.readIn(tx, read);} catch (cause) {throw failure(command.requestId, fence, 'queue-prepare-previous', cause);}
      if (priorState?.kind === 'Compact') previousRetirement = await readRetirementIn(tx, read, priorState.value, fence);
    }
    const prepared = (writing ? queue.prepareWithContextIn(tx, command, source, previousRetirement, writing)
      : queue.prepareIn(tx, command, source, previousRetirement).catch(cause => {throw Flow.original(cause);}))
      .catch((flow: unknown) => {if (!(flow instanceof Flow)) throw flow; throw flow.mapError((cause: unknown) => failure(command.requestId, fence, 'queue-prepare', cause));});
    result = await pause.capture(prepared, fence); return receipts.insert(tx, id, fence);
  });
  return pause.finish(executed.then(() => {if (!result) throw new Error('successful prepare transaction sets its result'); return result;}));
}
export async function settleQueuedCompaction(database: Database, command: queue.SettleIntent): Promise<queue.SettleState> {
  let frozen; try {frozen = queue.settleCommand(command);} catch (cause) {initial(cause);}
  const id = identity(command.operationId, SETTLE, frozen); let result: queue.SettleState | undefined;
  await executeSql(database, command.operationId, async (tx, fence) => {
    await receipts.checkState(tx, command.operationId, fence, 'queue-settle'); await receipts.checkCrossKind(tx, command.operationId, fence, 'queue-settle');
    const old = await receipts.lookup(tx, id, fence, 'queue-settle'); let row;
    try {row = await tx.get('select exists(select 1 from agent_input_queue_receipts where request_id=?1) as present', command.operationId);}
    catch (cause) {throw receipts.storage(command.operationId, fence, 'queue-settle', cause);}
    if (Boolean(old) !== (row?.present === 1)) throw new SqlImmediateFailure('Corrupt', diagnostic(command.operationId, fence, 'queue-settle', 'queue_and_sql_receipts_disagree'));
    try {result = await queue.settleIn(tx, command);} catch (cause) {throw failure(command.operationId, fence, 'queue-settle', cause);}
    return old ?? receipts.insert(tx, id, fence);
  });
  if (!result) throw new Error('successful typed transaction sets its result'); return result;
}
export async function readQueuedCompaction(database: Database, command: queue.ReadIntent): Promise<queue.QueuedCompactionRead | null> {
  const operation = command.requestId ?? command.inputId; const owner = database.owner; if (!owner) throw unmanaged(operation);
  let deferredDomain: SqlImmediateFailure | undefined;
  const result = await owner.inspectionGuard(async snapshot => database.raw.run(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (db.inTransaction || snapshot.blocked) throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'queue-read', 'queue_outcome_unconfirmed'));
    fence = await receipts.statusFence(db, operation, fence, snapshot.accepted.position); let result;
    try {result = await queue.readIn(db, command);} catch (cause) {
      const mapped = failure(operation, fence, 'queue-read', cause);
      if (mapped instanceof SqlImmediateFailure && mapped.kind === 'Domain') {deferredDomain = mapped; return null;}
      throw mapped;
    }
    if (result?.kind === 'Compact') return {...result, value: {...result.value, retirement: await readRetirementIn(db, command, result.value, fence)}};
    return result;
  }));
  if (deferredDomain !== undefined) throw deferredDomain;
  return result;
}
