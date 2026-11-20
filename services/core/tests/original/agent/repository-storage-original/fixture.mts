import {sqlInteger} from '../model-contracts-original/fixture.mts';
// Original repository tests use real SQLite and the deployed migration prefix.
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {randomUUID} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrateThrough} from '../../../../../../tests/integration/data-migration-original-fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {ConversationId,WriterLease} from '@research-assistant/agent-core/conversation';
export {temporary,timeout} from '../process-original/fixture.mts';
export {Notify} from '../cancellation-source-child-original/notify.mts';
export {kind,wire} from '../history-control-original/fixture.mts';
export {migrateThrough};
export const raw=()=>openFixtureConnection();
export const id=()=>randomUUID() as ConversationId;
export const lease=(conversation_id:ConversationId):WriterLease=>({conversation_id,writer_id:randomUUID()});
export const stringCodec=defineSerde<string>({kind:'string'});
export async function database(version=67):Promise<Connection>{const db=await raw();await migrateThrough(db,version);return db;}
export const shared=(connection:Connection)=>Database.forCompatibilityFixture(connection);
export async function count(connection:Connection,table:string):Promise<bigint>{return sqlInteger((await connection.get(`select count(*) as n from ${table}`))!.n);}
