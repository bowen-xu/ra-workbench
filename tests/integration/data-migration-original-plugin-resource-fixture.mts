// Original fixture.rs uses actual accepted package bytes and the Core Database owner.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import type {DataAccess,DataCall,DataField,DataValue} from '@research-assistant/workbench-backend-sdk/data';
import {RuntimePluginCatalog} from '../../services/core/src/runtime-plugins/catalog.mts';
import type {RuntimePluginPackage} from '../../services/core/src/runtime-plugins/catalog.mts';
import {AcceptedDataResource} from '../../services/core/src/runtime-plugins/data.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {PluginDataError,PreparedDataRead} from '../../services/core/src/data-interface/plugin-resources.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import * as notes from '../../services/core/src/notes/index.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
export const READ_SQL='select id,note_page_id from nal_annotations where concept_id=?1 order by id';
export const INSERT_SQL='insert into nal_annotations (id,concept_id,statement_id,note_page_id) values(?1,?2,null,?3) on conflict do nothing';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-plugin-resources/',import.meta.url));await mkdir(root,{recursive:true});
async function directory(){return mkdtemp(path.join(root,'case-'));}
export class DatabaseFixture {
 private constructor(readonly directory: string,readonly sql: Connection,readonly db: Database){}
 static async create(): Promise<DatabaseFixture>{const dir=await directory();const value=await DatabaseFixture.open(dir);await value.db.withGuard(guard=>guard.raw.run("insert into concepts(id,label,explanation,created_at,updated_at) values('concept','Synthetic concept','','now','now')"));return value;}
 static async open(dir: string): Promise<DatabaseFixture>{const sql=await sqlite3.open(path.join(dir,'fixture.sqlite3'));await migrate(sql);return new DatabaseFixture(dir,sql,await Database.open(sql,path.join(dir,'data-log.sqlite')));}
 async reopen(): Promise<DatabaseFixture>{await this.close();return DatabaseFixture.open(this.directory);}
 async close(): Promise<void>{await this.db.owner?.close(false);await this.sql.close();}
}
export class PackageFixture {
 private constructor(readonly directory: string,readonly catalog: RuntimePluginCatalog,readonly package: RuntimePluginPackage,readonly resources: ReadonlyMap<string,string>){}
 static async create(resources: readonly (readonly [string,string])[]): Promise<PackageFixture>{const dir=await directory();const packageRoot=path.join(dir,'literature');await mkdir(path.join(packageRoot,'sql'),{recursive:true});await writeFile(path.join(packageRoot,'index.js'),'export {};');await writeFile(path.join(packageRoot,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');for(const [name,sql] of resources)await writeFile(path.join(packageRoot,'sql',name),sql);
 const catalog=new RuntimePluginCatalog(dir);const listing=await catalog.discover();assert.ok(listing.packages[0]);return new PackageFixture(dir,catalog,listing.packages[0],new Map(resources));}
 static nal(): Promise<PackageFixture>{return PackageFixture.create([['annotations.sql',READ_SQL],['insert.sql',INSERT_SQL]]);}
 async resource(name: string,access: DataAccess,parameters: readonly DataField[],columns: readonly DataField[]): Promise<AcceptedDataResource>{const sql=this.resources.get(name);assert.ok(sql!==undefined);return AcceptedDataResource.load(this.catalog,this.package,'literature_library','sql/'+name,{id:'literature.'+name.replace(/\.sql$/,''),version:1,sha256:createHash('sha256').update(sql).digest('hex'),access,parameters,columns});}
 read(){return this.resource('annotations.sql','read',[text()],[text(),text()]);}
 insert(){return this.resource('insert.sql','write',[text(),text(),text()],[]);}
}
export function text(nullable=false): DataField{return {dataType:'text',nullable};}
export function integer(nullable=false): DataField{return {dataType:'integer',nullable};}
export function call(resource: AcceptedDataResource,values: readonly string[]): DataCall{return {id:resource.grant().id,version:resource.grant().version,arguments:values.map(value=>({kind:'text',value}))};}
export function cell(value: bigint|string|null): DataValue{return value===null?{kind:'null',value:null}:typeof value==='bigint'?{kind:'integer',value}:{kind:'text',value};}
export async function resource(sql: string,columns: readonly DataField[]): Promise<AcceptedDataResource>{return (await PackageFixture.create([['read.sql',sql]])).resource('read.sql','read',[],columns);}
export async function note(db: Connection,title: string): Promise<string>{return notes.createPageWithPaperIn(db,{title,parentPageId:null,parentBlockPosition:null},null,null);}
export async function counts(db: Connection): Promise<readonly number[]>{const row=await db.get('select (select count(*) from note_pages) as pages,(select count(*) from note_blocks) as blocks,(select count(*) from nal_annotations) as annotations');assert.ok(row);return [Number(row.pages),Number(row.blocks),Number(row.annotations)];}
export async function capture(db: Database,resource: AcceptedDataResource): Promise<PreparedDataRead>{return db.withGuard(async guard=>{await guard.raw.exec('begin immediate;');try {const prepared=await PreparedDataRead.capture(guard.raw,resource,call(resource,['concept']));await guard.raw.exec('commit;');return prepared;}catch(cause){await guard.raw.exec('rollback;');throw cause;}});}
export async function rejected(action: Promise<unknown>): Promise<PluginDataError>{const error=await action.then(()=>{assert.fail('operation must reject');},cause=>cause);assert.ok(error instanceof PluginDataError);return error;}
