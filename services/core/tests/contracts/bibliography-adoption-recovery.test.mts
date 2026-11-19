import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdir} from 'node:fs/promises';
import {Reader,type Need} from '../../src/runtime-plugins/writing-projects/files/bibliography.mts';
import {adoptIn} from '../../src/runtime-plugins/writing-projects/files/bibliography-adoption.mts';
import {adoptWithOriginals} from '../../src/runtime-plugins/writing-projects/files/bibliography/adoption.mts';
import {restore,regenerate,registered} from '../../src/runtime-plugins/writing-projects/files/bibliography/recovery.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import type {OutcomeState} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import {fixture,defaultAdoption,entry,adoptionSql,parsed,id,key,sha,oldHash,importedPath,importedText} from './bibliography-adoption-recovery-fixture.mts';
import {defaultPublication,originalText} from './bibliography-publication-proof-fixture.mts';
function outcome():OutcomeState{return {value:{status:'notStarted'}};}
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}

for(const [label,option,snapshot,source]of [
 ['None',null,null,null],['SomeNull',{some:null},'null',null],['object',{some:{id:'source',count:9007199254740993n}},'{"id":"source","count":9007199254740993}', 'source'],['array',{some:[1n]},'[1]',null],['integer',{some:4n},'4',null],['text',{some:'text'},'"text"',null],['boolean',{some:true},'true',null]
] satisfies readonly (readonly [string,JsonOption,string|null,string|null])[])test('adoption transaction preserves '+label+' library option and exact snapshot bytes',async t=>{
 const f=await fixture(t),seen:JsonOption[]=[];const attempt=await adoptIn(f.db,adoptionSql,f.batch,async()=>sha(importedText),input=>{if(input.kind==='canonicalEntry')seen.push(input.library);return defaultAdoption(input);},async()=>option);assert.equal(attempt.result.ok,true);assert.equal(attempt.requiresRecovery,false);assert.equal(f.db.inTransaction,false);const rows=await f.rows();assert.equal(rows.files.length,1);assert.equal(rows.entries[0]?.library_snapshot_json,snapshot);assert.equal(rows.entries[0]?.literature_item_id,source);assert.equal(rows.entries[0]?.imported_draft_json,'{"count":9007199254740993}');assert.equal(rows.members[0]?.relative_path,importedPath);assert.equal(rows.members[0]?.entry_id,rows.entries[0]?.id);assert.deepEqual(seen,[option]);
});

test('registered integer bool skips the original hash callback while REAL is rejected as SQL failure',async t=>{
 const f=await fixture(t);const occupied=await adoptIn(f.db,{...adoptionSql,registered:'select -1 where ?1 is not null and ?2 is not null'},f.batch,async()=>{throw new Error('must skip');},defaultAdoption,async()=>null);assert.equal(occupied.result.ok,true);assert.equal((await f.rows()).files.length,0);const invalid=await adoptIn(f.db,{...adoptionSql,registered:'select cast(0 as real) where ?1 is not null and ?2 is not null'},f.batch,async()=>sha(importedText),defaultAdoption,async()=>null);assert.equal(invalid.result.ok,false);if(invalid.result.ok)throw new Error('expected failure');assert.equal(invalid.result.error.kind,'fail');assert.equal(invalid.result.error.failure.cause.kind,'sourceDatabase');if(invalid.result.error.failure.cause.kind==='sourceDatabase')assert.equal(invalid.result.error.failure.cause.error.phase,'bibliography_adoption_registered');assert.equal(f.db.inTransaction,false);
});

test('opaque Need escapes only after rollback and retains its original identity',async t=>{
 const f=await fixture(t),need={token:Symbol('opaque')};const attempt=await adoptIn<typeof need>(f.db,adoptionSql,f.batch,async()=>sha(importedText),()=>{throw Flow.need<WritingError,typeof need>(need);},async()=>null);assert.equal(attempt.result.ok,false);if(attempt.result.ok)throw new Error('expected need');assert.equal(attempt.result.error.kind,'need');assert.equal(attempt.result.error.need,need);assert.equal(attempt.requiresRecovery,false);assert.equal(f.db.inTransaction,false);assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});
});

test('known hash failure retains WritingError identity and rolls back all attempted adoption',async t=>{
 const f=await fixture(t),failure=new WritingError('FileConflict');const attempt=await adoptIn(f.db,adoptionSql,f.batch,async()=>{throw failure;},defaultAdoption,async()=>null);assert.equal(attempt.result.ok,false);if(attempt.result.ok)throw new Error('expected failure');assert.equal(attempt.result.error.failure.error,failure);assert.equal(f.db.inTransaction,false);assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});
});

test('adopt owner rolls back before every finite Native wait, then commits original file/entry/member rows',async t=>{
 const f=await fixture(t),saved=outcome(),observed:string[]=[];f.setAdoption(async input=>{assert.equal(f.held,0);assert.equal(f.db.inTransaction,false);if(input.kind==='validateEntry'||input.kind==='canonicalEntry')assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});observed.push(input.kind);return defaultAdoption(input);});await adoptWithOriginals(f.runtime,saved,null);assert.deepEqual(observed,['selectFile','parse','validateEntry','canonicalEntry']);assert.equal((await f.rows()).entries.length,1);assert.deepEqual(saved.value,{status:'committed',itemId:id});assert.ok(f.reads.some(read=>read.transaction&&read.held===1));assert.equal(f.held,0);assert.equal(f.blocked,false);
});

test('owner passes originals and occupied keys without losing bound or imported sources',async t=>{
 const f=await fixture(t),originals=[['import.bib','original file']] as const;await f.db.run("insert into citation_bindings(manuscript_id,citation_key)values(?1,'bound')",[id]);await f.db.run("insert into manuscript_bibliography_entries(id,manuscript_id,citation_key)values('existing',?1,'existing')",[id]);f.setAdoption(input=>{if(input.kind==='parse'){assert.deepEqual(input.originals,originals);assert.deepEqual(input.occupied,['bound','existing']);}if(input.kind==='validateEntry')assert.deepEqual(input.originals,originals);return defaultAdoption(input);});await adoptWithOriginals(f.runtime,outcome(),originals);assert.equal((await f.rows()).entries.length,2);
});

test('changed final snapshot recaptures before beginning a transaction or reusing stale decisions',async t=>{
 const f=await fixture(t);let armed=false,changed=false,checks=0,recaptures=0;const get=f.operation.resources.projects.get.bind(f.operation.resources.projects),resume=f.runtime.resume.bind(f.runtime);Object.assign(f.operation.resources.projects,{async get(db:typeof f.db,manuscriptId:string){if(armed&&!changed&&++checks===2){assert.equal(db.inTransaction,false);await db.exec("update projects set title='changed snapshot'");changed=true;}return get(db,manuscriptId);}});Object.assign(f.runtime,{async resume(reader:Reader,need:Need){if(need.kind==='Recapture'){recaptures++;assert.equal(f.held,0);assert.equal(f.db.inTransaction,false);}return resume(reader,need);}});f.setAdoption(input=>{if(input.kind==='parse'&&!changed)armed=true;return defaultAdoption(input);});await adoptWithOriginals(f.runtime,outcome(),null);assert.equal(changed,true);assert.equal(recaptures,1);assert.equal(f.requests.filter(input=>input.kind==='getProject').length,2);assert.equal((await f.rows()).entries.length,1);
});

test('generated hash selection can skip without parsing or starting a transaction',async t=>{
 const f=await fixture(t),saved=outcome();f.setAdoption(input=>{assert.equal(input.kind,'selectFile');if(input.kind!=='selectFile')throw new Error('unexpected');return {kind:'selected',result:input.generated.kind==='unqueried'?'needGeneratedHash':'skip'};});await adoptWithOriginals(f.runtime,saved,null);assert.equal(f.requests.filter(input=>input.kind==='citationMetadata').length,1);assert.equal(f.requests.some(input=>input.kind==='bibliographyAdoption'&&input.input.kind==='parse'),false);assert.equal(saved.value.status,'notStarted');assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});
});

test('late physical hash conflict rolls back before reporting the original file conflict',async t=>{
 const f=await fixture(t),saved=outcome();let changed=false;f.setRead(async file=>{if(f.db.inTransaction&&!changed){changed=true;await f.access.save(file,'concurrent',sha(importedText));}});await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>native(error,'file_conflict'));assert.equal(changed,true);assert.equal(saved.value.status,'rolledBack');assert.equal(f.db.inTransaction,false);assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});
});

test('late file read error is translated before the shared transaction failure and rollback',async t=>{
 const f=await fixture(t),saved=outcome();f.setRead(async()=>{if(f.db.inTransaction)throw new TextFileError('FileNotFound');});await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>native(error,'not_found'));assert.equal(saved.value.status,'rolledBack');assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('unexpected late read unwinds without fabricated rollback and fences original admission',async t=>{
 const f=await fixture(t),unexpected=Symbol('late read');f.setRead(async()=>{if(f.db.inTransaction)throw unexpected;});await assert.rejects(adoptWithOriginals(f.runtime,outcome(),null),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);assert.equal(f.held,0);
});

test('member insertion failure preserves the SQL phase and rolls back file and entry inserts',async t=>{
 const f=await fixture(t),saved=outcome();await f.db.exec("create trigger deny_member before insert on manuscript_bibliography_members begin select raise(abort,'synthetic member refusal');end");await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'bibliography_adoption_member');return true;});assert.equal(saved.value.status,'rolledBack');assert.deepEqual(await f.rows(),{files:[],entries:[],members:[]});
});

for(const afterCommit of [false,true])test('commit failure '+(afterCommit?'after settlement fences committed rows':'before settlement rolls back'),async t=>{
 const f=await fixture(t),saved=outcome();let injected=false;f.setExec(async(sql,next)=>{if(sql==='COMMIT'&&!injected){injected=true;if(afterCommit)await next();throw new Error('synthetic commit failure');}await next();});await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.queryDatabaseError?.phase,'bibliography_adoption_commit');return true;});assert.equal(injected,true);assert.equal(f.db.inTransaction,false);assert.equal(saved.value.status,afterCommit?'unknown':'rolledBack');assert.equal(f.blocked,afterCommit);assert.equal((await f.rows()).entries.length,afterCommit?1:0);
});

test('rollback failure keeps the Native rejection primary and attaches original rollback diagnostics',async t=>{
 const f=await fixture(t),saved=outcome();let reject=false,failed=false;f.setAdoption(input=>{if(input.kind==='validateEntry'){reject=true;return {kind:'rejected',reason:{kind:'invalidBibtexEntry'}};}return defaultAdoption(input);});f.setExec(async(sql,next)=>{if(sql==='ROLLBACK'&&reject&&!failed){failed=true;throw new Error('synthetic rollback failure');}await next();});await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>{assert.ok(native(error,'invalid_bibtex_entry'));assert.equal(error.saveRollbackError?.phase,'bibliography_adoption_rollback');assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-'+f.requests.length);return true;});assert.equal(failed,true);assert.equal(saved.value.status,'unknown');assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);
});

test('adoption acquisition failure retains original Storage category before changing save outcome',async t=>{
 const f=await fixture(t),saved=outcome();f.setAcquisition(new DataError('Unavailable'));await assert.rejects(adoptWithOriginals(f.runtime,saved,null),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/DATA_RUNTIME_UNAVAILABLE/);return true;});assert.equal(saved.value.status,'notStarted');assert.equal(f.requests.length,0);
});

test('regenerate unwraps Some library JSON before canonicalization and updates the original binding',async t=>{
 const f=await fixture(t);f.setLibrary(null);f.recoveryPorts([entry({some:{id:'source',title:'library'}})]);await f.db.run("insert into citation_bindings(manuscript_id,source_item_id,citation_key,bibtex_entry,state)values(?1,'source','key','old','pinned')",[id]);await regenerate(f.runtime,false,outcome());assert.equal((await f.db.get('select bibtex_entry from citation_bindings'))?.bibtex_entry,'library entry');assert.deepEqual(f.lifecycle,['recover','adopt','publish','entries','context']);const call=f.requests.find(input=>input.kind==='bibliographyAdoption');assert.ok(call?.kind==='bibliographyAdoption'&&call.input.kind==='fromLibrary');if(call.kind==='bibliographyAdoption'&&call.input.kind==='fromLibrary')assert.deepEqual(call.input.item,{id:'source',title:'library'});
});

for(const [label,value]of [['None',null],['SomeNull',{some:null}],['array',{some:[]}],['integer',{some:4n}]] satisfies readonly (readonly[string,JsonOption])[])test('regenerate retains '+label+' linked-source presence semantics',async t=>{
 const f=await fixture(t);f.setLibrary(null);f.recoveryPorts([entry(value)]);if(value===null)await regenerate(f.runtime,false,outcome());else await assert.rejects(regenerate(f.runtime,false,outcome()),error=>native(error,'citation_source_not_found'));assert.equal(f.requests.filter(input=>input.kind==='bibliographyAdoption').length,0);
});

test('regenerate imported entries preserve link then publication ordering',async t=>{
 const f=await fixture(t);f.setLibrary(null);f.recoveryPorts([entry({some:{id:'source'}},'imported-entry')]);await regenerate(f.runtime,false,outcome());assert.deepEqual(f.lifecycle,['recover','adopt','publish','entries','link:imported-entry:source','publish','context']);
});

test('restore creates a real backup before projection refresh and pre-adoption publication',async t=>{
 const f=await fixture(t),saved=outcome();f.recoveryPorts();await f.access.save('refs.bib','user edit',oldHash);f.setPublication(input=>input.kind==='legacyRecovery'?{kind:'legacyRecovery',plan:{kind:'ready',force:false,userPath:null}}:defaultPublication(input));await restore(f.runtime,saved);const backup=f.indexes[0];assert.ok(backup);assert.match(backup.path,/^refs\.bib\.backup-[0-9a-f-]+\.txt$/);assert.deepEqual(await f.access.read(backup.path),['user edit',sha('user edit')]);assert.equal(backup.bytes,BigInt(Buffer.byteLength('user edit')));assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files where relative_path=?1',['refs.bib']))?.content_hash,sha('user edit'));assert.deepEqual(f.lifecycle,['publish','recover','adopt','publish','entries','context']);assert.equal(saved.value.status,'unknown');
});

test('restore backup indexing failure retains backup and prior projection hash before any publication',async t=>{
 const f=await fixture(t),saved=outcome();f.recoveryPorts();await f.access.save('refs.bib','user edit',oldHash);const failure=new PluginDataError('synthetic_index_failed','index failed',key,'index',1,'write');f.setIndexError(failure);await assert.rejects(restore(f.runtime,saved),error=>native(error,'synthetic_index_failed'));assert.equal(saved.value.status,'unknown');assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files'))?.content_hash,oldHash);assert.equal(f.lifecycle.length,0);const backup=(await readdir(f.root)).find(name=>name.startsWith('refs.bib.backup-'));assert.ok(backup);assert.deepEqual(await f.access.read(backup),['user edit',sha('user edit')]);
});

test('legacy recovery retains probe state and preserves user bytes before deleting original and indexing new path',async t=>{
 const f=await fixture(t),saved=outcome();f.recoveryPorts();await f.db.exec('delete from manuscript_bibliography_files');await f.db.run('insert into manuscript_files values(?1,?2)',[id,'refs.bib']);let calls=0;Object.assign(f.runtime,{async publishContext(){f.lifecycle.push('context');return {target:'user.bib',entries:[],support:''};}});f.setPublication(input=>{if(input.kind==='regeneration')return {kind:'regeneration',plan:{kind:'unchanged'}};if(input.kind!=='legacyRecovery')return defaultPublication(input);calls++;if(input.referenceIsFile===null)return {kind:'legacyRecovery',plan:{kind:'needIsFile',path:'refs.bib'}};if(!input.referenceRead)return {kind:'legacyRecovery',plan:{kind:'needReferenceRead',path:'refs.bib'}};if(input.probes.length===0)return {kind:'legacyRecovery',plan:{kind:'needExists',path:'user.bib'}};assert.deepEqual(input.probes,[['user.bib',false]]);return {kind:'legacyRecovery',plan:{kind:'ready',force:true,userPath:'user.bib'}};});await restore(f.runtime,saved);assert.equal(calls,4);assert.equal(await f.access.exists('refs.bib'),false);assert.equal((await f.access.read('user.bib'))[1],oldHash);assert.equal((await f.db.all('select * from manuscript_files')).length,0);assert.equal(f.indexes[0]?.path,'user.bib');assert.equal(f.indexes[0]?.bytes,BigInt(Buffer.byteLength((await f.access.read('user.bib'))[0])));
});

test('first regeneration registers original bytes before the final publication',async t=>{
 const f=await fixture(t);f.recoveryPorts();await f.db.exec('delete from manuscript_bibliography_files');f.setPublication(input=>input.kind==='regeneration'?{kind:'regeneration',plan:{kind:'register'}}:defaultPublication(input));await regenerate(f.runtime,false,outcome());const row=await f.db.get('select original_content,content_hash from manuscript_bibliography_files');assert.equal(row?.content_hash,oldHash);assert.equal(row?.original_content,originalText);assert.deepEqual(f.lifecycle,['recover','adopt','publish','entries','context','publish']);
});

test('registration conflict updates managed status and preserves existing physical bytes',async t=>{
 const f=await fixture(t),saved=outcome();f.recoveryPorts();await f.db.exec('delete from manuscript_bibliography_files');f.setPublication(input=>input.kind==='regeneration'?{kind:'regeneration',plan:{kind:'conflict',expected:oldHash}}:defaultPublication(input));await assert.rejects(regenerate(f.runtime,false,saved),error=>native(error,'bibliography_conflict'));assert.equal((await f.db.get('select status from managed_bibliographies'))?.status,'conflict');assert.equal((await f.access.read('refs.bib'))[1],oldHash);assert.equal(saved.value.status,'unknown');
});

test('recovery registered reads use the same original integer-bool codec and restore integer mode',async t=>{
 const f=await fixture(t),mode=f.db.integerMode;assert.equal(await registered(f.runtime,f.db,'refs.bib'),true);assert.equal(await registered(f.runtime,f.db,'missing.bib'),false);assert.equal(f.db.integerMode,mode);
});
