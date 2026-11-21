import {record} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original child_runtime/tests.rs + child_runtime.rs inline identity regression, complete source only.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {join} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,realpathSync} from 'node:fs';import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {withCallBudget} from '@research-assistant/agent-core/runner';
import {ConfiguredServer} from '../../../../src/agent/mcp-config.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';import {AppStore} from '../../../../src/storage/index.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';import {SqliteConversationCatalog} from '../../../../src/agent/repository/catalog.mts';
import {SqliteSubmissionStore} from '../../../../src/agent/repository/submissions.mts';import * as subtasks from '../../../../src/agent/repository/subtasks.mts';
import {executionProfile,AgentExecutionMode} from '../../../../src/agent/execution-profile.mts';import {validateChild} from '@research-assistant/agent-core/subtasks';
import {runtimeIdentitiesMatch,resolveParentBounds,boundedSpecs,persistRunning,prepareResume,trackStarted,TrackingFailure,mcpRuntimeForConversation} from '../../../../src/agent/child-runtime.mts';
import {McpRuntime} from '../../../../src/agent/mcp-runtime.mts';import {readFromRoot} from '../../../../src/agent/mcp-config.mts';
import {upsert} from '../../../../src/agent/repository/mcp-approvals.mts';import {temporary,timeout} from '../process-original/fixture.mts';import {Notify} from './notify.mts';
const fixture=async(root:string)=>{const sql=await openFixtureConnection();await migrate(sql);return AppStore.forTest(sql,join(root,'objects'));};
const uuid=(n:number)=>`00000000-0000-0000-0000-${n.toString(16).padStart(12,'0')}`;
test('failed_lineage_requests_cancel_but_keeps_started_child_owned_until_completion',async t=>{
  const store=(await fixture(temporary(t))),sessions=(await AgentSessionService.fromAppStore(store)),child=randomUUID(),ready=new Notify(),cancel=new Notify(),release=new Notify();
  const owned=sessions.startOwnedTurn(child,async(_turn,signal)=>{ready.notifyOne();await signal.cancelled();cancel.notifyOne();await release.notified();});const turn=owned.turn_id,receipt=owned.task;
  await ready.notified();assert.throws(()=>trackStarted(store,sessions,randomUUID(),child,owned));await timeout(5000,cancel.notified());assert.ok(sessions.tasks().hasActive(child));
  const failure=new TrackingFailure(child,randomUUID(),turn,randomUUID()),parent=randomUUID(),parentTurn=randomUUID(),parentContext=randomUUID();const result=failure.toolError(child,parent,parentTurn,parentContext);
  assert.equal(result.code,'ToolOutcomeUnknownDiagnostic');const detail=must(result.diagnostic).toValue();assert.equal(record(must(detail)).code,'CHILD_TRACKING_UNCONFIRMED');assert.equal(record(must(detail)).conversationId,parent);assert.equal(record(must(detail)).turnId,parentTurn);assert.equal(record(must(detail)).contextSnapshotId,parentContext);assert.equal(record(must(detail)).childConversationId,child);assert.equal(record(must(detail)).childTurnId,turn);assert.equal(record(must(detail)).childContextSnapshotId,failure.contextSnapshotId);assert.equal(record(must(detail)).requestId,failure.requestId);
  assert.equal(failure.toolError(randomUUID(),parent,parentTurn,parentContext).code,'ToolOutcomeUnknown');release.notifyOne();await timeout(5000,receipt.wait());
});
test('ordinary_root_without_call_caps_still_delegates_a_finite_allowance',async t=>{
  const store=(await fixture(temporary(t))),profile=executionProfile({providerId:'openai',modelId:'gpt-5.6-terra',revision:null},AgentExecutionMode.ChatGptDefault),parent=randomUUID(),snapshot=randomUUID();
  for(const [limits,expected] of [[profile.limits,[16n,64n]],[withCallBudget(profile.limits,2n,3n),[2n,3n]]] as const){const bounds=await resolveParentBounds(store,parent,snapshot,limits);assert.deepEqual([bounds.model_calls,bounds.tool_calls],expected);assert.equal(bounds.depth,0);}
});
test('bounded_specs_preserve_frozen_scope_and_narrow_budgets',()=>{
  const parent=uuid(1),child=uuid(2),parentContext=uuid(3),childContext=uuid(4);const [parentSpec,childSpec]=boundedSpecs({parent_conversation_id:parent,child_conversation_id:child,parent_context_snapshot_id:parentContext,child_context_snapshot_id:childContext,parent_depth:0,parent_model_calls:4n,parent_tool_calls:6n,child_model_calls:9n,child_tool_calls:2n,parent_approved_servers:new Set(['literature']),child_approved_servers:new Set()});
  assert.equal(parentSpec.child_context_snapshot_id,parentContext);assert.equal(childSpec.parent_conversation_id,parent);assert.equal(childSpec.child_conversation_id,child);assert.equal(childSpec.parent_context_snapshot_id,parentContext);assert.equal(childSpec.child_context_snapshot_id,childContext);assert.equal(childSpec.model_calls,4n);assert.deepEqual(parentSpec.approved_servers,new Set(['literature']));assert.equal(childSpec.approved_servers.size,0);assert.equal(childSpec.tool_calls,2n);validateChild(parentSpec,childSpec);
});
test('prepare_resume_requires_matching_parent_binding_and_frozen_submission',async t=>{
  const root=temporary(t),sql=await openFixtureConnection();await migrate(sql);await sql.run("insert into note_pages(id,title,created_at,updated_at) values(?,'Fixture','now','now')",['note']);
  const store=(await AppStore.forTest(sql,join(root,'objects'))),catalog=SqliteConversationCatalog.fromAppStore(store),parent=randomUUID(),child=randomUUID(),binding={kind:'note',resourceId:'note'} as const;
  await catalog.createBoundLegacyForTests(parent,binding);await catalog.createBoundLegacyForTests(child,binding);const requestId=randomUUID();
  const submission=await SqliteSubmissionStore.forApp(store).put(child,requestId,{remoteCompactionV2:null,userInput:[],skillInstructions:[],text:'resume fixture',model:{providerId:'fixture',modelId:'model',revision:null},reasoningEffort:null,serviceTier:null,context:[],instructions:[],instructionConfigs:[],skills:[]});
  await persistRunning(store,{parent_conversation_id:parent,child_conversation_id:child,parent_context_snapshot_id:randomUUID(),child_context_snapshot_id:submission.context_snapshot_id,depth:1,model_calls:1n,tool_calls:1n,approved_servers:new Set()});
  const guard=await store.connection();try{await subtasks.recoverOnStartup(guard.raw);}finally{await guard.close();}
  const resumed=await prepareResume(store,catalog,parent,child,binding);assert.equal(resumed[0].child_context_snapshot_id,submission.context_snapshot_id);assert.equal(resumed[1].request_id,requestId);
  await assert.rejects(prepareResume(store,catalog,randomUUID(),child,binding));await assert.rejects(prepareResume(store,catalog,parent,child,{kind:'readingNote',resourceId:'note'}));
});
test('recovered_child_scope_reuses_runtime_without_global_expansion',{skip:process.platform==='win32'},async t=>{
  const root=realpathSync(temporary(t)),store=(await fixture(root));const script=`while IFS= read line; do case "$line" in *initialize*) printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;; *tools/list*) printf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","description":"search","inputSchema":{"type":"object"}}]}}' ;; esac; done`;
  const configRoot=join(store.agentConfigurationDirectory(),'agent');mkdirSync(configRoot,{recursive:true});writeFileSync(join(configRoot,'mcp.toml'),`schema_version=1\n[servers.literature]\nenvironment_id='test'\nrevision='r1'\nprogram='/bin/sh'\ndirectory='${root}'\n`);
  const guard=await store.connection();try{await upsert(guard.raw,{server_id:'literature',environment_id:'test',revision:'r1'});}finally{await guard.close();}
  assert.ok(await readFromRoot(store.agentConfigurationDirectory()));const sessions=(await AgentSessionService.fromAppStore(store)),runtime=await McpRuntime.build([new ConfiguredServer('literature','test','r1',{kind:'stdio',program:'/bin/sh',arguments:['-c',script],directory:root},new Map(),null,true)],new Set(['literature']),2000);
  await sessions.installMcpRuntime(runtime);const parent=randomUUID(),child=randomUUID(),context=randomUUID();await persistRunning(store,{parent_conversation_id:parent,child_conversation_id:child,parent_context_snapshot_id:context,child_context_snapshot_id:context,depth:1,model_calls:1n,tool_calls:1n,approved_servers:new Set(['literature'])});
  const scoped=await mcpRuntimeForConversation(store,sessions,child);assert.ok(scoped);assert.equal(scoped.definitions().length,1);assert.deepEqual(scoped.approvedServers(),new Set(['literature']));
  const file=join(configRoot,'mcp.toml');writeFileSync(file,readFileSync(file,'utf8').replace("revision='r1'","revision='r2'"));assert.equal(await mcpRuntimeForConversation(store,sessions,child),null);assert.equal(await sessions.mcpRuntime(),null);
});
test('identity_comparison_is_order_independent_and_revision_bound',()=>{
  const installed:[string,string,string][]=[['zeta','env','r2'],['alpha','env','r1']],same:[string,string,string][]=[['alpha','env','r1'],['zeta','env','r2']],stale:[string,string,string][]=[['alpha','env','r0']];assert.ok(runtimeIdentitiesMatch(installed,same));assert.ok(!runtimeIdentitiesMatch(installed,stale));
});
