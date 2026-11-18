/** Complete original reading_submission/tests.rs database/populate_database/record helpers. */
import type {TestContext} from 'node:test';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {raw,type Connection} from '../context-session-original/fixture.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
export * from '../context-session-original/fixture.mts';
export const uuid=(n:bigint)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
export async function database(t:TestContext){return populateDatabase(await raw(t));}
export async function populateDatabase(db:Connection){await migrate(db);await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at)\n         values('paper','journalArticle','Fixture','now','now')");await db.run("insert into agent_conversations(id,title) values(?1,'Reading')",[uuid(1n)]);await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id)\n         values(?1,'paper','paper')",[uuid(1n)]);return db;}
export function record():SubmissionRecord{return{conversation_id:uuid(1n),request_id:uuid(2n),turn_id:uuid(3n),context_snapshot_id:uuid(4n),input:{remoteCompactionV2:null,userInput:[],skillInstructions:[],text:'Explain the result',model:{providerId:'fixture',modelId:'vision',revision:null},reasoningEffort:null,serviceTier:null,context:[{sourceId:'paper-source:one',kind:'paper',resourceId:'paper',revision:'a'.repeat(64),anchor:Buffer.from(encodeJsonValue({paperId:'paper',snapshotId:'paper-context-snapshot',attachmentId:'attachment',parseRunId:'parse',kind:'text',rawRef:'#/texts/0',pageIndex:0n})).toString(),text:'Evidence'}],instructions:[],instructionConfigs:[],skills:[]}};}
