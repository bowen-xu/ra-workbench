// Original cancellation/{mcp_tests,shell_tests}.rs; synthetic subprocesses only when explicitly run.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {AgentCancellation,CancellableTools} from '../../../../src/agent/cancellation.mts';import {StdioClient} from '../../../../src/agent/mcp-stdio.mts';import {Client,McpTools} from '../../../../src/agent/mcp-tools.mts';
import {ProcessRegistry,ProcessSession,ProcessRegistryError,type ProcessSpec} from '../../../../src/agent/process.mts';import {EXEC,ShellHost,ShellTools,type ShellRequest,type ExecRequest} from '../../../../src/agent/shell-tools.mts';
import type {WorkspaceIdentity} from '@research-assistant/agent-core/workspace';import type {ToolCall} from '@research-assistant/agent-core/model';import {RunError} from '@research-assistant/agent-core/runner';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {Notify,assertPending,temporary,timeout} from './cancellation-fixture.mts';import {record as object} from '../model-contracts-original/fixture.mts';
test('canceling_mcp_with_backpressured_stdin_waits_for_its_configured_owner_deadline',async()=>{
  const client=await StdioClient.spawn({program:'/bin/sh',arguments:['-c','kill -STOP $$'],directory:process.env.TMPDIR??'/tmp',environment:new Map()}),tools=new McpTools('fixture','r1',new Client('stdio',client),[{name:'search',description:'',inputSchema:{type:'object'}}],true,100),cancellation=new AgentCancellation(),wrapper=new CancellableTools(tools,cancellation.clone());
  const value:ToolCall={namespace:null,rawArgumentsJson:null,callId:'mcp-blocked-send',name:'fixture__search',arguments:{text:'x'.repeat(1024*1024)}};assert.ok(!wrapper.cancellationSafeToDrop(value));const execution=wrapper.authorizeAndExecute(value);await assertPending(execution);await cancellation.cancel();
  await assert.rejects(timeout(2000,execution),error=>error instanceof RunError&&error.code==='ToolOutcomeUnknown');await assert.rejects(tools.authorizeAndExecute(value),error=>error instanceof RunError&&error.code==='ToolUnavailable');
});
class Host extends ShellHost{
  readonly launched=new Notify();process:string|null=null;constructor(readonly root:string){super();}async authorize(_scope:WorkspaceIdentity,_request:ShellRequest){}
  async launch(registry:ProcessRegistry,scope:WorkspaceIdentity,_request:ExecRequest){let processId:string;try{processId=await registry.start(scope,()=>ProcessSession.spawn({program:'/bin/cat',arguments:[],directory:this.root,environment:new Map()},{retainedBytes:128,executionTimeout:10000,drainTimeout:2000}));}catch{throw new RunError('EventSink');}
    this.process=processId;this.launched.notifyOne();return processId;}
}
test('canceled_wrapper_joins_shell_owner_and_retains_result_until_acknowledged',async t=>{
  const root=temporary(t),registry=new ProcessRegistry(),scope={conversation_id:randomUUID(),turn_id:randomUUID(),lease_id:randomUUID(),environment_id:'test'},host=new Host(root),tools=new ShellTools(registry,scope,host),cancellation=new AgentCancellation(),wrapper=new CancellableTools(tools,cancellation.clone());
  const value:ToolCall={namespace:null,rawArgumentsJson:null,callId:'shell',name:EXEC,arguments:{command:'synthetic stdin wait',yield_ms:5000n}};assert.ok(!wrapper.supportsParallel(value));assert.ok(!wrapper.cancellationSafeToDrop(value));registry.beginTurn(scope.conversation_id,scope.turn_id);const execution=wrapper.authorizeAndExecute(value);await host.launched.notified();
  registry.stopTurn(scope.conversation_id,scope.turn_id);await cancellation.cancel();const output=await timeout(4000,execution),result=object(decodeJsonValue(Buffer.from(output.content)));assert.equal(result.state,'cancelled');const processId=host.process;assert.ok(processId);
  assert.equal((await registry.poll(scope,processId,0)).kind,'finished');await wrapper.resultCommitted(value);await assert.rejects(async()=>registry.poll(scope,processId,0),error=>error instanceof ProcessRegistryError&&error.kind==='NotFound');await registry.finishTurn(scope.conversation_id,scope.turn_id);
});
