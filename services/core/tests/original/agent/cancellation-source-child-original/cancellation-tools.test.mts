// Original cancellation/tools_tests.rs: all five ownership, ordering and registry-chain cases.
import test from 'node:test';import assert from 'node:assert/strict';
import {ToolExecutor,RunError,type ToolOutput} from '@research-assistant/agent-core/runner';import type {ToolCall,ToolDefinition} from '@research-assistant/agent-core/model';
import {ToolRegistry,ToolRegistration} from '@research-assistant/agent-core/tool-registry';
import {ComposedToolExecutor} from '../../../../src/agent/composed-tools.mts';import {AgentCancellation,CancellableTools} from '../../../../src/agent/cancellation.mts';
import {Notify,call,assertPending,canceledRun,timeout} from './cancellation-fixture.mts';
class OwnedTool extends ToolExecutor{
  readonly entered=new Notify();readonly release=new Notify();constructed=0;completed=false;constructor(readonly safeToDrop:boolean){super();}
  override cancellationSafeToDrop(){return this.safeToDrop;}validate(_call:ToolCall){}
  async authorizeAndExecute(_call:ToolCall):Promise<ToolOutput>{this.constructed++;this.entered.notifyOne();await this.release.notified();this.completed=true;return{content:'owner teardown completed',is_error:false};}
}
test('cancellation_before_dispatch_does_not_construct_an_inner_operation',async()=>{const owner=new OwnedTool(false),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone());
  // Rust's returned future is lazy until its first poll.
  const future=()=>wrapper.authorizeAndExecute(call('write','owned-call'));await cancellation.cancel();await assert.rejects(future(),canceledRun);assert.equal(owner.constructed,0);
});
test('cancellation_keeps_polling_started_owner_until_its_result_is_known',async()=>{const owner=new OwnedTool(false),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone()),execution=wrapper.authorizeAndExecute(call('write','owned-call'));await owner.entered.notified();await cancellation.cancel();await assertPending(execution);assert.ok(!owner.completed);owner.release.notifyOne();assert.equal((await execution).content,'owner teardown completed');assert.ok(owner.completed);});
class PendingApproval extends ToolExecutor{
  constructor(readonly inner:OwnedTool){super();}validate(value:ToolCall){return this.inner.validate(value);}authorizeAndExecute(value:ToolCall){return this.inner.authorizeAndExecute(value);}
  override async cancelPending(_value:ToolCall){this.inner.release.notifyOne();}
}
test('cancellation_notifies_pending_approval_then_waits_for_its_owner_result',async()=>{const owner=new PendingApproval(new OwnedTool(false)),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone()),execution=wrapper.authorizeAndExecute(call('write','owned-call'));await owner.inner.entered.notified();await cancellation.cancel();assert.equal((await timeout(2000,execution)).content,'owner teardown completed');assert.ok(owner.inner.completed);});
test('ready_tool_result_wins_over_simultaneously_ready_cancellation',async()=>{const owner=new OwnedTool(true),cancellation=new AgentCancellation(),wrapper=new CancellableTools(owner,cancellation.clone()),execution=wrapper.authorizeAndExecute(call('read','owned-call'));await owner.entered.notified();owner.release.notifyOne();await cancellation.cancel();assert.equal((await execution).content,'owner teardown completed');});
class FinalizationOwner extends ToolExecutor{
  released=0;committed=0;canceled=0;constructor(readonly name:string,private offer:boolean){super();}
  override async cancelPending(_call:ToolCall){this.canceled++;}override supportsParallel(value:ToolCall){return value.name===this.name&&this.name==='read';}override cancellationSafeToDrop(value:ToolCall){return this.supportsParallel(value);}
  override async finalizationCall(){const offer=this.offer;this.offer=false;return offer?call(this.name,'owned-call'):null;}override async releaseForFinalization(){this.released++;return true;}
  validate(value:ToolCall){if(value.name!==this.name)throw new RunError('ToolRejected');}async authorizeAndExecute(_value:ToolCall):Promise<ToolOutput>{return{content:'done',is_error:false};}override async resultCommitted(_value:ToolCall){this.committed++;}
}
test('composed_registry_cancellation_chain_reaches_finalization_owner_and_all_releases',async()=>{
  const primary=new FinalizationOwner('read',false),fallback=new FinalizationOwner('deliver',true),definition=(name:string):ToolDefinition=>({namespace:null,name,description:name,parameters:{type:'object'}});
  const composed=new ComposedToolExecutor(primary,[definition('read')],fallback,[definition('deliver')]),registry=ToolRegistry.fromRegistrations([new ToolRegistration([definition('read'),definition('deliver')],composed)]),cancellation=new AgentCancellation(),wrapper=new CancellableTools(registry,cancellation.clone());
  assert.ok(wrapper.supportsParallel(call('read')));assert.ok(wrapper.cancellationSafeToDrop(call('read')));assert.ok(!wrapper.supportsParallel(call('deliver')));assert.ok(!wrapper.cancellationSafeToDrop(call('unknown')));
  const finalization=await wrapper.finalizationCall();assert.ok(finalization);assert.equal(finalization.name,'deliver');await wrapper.authorizeAndExecute(finalization);await cancellation.cancel();await wrapper.cancelPending(call('deliver'));assert.equal(fallback.canceled,1);assert.equal(primary.canceled,0);
  assert.ok(await wrapper.releaseForFinalization());await wrapper.resultCommitted(finalization);assert.equal(primary.released,1);assert.equal(fallback.released,1);assert.equal(fallback.committed,1);
});
