// Original mcp_commands.rs all six tests, exact host configuration and real storage fixture.
import test from 'node:test';import assert from 'node:assert/strict';import {mkdirSync,writeFileSync,realpathSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';import {JsonCredentialStore} from '../../../../src/ai/credential.mts';import {AppStore} from '../../../../src/storage/index.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import {AgentSessionService} from '../../../../src/agent/service.mts';import {read} from '../../../../src/agent/repository/mcp-approvals.mts';
import {credentialIsConfigured,selectApprovedServers,approvalMatchesServer,runtimeIsStale,installMcpRuntimeFromConfig} from '../../../../src/agent/mcp-commands.mts';import {ConfiguredServer} from '../../../../src/agent/mcp-config.mts';import {temporary} from '../process-original/fixture.mts';import {errorKind,discoveryScript} from './fixture.mts';
const server=(id:string,enabled:boolean)=>new ConfiguredServer(id,'test','r1',{kind:'stdio',program:'/bin/sh',arguments:[],directory:tmpdir()},new Map(),null,enabled);
test('no_handle_means_no_credentials_are_required',async t=>{const store=JsonCredentialStore.fromExplicitDevelopmentPath(join(temporary(t),'credentials.json'));assert.ok(await credentialIsConfigured(store,null));assert.ok(!await credentialIsConfigured(store,'mcp:missing'));});
test('rejects_unknown_or_disabled_approved_servers',()=>{assert.throws(()=>selectApprovedServers([server('known',true)],new Set(['missing'])),errorKind('ConfigurationInvalid'));assert.throws(()=>selectApprovedServers([server('known',false)],new Set(['known'])),errorKind('ConfigurationInvalid'));});
test('returns_only_configured_servers_in_stable_order',()=>{const selected=selectApprovedServers([server('zeta',true),server('alpha',true)],new Set(['zeta','alpha']));assert.deepEqual(selected.map(s=>s.serverId),['alpha','zeta']);});
test('disabled_server_receipt_is_not_reported_as_approved',()=>{assert.ok(!approvalMatchesServer(server('known',false),{server_id:'known',environment_id:'test',revision:'r1'}));});
test('runtime_refresh_is_required_only_for_an_installed_identity_mismatch',()=>{const active=[['known','test','r2']] as const;assert.ok(!runtimeIsStale(null,active));assert.ok(!runtimeIsStale(active,active));assert.ok(runtimeIsStale([['known','test','r1']],active));});
test('installs_app_configured_runtime_into_shared_session_service',async t=>{
  const dataRoot=realpathSync(temporary(t)),database=await openFixtureConnection();await migrate(database);
  const store=await AppStore.forTest(database,join(dataRoot,'objects')),configurationRoot=store.agentConfigurationDirectory();
  mkdirSync(join(configurationRoot,'agent'),{recursive:true});
  const serverScript=join(dataRoot,'mcp-fixture.sh');writeFileSync(serverScript,discoveryScript+'\n');
  writeFileSync(join(configurationRoot,'agent/mcp.toml'),`schema_version=1\n[servers.literature]\nenvironment_id='project'\nrevision='r1'\nprogram='/bin/sh'\narguments=['${serverScript}']\ndirectory='${dataRoot}'\n`);
  const credentials=JsonCredentialStore.fromExplicitDevelopmentPath(join(dataRoot,'credentials.json')),sessions=await AgentSessionService.fromAppStore(store);
  try{
    const response=await installMcpRuntimeFromConfig(store,credentials,sessions,{approvedServerIds:['literature']});
    assert.deepEqual(response.serverIds,['literature']);assert.deepEqual(response.toolNames,['literature__search']);
    await using runtime=await sessions.mcpRuntime();assert.ok(runtime);assert.equal(runtime.definitions().length,1);
    assert.deepEqual(runtime.identities(),[['literature','project','r1']]);
    const guard=await store.connection();try{assert.deepEqual(await read(guard.raw,'literature'),{server_id:'literature',environment_id:'project',revision:'r1'});}finally{await guard.close();}
  }finally{try{await sessions.shutdown();}finally{await store.sharedAgentConnection().close();}}
});
