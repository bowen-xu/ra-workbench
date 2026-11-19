import assert from'node:assert/strict';
import {test}from'node:test';
import {bind}from'../../src/runtime-plugins/writing-projects/files/bibliography/binding.mts';
import {sync}from'../../src/runtime-plugins/writing-projects/files/bibliography/sync.mts';
import {search}from'../../src/runtime-plugins/writing-projects/files/bibliography/search.mts';
import {update,link,removeUnused}from'../../src/runtime-plugins/writing-projects/files/bibliography/mutation.mts';
import {planRekey}from'../../src/runtime-plugins/writing-projects/files/bibliography/rekey.mts';
import {Flow}from'../../src/ai/structured-resource-validation/flow.mts';
import {WritingError}from'../../src/agent/writing-error.mts';
import {NativeHostError}from'../../src/runtime-plugins/native/diagnostics.mts';
import {failure}from'../../src/runtime-plugins/writing-projects/index.mts';
import type {Need}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import type {OutcomeState}from'../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import type {CitationSearchHit}from'@research-assistant/workbench-backend-sdk/catalog/bibliography';
import type {Input}from'@research-assistant/workbench-backend-sdk/writing-project';
import {fixture,id,status}from'./bibliography-mutation-routing-fixture.mts';
import {key}from'./bibliography-read-runtime-fixture.mts';
function state():OutcomeState{return {value:{status:'notStarted'}};}
function nativeFailure(error:unknown,code='storage_error'):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);assert.equal(error.packageKey,key);return true;}
const input={literatureItemId:'source',requestedKey:'requested',bibtexEntry:'draft'};
const hit:CitationSearchHit={literatureItemId:'source',title:'Title',issuedYear:2026,containerTitle:'Journal',importedKey:'imported',firstAuthor:'Author',hasPdf:true,hasEvidence:false,citationKey:'existing'};

test('new binding forwards exact phase, key observations, canonical input and reads back its one committed insert',async t=>{
  const f=await fixture(t),outcome=state();await f.binding('other','occupied');await f.seed();await f.db.run('update manuscript_bibliography_entries set literature_item_id=?1',['source']);
  const result=await bind(f.runtime,input,outcome);assert.equal(result.literatureItemId,'source');assert.equal(result.citationKey,'chosen');assert.equal(result.bibtexEntry,'normalized:draft');assert.deepEqual(f.lifecycle,['adopt','publish','regenerate']);
  const request=f.requests.find(value=>value.kind==='bibliographyMutation');assert.ok(request?.kind==='bibliographyMutation');assert.deepEqual(request.input,{phase:'bindKey',requested:'requested',imported:'imported',pinned:'a',occupied:['occupied','a']});assert.deepEqual(outcome.value,{status:'unknown'});assert.equal((await f.db.get('select count(*) as n from citation_bindings where source_item_id=?1',['source']))?.n,1);assert.equal(f.held,0);
});

test('existing binding keeps its key, bypasses key allocation and updates once before regeneration',async t=>{
  const f=await fixture(t);await f.binding();const result=await bind(f.runtime,input,state());assert.equal(result.citationKey,'existing');assert.equal(result.bibtexEntry,'normalized:draft');assert.equal(f.requests.some(request=>request.kind==='bibliographyMutation'),false);assert.deepEqual(f.lifecycle,['adopt','publish','regenerate']);
});

test('missing active library source rejects before any binding mutation',async t=>{
  const f=await fixture(t),outcome=state();await assert.rejects(bind(f.runtime,{...input,literatureItemId:'inactive'},outcome),error=>nativeFailure(error,'citation_source_not_found'));assert.deepEqual(outcome.value,{status:'notStarted'});assert.equal(f.requests.some(request=>request.kind==='bibliographyMutation'),false);assert.deepEqual(await f.db.all('select * from citation_bindings'),[]);
});

for(const mode of ['failure','need','unexpected'] as const)test('post-insert read-back '+mode+' never replays the committed insert',async t=>{
  const f=await fixture(t),outcome=state(),original=f.runtime.binding.bind(f.runtime),sentinel=Symbol('unexpected readback');let faults=0;Object.assign(f.runtime,{async binding(db:typeof f.db,source:string){const row=await original(db,source);if(row!==null){faults++;if(mode==='failure')throw Flow.original(new WritingError('Database',new Error('readback')));if(mode==='need')throw Flow.need<WritingError,Need>({kind:'Recapture'});throw sentinel;}return row;}});
  await assert.rejects(bind(f.runtime,input,outcome),error=>mode==='unexpected'?error===sentinel:nativeFailure(error,mode==='need'?'plugin_host_response_mismatch':'storage_error'));assert.equal(faults,1);assert.equal((await f.db.get('select count(*) as n from citation_bindings'))?.n,1);assert.deepEqual(outcome.value,{status:'unknown'});assert.equal(f.lifecycle.includes('regenerate'),false);assert.equal(f.blocked,mode==='unexpected');assert.equal(f.held,0);
});

test('binding insert failure keeps the SQLite diagnostic and its canonical request identity',async t=>{
  const f=await fixture(t);await f.db.exec("create trigger deny_bind before insert on citation_bindings begin select raise(abort,'synthetic');end");await assert.rejects(bind(f.runtime,input,state()),error=>{assert.ok(nativeFailure(error));assert.equal(error.saveDatabaseError?.sqliteCode,'ConstraintViolation');assert.equal(error.requestId,'request-3');return true;});assert.deepEqual(await f.db.all('select * from citation_bindings'),[]);
});

test('ordered sync preserves earlier commits when a later SQL update fails',async t=>{
  const f=await fixture(t),outcome=state();await f.binding('first','a','first-old');await f.binding('second','b','second-old');await f.db.exec("create trigger deny_second before update on citation_bindings when old.source_item_id='second' begin select raise(abort,'synthetic');end");
  await assert.rejects(sync(f.runtime,[{...input,literatureItemId:'first',bibtexEntry:'one'},{...input,literatureItemId:'second',bibtexEntry:'two'}],outcome),error=>nativeFailure(error));assert.deepEqual(await f.db.all('select source_item_id,bibtex_entry from citation_bindings order by source_item_id'),[{source_item_id:'first',bibtex_entry:'normalized:one'},{source_item_id:'second',bibtex_entry:'second-old'}]);assert.deepEqual(outcome.value,{status:'unknown'});assert.equal(f.lifecycle.includes('regenerate'),false);assert.equal(f.blocked,false);
});

test('sync skips absent and inactive bindings, validates existing SQL fields and regenerates normally',async t=>{
  const f=await fixture(t);await f.binding('inactive');assert.deepEqual(await sync(f.runtime,[{...input,literatureItemId:'absent'},{...input,literatureItemId:'inactive'}],state()),status);assert.deepEqual(f.activeCalls,['inactive']);assert.equal(f.requests.some(request=>request.kind==='bibliographyAdoption'),false);assert.deepEqual(f.lifecycle,['regenerate']);await f.db.run('update citation_bindings set updated_at=null');await assert.rejects(sync(f.runtime,[{...input,literatureItemId:'inactive'}],state()),error=>nativeFailure(error));
});

for(const scope of ['all','project'] as const)test('search '+scope+' preserves snake_case SQL keys, requested scope and real rollback-before-Native replay',async t=>{
  const f=await fixture(t);await f.binding();await f.seed();const observations:unknown[]=[];Object.assign(f.runtime,{libraryAvailable(){return true;},async librarySearch(db:typeof f.db,_reader:unknown,keys:string,projectOnly:boolean,project:string,query:string){assert.equal(db.inTransaction,true);observations.push([JSON.parse(keys),projectOnly,project,query]);return [hit];}});
  assert.deepEqual(await search(f.runtime,'Ω query',scope),[{...hit,warnings:[]}]);const latest=observations.at(-1);assert.deepEqual(latest,[[{literature_item_id:'library',bound_key:null,first_imported_key:'a',imported_keys_search_text:'a'},{literature_item_id:'source',bound_key:'existing',first_imported_key:null,imported_keys_search_text:''}],scope==='project','project','Ω query']);assert.deepEqual(f.requests.map(request=>request.kind),['getProject','bibliographyMutation','bibliographyMutation']);assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);assert.equal(f.held,0);
});

test('search recapture rolls back and resumes the same complete decision prefix',async t=>{
  const f=await fixture(t);let calls=0;Object.assign(f.runtime,{libraryAvailable(){return true;},async librarySearch(){if(++calls===1)throw Flow.need<WritingError,Need>({kind:'Recapture'});return [hit];}});assert.deepEqual(await search(f.runtime,'q','all'),[{...hit,warnings:[]}]);assert.equal(calls,3);assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('search SQL failures are retained before the library port and leave no active transaction',async t=>{
  const f=await fixture(t);await f.db.exec('drop table citation_bindings');let calls=0;Object.assign(f.runtime,{libraryAvailable(){return true;},async librarySearch(){calls++;return [];}});await assert.rejects(search(f.runtime,'q','all'),error=>nativeFailure(error));assert.equal(calls,0);assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('mutation update runs the original no-op recovery/list and sends all actual SDK phases before editing',async t=>{
  const f=await fixture(t),outcome=state();await f.seed();await update(f.runtime,'entry','expected',{title:'Changed'},outcome);assert.equal((await f.db.get('select bibtex_entry from manuscript_bibliography_entries'))?.bibtex_entry,'edited');const phases=f.requests.filter(request=>request.kind==='bibliographyMutation').map(request=>request.input.phase);assert.deepEqual(phases,['validateDraft','selectUpdate','update']);assert.deepEqual(outcome.value,{status:'unknown'});assert.ok(f.lifecycle.includes('checkIdentity'));assert.equal(f.lifecycle.at(-1),'publish');
});

test('draft rejection retains finite error identity before recovery or writes',async t=>{
  const f=await fixture(t);f.setDecide(request=>request.kind==='bibliographyMutation'?{kind:'bibliographyMutation',decision:{kind:'rejected',reason:{kind:'fileConflict'}}}:f.decide(request));await assert.rejects(update(f.runtime,'entry','expected',{},state()),error=>{assert.ok(nativeFailure(error,'file_conflict'));assert.equal(error.requestId,'request-1');return true;});assert.deepEqual(f.requests.map(request=>request.kind),['bibliographyMutation']);
});

test('link selection uses the actual phase and preserves the selected binding key',async t=>{
  const f=await fixture(t);await f.binding();await link(f.runtime,'entry','source',state());assert.equal((await f.db.get('select bibtex_entry from citation_bindings'))?.bibtex_entry,'linked');const request=f.requests[0];assert.ok(request?.kind==='bibliographyMutation');assert.deepEqual(request.input,{phase:'selectLink',entryId:'entry',itemId:'source'});assert.deepEqual(f.lifecycle,['regenerate']);
});

test('removeUnused keeps the original three publication calls and atomically deletes only selected keys',async t=>{
  const f=await fixture(t),outcome=state();await f.seed();await f.db.run('insert into manuscript_bibliography_entries values(?1,?2,?3,?3,?4,?4,?5,null,null)',['keep-entry',id,'keep','bib','{}']);assert.equal(await removeUnused(f.runtime,outcome),1);assert.deepEqual(await f.db.all('select citation_key from manuscript_bibliography_entries'),[{citation_key:'keep'}]);assert.deepEqual(f.lifecycle,['adopt','publish','publish','publish']);assert.deepEqual(outcome.value,{status:'committed',itemId:id});assert.equal(f.db.inTransaction,false);
});

test('removeUnused failure rolls back preceding deletes without overwriting the original outcome rule',async t=>{
  const f=await fixture(t),outcome=state();await f.seed();await f.db.run('insert into manuscript_bibliography_entries values(?1,?2,?3,?3,?4,?4,?5,null,null)',['second',id,'b','bib','{}']);await f.db.exec("create trigger deny_delete before delete on manuscript_bibliography_entries when old.citation_key='b' begin select raise(abort,'synthetic');end");await assert.rejects(removeUnused(f.runtime,outcome),error=>{assert.ok(nativeFailure(error));assert.equal(error.queryDatabaseError?.phase,'bibliography_remove_key');return true;});assert.deepEqual(await f.db.all('select citation_key from manuscript_bibliography_entries order by citation_key'),[{citation_key:'a'},{citation_key:'b'}]);assert.deepEqual(outcome.value,{status:'notStarted'});assert.equal(f.db.inTransaction,false);
});

test('planRekey releases and recaptures through real Need replay and commits its empty original plan',async t=>{
  const f=await fixture(t),outcome=state();f.setDecide(request=>request.kind==='bibliographyRekey'?{kind:'bibliographyRekey',decision:{kind:'temporaryOwners',owners:[]}}:f.decide(request));assert.deepEqual(await planRekey(f.runtime,[],new Map(),outcome),[]);assert.deepEqual(outcome.value,{status:'committed',itemId:id});assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);assert.equal(f.requests.filter(request=>request.kind==='bibliographyRekey').length,2);
});

test('planRekey rejection keeps rollback and exact Native failure identity',async t=>{
  const f=await fixture(t),outcome=state();f.setDecide(request=>request.kind==='bibliographyRekey'?{kind:'bibliographyRekey',decision:{kind:'rejected',reason:{kind:'citationSourceNotFound'}}}:f.decide(request));await assert.rejects(planRekey(f.runtime,[],{},outcome),error=>{assert.ok(nativeFailure(error,'citation_source_not_found'));assert.equal(error.requestId,'request-3');return true;});assert.deepEqual(outcome.value,{status:'rolledBack'});assert.equal(f.db.inTransaction,false);
});

test('checkedWrite propagates unexpected apply exceptions through the original admission fence',async t=>{
  const f=await fixture(t),sentinel=Symbol('unexpected apply');await assert.rejects(f.runtime.checkedWrite(state(),async()=>true,async()=>{throw sentinel;}),error=>error===sentinel);assert.equal(f.blocked,true);assert.equal(f.held,0);
});

test('checkedWrite preserves finite Native failures without turning them into unexpected unwinds',async t=>{
  const f=await fixture(t),sentinel=failure('synthetic','finite apply failure',key);await assert.rejects(f.runtime.checkedWrite(state(),async()=>true,async()=>{throw sentinel;}),error=>error===sentinel);assert.equal(f.blocked,false);assert.equal(f.held,0);
});

for(const scope of ['all','project'] as const)test('search '+scope+' forwards exact snake-case key fields and nullable values inside its original read transaction',async t=>{
  const f=await fixture(t);await f.binding();await f.seed();await f.db.run('update manuscript_bibliography_entries set literature_item_id=?1',['source']);await f.db.run('insert into manuscript_bibliography_entries values(?1,?2,?3,?3,?4,?4,?5,?6,null)',['other-entry',id,'b','bib','{}','unbound']);let calls=0;
  Object.assign(f.runtime,{libraryAvailable:()=>true,async librarySearch(db:typeof f.db,_reader:unknown,keys:string,projectOnly:boolean,project:string,query:string){calls++;assert.equal(db.inTransaction,true);assert.equal(projectOnly,scope==='project');assert.equal(project,'project');assert.equal(query,'query');assert.deepEqual(JSON.parse(keys),[{literature_item_id:'source',bound_key:'existing',first_imported_key:'a',imported_keys_search_text:'a'},{literature_item_id:'unbound',bound_key:null,first_imported_key:'b',imported_keys_search_text:'b'}]);return [hit];}});
  assert.deepEqual(await search(f.runtime,'query',scope),[{...hit,warnings:[]}]);assert.equal(calls,2);assert.deepEqual(f.keyRequests.map(request=>request.kind==='bibliographyMutation'?request.input.phase:null),['prepareSearch','projectSearch']);assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});
