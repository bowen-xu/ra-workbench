/** Full original SqlPause, start_command, item_count and cancellation helpers. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import sqlite3 from'@appthreat/sqlite3';
import{AgentEvent}from'@research-assistant/agent-core/protocol';
import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';
import type{CancelPreviewIntent}from'../../../services/core/src/data-interface/sql-immediate/preview-cancel.mts';
import type{PrepareIntent,QueuedCompactionState}from'../../../services/core/src/agent/repository/input-queue/queued-compaction.mts';
import{CompactionFixture}from'../../integration/data-migration-original-compaction-fixture.mts';
import type{RetirementRaceBindings,OriginalResult,Received}from'./retirement-races-types.mts';
import{retirementRaceBindings}from'./retirement-races-worker.mts';
export const threads:RetirementRaceBindings=retirementRaceBindings;
export type Boundary='Start'|'Cancel';
class SignalChannel{
 readonly state=new Int32Array(new SharedArrayBuffer(4));
 send():void{Atomics.store(this.state,0,1);Atomics.notify(this.state,0);}
 receiveSync(timeout:number):void{if(Atomics.load(this.state,0)!==0)return;const result=Atomics.wait(this.state,0,0,timeout);if(result==='timed-out')throw new Error('timed out waiting on channel');}
 async receive(timeout:number):Promise<void>{if(Atomics.load(this.state,0)!==0)return;const wait=Atomics.waitAsync(this.state,0,0,timeout),result=wait.async?await wait.value:wait.value;if(result==='timed-out')throw new Error('timed out waiting on channel');}
}
export class SqlPause implements Disposable{
 private release:SignalChannel|null;
 private constructor(readonly observed:SignalChannel,released:SignalChannel){this.release=released;}
 static async install(f:CompactionFixture,boundary:Boundary):Promise<SqlPause>{
  const entered=new SignalChannel(),released=new SignalChannel();
  await threads.installScalarFunction(f.db,'pause_retirement_commit',0,'SQLITE_UTF8',async()=>{entered.send();await released.receive(20_000);return 0;});
  const trigger=boundary==='Start'
   ?"create temp trigger pause_start_commit before insert on agent_journal_records when json_extract(new.payload_json,'$.payload.type')='turnStarted' begin select pause_retirement_commit(); end;"
   :"create temp trigger pause_cancel_commit before insert on data_sql_operation_receipts when new.kind='agent.queue.preview.cancel' begin select pause_retirement_commit(); end;";
  await f.db.withGuard(guard=>guard.raw.exec(trigger));return new SqlPause(entered,released);
 }
 entered():Promise<void>{return this.observed.receive(10_000);}
 resume():void{assert.ok(this.release);const release=this.release;this.release=null;release.send();}
 [Symbol.dispose]():void{if(this.release!==null){this.release.send();this.release=null;}}
}
export function startCommand(f:CompactionFixture,state:QueuedCompactionState):JournalCommand{
 const event=AgentEvent.new(f.conversation,1n,0n,state.record.request_id,{type:'turnStarted',taskKind:'compact',turnId:state.record.turn_id,contextSnapshotId:state.record.context_snapshot_id,model:structuredClone(state.record.input.model)});
 return JournalCommand.new(f.conversation,randomUUID(),0n,[event],null,1790000000000n);
}
export async function itemCount(f:CompactionFixture):Promise<bigint>{const observer=await sqlite3.open(f.file);try{return BigInt((await observer.get('select count(*) as count from agent_items where conversation_id=?1',[f.conversation])).count);}finally{await observer.close();}}
export async function cancellation(f:CompactionFixture,prepare:PrepareIntent):Promise<CancelPreviewIntent>{return {conversationId:f.conversation,manuscriptId:f.manuscript,requestId:randomUUID(),expectedQueueRevision:(await f.q()).revision(),inputId:f.input,previewRequestId:prepare.requestId};}
export function unwrap<T>(value:OriginalResult<T>):T{if(!value.ok)throw value.error;return value.value;}
export function received<T>(value:Received<T>):OriginalResult<T>{assert.equal(value.kind,'received');if(value.kind!=='received')throw new Error('expected channel result');return value.value;}
