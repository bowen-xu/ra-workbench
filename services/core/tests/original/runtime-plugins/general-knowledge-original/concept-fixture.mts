import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
import {copyDto} from '../../serde-value.mts';
import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
/** Full literature_concepts/tests/fixture.rs, finite canned Native reply only. */
import assert from 'node:assert/strict';import type {TestContext} from 'node:test';import {mkdir,readdir,copyFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import sqlite3 from '@appthreat/sqlite3';
import type {ConceptDraft,ConceptPreparationV1,ConceptRejectionV1} from '@research-assistant/workbench-backend-sdk/concepts';
import {Database} from '../../../../src/data-interface/database.mts';import type {Connection} from '../../../../src/storage/connection.mts';import {migrate} from '../../../../src/storage/testing-migrations.mts';import * as notes from '../../../../src/notes/index.mts';
import {ConceptResources,ConceptFailure,apply} from '../../../../src/runtime-plugins/literature-concepts/index.mts';
import {RuntimePluginCatalog,TempDir} from '../general-original/fixture.mts';import {scalar} from '../../ai/repository-original/fixture.mts';
export {scalar};export {rowValues} from '../../ai/repository-original/fixture.mts';export {rejected} from '../context-original/fixture.mts';
const PAGE='concept-adapter-core-note';
async function open(directory:string){const sql=await sqlite3.open(join(directory,'concepts.sqlite3'));await migrate(sql);return Database.open(sql,join(directory,'data-log'));}
export class Fixture {
  private constructor(readonly directory:TempDir,public db:Database,readonly resources:ConceptResources){}
  static async new(t:TestContext){const directory=await TempDir.new(),db=await open(directory.path),root=join(directory.path,'packages/literature');await mkdir(join(root,'data'),{recursive:true});await writeFile(join(root,'manifest.json'),'{"id":"literature_library","entry":"index.js","styles":[]}');await writeFile(join(root,'index.js'),'export {};\n');const original=joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/');for(const name of await readdir(original))if(name.endsWith('.sql'))await copyFile(join(original,name),join(root,'data',name));const catalog=new RuntimePluginCatalog(join(directory.path,'packages')),package_=(await catalog.discover()).packages[0],resources=await ConceptResources.load(catalog,requireFixtureValue(package_)),f=new Fixture(directory,db,resources);
    await f.read(async sql=>{await sql.exec('BEGIN');await notes.createPageWithPaperIn(sql,{title:'Synthetic Core note before concept save',parentPageId:null,parentBlockPosition:null},null,PAGE);const document=copyDto(await notes.loadDocumentValue(sql,PAGE));requireFixtureValue(document.blocks[0]).content={kind:'inline',items:[{type:'text',text:'Core Note remains independent of concept writes',styles:[]}]};await notes.saveDocumentIn(sql,{document,expectedRevision:0n,saveReason:'manual'});await sql.exec('COMMIT');});t.after(async()=>{await f.db[Symbol.asyncDispose]();await directory[Symbol.asyncDispose]();});return f;
  }
  read<T>(fn:(db:Connection)=>Promise<T>){return this.db.withGuard(db=>fn(db.raw));}
  apply(value:ConceptPreparationV1){return this.db.withGuard(db=>apply(db,this.resources,value));}
  async save(value:ConceptPreparationV1){const result=await this.apply(value);assert.equal(result.kind,'concept');return result.concept;}
  count(table:string){return this.read(db=>scalar(db,`select count(*) from ${table}`));}
  note(){return this.read(db=>notes.loadDocumentValue(db,PAGE));}
  state(){return this.read(async db=>{const result:Record<string,string[]>={};for(const[key,sql]of[
    ['terms','select json_array(id,text,normalized_text,language,provenance_kind,revision,created_at,updated_at) from terms order by id'],
    ['concepts','select json_array(id,label,explanation,disambiguation,domain,tradition,period,provenance_kind,revision,created_at,updated_at,deleted_at) from concepts order by id'],
    ['links','select json_array(concept_id,term_id,relation_kind) from concept_terms order by concept_id,term_id'],
    ['revisions','select json_array(id,object_kind,object_id,revision,snapshot_json,editor_kind,change_reason,created_at) from research_object_revisions order by id'],
    ['representations','select json_array(id,subject_id,subject_revision,language,render_version,rendered_text,input_sha256,created_at) from semantic_representations order by id'],
    ['records','select json_array(id,representation_id,embedding_space_id,index_generation_id,lance_row_id,status) from embedding_records order by id'],
    ['jobs','select json_array(id,embedding_record_id,attempt,status,idempotency_key) from embedding_outbox_jobs order by id']] as const){const rows=await db.all(sql,[]);result[key]=rows.map(row=>{const value=Object.values(row)[0];assert.equal(typeof value,'string');assert.ok(typeof value==='string');return value;});}return result;});}
  async reopen(){// Original drops the fenced pair; admission/shutdown is deliberately not used.
    await this.db[Symbol.asyncDispose]();this.db=await open(this.directory.path);return this;}
}
export function draft(){return{id:null as string|null,preferredTerm:'Synthetic concept',language:'en' as string|null,label:'Synthetic concept',explanation:'Synthetic explanation',disambiguation:'',domain:'Synthetic research',tradition:'',period:'',expectedRevision:null as bigint|null,changeReason:null as string|null} satisfies ConceptDraft;}
export function plan(value:ConceptDraft){return{status:'ready',plan:{kind:'save',draft:structuredClone(value),details:{label:value.label,explanation:value.explanation,disambiguation:value.disambiguation,domain:value.domain,tradition:value.tradition,period:value.period,changeReason:value.changeReason},term:{text:value.preferredTerm,normalizedText:'synthetic concept',language:'en',rejection:null as ConceptRejectionV1|null},rules:{provenanceKind:'human_original',editorKind:'human',initialRevision:1n,termObjectKind:'term',conceptObjectKind:'concept',termReason:'manual_create',conceptReason:'manual_create',newExpectedRejection:null as ConceptRejectionV1|null}}} satisfies ConceptPreparationV1;}
export function parts(value:ReturnType<typeof plan>){assert.equal(value.status,'ready');assert.equal(value.plan.kind,'save');return[value.plan.term,value.plan.rules] as const;}
export function search(query:string,normalized:string,pattern:string):ConceptPreparationV1{return{status:'ready',plan:{kind:'search',query,normalized,pattern}};}
export async function failure(operation:Promise<unknown>){try{await operation;}catch(error){assert.ok(error instanceof ConceptFailure);return error;}return assert.fail('original concept operation must fail');}
