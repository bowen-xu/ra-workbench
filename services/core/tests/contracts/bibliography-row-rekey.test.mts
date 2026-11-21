import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EntryInputSerde,EntryDecisionSerde,type EntryInput,type EntryDecision,type ProjectBibliographyEntry} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import {InputSerde as RekeyInputSerde,DecisionSerde as RekeyDecisionSerde,type Input as RekeyInput,type Decision as RekeyDecision} from '@research-assistant/workbench-backend-sdk/writing-bibliography/rekey';
import {InputSerde,DecisionSerde,type Input,type Decision} from '@research-assistant/workbench-backend-sdk/writing-project';
import {DocumentCheckpointSerde} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {rawRows,readIn} from '../../src/runtime-plugins/writing-projects/files/bibliography-entries.mts';
import {planIn,type RekeyBatch} from '../../src/runtime-plugins/writing-projects/files/bibliography-rekey.mts';
import {run,read} from '../../src/runtime-plugins/writing-projects/files/bibliography-transaction.mts';
import {Runtime,Reader,Sql} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {entries} from '../../src/runtime-plugins/writing-projects/files/bibliography/read.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {fixture,entrySql,rekeySql,statements,checkpoint,files} from './bibliography-row-rekey-fixture.mts';
import {connectionWith} from './context-snapshot-fixture.mts';

const id=checkpoint.manuscriptId,phase={begin:'begin',commit:'commit',rollback:'rollback',unsettled:'unsettled'};
function writingFlow(value:unknown,kind:string):value is Flow<WritingError,never>{assert.ok(value instanceof Flow);assert.equal(value.kind,'fail');assert.ok(value.failure.error instanceof WritingError);assert.equal(value.failure.error.kind,kind);return true;}
function decideEntry(raw:EntryInput,seen:EntryInput[]):EntryDecision{
  seen.push(structuredClone(raw));const input=EntryInputSerde.decode(EntryInputSerde.encode(raw));let decision:EntryDecision;
  switch(input.kind){
    case 'prepareImported':decision={kind:'importedPrepared',entries:input.rows.map(record=>({manuscriptId:input.manuscriptId,record,current:{some:{current:true}}}))};break;
    case 'finishImported':{const r=input.entry.record;decision={kind:'entry',entry:{id:r.id,manuscriptId:input.entry.manuscriptId,citationKey:r.citationKey,baseKey:input.baseKey,originalKey:r.originalKey,originalBibtex:r.originalBibtex,bibtexEntry:r.bibtexEntry,imported:input.imported,current:{current:true},libraryItemId:r.libraryItemId,libraryItem:input.libraryItem,paths:input.paths}};break;}
    case 'prepareAutomatic':decision={kind:'automaticPrepared',entry:input.binding.state==='skip'?null:{manuscriptId:input.manuscriptId,referenceId:'binding:'+input.binding.literatureItemId,binding:input.binding,metadata:{automatic:true},readLibrary:input.binding.state!=='offline'}};break;
    case 'finishAutomatic':{const b=input.entry.binding;decision={kind:'entry',entry:{id:input.entry.referenceId,manuscriptId:input.entry.manuscriptId,citationKey:b.citationKey,baseKey:input.baseKey,originalKey:b.citationKey,originalBibtex:b.bibtexEntry,bibtexEntry:b.bibtexEntry,imported:null,current:input.entry.metadata,libraryItemId:b.literatureItemId,libraryItem:input.libraryItem,paths:[]}};break;}
  }return EntryDecisionSerde.decode(EntryDecisionSerde.encode(decision));
}

/** Only the read/replay and library I/O ports are injected. Production entries, Reader, Sql and readIn run unchanged. */
function runtimeFor(db:Connection,seen:EntryInput[],library:JsonValue|undefined){
  const sql:unknown=Reflect.construct(Sql,[new Map(Object.entries(statements)),null]);assert.ok(sql instanceof Sql);
  const runtime:unknown=Reflect.construct(Runtime,[{manuscriptId:id},sql]);assert.ok(runtime instanceof Runtime);
  Object.assign(runtime,{libraryAvailable:()=>library!==undefined,libraryItem:async()=>{assert.notEqual(library,undefined);return library;},
    async read(capture:(db:Connection,reader:Reader)=>Promise<readonly ProjectBibliographyEntry[]>){
      const reader=new Reader(),call=reader.call.bind(reader);reader.call=(input:Input)=>{if(input.kind==='bibliographyEntries')seen.push(structuredClone(input.input));return call(input);};for(let retries=0;retries<50;retries++){reader.begin();try{return await capture(db,reader);}catch(error){
        if(!(error instanceof Flow)||error.kind!=='need')throw error;const need:unknown=error.need;
        assert.ok(typeof need==='object'&&need!==null&&'kind'in need&&need.kind==='Native'&&'input'in need);
        const raw:unknown=need.input;const input=InputSerde.decode(InputSerde.encode(raw as Input));assert.equal(input.kind,'bibliographyEntries');if(input.kind!=='bibliographyEntries')throw new Error('unexpected test protocol');
        const decision:Decision={kind:'bibliographyEntries',decision:decideEntry(input.input,[])};
        reader.resolve({output:{input,decision:DecisionSerde.decode(DecisionSerde.encode(decision))},instanceId:'instance',requestId:'request'},'synthetic-package');
      }}throw new Error('finite replay did not settle');
    }});return runtime;
}
function batch(mapping:RekeyBatch['mapping']=new Map([['x','y'],['y','x']])):RekeyBatch{return {manuscriptId:id,mapping,assignments:[{referenceId:'entry-x',baseKey:'base-x',from:'x',to:'y'}]};}
async function seedRekey(f:Awaited<ReturnType<typeof fixture>>){
  await f.db.run('insert into writing_document_checkpoints values(?1,?2,?3,?4)',[id,'main.tex',9007199254740993n,new TextDecoder().decode(DocumentCheckpointSerde.encode(checkpoint))]);
  for(const [owner,key]of [['entry-x','x'],['entry-y','y']])await f.db.run('insert into manuscript_bibliography_entries values(?1,?2,?3,?3,?4,?4,?5,null,null)',[owner,id,key,'bib '+key,'{}']);
  for(const [owner,key]of [['source-x','x'],['source-y','y']])await f.db.run('insert into citation_bindings values(?1,?2,?3,?4,?5,?5,?5)',[id,owner,key,'bib '+key,'active']);
}
async function rekeyDecision(input:RekeyInput,db:Connection,seen:RekeyInput[]):Promise<RekeyDecision>{
  const value=RekeyInputSerde.decode(RekeyInputSerde.encode(input));seen.push(structuredClone(value));assert.deepEqual(value.phase==='mapping'?{}:value.mapping,{x:'y',y:'x'});
  let result:RekeyDecision;switch(value.phase){
    case 'source':result={kind:'source',text:'\\cite{y,x} 改稿'};break;
    case 'checkpoint':assert.equal(value.record?.revision,9007199254740993n);assert.deepEqual(value.record?.checkpoint,checkpoint);result={kind:'checkpoint',checkpoint:{...checkpoint,content:value.next,version:3n}};break;
    case 'temporaryOwners':result={kind:'temporaryOwners',owners:value.keys.map(([owner])=>owner)};break;
    case 'canonical':{const rows=await db.all('select citation_key from citation_bindings union all select citation_key from manuscript_bibliography_entries');assert.ok(rows.some(row=>typeof row.citation_key==='string'&&row.citation_key.startsWith('migration:')),'temporary keys precede canonical decisions');result={kind:'canonical',key:value.mapping[value.key]??value.key,text:'new '+value.key};break;}
    case 'mapping':throw new Error('mapping policy is not part of Core planner');
  }return RekeyDecisionSerde.decode(RekeyDecisionSerde.encode(result));
}

test('imported and automatic rows preserve SQL order, occupied keys, JSON integers and optional library input',async t=>{
  const f=await fixture(t);await f.seed();await f.db.run('insert into manuscript_bibliography_files values(?1,?2),(?1,?3)',[id,'first','second']);
  await f.db.run('insert into manuscript_bibliography_members values(?1,?2,?3),(?1,?2,?4)',[id,'entry','z.bib','a.bib']);
  await f.db.run('insert into manuscript_citation_key_bases values(?1,?2,?3)',[id,'entry','base']);
  for(const [source,key,state]of [['skip','b','skip'],['live','c','active'],['offline','d','offline']])await f.db.run('insert into citation_bindings values(?1,?2,?3,?4,?5,?6,?6)',[id,source,key,'bib '+key,state,'time']);
  const seen:EntryInput[]=[],libraryCalls:unknown[]=[];
  const result=await readIn(f.db,entrySql,id,input=>decideEntry(input,seen),async(_,source,entry)=>{libraryCalls.push([source,entry]);return {some:{id:source,count:9007199254740993n}};});
  assert.deepEqual(result.map(row=>row.citationKey),['a','c','d']);assert.deepEqual(result[0]?.imported,{count:9007199254740993n});assert.deepEqual(result[0]?.paths,['a.bib','z.bib']);assert.equal(result[0]?.baseKey,'base');
  assert.deepEqual(libraryCalls,[['library','entry'],['live',null]]);assert.deepEqual(result[2]?.libraryItem,null);
  assert.equal(seen[0]?.kind,'prepareImported');if(seen[0]?.kind==='prepareImported')assert.equal(seen[0].support,'first\nsecond');
  assert.deepEqual(seen.filter(x=>x.kind==='prepareAutomatic').map(x=>x.occupiedKeys),[['a'],['a'],['a','c']]);
});

test('SQL cell decoding precedes imported JSON and Native decisions, preserving database errors',async t=>{
  const f=await fixture(t);await f.seed('{');await f.db.run('update manuscript_bibliography_entries set original_key=null');let calls=0;
  await assert.rejects(readIn(f.db,entrySql,id,()=>{calls++;throw new Error('unexpected decision');},async()=>null),error=>{assert.ok(writingFlow(error,'Database'));const cause=error.failure.error.cause;assert.ok(cause instanceof Error);assert.equal(Reflect.get(cause,'code'),'InvalidColumnType');assert.equal(Reflect.get(cause,'column'),2);return true;});assert.equal(calls,0);
});

test('library failure precedes malformed imported JSON; successful library read exposes the original JSON failure',async t=>{
  const f=await fixture(t);await f.seed('{');const seen:EntryInput[]=[],sentinel=Flow.original(new WritingError('FileNotFound'));
  await assert.rejects(readIn(f.db,entrySql,id,input=>decideEntry(input,seen),async()=>{throw sentinel;}),error=>error===sentinel);
  await assert.rejects(readIn(f.db,entrySql,id,input=>decideEntry(input,[]),async()=>null),error=>writingFlow(error,'Json'));
});

test('optional base reads stop at the first typed row and restore SQLite integer mode',async t=>{
  const f=await fixture(t);await f.seed();const before=f.db.integerMode;
  const result=await readIn(f.db,{...entrySql,base:"select 'first' where ?1=?1 and ?2=?2 union all select null"},id,input=>decideEntry(input,[]),async()=>null);
  assert.equal(result[0]?.baseKey,'first');assert.equal(f.db.integerMode,before);
});

test('raw SQL errors and non-Error unwinds survive finalization and restore integer mode',async t=>{
  const f=await fixture(t);const before=f.db.integerMode,sentinel=Symbol('unwind');
  const db=connectionWith(f.db,{async prepare(sql,next){const actual=await next();return new Proxy(actual,{get(target,property){if(property==='finalize')return async()=>{await target.finalize();throw new Error('finalize');};const value:unknown=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;}});}});
  await assert.rejects(rawRows(db,'select 1',[],()=>{throw sentinel;}),error=>error===sentinel);assert.equal(f.db.integerMode,before);
  await assert.rejects(rawRows(f.db,'select * from nonexistent',[]),error=>{assert.ok(error instanceof Error);assert.equal(error instanceof Flow,false);return true;});assert.equal(f.db.integerMode,before);
});

for(const [label,json,expected]of [['SQL NULL',null,null],['JSON null','null',{some:null}],['JSON object','{"n":9007199254740993}',{some:{n:9007199254740993n}}]] as const)test('Runtime snapshot read preserves '+label+' at the Core decision boundary',async t=>{
  const f=await fixture(t);await f.seed();await f.db.run('update manuscript_bibliography_entries set library_snapshot_json=?1',[json]);const seen:EntryInput[]=[];
  await entries(runtimeFor(f.db,seen,undefined));const final=seen.findLast(x=>x.kind==='finishImported');assert.ok(final?.kind==='finishImported');assert.deepEqual(final.libraryItem,expected);
});

test('Runtime wraps live library JSON in Some and classifies stored SQL/JSON errors separately',async t=>{
  const f=await fixture(t);await f.seed();const seen:EntryInput[]=[];await entries(runtimeFor(f.db,seen,{id:'live'}));const final=seen.findLast(x=>x.kind==='finishImported');assert.ok(final?.kind==='finishImported');assert.deepEqual(final.libraryItem,{some:{id:'live'}});
  await f.db.run('update manuscript_bibliography_entries set library_snapshot_json=?1',['{']);await assert.rejects(entries(runtimeFor(f.db,[],undefined)),error=>writingFlow(error,'Json'));
  await f.db.run('update manuscript_bibliography_entries set library_snapshot_json=?1',[1]);await assert.rejects(entries(runtimeFor(f.db,[],undefined)),error=>writingFlow(error,'Database'));
});

for(const kind of ['Map','record'] as const)test('rekey accepts '+kind+' mapping through actual SDK phase codec and commits key swap, checkpoint and redo together',async t=>{
  const f=await fixture(t);await seedRekey(f);const seen:RekeyInput[]=[],before=f.db.integerMode;
  const result=await planIn(f.db,rekeySql,batch(kind==='Map'?new Map([['x','y'],['y','x']]):{x:'y',y:'x'}),async()=>files,async path=>{assert.equal(path,'main.tex');return [checkpoint.content,checkpoint.savedSha256] as const;},input=>rekeyDecision(input,f.db,seen));
  assert.equal(result.result.ok,true);assert.equal(result.requiresRecovery,false);assert.equal(f.db.inTransaction,false);assert.equal(f.db.integerMode,before);
  assert.deepEqual(seen.map(x=>x.phase),['source','checkpoint','temporaryOwners','canonical','canonical','temporaryOwners','canonical','canonical']);
  assert.deepEqual(await f.db.all('select id,citation_key,bibtex_entry from manuscript_bibliography_entries order by id'),[{id:'entry-x',citation_key:'y',bibtex_entry:'new x'},{id:'entry-y',citation_key:'x',bibtex_entry:'new y'}]);
  const saved=(await rawRows(f.db,'select revision,checkpoint_json from writing_document_checkpoints',[]))[0];assert.equal(saved?.[0],9007199254740994n);assert.equal(typeof saved?.[1],'string');if(typeof saved?.[1]!=='string')throw new Error('missing checkpoint');assert.equal(DocumentCheckpointSerde.decode(Buffer.from(saved[1])).content,'\\cite{y,x} 改稿');
  const base=await f.db.get('select base_key from manuscript_citation_key_bases');assert.equal(base?.base_key,'base-x');const redo=await f.db.get('select payload_json from manuscript_citation_key_writes');assert.equal(typeof redo?.payload_json,'string');if(typeof redo?.payload_json!=='string')throw new Error('missing redo');assert.deepEqual(JSON.parse(redo.payload_json),[{path:'main.tex',previous:checkpoint.savedSha256,content:'\\cite{y,x} 改稿'}]);
});

test('canonical rejection after temporary keys rolls back checkpoints, keys, bases and redo',async t=>{
  const f=await fixture(t);await seedRekey(f);const before=await f.state();let reached=false;
  const result=await planIn(f.db,rekeySql,batch(),async()=>files,async()=>[checkpoint.content,checkpoint.savedSha256],async input=>{if(input.phase==='canonical'){reached=true;assert.match(String((await f.db.get('select citation_key from citation_bindings'))?.citation_key),/^migration:/);return {kind:'rejected',reason:{kind:'citationSourceNotFound'}};}return rekeyDecision(input,f.db,[]);});
  assert.ok(reached);assert.equal(result.result.ok,false);if(!result.result.ok)writingFlow(result.result.error,'CitationSourceNotFound');assert.equal(result.requiresRecovery,false);assert.deepEqual(await f.state(),before);assert.equal(f.db.inTransaction,false);
});

test('Native suspension rolls back the prefix and is preserved for replay',async t=>{
  const f=await fixture(t);await seedRekey(f);const before=await f.state(),pause=Flow.need<WritingError,{phase:string}>({phase:'canonical'});
  const result=await planIn< {phase:string} >(f.db,rekeySql,batch(),async()=>files,async()=>[checkpoint.content,checkpoint.savedSha256],async input=>{if(input.phase==='canonical')throw pause;return rekeyDecision(input,f.db,[]);});
  assert.equal(result.result.ok,false);if(!result.result.ok)assert.equal(result.result.error,pause);assert.equal(result.requiresRecovery,false);assert.deepEqual(await f.state(),before);
});

test('checkpoint SQL type failure precedes JSON parsing and keeps the exact read phase',async t=>{
  const f=await fixture(t);await seedRekey(f);await f.db.run('update writing_document_checkpoints set revision=-1,checkpoint_json=?1',['{']);const seen:RekeyInput[]=[];
  const result=await planIn(f.db,rekeySql,batch(),async()=>files,async()=>[checkpoint.content,checkpoint.savedSha256],input=>rekeyDecision(input,f.db,seen));
  assert.equal(result.result.ok,false);if(result.result.ok)throw new Error('expected failure');writingFlow(result.result.error,'Database');assert.equal(result.result.error.failure.cause.kind,'sourceDatabase');if(result.result.error.failure.cause.kind==='sourceDatabase')assert.equal(result.result.error.failure.cause.error.phase,'bibliography_rekey_checkpoint_read');assert.deepEqual(seen.map(x=>x.phase),['source']);assert.equal(f.db.inTransaction,false);
});

test('file conflict and TextFileError retain original categories before any Native request',async t=>{
  const f=await fixture(t);let calls=0;const decide=()=>{calls++;throw new Error('unexpected Native request');};
  const conflict=await planIn(f.db,rekeySql,batch(),async()=>files,async()=>['text','changed'],decide);assert.equal(conflict.result.ok,false);if(!conflict.result.ok)writingFlow(conflict.result.error,'FileConflict');
  const missing=await planIn(f.db,rekeySql,batch(),async()=>files,async()=>{throw new TextFileError('FileNotFound');},decide);assert.equal(missing.result.ok,false);if(!missing.result.ok)writingFlow(missing.result.error,'FileNotFound');assert.equal(calls,0);assert.equal(f.db.inTransaction,false);
});

test('unexpected unwind is never converted to a Native need and retains the outer recovery fence',async t=>{
  const f=await fixture(t),sentinel=Symbol('unexpected');
  await assert.rejects(planIn(f.db,rekeySql,batch(),async()=>files,async()=>{throw sentinel;},()=>{throw new Error('unexpected');}),error=>error===sentinel);assert.equal(f.db.inTransaction,true);
});

test('failed COMMIT from a deferred constraint rolls back and preserves the SQLite commit phase',async t=>{
  const f=await fixture(t);await f.db.exec('pragma foreign_keys=on;create table parent(id integer primary key);create table child(id integer references parent(id) deferrable initially deferred)');
  const result=await run(f.db,phase,async db=>{await db.run('insert into child values(1)');return 'would-commit';});assert.equal(result.result.ok,false);if(result.result.ok)throw new Error('expected failure');writingFlow(result.result.error,'Database');const cause=result.result.error.failure.cause;assert.equal(cause.kind,'sourceDatabase');if(cause.kind==='sourceDatabase'){assert.equal(cause.error.phase,'commit');assert.equal(cause.error.sqliteCode,'ConstraintViolation');}assert.equal(result.requiresRecovery,false);assert.deepEqual(await f.db.all('select * from child'),[]);
});

test('unsettled rollback cannot resume a Native need and preserves the underlying DataError',async t=>{
  const f=await fixture(t);const db=connectionWith(f.db,{async exec(sql,next){if(sql==='ROLLBACK')return;await next();}});
  const result=await read<string,string>(db,phase,async()=>{throw Flow.need('resume');});assert.equal(result.requiresRecovery,true);assert.equal(result.result.ok,false);if(result.result.ok)throw new Error('expected failure');writingFlow(result.result.error,'Storage');const storage=result.result.error.failure.error.cause;assert.ok(storage instanceof StorageError);assert.ok(storage.cause instanceof DataError);assert.equal(storage.cause.kind,'Unavailable');assert.equal(storage.code,'DATA_RUNTIME_UNAVAILABLE');assert.ok(storage.message.includes(storage.cause.message));assert.equal(result.rollbackError?.code,'unsettled');assert.equal(f.db.inTransaction,true);
});

test('checkpoint JSON failures stay JSON errors after the typed SQL row and before checkpoint decisions',async t=>{
  const f=await fixture(t);await seedRekey(f);await f.db.run('update writing_document_checkpoints set checkpoint_json=?1',['{']);const seen:RekeyInput[]=[];
  const result=await planIn(f.db,rekeySql,batch(),async()=>files,async()=>[checkpoint.content,checkpoint.savedSha256],input=>rekeyDecision(input,f.db,seen));
  assert.equal(result.result.ok,false);if(result.result.ok)throw new Error('expected failure');writingFlow(result.result.error,'Json');assert.deepEqual(seen.map(x=>x.phase),['source']);assert.equal(f.db.inTransaction,false);
});
