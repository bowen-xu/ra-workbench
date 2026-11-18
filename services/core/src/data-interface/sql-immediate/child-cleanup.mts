import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError, type ArchiveConversation} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import {parseUuid, uuidV5} from '../operation-identity.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
const KIND = 'agent.child.cleanup.prepare';
function phase(prefix: string, request: string): Buffer {return Buffer.concat([Buffer.from(prefix), Buffer.from(request.replaceAll('-', ''), 'hex')]);}
export class ChildCleanupIntent {
  constructor(readonly requestId: string, readonly archive: ArchiveConversation) {}
  static preparationId(child: string, request: string): string {return uuidV5(child, phase('agent.child.cleanup.prepare:v1:', request));}
  identity(): ReceiptIdentity {
    try {this.archive.validate();} catch (cause) {throw new SqlImmediateFailure('Domain', cause);}
    if (this.requestId === '00000000-0000-0000-0000-000000000000' || !this.archive.archived || this.archive.expectedWatermark === null
      || this.archive.operationId !== uuidV5(this.archive.id, phase('agent.child.cleanup.archive:v1:', this.requestId))) throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.archive.operationId, undefined, 'child-cleanup-prepare', 'invalid_cleanup_intent'));
    const operationId = ChildCleanupIntent.preparationId(this.archive.id, this.requestId); let bytes;
    try {bytes = encodeJsonValue({kind: KIND, version: 1n, child_id: this.archive.id, request_id: this.requestId,
      archive_operation_id: this.archive.operationId, expected_watermark: this.archive.expectedWatermark ?? 0n});}
    catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(operationId, undefined, 'child-cleanup-prepare', 'cleanup_intent_encoding_failed'));}
    return {operationId, kind: KIND, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export interface ChildCleanupPrepared {readonly intent: ChildCleanupIntent; readonly epoch: string;}
export async function prepareChildCleanup(database: Database, intent: ChildCleanupIntent): Promise<SqlImmediateReceipt> {return prepareOwned(database, intent, false);}
export async function prepareUnsubmittedChildCleanup(database: Database, intent: ChildCleanupIntent): Promise<SqlImmediateReceipt> {return prepareOwned(database, intent, true);}
async function prepareOwned(database: Database, intent: ChildCleanupIntent, requireAbsent: boolean): Promise<SqlImmediateReceipt> {
  const identity = intent.identity(); return executeSql(database, identity.operationId, (tx, fence) => register(tx, fence, intent, identity, requireAbsent));
}
export async function inspectChildCleanup(database: Database, child: string): Promise<ChildCleanupPrepared | null> {
  if (child === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  const owner = database.owner; if (!owner) throw unmanaged(child);
  return owner.inspectionGuard(async snapshot => database.raw.run(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (db.inTransaction || snapshot.blocked) throw new SqlImmediateFailure('RecoveryRequired', diagnostic(child, fence, 'child-cleanup-status', 'cleanup_owner_unconfirmed'));
    fence = await receipts.statusFence(db, child, fence, snapshot.accepted.position);
    let saved; try {saved = await db.get('select request_id,prepare_operation_id,archive_operation_id,expected_watermark,epoch,version from agent_child_cleanup_intents where child_id=?1', child);}
    catch (cause) {throw receipts.storage(child, fence, 'child-cleanup-status', cause);}
    if (!saved) return null;
    const corrupt = () => new SqlImmediateFailure('Corrupt', diagnostic(child, fence, 'child-cleanup-status', 'cleanup_intent_invalid'));
    let request: string; let operation: string;
    try {request = parseUuid(saved.request_id); operation = parseUuid(saved.archive_operation_id);} catch {throw corrupt();}
    if (Number(saved.version) !== 1 || saved.epoch !== fence.epoch) throw corrupt();
    const intent = new ChildCleanupIntent(request, new ArchiveConversation(operation, child, true, BigInt(saved.expected_watermark)));
    let identity: ReceiptIdentity; try {identity = intent.identity();} catch {throw corrupt();}
    await receipts.checkCrossKind(db, identity.operationId, fence, 'child-cleanup-status');
    if (identity.operationId !== saved.prepare_operation_id || !await receipts.lookup(db, identity, fence, 'child-cleanup-status')) throw corrupt();
    return {intent, epoch: fence.epoch};
  }));
}
async function register(tx: Connection, fence: ReadFence, intent: ChildCleanupIntent, identity: ReceiptIdentity, requireAbsent: boolean): Promise<SqlImmediateReceipt> {
  const operation = identity.operationId; const child = intent.archive.id;
  await receipts.checkState(tx, operation, fence, 'child-cleanup-prepare'); await receipts.checkCrossKind(tx, operation, fence, 'child-cleanup-prepare');
  if (requireAbsent) {
    let row; try {row = await tx.get('select exists(select 1 from agent_submissions where conversation_id=?1) as submitted', child);} catch (cause) {throw receipts.storage(operation, fence, 'child-cleanup-submission-check', cause);}
    if (row?.submitted === 1) throw new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'child-cleanup-submission-check', 'child_submission_already_exists'));
  }
  let saved; try {saved = await tx.get('select request_id,prepare_operation_id,archive_operation_id,expected_watermark,epoch,version from agent_child_cleanup_intents where child_id=?1', child);}
  catch (cause) {throw receipts.storage(operation, fence, 'child-cleanup-prepare-read', cause);}
  const expected = {request_id: intent.requestId, prepare_operation_id: operation, archive_operation_id: intent.archive.operationId,
    expected_watermark: intent.archive.expectedWatermark ?? 0n, epoch: fence.epoch, version: 1};
  const receipt = await receipts.lookup(tx, identity, fence, 'child-cleanup-prepare');
  const equal = saved && saved.request_id === expected.request_id && saved.prepare_operation_id === expected.prepare_operation_id
    && saved.archive_operation_id === expected.archive_operation_id && BigInt(saved.expected_watermark) === expected.expected_watermark && saved.epoch === expected.epoch && Number(saved.version) === 1;
  if (equal && receipt) return receipt;
  if (saved && !equal) throw new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'child-cleanup-prepare', 'cleanup_intent_changed'));
  if (saved || receipt) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'child-cleanup-prepare', 'cleanup_intent_receipt_mismatch'));
  try {await tx.run('insert into agent_child_cleanup_intents(child_id,request_id,prepare_operation_id,archive_operation_id,expected_watermark,epoch,version) values(?1,?2,?3,?4,?5,?6,1)', child, expected.request_id, expected.prepare_operation_id, expected.archive_operation_id, expected.expected_watermark, expected.epoch);}
  catch (cause) {throw receipts.storage(operation, fence, 'child-cleanup-prepare-insert', cause);}
  return receipts.insert(tx, identity, fence);
}
