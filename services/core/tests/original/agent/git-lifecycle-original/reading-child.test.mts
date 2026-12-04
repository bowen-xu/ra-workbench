import {sqlInteger,must} from '../model-contracts-original/fixture.mts';
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
// Original reading_child_commands_tests.rs complete real storage/parent admission fixture and one regression.
// Four reading session commands — spawning and resuming a child, the sources of a turn, and the legacy
// reading-history migration — keep their names, requests and declared errors in the frozen command table
// (plan 5.18, third step, fifth item); no one can run them. The original case prepared a real parent
// submission and watched its child's preparation fail; these cases record what remains: through the command
// table each command answers its declared error with a store that refuses every connection, and with a real
// store in hand it creates nothing and leaves the package's tables alone.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {join} from 'node:path';
import {decodeJsonValue,encodeJsonValue,type JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../../../src/data-interface/database.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import {AppStore} from '../../../../src/storage/index.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';import {JsonCredentialStore} from '../../../../src/ai/credential.mts';import {SqliteConversationCatalog} from '../../../../src/agent/repository/catalog.mts';import {AgentSessionService} from '../../../../src/agent/service.mts';
import * as childCommands from '../../../../src/agent/reading-child-commands.mts';import * as turnSources from '../../../../src/agent/reading-sources.mts';import * as paperMigration from '../../../../src/agent/paper-migration.mts';
import {commandExecutors} from '../../../../src/app/commands/execution.mts';import {encodeCoreCommandError} from '../../../../src/app/command-errors.mts';import type {CommandContext} from '../../../../src/app/command-context.mts';
import {temporary} from '../history-control-original/fixture.mts';
type Retired='agent_spawn_paper_child'|'agent_resume_paper_child'|'agent_read_paper_turn_sources'|'agent_migrate_paper_reading_history';
const parent=randomUUID(),child=randomUUID(),turn=randomUUID(),paper='paper';
const spawnJson=()=>({parentConversationId:parent,parentTurnId:turn,paperId:paper,paperContextSnapshotId:'snapshot',expectedContextHash:'a'.repeat(64),prompt:'research',approvedServers:[]});
const sourcesJson=()=>({conversationId:parent,paperId:paper,turnId:turn});
const spawnRequest=()=>childCommands.RequestSerde.decode(encodeJsonValue(spawnJson()));
const sourcesRequest=()=>turnSources.RequestSerde.decode(encodeJsonValue(sourcesJson()));
const payloads:Record<Retired,JsonEncodeValue>={'agent_spawn_paper_child':{request:spawnJson()},'agent_resume_paper_child':{parentConversationId:parent,childConversationId:child,paperId:paper},'agent_read_paper_turn_sources':{request:sourcesJson()},'agent_migrate_paper_reading_history':{request:{paperId:paper}}};
const retiredChild=(cause:unknown)=>cause instanceof childCommands.Error&&cause.kind==='ExecutionUnavailable'&&cause.detail===null;
test('retired_reading_commands_answer_their_declared_errors_through_the_command_table',async()=>{
  // The executor hands each handler the store and its services before calling it. A store that refuses every connection shows that no handler opens one.
  const refusing={connection:()=>{throw new Error('STORE_CONNECTION_MUST_NOT_BE_OPEN');}} as unknown as AppStore;
  const context={application:{state:()=>refusing}} as unknown as CommandContext;
  for(const name of Object.keys(payloads) as Retired[]){
    const failure=await commandExecutors[name](context,encodeJsonValue(payloads[name])).then(()=>null,(cause:unknown)=>cause);
    const bytes=encodeCoreCommandError(name,failure);assert.ok(bytes!==null,name);
    if(name==='agent_migrate_paper_reading_history'){assert.ok(failure instanceof paperMigration.Error&&failure.kind==='Unavailable',name);assert.equal(decodeJsonValue(bytes),'unavailable');}
    else if(name==='agent_read_paper_turn_sources'){assert.equal(failure,'unavailable');assert.equal(decodeJsonValue(bytes),'unavailable');}
    else{assert.ok(retiredChild(failure),name);assert.deepEqual(decodeJsonValue(bytes),{code:'executionUnavailable'});}
  }
});
test('retired_reading_child_commands_create_nothing_in_a_real_store',async t=>{
  const root=temporary(t),sql=await openFixtureConnection(join(root,'data.sqlite'));await migrate(sql);
  const database=await Database.open(sql,join(root,'log')),store=await AppStore.forTestDatabase(database,join(root,'objects')),models=AgentModelResolver.fromAppStore(store,JsonCredentialStore.fromExplicitDevelopmentPath(join(root,'credentials.json'))),catalog=SqliteConversationCatalog.fromAppStore(store),sessions=await AgentSessionService.fromAppStore(store);
  const counts=async()=>{const read=await store.connection();try{const row=await read.raw.get('select (select count(*) from agent_conversations) as conversations,(select count(*) from agent_submissions) as submissions,(select count(*) from agent_child_cleanup_intents) as cleanup,(select count(*) from agent_paper_submission_scopes) as scopes,(select count(*) from paper_ai_reading_sessions) as legacySessions,(select count(*) from agent_paper_reading_history_migrations) as legacyMigrations');return [sqlInteger(must(row).conversations),sqlInteger(must(row).submissions),sqlInteger(must(row).cleanup),sqlInteger(must(row).scopes),sqlInteger(must(row).legacySessions),sqlInteger(must(row).legacyMigrations)] as const;}finally{await read.close();}};
  const before=await counts();
  await assert.rejects(childCommands.spawnPaperChildWithId(store,catalog,models,sessions,spawnRequest(),child),retiredChild);
  await assert.rejects(childCommands.resumePaperChild(store,catalog,models,sessions,parent,child,paper),retiredChild);
  await assert.rejects(turnSources.read(store,sourcesRequest()),(cause:unknown)=>cause==='unavailable');
  await assert.rejects(paperMigration.agentMigratePaperReadingHistory(store,catalog,sessions,{paperId:paper}),(cause:unknown)=>cause instanceof paperMigration.Error&&cause.kind==='Unavailable');
  assert.deepEqual(await counts(),before);
});
