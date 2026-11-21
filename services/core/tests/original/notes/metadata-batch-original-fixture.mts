/** Original metadata_batch.rs tests::seed/request; actual shared migration helpers. */
import assert from'node:assert/strict';import type{TestContext}from'node:test';import{mkdir,mkdtemp,rm}from'node:fs/promises';import path from'node:path';import{fileURLToPath}from'node:url';
import {firstArray} from '../../../src/storage/positional-sql.mts';
import type{Connection}from'../../../src/storage/connection.mts';import type{BatchRequest}from'../../../src/notes/metadata-batch.mts';
export{migratedConnection,openDatabase}from'./document-save-fixture.mts';
export{migrateThrough}from'../storage-migration-fixture.mts';
export{backfillMigrationChecksums}from'../../../src/storage/integrity.mts';
export{migrate}from'../../../src/storage/testing-migrations.mts';
export async function seed(db:Connection,id:string,parent:string|null):Promise<void>{await db.run("insert into note_pages(id,title,parent_page_id,created_at,updated_at) values(?1,?1,?2,'old','old')",[id,parent]);}
export function request(operation:string,ids:readonly(readonly[string,bigint])[]):BatchRequest{return{operationId:operation,action:'trash',items:ids.map(([id,revision])=>({id,expectedRevision:revision}))};}
/** Bounded original fixture tuple query, with real ordinal rows; never Object.values. */
export async function row(db:Connection,sql:string,parameters:readonly unknown[]=[]):Promise<unknown[]>{const statement=await db.prepare(sql);try{const result=await firstArray(statement,parameters);assert.ok(result,'query returned no rows');return result;}finally{await statement.finalize();}}
export async function integer(db:Connection,sql:string):Promise<bigint>{const value=(await row(db,sql))[0];assert.ok(typeof value==='number'||typeof value==='bigint');return BigInt(value);}
export async function text(db:Connection,sql:string):Promise<string>{const value=(await row(db,sql))[0];assert.equal(typeof value,'string');if(typeof value!=='string')assert.fail('original text row required');return value;}
export async function temporaryFilename(t:TestContext):Promise<string>{const root=fileURLToPath(new URL('../../../../../.tmp/stages-3/original-notes/metadata-batch/',import.meta.url));await mkdir(root,{recursive:true});const directory=await mkdtemp(path.join(root,'case-'));t.after(()=>rm(directory,{recursive:true,force:true}));return path.join(directory,'original.sqlite3');}
