/** Complete original deployed212 frozen-submission/213 helper bodies. */
import assert from'node:assert/strict';import{createHash}from'node:crypto';
import type{SubmissionInput,SubmissionRecord}from'@research-assistant/agent-core/submission';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import*as submissions from'../../../services/core/src/agent/repository/submissions.mts';import{readCompactionRevisionIn}from'../../../services/core/src/agent/workspace-submission.mts';
import{MIGRATIONS}from'../../../services/core/src/storage/migrations.mts';
import{deployedWith,type Deployed,latest,checksums,sqlReceipt,assertUpgraded}from'./rollback-upgrade-fixture.mts';import{uuid,rows,preserved,assertPreserved,assertHistory,hidden}from'./rollback-fixture.mts';import{scalar,rows as sqlRows}from'./reasoning-fixture.mts';import{assertRecord}from'./queued-start-fixture.mts';
export function legacyInput():SubmissionInput{return{
 remoteCompactionV2:null,text:'/compact',userInput:[],skillInstructions:[],model:{providerId:'synthetic-migration',modelId:'original-frozen-model',revision:'v1'},reasoningEffort:null,serviceTier:null,
 context:[{sourceId:'legacy-note',kind:'note',resourceId:'rollback-search-note',revision:'saved-before-213',anchor:'legacy-note:1',text:'Frozen synthetic source before migration'}],instructions:[],instructionConfigs:[],skills:[],
};}
export function submissionRows(sql:Connection,id:string):Promise<string[]>{return rows(sql,'select json_array(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json,created_at)\n         from agent_submissions where conversation_id=?1 order by request_id',id);}
export async function fixture():Promise<{fixture:Deployed;original:SubmissionRecord;stored:string[]}>{
 let record:SubmissionRecord|null=null;const deployed=await deployedWith(212,async(database,conversation)=>{await database.withGuard(async guard=>{const sql=guard.raw;await sql.exec('begin');try{record=await submissions.insertIn(sql,conversation,uuid(777),legacyInput());await sql.exec('commit');}catch(error){await sql.exec('rollback');throw error;}});});
 const sql=await deployed.sql();assert.equal(await latest(sql),212);assert.ok(deployed.acceptedPosition>deployed.prefixPosition);assert.equal(await tableCount(sql),0);const stored=await submissionRows(sql,deployed.ledger.id);assert.equal(stored.length,1);await sql.close();assert.ok(record);return{fixture:deployed,original:record,stored};
}
export async function tableCount(sql:Connection):Promise<number>{return Number(await scalar(sql,"select count(*) from sqlite_schema where type='table' and name='agent_compaction_preparations'"));}
export async function assertOriginalSubmission(sql:Connection,original:SubmissionRecord,stored:readonly string[]):Promise<void>{assert.deepEqual(await submissionRows(sql,original.conversation_id),stored);const actual=await submissions.read(sql,original.conversation_id,original.request_id);assert.ok(actual);assertRecord(actual,original);}
export async function assert213(sql:Connection,f:Deployed,original:SubmissionRecord,stored:readonly string[]):Promise<void>{
 await assertUpgraded(sql,f);await assertOriginalSubmission(sql,original,stored);assert.equal(await tableCount(sql),1);assert.equal(Number(await scalar(sql,'select count(*) from agent_compaction_preparations')),0,'old preparations must not acquire an invented history fence');
 assert.equal(await scalar(sql,'select sha256 from migration_checksums where version=213'),'8504c5569c9f2f9ffa4d6daed953a5fd4fa067bec98a35f503e55e34f5c8aff4');assert.equal(await readCompactionRevisionIn(sql,original.conversation_id,original.request_id),null);
}
export function assertFrozenDefinitions():void{
 for(const[version,expected]of[[207,'0cf807e4c7f6463cb687267e2cb48f994527a3c2e160ae7ead5b908ec943da5d'],[208,'9a05ad3968bce84d823783318f0f2df7ab16549bf5ecb13655b52eb0f2015b25'],[209,'3dad4a960435f1c7067fb0ee88fcf6715fb29c53894100287dbaed575637cca8'],[210,'e4440f8282d2ccc822a5931aca0fda7998edb1014a43f3afd4f30e3c5d4bbe61'],[211,'7fe10796a60436d144c7f79f084494b07b89f262e543028b45048ca2a6c29153'],[212,'596c2cc65a71b8ac999f096d66ff3c0c83f9fe5a6de728630c9852432d0f7182']]){const source=MIGRATIONS.find(m=>m.version===version);assert.ok(source);assert.equal(createHash('sha256').update(source.sql).digest('hex'),expected);}
}
export function schema(sql:Connection):Promise<unknown[][]>{return sqlRows(sql,'select type,name,sql from sqlite_schema order by type,name');}
export async function assertFailed213(sql:Connection,f:Deployed,original:SubmissionRecord,stored:readonly string[]):Promise<void>{
 assert.equal(await latest(sql),212);assert.deepEqual(await checksums(sql,212),f.checksums);assert.deepEqual(await sqlReceipt(sql,212),f.sqlReceipt);await assertOriginalSubmission(sql,original,stored);assert.equal(await tableCount(sql),0);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=213')),0);
 const state=(await sqlRows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,f.acceptedPosition]);assert.deepEqual(await hidden(sql,f.ledger.id),[10,20,30,40].map(uuid));assertPreserved(f.storedPrefix,await preserved(sql,f.ledger.id));await assertHistory(sql,f.ledger.id,f.ledger.events);
}
