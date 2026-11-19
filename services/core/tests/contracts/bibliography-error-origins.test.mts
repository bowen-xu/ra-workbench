import assert from'node:assert/strict';
import {test}from'node:test';
import {original,Reader,Runtime,bibliography}from'../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {linkImported}from'../../src/runtime-plugins/writing-projects/files/bibliography/mutation.mts';
import {WritingError}from'../../src/agent/writing-error.mts';
import {TextFileError}from'../../src/scoped-text-files.mts';
import {Flow}from'../../src/ai/structured-resource-validation/flow.mts';
import {NativeHostError}from'../../src/runtime-plugins/native/diagnostics.mts';
import {PublicationProofCache,PublicationProofs}from'../../src/storage/publication-proofs.mts';
import {PublicationDecisionSerde}from'@research-assistant/workbench-backend-sdk/writing-bibliography';
import type {AdoptionInput,AdoptionDecision}from'@research-assistant/workbench-backend-sdk/writing-bibliography/adoption';
import {fixture}from'./bibliography-error-origins-fixture.mts';
import {fixture as runtimeFixture,key,id}from'./bibliography-read-runtime-fixture.mts';

function nativeFailure(error:unknown,code='storage_error'):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);assert.equal(error.packageKey,key);return true;}

test('known WritingError retains its exact identity and Original cause without reclassification',()=>{
  const cause=new WritingError('ManagedBibliography','references.bib');for(const flow of [original(cause),original(cause,'Database'),original(cause,'TextFile')]){assert.equal(flow.kind,'fail');assert.equal(flow.failure.error,cause);assert.equal(flow.failure.cause.kind,'original');}
});
for(const kind of ['Database','Json','Io'] as const)test('explicit '+kind+' origin classifies an otherwise identical native Error',()=>{
  const cause=new Error('same underlying cause'),flow=original(cause,kind);assert.equal(flow.kind,'fail');assert.equal(flow.failure.error.kind,kind);assert.equal(flow.failure.error.cause,cause);assert.equal(flow.failure.cause.kind,'original');assert.ok(flow.failure.error.message.includes(cause.message));
});

test('TextFile origin preserves finite categories and the underlying I/O cause',()=>{
  for(const kind of ['FileNotFound','FileConflict','InvalidPath','UnsupportedEncoding','Io'] as const){const cause=new Error('io cause'),text=new TextFileError(kind,cause),flow=original(text,'TextFile');assert.equal(flow.failure.error.kind,kind);assert.equal(flow.failure.error.cause,cause);assert.equal(flow.failure.cause.kind,'original');}
});

test('unknown origins and unexpected non-errors never become a generic domain failure',()=>{
  const symbol=Symbol('unexpected'),untyped=new Error('no original source type'),need=Flow.need({kind:'Recapture'});assert.throws(()=>original(symbol,'Database'),error=>error===symbol);assert.throws(()=>original(untyped,'TextFile'),error=>error===untyped);assert.throws(()=>Reflect.apply(original,undefined,[untyped]),error=>error===untyped);assert.throws(()=>original(need,'Json'),error=>error===need);
});

for(const entry of ['writing','library'] as const)test('Reader '+entry+' digest serialization reports the original Io failure before any Native request',()=>{
  const reader=new Reader();assert.throws(()=>entry==='writing'?Reflect.apply(reader.call,reader,[{kind:'unknown'}]):Reflect.apply(Reader.libraryDigest,Reader,[{kind:'unknown'}]),error=>{assert.ok(error instanceof Flow);assert.equal(error.kind,'fail');assert.equal(error.failure.error.kind,'Io');assert.equal(error.failure.cause.kind,'original');return true;});assert.equal(reader.cache.length,0);assert.equal(reader.last,null);
});

for(const [label,json,expected]of [['null','null',null],['number','3',null],['boolean','true',null],['string','"text"',null],['array','[]',null],['object-non-string','{"rawBibtex":4}',null],['object-string','{"rawBibtex":"@article{original}"}','@article{original}']] as const)test('linkImported preserves '+label+' metadata and the original optional template',async t=>{
  const f=await fixture(t,json),outcome={value:{status:'notStarted'} as {status:'notStarted'|'unknown'}};await linkImported(f.runtime,'entry','live-library',outcome);assert.deepEqual(f.templates,[expected]);const row=await f.db.get('select literature_item_id,library_snapshot_json,bibtex_entry from manuscript_bibliography_entries');assert.equal(row?.literature_item_id,'live-library');assert.equal(row?.library_snapshot_json,'{"id":"live-library","count":9007199254740993}');assert.equal(row?.bibtex_entry,'@article{a,title={Changed}}');assert.deepEqual(outcome.value,{status:'unknown'});
});

test('linkImported JSON failure remains Json and precedes Native canonicalization',async t=>{
  const f=await fixture(t,'{');await assert.rejects(linkImported(f.runtime,'entry','live-library',{value:{status:'notStarted'}}),error=>{assert.ok(nativeFailure(error));assert.match(error.message,/写作状态序列化失败/);assert.equal(error.saveDatabaseError,null);return true;});assert.equal(f.requests.length,0);
});

test('linkImported SQL column failure precedes malformed JSON and retains Database diagnostics',async t=>{
  const f=await fixture(t,'{');await f.db.run('update manuscript_bibliography_entries set citation_key=null');await assert.rejects(linkImported(f.runtime,'entry','live-library',{value:{status:'notStarted'}}),error=>{assert.ok(nativeFailure(error));assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});assert.equal(f.requests.length,0);
});

test('library failures keep priority over the following SQL and JSON reads',async t=>{
  const f=await fixture(t,'{');Object.assign(f.runtime,{async libraryItem(){throw Flow.original(new WritingError('CitationSourceNotFound'));}});await assert.rejects(linkImported(f.runtime,'entry','live-library',{value:{status:'notStarted'}}),error=>nativeFailure(error,'citation_source_not_found'));assert.equal(f.requests.length,0);
});

test('linkImported SQL write failure retains safe SQLite diagnostics and Native identity',async t=>{
  const f=await fixture(t);await f.db.exec("create trigger deny_link before update on manuscript_bibliography_entries begin select raise(abort,'synthetic trigger');end");await assert.rejects(linkImported(f.runtime,'entry','live-library',{value:{status:'notStarted'}}),error=>{assert.ok(nativeFailure(error));assert.equal(error.saveDatabaseError?.phase,'bibliography');assert.equal(error.saveDatabaseError?.sqliteCode,'ConstraintViolation');assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-1');return true;});assert.equal(f.templates.length,1);assert.equal((await f.db.get('select literature_item_id from manuscript_bibliography_entries'))?.literature_item_id,'library');
});

test('linkImported apply serialization fails as Json before issuing SQL',async t=>{
  const f=await fixture(t);Object.assign(f.runtime,{async checkedWrite(_outcome:unknown,_capture:unknown,apply:(db:typeof f.db,value:unknown)=>Promise<void>){return apply(f.db,[{number:Number.NaN},'text']);}});
  await assert.rejects(linkImported(f.runtime,'entry','live-library',{value:{status:'notStarted'}}),error=>{assert.ok(nativeFailure(error));assert.match(error.message,/写作状态序列化失败/);assert.equal(error.saveDatabaseError,null);return true;});assert.equal((await f.db.get('select literature_item_id from manuscript_bibliography_entries'))?.literature_item_id,'library');
});

test('bibliography facade passes the exact SDK fingerprint bytes to the original proof cache',async t=>{
  const f=await runtimeFixture(t),bytes=Uint8Array.from({length:32},(_,i)=>i),proofs=new PublicationProofs(new PublicationProofCache());proofs.record(id,bytes);Object.assign(f.operation.store,{publicationProofs:()=>proofs});
  const proof=PublicationDecisionSerde.decode(Buffer.from(JSON.stringify({kind:'proof',fingerprint:Array.from(bytes)})));assert.equal(proof.kind,'proof');if(proof.kind!=='proof')throw new Error('invalid fixture proof');const seen:AdoptionInput[]=[],events:string[]=[];const patches:Record<string,unknown>={async adopt(){},async fingerprint(){return proof.fingerprint;},async adoptionDecision(input:AdoptionInput):Promise<AdoptionDecision>{seen.push(input);return {kind:'publicationChosen',result:input.kind==='publication'&&input.proofCurrent===null?'needProof':'verify'};},async verify(){events.push('verify');},async entries(){return [];}};
  const descriptors=new Map(Object.keys(patches).map(name=>[name,Object.getOwnPropertyDescriptor(Runtime.prototype,name)]));try{for(const [name,value]of Object.entries(patches))Object.defineProperty(Runtime.prototype,name,{configurable:true,writable:true,value});const result:unknown=await Reflect.apply(bibliography,undefined,[f.operation,f.runtime.sql,{kind:'List',includeUnusedAutomatic:true},{value:{status:'notStarted'}}]);assert.deepEqual(result,{kind:'Bibliography',entries:[]});assert.deepEqual(seen,[{kind:'publication',always:false,proofCurrent:null},{kind:'publication',always:false,proofCurrent:true}]);assert.deepEqual(events,['verify']);}finally{for(const [name,descriptor]of descriptors)if(descriptor)Object.defineProperty(Runtime.prototype,name,descriptor);else Reflect.deleteProperty(Runtime.prototype,name);}
});
