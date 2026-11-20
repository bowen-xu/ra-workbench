/** Entire native_compaction.rs Fixture/NoTools/HeldValidation/ValidationGuard/HeldCandidate helpers. */
import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {join} from 'node:path';import type {TestContext} from 'node:test';
import {ConversationId} from '@research-assistant/agent-core/conversation';import type {SubmissionRecord,ContextText} from '@research-assistant/agent-core/submission';import {ModelTransport,ModelError,type ModelRequest} from '@research-assistant/agent-core/model';import {RunError,ToolExecutor} from '@research-assistant/agent-core/runner';import {OwnedToolRegistration} from '@research-assistant/agent-core/tool-registry';import {CompactionStrategy,type CompactionRequest,type CompactionOutput} from '@research-assistant/agent-core/context/compaction-strategy';import type {ContextCheckpoint} from '@research-assistant/agent-core/context/checkpoint';
import {AgentExecution} from '../../../../src/agent/execution.mts';import {SqliteSubmissionStore} from '../../../../src/agent/repository/submissions.mts';import {SqliteResponsesState} from '../../../../src/agent/repository/responses-state.mts';import {AgentSessionService} from '../../../../src/agent/service.mts';import {AppStore} from '../../../../src/storage/app-store.mts';import {ResponsesV2CompactionStrategy} from '../../../../src/agent/model/responses-compaction.mts';import type {ResponsesTransport} from '../../../../src/agent/model/responses-transport.mts';
import {openFixtureConnection as openDatabase} from '../sqlite-fixture-owner.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';import {temporary,cleanup} from './native-lifecycle-fixture.mts';import {Notify} from '../cancellation-source-child-original/notify.mts';import {transport,request} from './responses-fixture.mts';
export {AgentExecution,SqliteSubmissionStore,AgentSessionService,AppStore,ConversationId,Notify};
export class NoTools extends ToolExecutor{validate(){throw new RunError('ToolRejected');}async authorizeAndExecute():Promise<never>{throw new RunError('ToolRejected');}}
export class NativeFixture implements AsyncDisposable{
 private disposal:Promise<void>|undefined;
 constructor(readonly root:string,public app:AppStore,readonly service:AgentSessionService,readonly store:SqliteSubmissionStore,public id:string){}
 [Symbol.asyncDispose]():Promise<void>{return this.disposal??=this.dispose();}
 private async dispose():Promise<void>{
  const failures:unknown[]=[];
  try{await this.service.shutdown();}catch(cause){failures.push(cause);}
  try{await this.app.sharedAgentConnection().close();}catch(cause){failures.push(cause);}
  if(failures.length>1)throw new AggregateError(failures,'AGENT_NATIVE_FIXTURE_CLOSE_FAILED');
  if(failures.length===1)throw failures[0];
 }
 static async create(t:TestContext){const root=temporary(t),db=await openDatabase();await migrate(db);const app=await AppStore.forTest(db,join(root,'objects')),service=await AgentSessionService.fromAppStore(app),id=randomUUID();await service.create(ConversationId.fromUuid(id));const store=new SqliteSubmissionStore(app.sharedAgentConnection());const fixture=new NativeFixture(root,app,service,store,id);cleanup(t,()=>fixture[Symbol.asyncDispose]());return fixture;}
 record(text:string){return this.recordWithContext(text,[]);}
 recordWithContext(text:string,context:readonly ContextText[]){return this.store.put(this.id,randomUUID(),{remoteCompactionV2:null,userInput:[],skillInstructions:[],instructions:[],instructionConfigs:[],skills:[],text,model:request().model,reasoningEffort:null,serviceTier:null,context});}
 transport(record:SubmissionRecord,url:string){const state=new SqliteResponsesState(this.app.sharedAgentConnection(),{conversation_id:this.id,turn_id:record.turn_id,context_snapshot_id:record.context_snapshot_id,model:structuredClone(record.input.model)},100000);return transport(url,state);}
 execution(record:SubmissionRecord,transport:ResponsesTransport){const strategy=new ResponsesV2CompactionStrategy(transport,{model:structuredClone(record.input.model),strategy_id:'fixture.v2',state_schema:1,kind:'remote_opaque'});const execution=new AgentExecution({stopHooks:null,compactionHooks:null,model:structuredClone(record.input.model),transport,compactionStrategy:strategy,hostTools:new OwnedToolRegistration([],new NoTools()),systemInstructions:'current research authority',maxOutputTokens:128,maxInputBytes:100000n,limits:{model_calls:3n,tool_calls:3n,output_bytes:10000n,tool_output_bytes:10000n,response:{textBytes:10000n,argumentBytes:10000n,toolCalls:3n}}});return execution;}
 async start(record:SubmissionRecord,execution:AgentExecution,compact:boolean){const result=compact?await execution.startCompaction(this.service,this.store,ConversationId.fromUuid(this.id),record.request_id,null):await execution.start(this.service,this.store,ConversationId.fromUuid(this.id),record.request_id);assert.equal(result.kind,'Started','new task expected');if(result.kind!=='Started')assert.fail('new task expected');return result.owned;}
}
export interface Dropped{value:boolean}
export class ValidationGuard implements Disposable{constructor(readonly dropped:Dropped){}[Symbol.dispose](){this.dropped.value=true;}}
export class HeldValidation extends ModelTransport{
 readonly entered=new Notify();readonly dropped:Dropped={value:false};constructor(readonly inner:ResponsesTransport){super();}
 capabilities(){return this.inner.capabilities();}override supportsCompactionKind(kind:Parameters<ModelTransport['supportsCompactionKind']>[0]){return this.inner.supportsCompactionKind(kind);}start(request:ModelRequest,signal?:AbortSignal){return this.inner.start(request,signal);}
 override async validateCompactionWindow(_saved:ContextCheckpoint,_request:ModelRequest,signal?:AbortSignal){using guard=new ValidationGuard(this.dropped);this.entered.notifyOne();await new Promise<never>((_resolve,reject)=>{if(signal?.aborted){reject(new ModelError('Canceled'));return;}signal?.addEventListener('abort',()=>reject(new ModelError('Canceled')),{once:true});});}
}
export class HeldCandidate extends CompactionStrategy{
 readonly entered=new Notify();readonly release=new Notify();constructor(readonly inner:CompactionStrategy){super();}
 binding(){return this.inner.binding();}override retentionPolicy(){return this.inner.retentionPolicy();}override retainedTextPolicy(){return this.inner.retainedTextPolicy();}validateOutput(output:CompactionOutput){return this.inner.validateOutput(output);}
 async compact(request:CompactionRequest,signal?:AbortSignal){const result=await this.inner.compact(request,signal);this.entered.notifyOne();await this.release.notified(signal);return result;}
}
