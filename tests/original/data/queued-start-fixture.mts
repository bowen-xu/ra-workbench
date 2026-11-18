/** Original queued_start_status/tests.rs helpers over the real typed preview fixture. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';
import{AgentEvent,type EventPayload,type ModelIdentity}from'@research-assistant/agent-core/protocol';
import{SubmissionInputSerde,type SubmissionRecord}from'@research-assistant/agent-core/submission';
import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';
import{AgentExecutionMode}from'../../../services/core/src/agent/execution-profile.mts';
import*as inputQueue from'../../../services/core/src/agent/repository/input-queue.mts';
import type{QueueStartIntent}from'../../../services/core/src/agent/repository/input-queue/start-inspection.mts';
import type{QueueStartInspection}from'../../../services/core/src/data-interface/sql-immediate/queued-start-status.mts';
import{PreviewFixture}from'../../integration/data-migration-original-preview-fixture.mts';
export interface PreparedStart{f:PreviewFixture;intent:QueueStartIntent;record:SubmissionRecord}
export async function prepared():Promise<PreparedStart>{return preparedWithModel({providerId:'deepseek',modelId:'deepseek-v4-pro',revision:null});}
export async function preparedWithModel(model:ModelIdentity):Promise<PreparedStart>{
 const f=await PreviewFixture.create(),source=f.source();source.model.identity=model;
 const prepared=await f.db.prepareQueuePreview(f.intent,source),record=prepared.record;
 const intent:QueueStartIntent={inputId:f.intent.inputId,expectedRevision:prepared.queue.revision(),conversationId:f.intent.conversationId,manuscriptId:f.intent.manuscriptId,requestId:f.intent.requestId,contextSnapshotId:record.context_snapshot_id,model:structuredClone(record.input.model),mode:AgentExecutionMode.DeepSeekNonThinking};
 return{f,intent,record};
}
export async function admitted(f:PreviewFixture,intent:QueueStartIntent,record:SubmissionRecord):Promise<void>{await f.db.withGuard(guard=>inputQueue.admitAndResumeChecked(guard.raw,intent.conversationId,intent.requestId,intent.expectedRevision,intent.inputId,structuredClone(record.input),async()=>{}));}
export function cause(value:QueueStartInspection):string{assert.equal(value.kind,'unconfirmed','inspection must be unconfirmed');if(value.kind!=='unconfirmed')throw new Error('inspection must be unconfirmed');assert.equal(value.detail.phase,'queue-start-status');return value.detail.safeCause;}
export function events(record:SubmissionRecord,finish:boolean):AgentEvent[]{
 const payloads:EventPayload[]=[{type:'turnStarted',turnId:record.turn_id,contextSnapshotId:record.context_snapshot_id,model:structuredClone(record.input.model),taskKind:'regular'}];
 if(finish)payloads.push({type:'turnFinished',turnId:record.turn_id,outcome:'completed'});
 return payloads.map((payload,index)=>AgentEvent.new(record.conversation_id,BigInt(index)+1n,0n,record.request_id,payload));
}
export function append(f:PreviewFixture,record:SubmissionRecord,finish:boolean){return f.db.write(JournalCommand.new(record.conversation_id,randomUUID(),0n,events(record,finish),null,1790000000000n),{});}
export function changes(f:PreviewFixture):Promise<bigint>{return f.db.raw.run(async sql=>BigInt((await sql.get('select total_changes() as count')).count));}
export function assertRecord(actual:SubmissionRecord,expected:SubmissionRecord):void{
 assert.equal(actual.conversation_id,expected.conversation_id);assert.equal(actual.request_id,expected.request_id);assert.equal(actual.turn_id,expected.turn_id);assert.equal(actual.context_snapshot_id,expected.context_snapshot_id);
 assert.deepEqual(SubmissionInputSerde.encode(actual.input),SubmissionInputSerde.encode(expected.input));
}
export function assertStarted(value:QueueStartInspection,turnId:string):void{assert.equal(value.kind,'confirmed');if(value.kind!=='confirmed')throw new Error('expected confirmed');assert.equal(value.fact.kind,'Started');if(value.fact.kind!=='Started')throw new Error('expected started');assert.equal(value.fact.turnId,turnId);assert.equal(value.fact.outcome,'completed');}
