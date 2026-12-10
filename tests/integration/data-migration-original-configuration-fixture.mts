// Original context_configuration_tests.rs fixture and SeedFixture implementation.
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {ContextConfigurationIntent,ContextConfigurationSeedIntent,seedContextConfigurationWith} from '../../services/core/src/data-interface/sql-immediate/context-configuration.mts';
import * as configuration from '../../services/core/src/agent/context-session/configuration.mts';
import {source} from '../../services/core/tests/original/workspace-resources/test-sources.mts';
// Original cfg(test) reexport of this same production producer.
import {paperGrants as testPaperGrants} from '../../services/core/src/ai/structured-generation.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {benchmarkSnapshot} from './data-migration-original-deletion-fixture.mts';
export {source};
export function changeConfiguration(original:ContextConfigurationIntent,change:Partial<{operationId:string;conversationId:string;expectedEpoch:string;expectedRevision:bigint;state:JsonValue}>){return new ContextConfigurationIntent(change.operationId??original.operationId,change.conversationId??original.conversationId,change.expectedEpoch??original.expectedEpoch,change.expectedRevision??original.expectedRevision,change.state??structuredClone(original.state));}
export class ConfigurationFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly intent:ContextConfigurationIntent){}
 static async create(){const file=await upgradeFilename('configuration.sqlite'),sql=await openFixtureConnection(file);await migrate(sql);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),conversation=randomUUID();await db.withGuard(guard=>guard.raw.run("insert into agent_conversations(id,title) values(?1,'fixture')",conversation));const intent=new ContextConfigurationIntent(randomUUID(),conversation,(await benchmarkSnapshot(db)).accepted.epoch,0n,{schemaVersion:1n,persistent:[],temporary:[]});return new ConfigurationFixture(file,sql,db,intent);}
 async internalSeed(){const run=randomUUID();await this.db.withGuard(async guard=>{const sql=guard.raw;await sql.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('seed-paper','journalArticle','Synthetic','now','now')");await sql.run("delete from structured_resources where paper_id='seed-paper' and kind in ('portrait','structuredReading')");await sql.run("insert into ai_runs (id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values(?1,'paper_overview','generating','fixture-generation','fixture-v1','test','test',1,'',?2,1,100,100,1000,'now','now')",run,'a'.repeat(64));await sql.run("insert into ai_scope_items(id,run_id,ordinal,item_kind,object_id,parent_object_id,snapshot_hash,created_at) values(?1,?2,0,'paper','seed-paper','seed-paper',?3,'now')",randomUUID(),run,'b'.repeat(64));await sql.run("insert into agent_legacy_ai_run_bindings(ai_run_id,conversation_id,request_id,task_kind) values(?1,?2,?3,'paper_overview')",run,this.intent.conversationId,randomUUID());});return new ContextConfigurationSeedIntent(randomUUID(),this.intent.conversationId,this.intent.expectedEpoch);}
 seed(intent:ContextConfigurationSeedIntent){return seedContextConfigurationWith(this.db,intent,async tx=>{const row=await tx.get('select exists(select 1 from agent_context_configurations where conversation_id=?1)',intent.conversationId);if(Number(Object.values(row!)[0])===1)return;await testPaperGrants(tx,'seed-paper',[],intent.conversationId,'structuredReading',null,source());});}
 current(){return this.db.withGuard(guard=>configuration.readIn(guard.raw,this.intent.conversationId));}
 save(intent=this.intent){return this.db.saveContextConfiguration(intent,source());}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await openFixtureConnection(this.file);await migrate(sql);return new ConfigurationFixture(this.file,sql,await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite')),this.intent);}
}
