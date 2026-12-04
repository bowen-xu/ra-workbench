import {dropSessionOwners} from '../service-lifecycle-original/fixture.mts';
import {scopeCatalog, withScope} from '../../../contracts/reading-scope-fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {readRow,readRows} from './fixture.mts';
import type {SqlRow} from '../../../../src/storage/connection.mts';
import {defined} from '../model-contracts-original/fixture.mts';
import {must} from '../model-contracts-original/fixture.mts';
// Original rename_retry.rs complete managed fixture, metadata/phase reads and named_pending.
import type {TestContext} from 'node:test';import {join} from 'node:path';import {uuidV5} from '../../../../src/data-interface/operation-identity.mts';import {loadLegacy,loadTurns,reserveMapping,turnPayloads,migrateSession,journalMatches,releaseMapping,markComplete,Error as MigrationError} from '../../../../src/agent/paper-migration.mts';import {preparePendingRenameTitle} from '../../../../src/agent/paper-migration/metadata.mts';import * as rename from '../../../../src/agent/paper-migration/rename.mts';import {openManaged,closeDatabase,retainService,AppStore,Database,SqliteConversationCatalog,SqliteConversationStore,AgentSessionService,open,migrateThrough,temporary,fixed,id,withSql} from './fixture.mts';import {migrate} from '../repository-catalog-original/fixture.mts';import {RETRY_SQL as S} from './retry-sql.mts';export {loadLegacy,loadTurns,reserveMapping,turnPayloads,migrateSession,journalMatches,releaseMapping,markComplete,preparePendingRenameTitle,MigrationError,rename,uuidV5,fixed,id,withSql,open,migrate};
export class Fixture{
 private stopping:Promise<void>|undefined;
 stop():Promise<void>{return this.stopping??=(async()=>{dropSessionOwners(this.sessions);await this.sessions.shutdown();await this.catalog.workerRetention[Symbol.asyncDispose]();})();}
 constructor(readonly root:string,public store:AppStore,public catalog:SqliteConversationCatalog,public sessions:AgentSessionService){}
 static async create(t:TestContext,title:string){const root=temporary(t),sql=await open(join(root,'migration.sqlite3'));await migrateThrough(sql,217);await sql.run(S[0]);await sql.run(S[1]);await sql.run(S[2],[title]);await sql.run(S[3]);return this.openExisting(root,sql);}
 static async openExisting(root:string,sql:Connection,fromAppStore=false){const store=withScope(await AppStore.forTestDatabase(await openManaged(sql,join(root,'data-log')),join(root,'objects'))),catalog=scopeCatalog(store),sessions=fromAppStore?await AgentSessionService.fromAppStore(store):new AgentSessionService(new SqliteConversationStore(store.sharedAgentConnection(),'新对话'));const fixture=new Fixture(root,store,catalog,sessions);retainService(root,()=>fixture.stop());return fixture;}
 async legacy(){return defined((await loadLegacy(this.store,'paper'))[0]);}
 async close(shutdown=true){await this.stop();await closeDatabase(this.store.sharedAgentConnection());}
 async exec(sql:string,parameters:readonly unknown[]=[]){return withSql(this.store,db=>db.run(sql,parameters));}
 async batch(sql:string){return withSql(this.store,db=>db.exec(sql));}
 async sql(sql:string,parameters:readonly unknown[]=[]){return withSql(this.store,async db=>{if(parameters.length)await db.run(sql,parameters);else await db.exec(sql);});}
 async row(sql:string,parameters:readonly unknown[]=[]){return withSql(this.store,async db=>readRow(db,sql,parameters));}
 async rows(sql:string,parameters:readonly unknown[]=[]){return withSql(this.store,async db=>readRows(db,sql,parameters));}
 async migrate(){return migrateSession(this.store,this.catalog,this.sessions,'paper',defined(await this.legacy()));}
}
export async function phaseReceipt(f:Fixture,conversation:string){return String((await f.row(S[4],[uuidV5(conversation,Buffer.from('agent.paper_migration.rename:v1'))]))[0]);}
export async function snapshotTitle(f:Fixture,conversation:string){return String((await f.row(S[5],[conversation]))[0]);}
export async function rawMetadata(f:Fixture,conversation:string){return[String((await f.row(S[6],[conversation]))[0]),(await f.rows(S[7],[conversation])).map(row=>String(row[0]))]as const;}
export async function namedPending(f:Fixture,conversation:string,completePrefix:boolean){const legacy=await f.legacy(),turns=await loadTurns(f.store,must(legacy).id),payloads=turns.flatMap(turn=>turnPayloads(must(legacy).id,turn));await reserveMapping(f.store,'paper',must(legacy).id,conversation,BigInt(payloads.length),null);const frozen=await preparePendingRenameTitle(f.store,'paper',defined(legacy),turns,conversation,payloads);if(frozen===null)throw new Error('original frozen title');await rename.apply(f.catalog,conversation,frozen);if(completePrefix){await f.sessions.open(conversation);await f.sessions.commitPayloads(conversation,fixed(900),structuredClone(payloads));}return payloads;}
export const migrationCode=(code:string)=>(cause:unknown)=>cause instanceof MigrationError&&cause.kind===code;
