import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {withSqlGuard} from '../../sqlite-guard.mts';
import {copyDto} from '../../serde-value.mts';
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Unique full original literature_duplicates/tests/fixture.rs, reused by DOI. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';import {mkdir,copyFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import sqlite3 from '@appthreat/sqlite3';
import {Database} from '../../../../src/data-interface/database.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import * as notes from '../../../../src/notes/index.mts';import {DuplicateResources} from '../../../../src/runtime-plugins/literature-duplicates/resources.mts';import {RuntimePluginCatalog,TempDir} from '../general-original/fixture.mts';
export const PAGE='preserved-duplicate-core-note';
async function open(directory:string){const sql=await sqlite3.open(join(directory,'duplicates.sqlite3'));await migrate(sql);return Database.open(sql,join(directory,'data-log'));}
export class Fixture {
  private constructor(readonly directory:TempDir,public db:Database,readonly resources:DuplicateResources){}
  static async new(t:TestContext){const directory=await TempDir.new(),db=await open(directory.path),root=join(directory.path,'packages/literature');await mkdir(join(root,'data'),{recursive:true});await writeFile(join(root,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');await writeFile(join(root,'index.js'),'export {};\n');const source=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');for(const name of ['duplicate-candidates-list','duplicate-candidate-decide','duplicate-merge-history']){const file=`${name}.v1.sql`;await copyFile(join(source,file),join(root,'data',file));}const catalog=new RuntimePluginCatalog(join(directory.path,'packages')),package_=(await catalog.discover()).packages[0],resources=await DuplicateResources.load(catalog,requireFixtureValue(package_)),f=new Fixture(directory,db,resources);
    await f.read(async db=>{await db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('survivor','journalArticle','Synthetic survivor','2026','2026'),('source','journalArticle','Synthetic source','2026','2026');");await db.exec('BEGIN');await notes.createPageWithPaperIn(db,{title:'Preserved duplicate Core note',parentPageId:null,parentBlockPosition:null},null,PAGE);const document=copyDto(await notes.loadDocumentValue(db,PAGE));requireFixtureValue(document.blocks[0]).content={kind:'inline',items:[{type:'text',text:'Preserved synthetic duplicate Core body',styles:[]}]};await notes.saveDocumentIn(db,{document,expectedRevision:0n,saveReason:'manual'});await db.exec('COMMIT');});t.after(async()=>{await f.db.shutdown();await f.db[Symbol.asyncDispose]();await directory[Symbol.asyncDispose]();});return f;}
  read<T>(fn:(db:Connection)=>T|Promise<T>):Promise<T>{return withSqlGuard(()=>this.db.lock(),fn);}
  candidate(id:string,confidence:number){return this.read(db=>db.run("insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,created_at) values(?1,'survivor','source','doi',?2,'2026')",[id,confidence]));}
  note(){return this.read(db=>notes.loadDocumentValue(db,PAGE));}
  async reopen(){await this.db.shutdown();await this.db[Symbol.asyncDispose]();this.db=await open(this.directory.path);return this;}
}
