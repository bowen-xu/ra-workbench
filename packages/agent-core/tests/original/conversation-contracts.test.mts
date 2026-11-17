// Original conversation/{deletion,export,fork}.rs inline assertions, c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ConversationDeletionStore,ConversationDeletionError,CatalogError,ConversationExport,ConversationExportError,completedForkBoundary} from '@research-assistant/agent-core/conversation';
import type {ConversationDeletionRequest,ConversationSummary} from '@research-assistant/agent-core/conversation';
import {AgentEvent,ConversationProjection} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {uuid} from './model-history-fixture.mts';
test('unsupported_epoch_never_calls_unfenced_deletion',async()=>{
 class Unsupported extends ConversationDeletionStore{async delete():Promise<never>{throw new Error('must not fall back to delete');}}
 const request:ConversationDeletionRequest={request_id:uuid(1),conversation_id:uuid(2),binding:null,expected_title:'Synthetic',expected_durable_count:0n,force:false};await assert.rejects(()=>new Unsupported().deleteInEpoch(request,uuid(3)),error=>error instanceof ConversationDeletionError&&error.kind==='Catalog'&&error.cause instanceof CatalogError&&error.cause.code==='Unavailable');
});
test('metadata_must_match_the_projection_identity_and_watermark',()=>{
 const id=uuid(1),projection=new ConversationProjection(id),summary:ConversationSummary={internal:false,id,title:'Title',archived:false,durable_count:0n,created_at:'2026-09-10T00:00:00.000Z',updated_at:'2026-09-10T00:00:00.000Z'},exported=ConversationExport.fromProjection(summary,projection);assert.equal(exported.watermark,0n);assert.equal(exported.turns.length,0);
 const code=(expected:string)=>(error:unknown)=>error instanceof ConversationExportError&&error.code===expected;
 assert.throws(()=>ConversationExport.fromProjection({...summary,durable_count:1n},projection),code('Mismatch'));assert.throws(()=>ConversationExport.fromProjection({...summary,id:uuid(2)},projection),code('Mismatch'));assert.throws(()=>ConversationExport.fromProjection({...summary,title:' '},projection),code('InvalidMetadata'));
});
test('requires_an_exact_completed_prefix_without_inheriting_the_active_tail',()=>{
 const parent=uuid(1),turn=uuid(2),event=(seq:bigint,payload:EventPayload)=>AgentEvent.new(parent,seq,0n,uuid(9),payload),model={providerId:'test',modelId:'test',revision:null};const start=event(1n,{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:uuid(3),model}),finish=event(2n,{type:'turnFinished',turnId:turn,outcome:'canceled'});
 const code=(expected:string)=>(error:unknown)=>error instanceof CatalogError&&error.code===expected;
 assert.throws(()=>completedForkBoundary(parent,turn,[start]),code('Busy'));assert.throws(()=>completedForkBoundary(parent,uuid(99),[start]),code('NotFound'));assert.throws(()=>completedForkBoundary(parent,turn,[start,start]),code('Corrupt'));assert.throws(()=>completedForkBoundary(parent,turn,[finish]),code('Corrupt'));assert.equal(completedForkBoundary(parent,turn,[start,finish,event(3n,{type:'turnStarted',taskKind:'regular',turnId:uuid(4),contextSnapshotId:uuid(5),model})]),2n);
});
