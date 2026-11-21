import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Full original literature_catalog/save/tests/fixture.rs; prepared plans are not replanned. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {mkdir,writeFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {MutableDto} from '../../serde-value.mts';
import type {CatalogSavePlan} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {Connection} from '../../../../src/storage/connection.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import {SaveResources,persist,SaveFailure} from '../../../../src/runtime-plugins/literature-catalog/save.mts';
import {RuntimePluginCatalog,CatalogResources,TempDir,FILES,scalar,rejected,openCatalogDatabase,closeCatalogDatabase,type CatalogProjection} from './data-fixture.mts';
export {SaveResources,persist,SaveFailure,RuntimePluginCatalog,scalar,rejected};
export {rowValues,json} from './data-fixture.mts';
const READS=FILES.slice(0,9),WRITES=['item-upsert','creators-delete','creator-insert','item-creator-insert','doi-delete','doi-insert','tags-delete','tag-insert','item-tag-insert','provenance-upsert','search-delete','search-insert','duplicate-doi-ids','duplicate-title-ids','duplicate-insert'];
export async function package_(directory:string,name:string) {
  const root=join(directory,name,'literature');await mkdir(join(root,'data'),{recursive:true});await writeFile(join(root,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');await writeFile(join(root,'index.js'),`export const fixture = ${JSON.stringify(name)};`);
  const original=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');for(const name of READS){const file=`catalog-${name}.v1.sql`;await copyFile(join(original,file),join(root,'data',file));}for(const name of WRITES){const file=`catalog-save-${name}.v1.sql`;await copyFile(join(original,file),join(root,'data',file));}
  const catalog=new RuntimePluginCatalog(join(directory,name)),selected=(await catalog.discover()).packages[0];assert.ok(selected);const writes=await SaveResources.load(catalog,selected),reads=await CatalogResources.load(catalog,selected);assert.equal(writes.packageKey(),reads.packageKey());return {writes,reads};
}
export class Fixture {
  private constructor(readonly directory:TempDir,public db:Database,readonly resources:SaveResources,readonly catalog:CatalogResources,private projection:CatalogProjection){}
  static async new(t:TestContext){const directory=await TempDir.new(),{db,projection}=await openCatalogDatabase(join(directory.path,'store.sqlite3'),join(directory.path,'data-log'));let f:Fixture|undefined;t.after(async()=>{if(f===undefined){await closeCatalogDatabase(db);projection.close();}else await f.close();await directory[Symbol.asyncDispose]();});const p=await package_(directory.path,'primary');f=new Fixture(directory,db,p.writes,p.reads,projection);return f;}
  async close(){await closeCatalogDatabase(this.db);this.projection.close();}
  async reopen(){await this.close();const next=await openCatalogDatabase(join(this.directory.path,'store.sqlite3'),join(this.directory.path,'data-log'));this.db=next.db;this.projection=next.projection;return this;}
  async read<T>(fn:(db:Connection)=>Promise<T>):Promise<T>{const guard=await this.db.lock();try{return await fn(guard.raw);}finally{await guard.close();}}
  persist(value:CatalogSavePlan){return this.db.withGuard(db=>persist(db,this.resources,this.catalog,value));}
  count(table:string){return this.read(db=>scalar(db,`select count(*) from ${table}`));}
  item(id:string,title:string,year:number|null){return this.read(db=>db.run("insert into bibliographic_items(id,item_type,title,issued_year,created_at,updated_at) values(?1,'document',?2,?3,'before','before')",[id,title,year]));}
  doi(item:string,id:string){return this.read(db=>db.run("insert into identifiers(id,item_id,kind,normalized_value,display_value) values(?1,?2,'doi','10.0/synthetic','10.0/Synthetic')",[id,item]));}
}
export function plan(id:string|null):MutableDto<CatalogSavePlan> {
  return {item:{id,itemType:'journalArticle',title:'Synthetic paper',abstractText:'Synthetic abstract',issuedYear:2025,containerTitle:'Journal',conferenceName:'Conference',proceedingsTitle:'Proceedings',place:'Place',volume:'2',issue:'3',pages:'4-5',url:'https://example.invalid/paper',language:'zh',bibtexKey:'synthetic2025',rawBibtex:'@article{original}' as string|null},
    creators:[{familyName:'Family',givenName:'Given',literalName:'',role:'author'}],doi:{display:'10.0/Synthetic',normalized:'10.0/synthetic'} as {display:string;normalized:string}|null,tags:['First','Second'],
    provenance:{fields:['itemType','title','abstractText','issuedYear','containerTitle','conferenceName','proceedingsTitle','place','volume','issue','pages','doi','url','language','bibtexKey','creators','tags'],sourceKind:'user',confirmedByUser:true},duplicates:{normalizedTitle:'synthetic paper',doiReason:'doi',doiConfidence:1,titleReason:'normalized_title_year',titleConfidence:0.72}} satisfies CatalogSavePlan;
}
export async function saveFailure(operation:Promise<unknown>){const error=await rejected(operation);assert.ok(error instanceof SaveFailure);return error;}
