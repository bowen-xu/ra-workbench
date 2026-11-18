// Original cancellation/tools_tests.rs at Workbench c54f796; all 5 original tests.
// Node activates Promise operations eagerly; "before dispatch" means publish cancel before invocation.
import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {PassThrough} from 'node:stream';
import {once} from 'node:events';
import {ToolExecutor,RunError,type ToolOutput} from '@research-assistant/agent-core/runner';
import {ModelError,type ToolCall,type ToolDefinition} from '@research-assistant/agent-core/model';
import {ToolRegistration,ToolRegistry} from '@research-assistant/agent-core/tool-registry';
import {AgentCancellation,CancellableTools} from '../../src/agent/cancellation.mts';
import {ComposedToolExecutor} from '../../src/agent/composed-tools.mts';
const call=(name:string):ToolCall=>({namespace:null,rawArgumentsJson:null,callId:'owned-call',name,arguments:{}});
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{promise,resolve};}
const isCanceled=(cause:unknown)=>cause instanceof RunError&&cause.modelError?.code==='Canceled';
class OwnedTool extends ToolExecutor{
 readonly entered=deferred<void>();readonly release=deferred<void>();constructed=0;completed=false;
 constructor(readonly safe:boolean){super();}
 override cancellationSafeToDrop(){return this.safe;}
 override validate(){}
 override async authorizeAndExecute():Promise<ToolOutput>{this.constructed++;this.entered.resolve();await this.release.promise;this.completed=true;return{content:'owner teardown completed',is_error:false};}
}
test('cancellation_before_dispatch_does_not_construct_an_inner_operation',async()=>{
 const owner=new OwnedTool(false),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone());
 await cancellation.cancel();await assert.rejects(wrapper.authorizeAndExecute(call('write')),isCanceled);assert.equal(owner.constructed,0);
});
test('cancellation_keeps_polling_started_owner_until_its_result_is_known',async()=>{
 const owner=new OwnedTool(false),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone());
 const execution=wrapper.authorizeAndExecute(call('write'));await owner.entered.promise;await cancellation.cancel();let done=false;void execution.then(()=>{done=true;});await nextTurn();
 assert.equal(done,false);assert.equal(owner.completed,false);owner.release.resolve();assert.equal((await execution).content,'owner teardown completed');assert.equal(owner.completed,true);
});
class PendingApproval extends ToolExecutor{
 readonly owner=new OwnedTool(false);
 override validate(value:ToolCall){this.owner.validate();}
 override authorizeAndExecute(){return this.owner.authorizeAndExecute();}
 override async cancelPending(){this.owner.release.resolve();}
}
test('cancellation_notifies_pending_approval_then_waits_for_its_owner_result',{timeout:2000},async()=>{
 const owner=new PendingApproval(),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone());
 const execution=wrapper.authorizeAndExecute(call('write'));await owner.owner.entered.promise;await cancellation.cancel();
 assert.equal((await execution).content,'owner teardown completed');assert.equal(owner.owner.completed,true);
});
test('ready_tool_result_wins_over_simultaneously_ready_cancellation',async()=>{
 const owner=new OwnedTool(true),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone());
 const execution=wrapper.authorizeAndExecute(call('read'));await owner.entered.promise;owner.release.resolve();await cancellation.cancel();assert.equal((await execution).content,'owner teardown completed');
});
class FinalizationOwner extends ToolExecutor{
 released=0;committed=0;canceled=0;
 constructor(readonly name:string,private offer:boolean){super();}
 override async cancelPending(){this.canceled++;}
 override supportsParallel(value:ToolCall){return value.name===this.name&&this.name==='read';}
 override cancellationSafeToDrop(value:ToolCall){return this.supportsParallel(value);}
 override async finalizationCall(){const offer=this.offer;this.offer=false;return offer?call(this.name):null;}
 override async releaseForFinalization(){this.released++;return true;}
 override validate(value:ToolCall){if(value.name!==this.name)throw new RunError('ToolRejected');}
 override async authorizeAndExecute(){return{content:'done',is_error:false};}
 override async resultCommitted(){this.committed++;}
}
test('composed_registry_cancellation_chain_reaches_finalization_owner_and_all_releases',async()=>{
 const primary=new FinalizationOwner('read',false),fallback=new FinalizationOwner('deliver',true),definition=(name:string):ToolDefinition=>({namespace:null,name,description:name,parameters:{type:'object'}});
 const composed=new ComposedToolExecutor(primary,[definition('read')],fallback,[definition('deliver')]),registry=ToolRegistry.fromRegistrations([ToolRegistration.new([definition('read'),definition('deliver')],composed)]),cancellation=new AgentCancellation(),wrapper=new CancellableTools(registry,cancellation.clone());
 assert.equal(wrapper.supportsParallel(call('read')),true);assert.equal(wrapper.cancellationSafeToDrop(call('read')),true);assert.equal(wrapper.supportsParallel(call('deliver')),false);assert.equal(wrapper.cancellationSafeToDrop(call('unknown')),false);
 const finalization=await wrapper.finalizationCall();assert.equal(finalization?.name,'deliver');assert.ok(finalization);await wrapper.authorizeAndExecute(finalization);await cancellation.cancel();await wrapper.cancelPending(call('deliver'));assert.equal(fallback.canceled,1);assert.equal(primary.canceled,0);
 assert.equal(await wrapper.releaseForFinalization(),true);await wrapper.resultCommitted(finalization);assert.equal(primary.released,1);assert.equal(fallback.released,1);assert.equal(fallback.committed,1);
});
// Additional Node-specific real-resource assertion for original tests.rs::cancellation_drops_explicitly_drop_safe_tool_and_prevents_later_execution.
test('drop-safe cancellation closes and joins the actual read owner',{timeout:2000},async()=>{
 const stream=new PassThrough(),closed=once(stream,'close'),cleanup=deferred<void>(),entered=deferred<void>();let drops=0;
 class Reader extends ToolExecutor{
  override cancellationSafeToDrop(){return true;}
  override validate(){}
  override async authorizeAndExecute(_call:ToolCall,signal?:AbortSignal):Promise<ToolOutput>{assert.ok(signal);const abort=()=>stream.destroy();signal.addEventListener('abort',abort,{once:true});entered.resolve();try{await closed;await cleanup.promise;throw RunError.fromModel(new ModelError('Canceled'));}finally{signal.removeEventListener('abort',abort);drops++;}}
 }
 const cancellation=new AgentCancellation(),wrapper=new CancellableTools(new Reader(),cancellation.clone()),execution=wrapper.authorizeAndExecute(call('read'));await entered.promise;await cancellation.cancel();await closed;let finished=false;void execution.then(()=>{finished=true;},()=>{finished=true;});await nextTurn();assert.equal(stream.destroyed,true);assert.equal(finished,false);assert.equal(drops,0);cleanup.resolve();await assert.rejects(execution,isCanceled);assert.equal(drops,1);assert.throws(()=>wrapper.validate(call('read')),isCanceled);
});
