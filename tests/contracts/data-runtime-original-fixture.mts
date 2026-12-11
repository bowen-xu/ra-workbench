// Direct port of tests/coordinator_fixture.rs. The SQL fake is the original test projector.
import {randomUUID} from 'node:crypto';
import {readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import {Coordinator} from '../../packages/data-runtime/src/coordinator.mts';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';
import {commandFingerprint} from '../../packages/data-runtime/src/codec.mts';
import type {Accepted, Admission, CoordinatorConfig, OperationReceipt, Projector, ReadFence, ReclaimFence} from '../../packages/data-runtime/src/contracts.mts';
export interface Command {operation: string; expected_revision: bigint; expected_external: bigint; delta: bigint; padding: string;}
export interface ResultValue {revision: bigint; total: bigint; allocated_id: string;}
export interface SqlData {epoch: string; position: bigint; revision: bigint; total: bigint; external: bigint;
  receipts: Map<string,OperationReceipt<ResultValue>>; legacy: Map<string,readonly [Command,ResultValue]>;}
export interface Faults {state: boolean; lookup: boolean; beforeCommit: boolean; afterCommit: boolean; applyCalls: number;
  allocations: number; retentionSafe: boolean; reclaimFailure: boolean; reclaimChecks: number;}
export function failure(message: string): Error {return new Error(message);}
export function command(revision: bigint,delta: bigint): Command {return {operation:randomUUID(),expected_revision:revision,expected_external:0n,delta,padding:''};}
export function config(): Partial<CoordinatorConfig> {return {materializeRecords:10,materializeBytes:32768};}
export function projector(epoch=randomUUID()): FakeProjector {return new FakeProjector({epoch,position:0n,revision:0n,total:0n,external:0n,receipts:new Map(),legacy:new Map()},
  {state:false,lookup:false,beforeCommit:false,afterCommit:false,applyCalls:0,allocations:0,retentionSafe:false,reclaimFailure:false,reclaimChecks:0});}
function applyOne(sql: SqlData,record: Accepted<Command,ResultValue>): void {
 const value=record.command;
 if(record.epoch!==sql.epoch||record.position!==sql.position+1n||value.expected_revision!==sql.revision||value.expected_external!==sql.external
   ||record.result.revision!==sql.revision+1n||record.result.total!==sql.total+value.delta||record.result.allocated_id==='00000000-0000-0000-0000-000000000000'||sql.receipts.has(record.operationId))throw failure('recorded_CAS_or_receipt_mismatch');
 sql.position=record.position;sql.revision++;sql.total+=value.delta;sql.receipts.set(record.operationId,{operationId:record.operationId,position:record.position,fingerprint:record.fingerprint,result:structuredClone(record.result)});
}
function exactKeys(value: unknown,keys: readonly string[]): value is Record<string,unknown> {return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
export class FakeProjector implements Projector<Command,ResultValue> {
 constructor(readonly sql: SqlData,readonly faults: Faults){}
 commandValue(value: Command) {return {operation:value.operation,expected_revision:value.expected_revision,expected_external:value.expected_external,delta:value.delta,padding:value.padding};}
 resultValue(value: ResultValue) {return {revision:value.revision,total:value.total,allocated_id:value.allocated_id};}
 operationId(value: Command): string {return value.operation;}
 decodeCommand(value: unknown): Command {
  if(!exactKeys(value,['operation','expected_revision','expected_external','delta','padding'])||typeof value.operation!=='string'||typeof value.padding!=='string'
    ||typeof value.expected_revision!=='bigint'||value.expected_revision<0n||value.expected_revision>18446744073709551615n
    ||typeof value.expected_external!=='bigint'||value.expected_external<0n||value.expected_external>18446744073709551615n
    ||typeof value.delta!=='bigint'||value.delta< -9223372036854775808n||value.delta>9223372036854775807n)throw failure('command_decode');
  return structuredClone(value) as unknown as Command;
 }
 decodeResult(value: unknown): ResultValue {
  if(!exactKeys(value,['revision','total','allocated_id'])||typeof value.revision!=='bigint'||value.revision<0n||value.revision>18446744073709551615n
    ||typeof value.total!=='bigint'||value.total< -9223372036854775808n||value.total>9223372036854775807n||typeof value.allocated_id!=='string')throw failure('result_decode');
  return structuredClone(value) as unknown as ResultValue;
 }
 async state(): Promise<ReadFence> {if(this.faults.state)throw failure('state_read_failed');return {epoch:this.sql.epoch,position:this.sql.position};}
 async lookup(id: string): Promise<OperationReceipt<ResultValue>|undefined> {if(this.faults.lookup)throw failure('receipt_read_failed');return structuredClone(this.sql.receipts.get(id));}
 async validate(value: Command,pending: readonly Accepted<Command,ResultValue>[]): Promise<Admission<ResultValue>> {
  const logical=structuredClone(this.sql);const legacy=logical.legacy.get(value.operation);
  if(legacy){if(commandFingerprint(legacy[0]).fingerprint!==commandFingerprint(value).fingerprint)throw failure('legacy_operation_conflict');return {kind:'legacy',result:structuredClone(legacy[1])};}
  for(const record of pending)applyOne(logical,record);
  if(value.expected_revision!==logical.revision||value.expected_external!==logical.external)throw failure('revision_conflict');
  this.faults.allocations++;return {kind:'new',result:{revision:logical.revision+1n,total:logical.total+value.delta,allocated_id:randomUUID()}};
 }
 async applyBatch(records: readonly Accepted<Command,ResultValue>[]): Promise<void> {
  this.faults.applyCalls++;const transaction=structuredClone(this.sql);for(const record of records)applyOne(transaction,record);
  if(this.faults.beforeCommit)throw failure('SQL_transaction_rolled_back');Object.assign(this.sql,transaction);if(this.faults.afterCommit)throw failure('SQL_commit_ack_unknown');
 }
 async reclaimFence(through: ReadFence): Promise<ReclaimFence|undefined> {
  this.faults.reclaimChecks++;if(this.faults.reclaimFailure)throw failure('reclaim_checkpoint_failed');if(!this.faults.retentionSafe)return undefined;
  if(this.sql.epoch!==through.epoch||this.sql.position<through.position)throw failure('reclaim_proof_ahead_of_SQL');
  return {...through,sqlDurablePosition:through.position,retentionSafePosition:through.position};
 }
}
export async function open(directory: string,fake: FakeProjector,configuration: Partial<CoordinatorConfig>=config()) {
 const logDir=path.join(directory,'data-log');const exists=await stat(logDir).then(async info=>info.isDirectory()&&(await readdir(logDir)).length>0,cause=>{if(cause.code==='ENOENT')return false;throw cause;});
 const log=await RaftLog.open(logDir,{epoch:fake.sql.epoch,...(exists?{}:{initialize:'fresh' as const})});return Coordinator.open(log,fake,configuration);
}
