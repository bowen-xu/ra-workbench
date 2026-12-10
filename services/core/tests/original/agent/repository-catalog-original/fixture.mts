import {CatalogError,CatalogMutationError,type CatalogQuery} from '@research-assistant/agent-core/conversation';
// Original catalog/tests.rs setup + fixed UUID helper; actual migration prefix 144.
import {OriginalCatalog as SqliteConversationCatalog} from './legacy-bindings.mts';
import {raw,migrateThrough,shared} from '../repository-storage-original/fixture.mts';
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {readHistory} from '../../../../src/agent/repository/journal.mts';import {HistoryQuery} from '@research-assistant/agent-core/conversation';import {stringCodec} from '../repository-storage-original/fixture.mts';import type {Connection} from '../../../../src/storage/connection.mts';
export * from '../repository-storage-original/fixture.mts';
export {createConversation,appendBatch,readHistory} from '../../../../src/agent/repository/journal.mts';
export {Database} from '../../../../src/data-interface/database.mts';
export const clone=<T,>(value:T):{-readonly[K in keyof T]:T[K]}=>structuredClone(value);
export const open=(path:string)=>openFixtureConnection(path);
export {SqliteConversationCatalog};
export const fixed=(n:number)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
export const stringHistory=(db:Connection,conversation:string,offset=0n,limit=10)=>readHistory(db,new HistoryQuery(conversation,offset,limit),stringCodec);
export async function setup(){const db=await raw();await migrate(db);const owner=shared(db);return{db,owner,catalog:new SqliteConversationCatalog(owner)};}
export const domain=(code:string)=>(error:unknown)=>error instanceof CatalogMutationError&&error.failure instanceof CatalogError&&error.failure.code===code;
export const query=(archived=false,binding:CatalogQuery['binding']=null,limit=10,before:CatalogQuery['before']=null):CatalogQuery=>({internal:false,binding,archived,limit,before});

export function sqlText(value:unknown):string{if(typeof value!=='string')throw new Error('original SQL fixture expected text');return value;}
export type {Connection};export {HistoryQuery};
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
export function migrationSql(version:number):string{const definition=LEGACY_MIGRATIONS.find(value=>value.version===version);if(definition===undefined)throw new Error('original fixture migration missing');return definition.sql;}
import {migrate} from '../../../../src/storage/testing-migrations.mts';
export {migrate};
