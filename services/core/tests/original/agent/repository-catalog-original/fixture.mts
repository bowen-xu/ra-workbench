// Original catalog/tests.rs setup + fixed UUID helper; actual migration prefix 144.
import {OriginalCatalog as SqliteConversationCatalog} from './legacy-bindings.mts';
import {raw,migrateThrough,shared,uuid} from '../repository-canonical-history-original/fixture.mts';
import {readHistory} from '../../../../src/agent/repository/journal.mts';import {HistoryQuery} from '@research-assistant/agent-core/conversation';import {stringCodec} from '../repository-storage-original/fixture.mts';import type {Connection} from '../../../../src/storage/connection.mts';
export * from '../repository-canonical-history-original/fixture.mts';export {SqliteConversationCatalog};
export const fixed=uuid;
export const stringHistory=(db:Connection,conversation:string,offset=0n,limit=10)=>readHistory(db,new HistoryQuery(conversation,offset,limit),stringCodec);
export async function setup(){const db=await raw();await migrateThrough(db,144);const owner=shared(db);return{db,owner,catalog:new SqliteConversationCatalog(owner)};}
export const domain=(code:string)=>(error:unknown)=>typeof error==='object'&&error!==null&&'kind'in error&&error.kind==='domain'&&'failure'in error&&error.failure.code===code;
export const query=(archived=false,binding=null,limit=10,before=null)=>({internal:false,binding,archived,limit,before});
