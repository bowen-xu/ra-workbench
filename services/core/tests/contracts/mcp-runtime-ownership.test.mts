import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {McpRuntime} from '../../src/agent/mcp-runtime.mts';
import {ConfiguredServer} from '../../src/agent/mcp-config.mts';
import {installMcpRuntimeFromConfig,McpCommandError} from '../../src/agent/mcp-commands.mts';
import {JsonCredentialStore} from '../../src/ai/credential.mts';
import {read as readApproval} from '../../src/agent/repository/mcp-approvals.mts';
import {AgentSessionService,AgentServiceError} from '../../src/agent/service.mts';
import {McpTools} from '../../src/agent/mcp-tools.mts';
import {StdioClient} from '../../src/agent/mcp-stdio.mts';
import {call} from '../original/agent/mcp-original/fixture.mts';
import {fixture} from './context-prepare-replay-fixture.mts';
import {setupWithApp,AgentExecution,OwnedToolRegistration,Transport,Stream,response,input,conversationId} from '../original/agent/execution-original/fixture.mts';
import type {ModelRequest} from '@research-assistant/agent-core/model';

const serverScript = `import {writeFileSync} from 'node:fs';import {createInterface} from 'node:readline';
writeFileSync(process.env.MCP_TEST_PID_FILE,String(process.pid));
createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);const result=q.method==='tools/list'?{tools:[{name:'search',description:'synthetic search',inputSchema:{type:'object'}}]}:q.method==='tools/call'?{content:[{type:'text',text:'owned result'}],isError:false}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');});`;
async function server(t:TestContext,id='fixture',script=serverScript) {
  const parent=resolve('.tmp/stages-3/mcp-retained-runtime');await mkdir(parent,{recursive:true});
  const directory=await mkdtemp(join(parent,'client-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const pidFile=join(directory,'pid');
  const config=new ConfiguredServer(id,'synthetic','r1',{kind:'stdio',program:process.execPath,arguments:['--input-type=module','-e',script],directory},new Map([['MCP_TEST_PID_FILE',pidFile]]),null,true);
  return {config,async pid(){return Number(await readFile(pidFile,'utf8'));}};
}
function alive(pid:number){assert.doesNotThrow(()=>process.kill(pid,0));}
function reaped(pid:number){assert.throws(()=>process.kill(pid,0),(cause:unknown)=>(cause as NodeJS.ErrnoException).code==='ESRCH');}
function gate(){let open!:()=>void;const promise=new Promise<void>(resolve=>{open=resolve;});return {promise,open};}

test('installed replacement and clear retain frozen scoped and namespaced clients until their last owner',async t=>{
  const first=await server(t,'first'),second=await server(t,'second');
  await using runtime=await McpRuntime.build([first.config],new Set(['first']),2000);
  await using replacement=await McpRuntime.build([second.config],new Set(['second']),2000);
  const app=await fixture(t),sessions=await AgentSessionService.fromAppStore(app.store);
  await sessions.installMcpRuntime(runtime);await runtime[Symbol.asyncDispose]();
  await using read=await sessions.mcpRuntime();assert.ok(read);
  await using scoped=read.scoped(new Set(['first']));await using namespaced=scoped.namespacedView();
  await using denied=read.scoped(new Set());
  await sessions.installMcpRuntime(replacement);await replacement[Symbol.asyncDispose]();
  await sessions.clearMcpRuntime();assert.equal(await sessions.mcpRuntime(),null);
  const pid=await first.pid();alive(pid);reaped(await second.pid());
  assert.throws(()=>denied.validate(call('first__search')));
  await denied[Symbol.asyncDispose]();await read[Symbol.asyncDispose]();
  assert.match((await scoped.authorizeAndExecute(call('first__search'))).content,/owned result/);
  await scoped[Symbol.asyncDispose]();alive(pid);
  const definition=namespaced.definitions()[0];assert.ok(definition);
  assert.match((await namespaced.authorizeAndExecute({...call(definition.name),namespace:definition.namespace})).content,/owned result/);
  await namespaced[Symbol.asyncDispose]();reaped(pid);
  await namespaced[Symbol.asyncDispose]();
  assert.throws(()=>runtime.retain());
});

test('an in-flight tool call owns its client while all foreground runtime handles are released',async t=>{
  const fixture=await server(t);await using runtime=await McpRuntime.build([fixture.config],new Set(['fixture']),2000);const pid=await fixture.pid();
  const entered=gate(),release=gate(),original=McpTools.prototype.authorizeAndExecute;
  t.mock.method(McpTools.prototype,'authorizeAndExecute',async function(this:McpTools,...args:Parameters<McpTools['authorizeAndExecute']>){entered.open();await release.promise;return original.apply(this,args);});
  const running=runtime.authorizeAndExecute(call());
  try{await entered.promise;await runtime[Symbol.asyncDispose]();alive(pid);}finally{release.open();}
  assert.match((await running).content,/owned result/);reaped(pid);
});

test('an accepted Agent task retains MCP after its execution template and installed runtime are released',async t=>{
  const app=await fixture(t),[[sessions,submissions,,,base,id]]=await setupWithApp(app.store);
  const fixtureServer=await server(t);await using runtime=await McpRuntime.build([fixtureServer.config],new Set(['fixture']),2000);const pid=await fixtureServer.pid();
  await sessions.installMcpRuntime(runtime);const entered=gate(),release=gate();
  class GatedTransport extends Transport {
    override async start(request:ModelRequest){this.requests.push(request);if(this.requests.length===1){entered.open();await release.promise;const events=response(true).map(event=>event.kind==='toolCallStarted'?{...event,name:'fixture__search'}:event);return new Stream(events);}return new Stream(response(false));}
  }
  const transport=new GatedTransport();
  await using execution=new AgentExecution({...base,mcpOwner:runtime,transport,compactionStrategy:null,hostTools:new OwnedToolRegistration(runtime.definitions(),runtime)});
  const request='10000000-0000-4000-8000-000000000011';await submissions.put(id,request,input('v1'));
  const admission=await execution.start(sessions,submissions,conversationId(id),request);assert.equal(admission.kind,'Started');if(admission.kind!=='Started')throw new Error('expected accepted task');
  try{await entered.promise;await execution[Symbol.asyncDispose]();await runtime[Symbol.asyncDispose]();await sessions.clearMcpRuntime();alive(pid);}finally{release.open();}
  try{assert.equal(await admission.owned.task.wait(),'Completed');assert.equal(transport.requests.length,2);reaped(pid);}finally{await sessions.shutdown();}
});

test('last-owner cleanup joins all clients and caches the same physical-close failure',async t=>{
  const first=await server(t,'first'),second=await server(t,'second');const runtime=await McpRuntime.build([first.config,second.config],new Set(['first','second']),2000);
  const original=StdioClient.prototype[Symbol.asyncDispose],failure=new Error('synthetic post-close failure');let closed=0;
  const descriptor=Object.getOwnPropertyDescriptor(StdioClient.prototype,Symbol.asyncDispose);assert.ok(descriptor);
  Object.defineProperty(StdioClient.prototype,Symbol.asyncDispose,{...descriptor,value:async function(this:StdioClient){await original.call(this);closed++;if(closed===1)throw failure;}});
  try{
  let rejected:unknown;try{await runtime[Symbol.asyncDispose]();assert.fail('cleanup must report the failure');}catch(cause){rejected=cause;}
  assert.ok(rejected instanceof AggregateError);assert.deepEqual(rejected.errors,[failure]);assert.equal(closed,2);
  reaped(await first.pid());reaped(await second.pid());
  await assert.rejects(runtime[Symbol.asyncDispose](),cause=>cause===rejected);assert.equal(closed,2);
  }finally{Object.defineProperty(StdioClient.prototype,Symbol.asyncDispose,descriptor);}
});


test('discovery failure waits for every already-spawned client to be reaped',async t=>{
  const first=await server(t,'first'),invalid=await server(t,'invalid',serverScript.replace("{tools:[{name:'search',description:'synthetic search',inputSchema:{type:'object'}}]}","{tools:'invalid'}"));
  await assert.rejects(McpRuntime.build([first.config,invalid.config],new Set(['first','invalid']),2000),cause=>cause instanceof Error&&'kind'in cause&&cause.kind==='Discovery');
  reaped(await first.pid());reaped(await invalid.pid());
});


test('a physical MCP close error still drains the Agent task registry during shutdown',async t=>{
  const app=await fixture(t),sessions=await AgentSessionService.fromAppStore(app.store),f=await server(t);
  const runtime=await McpRuntime.build([f.config],new Set(['fixture']),2000);await sessions.installMcpRuntime(runtime);await runtime[Symbol.asyncDispose]();
  const original=StdioClient.prototype[Symbol.asyncDispose],descriptor=Object.getOwnPropertyDescriptor(StdioClient.prototype,Symbol.asyncDispose);assert.ok(descriptor);
  const failure=new Error('synthetic post-close failure'),shutdown=sessions.tasks().shutdown;let drained=false;
  t.mock.method(sessions.tasks(),'shutdown',async function(){await shutdown.call(sessions.tasks());drained=true;});
  Object.defineProperty(StdioClient.prototype,Symbol.asyncDispose,{...descriptor,value:async function(this:StdioClient){await original.call(this);throw failure;}});
  try{await assert.rejects(sessions.shutdown(),cause=>cause instanceof AgentServiceError&&cause.original instanceof AggregateError&&cause.original.errors[0]===failure);assert.ok(drained);reaped(await f.pid());}
  finally{Object.defineProperty(StdioClient.prototype,Symbol.asyncDispose,descriptor);}
});


for(const failStorage of [false,true])test('configured install '+(failStorage?'reaps discovery clients after real SQL approval failure':'persists approval and hands its client to the shared service'),async t=>{
  const app=await fixture(t),sessions=await AgentSessionService.fromAppStore(app.store),f=await server(t);
  const configRoot=app.store.agentConfigurationDirectory(),directory=f.config.transport.kind==='stdio'?f.config.transport.directory:'';
  const program=join(directory,'server.mjs');await writeFile(program,serverScript);
  await mkdir(join(configRoot,'agent'),{recursive:true});
  await writeFile(join(configRoot,'agent/mcp.toml'),[
    'schema_version=1','[servers.fixture]',"environment_id='synthetic'","revision='r1'",'program='+JSON.stringify(process.execPath),
    'arguments=['+JSON.stringify(program)+']','directory='+JSON.stringify(directory),'[servers.fixture.environment]','MCP_TEST_PID_FILE='+JSON.stringify(join(directory,'pid')),'',
  ].join('\n'));
  if(failStorage){const db=await app.store.connection();try{await db.raw.exec("create trigger reject_fixture_mcp_approval before insert on agent_mcp_approvals begin select raise(abort,'synthetic approval failure'); end");}finally{await db.close();}}
  const credentials=JsonCredentialStore.fromExplicitDevelopmentPath(join(directory,'unopened-credentials.json'));
  try{
    const install=installMcpRuntimeFromConfig(app.store,credentials,sessions,{approvedServerIds:['fixture']});
    if(failStorage){await assert.rejects(install,cause=>cause instanceof McpCommandError&&cause.kind==='StorageUnavailable');assert.equal(await sessions.mcpRuntime(),null);reaped(await f.pid());}
    else{assert.deepEqual(await install,{schemaVersion:1,serverIds:['fixture'],toolNames:['fixture__search']});await using read=await sessions.mcpRuntime();assert.ok(read);await sessions.clearMcpRuntime();alive(await f.pid());assert.match((await read.authorizeAndExecute(call())).content,/owned result/);await read[Symbol.asyncDispose]();reaped(await f.pid());}
    const db=await app.store.connection();try{assert.deepEqual(await readApproval(db.raw,'fixture'),failStorage?null:{server_id:'fixture',environment_id:'synthetic',revision:'r1'});}finally{await db.close();}
  }finally{await sessions.shutdown();}
});
