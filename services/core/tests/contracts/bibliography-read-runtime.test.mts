import assert from'node:assert/strict';
import {test}from'node:test';
import {WritingError}from'../../src/agent/writing-error.mts';
import {StorageError}from'../../src/storage/error.mts';
import {DataError}from'../../src/data-interface/error.mts';
import {PluginDataError}from'../../src/data-interface/plugin-resources.mts';
import {NativeHostError}from'../../src/runtime-plugins/native/diagnostics.mts';
import {Flow}from'../../src/ai/structured-resource-validation/flow.mts';
import {TextFileError}from'../../src/scoped-text-files.mts';
import {Reader,type Need}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import * as read from'../../src/runtime-plugins/writing-projects/files/bibliography/read.mts';
import {fixture,id,key,manuscript,status}from'./bibliography-read-runtime-fixture.mts';

function nativeError(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);assert.equal(error.packageKey,key);return true;}

test('bindings and strings return typed SQL rows and reject wrong cell types as original Database errors',async t=>{
  const f=await fixture(t);await f.db.run('insert into citation_bindings values(?1,?2,?3,?4,?5,?6,?6)',[id,'source','a','bib','active','time']);
  assert.deepEqual(await f.runtime.bindings(f.db),[{manuscriptId:id,literatureItemId:'source',citationKey:'a',bibtexEntry:'bib',state:'active',pinnedAt:'time',updatedAt:'time'}]);
  assert.deepEqual(await f.runtime.strings(f.db,'project-bibliography-entry-support.v1.sql'),[]);await f.db.run('insert into manuscript_bibliography_files values(?1,?2)',[id,'Ω']);assert.deepEqual(await f.runtime.strings(f.db,'project-bibliography-entry-support.v1.sql'),['Ω']);
  await f.db.run('update citation_bindings set pinned_at=null');await assert.rejects(f.runtime.bindings(f.db),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'Database');return true;});
  await f.db.run('update manuscript_bibliography_files set support_content=null');await assert.rejects(f.runtime.strings(f.db,'project-bibliography-entry-support.v1.sql'),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'Database');return true;});
});

test('production Runtime.read releases each DatabaseGuard before Native and replays the exact project/status prefix',async t=>{
  const f=await fixture(t);assert.deepEqual(await f.runtime.read((db,reader)=>f.runtime.statusIn(db,reader)),status);
  assert.deepEqual(f.requests.map(input=>input.kind),['getProject','citationMetadata']);const request=f.requests[1];assert.ok(request?.kind==='citationMetadata');assert.deepEqual(request.data,{rows:[[{kind:'text',value:'refs.bib'},{kind:'null',value:null},{kind:'null',value:null},{kind:'text',value:'ready'}]]});assert.equal(f.held,0);assert.equal(f.blocked,false);
  for(let i=0;i<f.events.length;i++)if(f.events[i]?.startsWith('native:'))assert.equal(f.events[i-1],'release');assert.deepEqual(f.runtime.last,['instance','request-2']);
});

test('status SQL column failure is detected before metadata decision and keeps the preceding request identity',async t=>{
  const f=await fixture(t);await f.db.run('update managed_bibliographies set relative_path=null');await assert.rejects(f.runtime.read((db,reader)=>f.runtime.statusIn(db,reader)),error=>{assert.ok(nativeError(error,'storage_error'));assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-1');assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});assert.deepEqual(f.requests.map(input=>input.kind),['getProject']);assert.equal(f.blocked,false);assert.equal(f.held,0);
});

test('changed SQL observations truncate the production Reader prefix and request the project again',async t=>{
  const f=await fixture(t);f.setDecide(async input=>{assert.equal(input.kind,'getProject');if(f.requests.length===1)await f.db.run('update projects set title=?1',['Changed']);return {kind:'project',manuscript};});const result=await f.runtime.read((db,reader)=>read.project(f.runtime,db,reader));assert.equal(result[0].id,id);assert.equal(f.requests.length,2);const first=f.requests[0],second=f.requests[1];assert.ok(first?.kind==='getProject'&&second?.kind==='getProject');assert.notDeepEqual(first.rows,second.rows);assert.equal(f.held,0);
});

test('project identity mismatch remains a finite response error rather than a new Native request',async t=>{
  const f=await fixture(t);f.setDecide(()=>({kind:'project',manuscript:{...manuscript,id:'other'}}));await assert.rejects(f.runtime.read((db,reader)=>read.project(f.runtime,db,reader)),error=>nativeError(error,'plugin_host_response_mismatch'));assert.equal(f.requests.length,1);assert.equal(f.blocked,false);
});

test('project and file resource failures retain PluginDataError and the underlying storage cause',async t=>{
  const f=await fixture(t),cause=new PluginDataError('resource_failed','resource unavailable',key,'writing.project',1,'read');f.setResourceError(cause);
  for(const action of [()=>read.project(f.runtime,f.db,new Reader()),()=>read.files(f.runtime,f.db,new Reader(),{rows:[]})])await assert.rejects(action(),error=>{assert.ok(error instanceof Flow);assert.equal(error.kind,'fail');assert.equal(error.failure.cause.kind,'sourceData');if(error.failure.cause.kind==='sourceData')assert.equal(error.failure.cause.error,cause);const writing:unknown=error.failure.error;assert.ok(writing instanceof WritingError);const storage=writing.cause;assert.ok(storage instanceof StorageError);assert.ok(storage.cause instanceof DataError);assert.equal(storage.code,'DATA_RUNTIME_UNAVAILABLE');return true;});
  await assert.rejects(f.runtime.read((db,reader)=>read.project(f.runtime,db,reader)),error=>{assert.ok(nativeError(error,'resource_failed'));assert.equal(error.dataError,cause);return true;});assert.equal(f.requests.length,0);assert.equal(f.blocked,false);
});

for(const label of ['Error','symbol'] as const)test('unexpected '+label+' from resource capture escapes unchanged and blocks admission',async t=>{
  const f=await fixture(t),cause=label==='Error'?new Error('unexpected resource failure'):Symbol('unexpected');f.setResourceError(cause);await assert.rejects(f.runtime.read((db,reader)=>read.project(f.runtime,db,reader)),error=>error===cause);assert.equal(f.blocked,true);assert.equal(f.held,0);assert.deepEqual(f.events,['acquire','block','release']);assert.equal(f.requests.length,0);
});

test('known WritingError failure is translated after disposal without blocking admission',async t=>{
  const f=await fixture(t);await assert.rejects(f.runtime.read(async()=>{throw Flow.original(new WritingError('FileNotFound'));}),error=>nativeError(error,'not_found'));assert.equal(f.blocked,false);assert.equal(f.held,0);assert.deepEqual(f.events,['acquire','release']);
});

test('active transaction suspension blocks the next acquisition after the original Native resume',async t=>{
  const f=await fixture(t);await assert.rejects(f.runtime.read(async(db,reader)=>{await db.exec('BEGIN DEFERRED');return reader.call({kind:'getProject',manuscriptId:id,rows:{rows:[]}});}),error=>nativeError(error,'storage_error'));assert.equal(f.blocked,true);assert.equal(f.held,0);assert.equal(f.db.inTransaction,true);assert.deepEqual(f.events,['acquire','block','release','native:getProject']);
});

for(const cause of [new StorageError('DatabaseBusy'),new DataError('Unavailable')])test('storage acquisition '+cause.name+' keeps the original host failure category',async t=>{
  const f=await fixture(t);f.setAcquisition(cause);await assert.rejects(f.runtime.read(async()=>true),error=>{assert.ok(nativeError(error,'storage_error'));assert.ok(error.message.includes(cause.message));return true;});assert.deepEqual(f.events,[]);assert.equal(f.requests.length,0);
});

test('retention preserves imported/automatic pairs and reads source files only after capture release',async t=>{
  const f=await fixture(t);await f.seed();await f.db.run('insert into citation_bindings values(?1,?2,?3,?4,?5,?6,?6)',[id,'source','automatic','bib-auto','active','time']);
  const observed:unknown[]=[];f.setDecide(input=>{switch(input.kind){case'getProject':return {kind:'project',manuscript};case'listFiles':return {kind:'files',files:[]};case'bibliographyPublication':observed.push(input.input);if(input.input.kind==='sourcePaths')return {kind:'bibliographyPublication',decision:{kind:'sourcePaths',paths:['main.tex','part.tex']}};if(input.input.kind==='retention')return {kind:'bibliographyPublication',decision:input.input.sources===null?{kind:'needSources'}:{kind:'retained',keys:['a','automatic']}};throw new Error('unexpected publication input');default:throw new Error('unexpected retention fixture');}});
  assert.deepEqual(await f.runtime.retainedWithImports(false),['a','automatic']);const final=observed.at(-1);assert.deepEqual(final,{kind:'retention',sources:['text main.tex','text part.tex'],automatic:[['automatic','bib-auto']],imported:[['a','@article{a,title={原文}}']],preserveImported:false});assert.ok(f.events.includes('file:main.tex'));assert.equal(f.held,0);assert.equal(f.blocked,false);
});

test('retention file failures keep their category and last Native request identity',async t=>{
  const f=await fixture(t);f.setFileError(new TextFileError('FileNotFound'));f.setDecide(input=>{if(input.kind==='getProject')return {kind:'project',manuscript};if(input.kind==='listFiles')return {kind:'files',files:[]};if(input.kind==='bibliographyPublication')return {kind:'bibliographyPublication',decision:input.input.kind==='sourcePaths'?{kind:'sourcePaths',paths:['main.tex']}:{kind:'needSources'}};throw new Error('unexpected');});
  await assert.rejects(f.runtime.retained(),error=>{assert.ok(nativeError(error,'not_found'));assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-'+f.requests.length);return true;});assert.equal(f.held,0);
});

test('recordStatus keeps original upsert and SQL error metadata',async t=>{
  const f=await fixture(t);await f.runtime.recordStatus(f.db,'refs.bib','hash','ready');const first=await f.db.get('select * from managed_bibliographies');assert.equal(first?.relative_path,'refs.bib');assert.equal(first?.content_hash,'hash');assert.equal(typeof first?.generated_at,'string');await f.runtime.recordStatus(f.db,'renamed.bib',null,'dirty');const second=await f.db.get('select * from managed_bibliographies');assert.equal(second?.generated_at,first?.generated_at);assert.equal(second?.content_hash,null);assert.equal(second?.relative_path,'renamed.bib');await f.db.exec('drop table managed_bibliographies');await assert.rejects(f.runtime.recordStatus(f.db,'refs.bib',null,'dirty'),error=>{assert.ok(nativeError(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});
});

test('write records unknown before execution and fences only errors leaving an active transaction',async t=>{
  const f=await fixture(t);const outcome:{value:{status:'rolledBack'|'unknown'}}={value:{status:'rolledBack'}};const sentinel=new Error('write');await assert.rejects(f.runtime.write(outcome,async db=>{assert.deepEqual(outcome.value,{status:'unknown'});await db.exec('BEGIN DEFERRED');throw sentinel;}),error=>error===sentinel);assert.equal(f.db.inTransaction,true);assert.equal(f.blocked,true);assert.equal(f.held,0);
});

test('write maps acquisition failures before changing the outcome',async t=>{
  const f=await fixture(t);f.setAcquisition(new DataError('Unavailable'));const outcome:{value:{status:'rolledBack'|'unknown'}}={value:{status:'rolledBack'}};await assert.rejects(f.runtime.write(outcome,async()=>{throw new Error('must not execute');}),error=>nativeError(error,'storage_error'));assert.deepEqual(outcome.value,{status:'rolledBack'});assert.deepEqual(f.events,[]);
});

test('raw rows preserve the existing unknown-argument boundary and validate native SQLite bind values',async t=>{
  const f=await fixture(t);await f.db.run('insert into manuscript_bibliography_files values(?1,?2)',[id,'support']);const args:readonly unknown[]=[id];assert.deepEqual(await read.rows(f.runtime,f.db,'project-bibliography-entry-support.v1.sql',args),[['support']]);
  await assert.rejects(read.rows(f.runtime,f.db,'project-bibliography-entry-support.v1.sql',[{invalid:'object'}]),error=>{assert.ok(error instanceof TypeError);assert.equal(error.message,'Invalid SQLite bind value');return true;});
});
