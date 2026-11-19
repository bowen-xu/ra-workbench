import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import {inspect, ObservationError} from '../../agent/repository/submissions/start-observation.mts';
import {rawUuidBytes, uuidV5} from '../operation-identity.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, sqlOperationStatus, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
const KIND = 'agent.task.owner_settled'; const RUN_KIND = 'agent.task.run_settled';
const NIL = '00000000-0000-0000-0000-000000000000';
export function runIdentity(conversationId: string, turnId: string, runId: string): ReceiptIdentity {
  const operationId = uuidV5(conversationId, Buffer.concat([Buffer.from('agent.task.run_settled:v1:'), rawUuidBytes(turnId)]));
  const invalid = (cause: string) => new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operationId, undefined, 'task-run-settlement', cause));
  if ([conversationId, turnId, runId].includes(NIL)) throw invalid('invalid_task_identity');
  let bytes: Uint8Array; try {bytes = encodeJsonValue([RUN_KIND, 1n, conversationId, turnId, runId]);} catch {throw invalid('task_identity_encoding_failed');}
  return {operationId, kind: RUN_KIND, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export class TaskSettlement {
  constructor(readonly conversationId: string, readonly requestId: string, readonly turnId: string) {}
  identity(): ReceiptIdentity {
    const operationId = uuidV5(this.conversationId, Buffer.concat([Buffer.from('agent.task.owner_settled:v1:'), rawUuidBytes(this.requestId), rawUuidBytes(this.turnId)]));
    const invalid = (cause: string) => new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operationId, undefined, 'task-settlement', cause));
    if ([this.conversationId, this.requestId, this.turnId].includes(NIL)) throw invalid('invalid_task_identity');
    let bytes: Uint8Array;
    try {bytes = encodeJsonValue([KIND, 1n, {conversationId: this.conversationId, requestId: this.requestId, turnId: this.turnId}]);}
    catch {throw invalid('task_identity_encoding_failed');}
    return {operationId, kind: KIND, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export function recordTaskSettlement(database: Database, task: TaskSettlement, runId: string): Promise<SqlImmediateReceipt> {
  const identity = task.identity(); const run = runIdentity(task.conversationId, task.turnId, runId);
  return executeSql(database, identity.operationId, async (transaction, fence) => {
    const receipt = await register(transaction, fence, task, identity);
    await receipts.checkCrossKind(transaction, run.operationId, fence, 'task-run-settlement');
    if (!await receipts.lookup(transaction, run, fence, 'task-run-settlement')) {
      if (receipt.replayed) throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(run.operationId, fence, 'task-run-settlement', 'original_run_identity_unavailable'));
      await receipts.insert(transaction, run, fence);
    }
    return receipt;
  });
}
export async function inspectTaskRunSettlement(database: Database, conversationId: string, turnId: string, runId: string): Promise<boolean> {
  const identity = runIdentity(conversationId, turnId, runId); const owner = database.owner; if (!owner) throw unmanaged(identity.operationId);
  return owner.inspectionGuard(async snapshot => database.raw.run(async connection => {
    if (snapshot.blocked || snapshot.closed || connection.inTransaction) return false;
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const fence = await receipts.statusFence(connection, identity.operationId, cached, snapshot.accepted.position);
    if (fence.position !== snapshot.accepted.position) return false;
    await receipts.checkCrossKind(connection, identity.operationId, fence, 'task-run-settlement-status');
    try {return await receipts.lookup(connection, identity, fence, 'task-run-settlement-status') !== undefined;}
    catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Conflict') return false; throw cause;}
  }));
}
export function taskSettlementStatus(database: Database, task: TaskSettlement) {return sqlOperationStatus(database, task.identity());}
export async function register(transaction: Connection, fence: ReadFence, task: TaskSettlement, identity: ReceiptIdentity): Promise<SqlImmediateReceipt> {
  const operation = identity.operationId;
  await receipts.checkState(transaction, operation, fence, 'task-settlement'); await receipts.checkCrossKind(transaction, operation, fence, 'task-settlement');
  const invalid = () => new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operation, fence, 'task-settlement', 'task_history_not_settled'));
  let record;
  try {record = await submissions.readSql(transaction, task.conversationId, task.requestId);}
  catch (cause) {if (!(cause instanceof SqlRepositoryError)) throw cause; if (cause.kind === 'Sql') throw receipts.storage(operation, fence, 'task-settlement-read', cause.original); if (!(cause.original instanceof SubmissionError)) throw cause.original; throw invalid();}
  if (!record || record.turn_id !== task.turnId) throw invalid();
  let observation;
  try {observation = await inspect(transaction, record, 'regular');}
  catch (cause) {if (!(cause instanceof ObservationError)) throw cause; if (cause.kind === 'Unavailable' || cause.kind === 'InvalidRow') throw receipts.storage(operation, fence, 'task-settlement-history', cause.original); throw invalid();}
  if (!observation || observation.outcome === null || observation.outcome === undefined || observation.unresolved_tool_effect) throw invalid();
  return await receipts.lookup(transaction, identity, fence, 'task-settlement') ?? await receipts.insert(transaction, identity, fence);
}
export async function settled(database: Connection, fence: ReadFence, task: TaskSettlement): Promise<boolean> {
  const identity = task.identity(); await receipts.checkCrossKind(database, identity.operationId, fence, 'task-settlement-status');
  return await receipts.lookup(database, identity, fence, 'task-settlement-status') !== undefined;
}
