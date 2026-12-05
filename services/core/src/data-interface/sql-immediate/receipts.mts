import {CatalogError} from '@research-assistant/agent-core/conversation';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import {authorizeRollbackIn} from '../../agent/repository/index.mts';
import {AuthorizeRollback, SqlAuthorizationError, SqlImmediateFailure, diagnostic, KIND, VERSION} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';

export async function checkState(database: Connection, id: string, fence: ReadFence, phase: string): Promise<void> {
  let row: Record<string, unknown> | undefined;
  try {row = await database.get('select epoch,materialized_position,bootstrap_state from data_runtime_state where singleton=1 and schema_version=1');}
  catch (cause) {throw storage(id, fence, phase, cause);}
  if (!row || row.epoch !== fence.epoch || BigInt(String(row.materialized_position)) !== fence.position || row.bootstrap_state !== 'ready') {
    throw new SqlImmediateFailure('Corrupt', diagnostic(id, fence, phase, 'sql_pair_or_fence_mismatch'));
  }
}
export async function statusFence(database: Connection, id: string, cached: ReadFence, accepted: bigint): Promise<ReadFence> {
  let row: Record<string, unknown> | undefined;
  try {row = await database.get("select materialized_position from data_runtime_state where singleton=1 and schema_version=1 and epoch=?1 and bootstrap_state='ready'", cached.epoch);}
  catch (cause) {throw storage(id, cached, 'status', cause);}
  const position = row ? BigInt(String(row.materialized_position)) : undefined;
  if (position === undefined || position < cached.position || position > accepted) throw new SqlImmediateFailure('Corrupt', diagnostic(id, cached, 'status', 'sql_pair_or_fence_mismatch'));
  return {epoch: cached.epoch, position};
}
export async function checkCrossKind(database: Connection, id: string, fence: ReadFence, phase: string): Promise<void> {
  let row: Record<string, unknown> | undefined;
  try {row = await database.get('select exists(select 1 from data_operation_receipts where operation_id=?1) or exists(select 1 from data_journal_operation_ids where operation_id=?1) as collision', id);}
  catch (cause) {throw storage(id, fence, phase, cause);}
  if (row?.collision === 1) throw new SqlImmediateFailure('Conflict', diagnostic(id, fence, phase, 'operation_id_already_belongs_to_journal'));
}
export async function lookup(database: Connection, identity: ReceiptIdentity, fence: ReadFence, phase: string): Promise<SqlImmediateReceipt | undefined> {
  return (await lookupWithResult(database, identity, fence, phase, true))?.[0];
}
export async function lookupWithResult(database: Connection, identity: ReceiptIdentity, fence: ReadFence, phase: string,
  requireUnit: boolean): Promise<readonly [SqlImmediateReceipt, string] | undefined> {
  let row: Record<string, unknown> | undefined;
  try {row = await database.get('select epoch,kind,version,fingerprint,sql_fence_position,result_json from data_sql_operation_receipts where operation_id=?1', identity.operationId);}
  catch (cause) {throw storage(identity.operationId, fence, phase, cause);}
  if (!row) return undefined;
  const position = BigInt(String(row.sql_fence_position));
  if (row.epoch !== fence.epoch || position > fence.position || !(row.fingerprint instanceof Uint8Array) || row.fingerprint.length !== 32) throw new SqlImmediateFailure('Corrupt', diagnostic(identity.operationId, fence, phase, 'sql_receipt_invalid'));
  if (row.kind !== identity.kind || Number(row.version) !== identity.version) throw new SqlImmediateFailure('Conflict', diagnostic(identity.operationId, fence, phase, 'operation_id_content_changed'));
  if (typeof row.result_json !== 'string') throw new SqlImmediateFailure('Corrupt', diagnostic(identity.operationId, fence, phase, 'sql_receipt_result_invalid'));
  if (requireUnit) {
    try {if (decodeJsonValue(Buffer.from(row.result_json)) !== null) throw new Error('unit');}
    catch {throw new SqlImmediateFailure('Corrupt', diagnostic(identity.operationId, fence, phase, 'sql_receipt_result_invalid'));}
  }
  if (!Buffer.from(row.fingerprint).equals(identity.fingerprint)) throw new SqlImmediateFailure('Conflict', diagnostic(identity.operationId, fence, phase, 'operation_id_content_changed'));
  return [{operationId: identity.operationId, epoch: fence.epoch, sqlFence: {epoch: fence.epoch, position}, fingerprint: Buffer.from(identity.fingerprint), result: null, replayed: true}, row.result_json];
}
export async function register(transaction: Connection, command: AuthorizeRollback, fence: ReadFence, fingerprint: Buffer, targetConfirmed: boolean): Promise<SqlImmediateReceipt> {
  await checkState(transaction, command.operationId, fence, 'authorize');
  try {await authorizeRollbackIn(transaction, command, targetConfirmed);} catch (cause) {
    if (!(cause instanceof SqlAuthorizationError)) throw cause;
    if (cause.kind === 'Domain') {if (!(cause.original instanceof CatalogError)) throw cause.original; throw new SqlImmediateFailure('Domain', cause.original);}
    throw storage(command.operationId, fence, 'authorize', cause.original);
  }
  await checkCrossKind(transaction, command.operationId, fence, 'prepare');
  const identity = {operationId: command.operationId, kind: KIND, version: VERSION, fingerprint};
  return await lookup(transaction, identity, fence, 'prepare') ?? await insert(transaction, identity, fence);
}
export async function insert(transaction: Connection, identity: ReceiptIdentity, fence: ReadFence): Promise<SqlImmediateReceipt> {
  try {await transaction.run("insert into data_sql_operation_receipts (operation_id,epoch,kind,version,fingerprint,sql_fence_position,result_json) values(?1,?2,?3,?4,?5,?6,'null')", identity.operationId, fence.epoch, identity.kind, identity.version, identity.fingerprint, fence.position);}
  catch (cause) {throw storage(identity.operationId, fence, 'receipt', cause);}
  return {operationId: identity.operationId, epoch: fence.epoch, sqlFence: {...fence}, fingerprint: Buffer.from(identity.fingerprint), result: null, replayed: false};
}
/** `fence` is absent for a failure before any transaction. */
export function storage(id: string, fence: ReadFence | undefined, phase: string, cause: unknown): SqlImmediateFailure {return new SqlImmediateFailure('Unavailable', diagnostic(id, fence, phase, 'sql_registration_failed').sqlite(cause));}
