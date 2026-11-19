/** Original fixed public SQL resources; each is checked against Core ASSETS. */
export const statements:Readonly<Record<string,string>>={
  "project-bibliography-binding.v1.sql": "select manuscript_id, source_item_id, citation_key, bibtex_entry, state,\n                    pinned_at, updated_at\n             from citation_bindings where manuscript_id = ?1 and source_item_id = ?2\n",
  "project-bibliography-pinned-key.v1.sql": "select citation_key from manuscript_bibliography_entries where manuscript_id=?1 and literature_item_id=?2 order by citation_key limit 1\n",
  "project-bibliography-adoption-bound-keys.v1.sql": "select citation_key from citation_bindings where manuscript_id = ?1\n",
  "project-bibliography-keys.v1.sql": "select citation_key from manuscript_bibliography_entries where manuscript_id=?1\n",
  "project-bibliography-update-binding.v1.sql": "update citation_bindings set bibtex_entry = ?3, state = 'active',\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where manuscript_id = ?1 and source_item_id = ?2\n",
  "project-bibliography-bind-insert.v1.sql": "insert into citation_bindings (\n             manuscript_id, literature_item_id, source_item_id, citation_key, bibtex_entry, state,\n             pinned_at, updated_at\n         ) values (\n             ?1, ?2, ?2, ?3, ?4, 'active',\n             strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         )\n",
  "project-citation-search-keys.v1.sql": "with item_ids as (\n             select source_item_id as id from citation_bindings where manuscript_id = ?1\n             union\n             select literature_item_id from manuscript_bibliography_entries\n             where manuscript_id = ?1 and literature_item_id is not null\n         )\n         select id,\n                (select cb.citation_key from citation_bindings cb\n                 where cb.manuscript_id = ?1 and cb.source_item_id = item_ids.id),\n                (select e.citation_key from manuscript_bibliography_entries e\n                 where e.manuscript_id = ?1 and e.literature_item_id = item_ids.id\n                 order by e.citation_key limit 1),\n                coalesce((select group_concat(e.citation_key, ' ')\n                    from manuscript_bibliography_entries e\n                    where e.manuscript_id = ?1 and e.literature_item_id = item_ids.id), '')\n         from item_ids\n",
  "project-bibliography-remove-key.v1.sql": "delete from manuscript_bibliography_entries where manuscript_id=?1 and citation_key=?2\n",
  "project-bibliography-edit-row.v1.sql": "select citation_key,bibtex_entry,literature_item_id from manuscript_bibliography_entries where manuscript_id=?1 and id=?2\n",
  "project-bibliography-edit.v1.sql": "update manuscript_bibliography_entries set bibtex_entry=?3 where manuscript_id=?1 and id=?2\n"
};
export const preparationStatements:Readonly<Record<string,string>>={
  "project-bibliography-adoption-occupied.v1.sql": "select citation_key from manuscript_bibliography_entries where manuscript_id=?1\n",
  "project-bibliography-adoption-known.v1.sql": "select relative_path from manuscript_bibliography_files where manuscript_id=?1\n",
  "project-bibliography-projection-hashes.v1.sql": "select relative_path,content_hash from manuscript_bibliography_files where manuscript_id=?1\n"
};
import assert from'node:assert/strict';
import {createHash}from'node:crypto';
import type {TestContext}from'node:test';
import type {Input,Decision,BibliographyStatus}from'@research-assistant/workbench-backend-sdk/writing-project';
import type {ProjectBibliographyEntry,EntryInput}from'@research-assistant/workbench-backend-sdk/writing-bibliography';
import type {Connection}from'../../src/storage/connection.mts';
import {Sql}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {ASSETS}from'../../src/runtime-plugins/writing-projects/files/bibliography/grants.mts';
import {fixture as baseFixture,manuscript,status,id}from'./bibliography-read-runtime-fixture.mts';
import {extraStatements}from'./bibliography-read-runtime-fixture.mts';
import {statements as baseStatements}from'./bibliography-row-rekey-fixture.mts';
import {statements as linkStatements}from'./bibliography-error-origins-fixture.mts';
export {id,manuscript,status};
function entryDecision(input:EntryInput):Decision{
  if(input.kind==='prepareImported')return {kind:'bibliographyEntries',decision:{kind:'importedPrepared',entries:input.rows.map(record=>({manuscriptId:id,record,current:{some:{fixture:true}}}))}};
  if(input.kind==='finishImported'){const record=input.entry.record;const entry:ProjectBibliographyEntry={id:record.id,manuscriptId:id,citationKey:record.citationKey,baseKey:input.baseKey,originalKey:record.originalKey,originalBibtex:record.originalBibtex,bibtexEntry:record.bibtexEntry,imported:input.imported,current:{fixture:true},libraryItemId:record.libraryItemId,libraryItem:input.libraryItem,paths:input.paths};return {kind:'bibliographyEntries',decision:{kind:'entry',entry}};}
  if(input.kind==='prepareAutomatic')return {kind:'bibliographyEntries',decision:{kind:'automaticPrepared',entry:null}};
  throw new Error('unexpected fixture entry finish');
}
/** Core algorithms remain real; preparation/publication/library/file ports and Native decisions are explicit finite fixtures. */
export async function fixture(t:TestContext){
  const f=await baseFixture(t);for(const [name,text]of Object.entries({...statements,...preparationStatements})){const asset=ASSETS.find(([id])=>id===name);assert.ok(asset,name);assert.equal(createHash('sha256').update(text).digest('hex'),asset[1]);}
  await f.db.exec('alter table citation_bindings add column literature_item_id text;create unique index binding_source on citation_bindings(manuscript_id,source_item_id);alter table manuscript_bibliography_files add column relative_path text;alter table manuscript_bibliography_files add column content_hash text;');
  const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries({...baseStatements,...extraStatements,...linkStatements,...statements,...preparationStatements})),null]);assert.ok(sql instanceof Sql);Object.defineProperty(f.runtime,'sql',{value:sql});
  const lifecycle:string[]=[],activeCalls:string[]=[],keyRequests:Input[]=[];
  Object.assign(f.runtime,{async adopt(){lifecycle.push('adopt');},async publish(){lifecycle.push('publish');},async regenerate(force:boolean):Promise<BibliographyStatus>{assert.equal(force,false);lifecycle.push('regenerate');return status;},async activeLibrarySource(_db:Connection,source:string){activeCalls.push(source);return source!=='inactive';},async importedKey(){return 'imported';},async libraryItem(){return {id:'source'};},async retainedWithImports(preserve:boolean){assert.equal(preserve,false);return ['keep'];}});
  Object.assign(f.operation.resources,{async pending(){return {rows:[]};},async recheckPending(_db:Connection,_id:string,rows:unknown){assert.deepEqual(rows,{rows:[]});}});
  const files=f.operation.store.manuscriptFiles.bind(f.operation.store);Object.assign(f.operation.store,{manuscriptFiles(manuscriptId:string){return {...files(manuscriptId),async checkIdentity(){lifecycle.push('checkIdentity');}};}});
  const decide=(input:Input):Decision=>{switch(input.kind){
    case'getProject':return {kind:'project',manuscript};case'listFiles':return {kind:'files',files:[]};case'prepareFileRecovery':return {kind:'fileRecovery',manuscriptId:id,recovery:null};case'bibliographyEntries':return entryDecision(input.input);
    case'bibliographyAdoption':if(input.input.kind==='publication')return {kind:'bibliographyAdoption',decision:{kind:'publicationChosen',result:'verify'}};if(input.input.kind==='normalizeBinding')return {kind:'bibliographyAdoption',decision:{kind:'canonicalEntry',text:'normalized:'+input.input.entry}};if(input.input.kind==='fromLibrary')return {kind:'bibliographyAdoption',decision:{kind:'canonicalEntry',text:'linked'}};throw new Error('unexpected fixture adoption');
    case'bibliographyMutation':{keyRequests.push(input);const command=input.input;switch(command.phase){case'bindKey':return {kind:'bibliographyMutation',decision:{kind:'key',key:'chosen'}};case'prepareSearch':return {kind:'bibliographyMutation',decision:{kind:'searchScope',projectOnly:command.scope==='project'}};case'projectSearch':return {kind:'bibliographyMutation',decision:{kind:'candidates',items:command.hits.map(hit=>({...hit,warnings:[]}))}};case'removeKeys':return {kind:'bibliographyMutation',decision:{kind:'remove',keys:command.keys.filter(key=>!command.used.includes(key))}};case'validateDraft':return {kind:'bibliographyMutation',decision:{kind:'accepted'}};case'selectUpdate':return {kind:'bibliographyMutation',decision:{kind:'updateSelection',selected:{selected:true},patch:{title:'Changed'}}};case'update':return {kind:'bibliographyMutation',decision:{kind:'text',text:'edited'}};case'selectLink':return {kind:'bibliographyMutation',decision:{kind:'link',source:'source'}};}}
    case'bibliographyRekey':assert.equal(input.input.phase,'temporaryOwners');return {kind:'bibliographyRekey',decision:{kind:'temporaryOwners',owners:[]}};
    default:throw new Error('unexpected fixture input '+input.kind);
  }};f.setDecide(decide);
  async function binding(source='source',key='existing',text='old'){await f.db.run('insert into citation_bindings(manuscript_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at,literature_item_id) values(?1,?2,?3,?4,?5,?6,?6,?2)',[id,source,key,text,'pinned','time']);}
  return Object.assign(f,{lifecycle,activeCalls,keyRequests,decide,binding});
}
