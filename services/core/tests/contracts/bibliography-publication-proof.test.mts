import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lstat,mkdir,symlink,utimes,unlink} from 'node:fs/promises';
import path from 'node:path';
import {ScopedTextFiles,TextFileError} from '../../src/scoped-text-files.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {context,publishContext,verify} from '../../src/runtime-plugins/writing-projects/files/bibliography/publication.mts';
import {proofRows,sourceStats} from '../../src/runtime-plugins/writing-projects/files/bibliography/proof.mts';
import type {OutcomeState} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import type {PublicationInput,PublicationDecision} from '@research-assistant/workbench-backend-sdk/writing-bibliography';
import {fixture,defaultPublication,id,key,originalText,nextText,oldHash,nextHash,sha,fingerprint} from './bibliography-publication-proof-fixture.mts';

function outcome():OutcomeState{return {value:{status:'notStarted'}};}
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}

test('scoped stat preserves Unix inode, size and nanosecond timestamps after original path checks',async t=>{
 const f=await fixture(t);await utimes(path.join(f.root,'refs.bib'),new Date(1234),new Date(-250));const raw=await lstat(path.join(f.root,'refs.bib'),{bigint:true}),stat=await f.access.stat('refs.bib');assert.equal(raw.mtimeNs,-250000000n);assert.equal(stat.dev,raw.dev);assert.equal(stat.ino,raw.ino);assert.equal(stat.len,BigInt(Buffer.byteLength(originalText)));for(const [ns,seconds,nanoseconds]of [[raw.mtimeNs,stat.mtime,stat.mtimeNsec],[raw.ctimeNs,stat.ctime,stat.ctimeNsec]] as const){assert.equal(seconds*1000000000n+nanoseconds,ns);assert.ok(nanoseconds>=0n&&nanoseconds<1000000000n);}assert.equal(typeof stat.mtime,'bigint');assert.equal('path' in stat,false);
});

for(const [name,relative,kind]of [['missing','missing.bib','FileNotFound'],['directory','directory','FileNotFound'],['parent','../outside','InvalidPath'],['symlink','linked.bib','SymlinkNotAllowed']] as const)test('scoped stat rejects '+name+' with original file category',async t=>{
 const f=await fixture(t);await mkdir(path.join(f.root,'directory'));await symlink(path.join(f.root,'refs.bib'),path.join(f.root,'linked.bib'));await assert.rejects(f.access.stat(relative),error=>{assert.ok(error instanceof TextFileError);assert.equal(error.kind,kind);return true;});
});

test('scoped stat rejects an invalid manuscript identity before filesystem access',async t=>{
 const f=await fixture(t),invalid=new ScopedTextFiles(f.directory,'not-a-uuid');await assert.rejects(invalid.stat('refs.bib'),error=>{assert.ok(error instanceof TextFileError);assert.equal(error.kind,'InvalidManuscriptId');return true;});
});

test('proof rows retain null text columns and reject non-text cells before requesting a fingerprint',async t=>{
 const f=await fixture(t);await f.seed();const rows=await proofRows(f.runtime,f.db);assert.equal(rows.length,4);assert.equal(rows[1][0]?.at(-1),null);await f.db.exec("update manuscript_bibliography_files set support_content=x'61'");await assert.rejects(f.runtime.fingerprint(),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});assert.equal(f.requests.filter(input=>input.kind==='bibliographyPublication').length,0);assert.equal(f.blocked,false);
});

test('known stat failure disables the proof while unexpected stat exceptions propagate unchanged',async t=>{
 const f=await fixture(t);f.setIoFault('stat',new TextFileError('FileNotFound'));assert.equal(await sourceStats(f.runtime,['main.tex']),null);const unexpected=Symbol('stat');f.setIoFault('stat',unexpected);await assert.rejects(sourceStats(f.runtime,['main.tex']),error=>error===unexpected);
});

test('stable fingerprint observes actual stat twice and uses the public four-query proof tuple',async t=>{
 const f=await fixture(t);assert.deepEqual(await f.runtime.fingerprint(),fingerprint);const requests=f.requests.filter(input=>input.kind==='bibliographyPublication'&&input.input.kind==='proof');assert.equal(requests.length,2);for(const request of requests){if(request.kind!=='bibliographyPublication'||request.input.kind!=='proof')throw new Error('unexpected');assert.equal(request.input.input.rows.length,4);assert.equal(request.input.input.root,f.root);}assert.equal(f.physical.filter(event=>event.startsWith('stat:')).length,4);assert.equal(f.held,0);
});

test('changed proof SQL rows invalidate an already decided fingerprint',async t=>{
 const f=await fixture(t);let ready=false;f.setPublication(async input=>{if(input.kind==='proof'&&input.input.stats.kind==='ready'){ready=true;await f.db.run('update manuscript_bibliography_files set support_content=?1',['changed']);}return defaultPublication(input);});assert.equal(await f.runtime.fingerprint(),null);assert.equal(ready,true);
});

test('manuscript change short-circuits proof and file-row rechecks in original order',async t=>{
 const f=await fixture(t);let lateFiles=0,ready=false;f.setPublication(async input=>{if(input.kind==='proof'&&input.input.stats.kind==='ready'){ready=true;await f.db.exec("update projects set title='changed';update manuscript_bibliography_files set support_content=x'61'");Object.assign(f.operation.resources,{async files(){lateFiles++;throw new PluginDataError('late','late',key,'files',1,'read');}});}return defaultPublication(input);});assert.equal(await f.runtime.fingerprint(),null);assert.equal(lateFiles,0);assert.equal(ready,true);
});

test('post-decision proof SQL error precedes the following resource failure and retains Database diagnostics',async t=>{
 const f=await fixture(t);let lateFiles=0;f.setPublication(async input=>{if(input.kind==='proof'&&input.input.stats.kind==='ready'){await f.db.exec("update manuscript_bibliography_files set support_content=x'61'");Object.assign(f.operation.resources,{async files(){lateFiles++;throw new PluginDataError('late','late',key,'files',1,'read');}});}return defaultPublication(input);});await assert.rejects(f.runtime.fingerprint(),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});assert.equal(lateFiles,0);
});

test('physical metadata change during a proof decision invalidates the final observation',async t=>{
 const f=await fixture(t);let ready=false;f.setPublication(async input=>{if(input.kind==='proof'&&input.input.stats.kind==='ready'){ready=true;await f.access.save('refs.bib','changed physical bytes',oldHash);}return defaultPublication(input);});assert.equal(await f.runtime.fingerprint(),null);assert.equal(ready,true);
});

test('a missing source fails closed before sending ready stats to Native',async t=>{
 const f=await fixture(t);await unlink(path.join(f.root,'main.tex'));assert.equal(await f.runtime.fingerprint(),null);assert.equal(f.requests.filter(input=>input.kind==='bibliographyPublication').length,1);
});

test('unknown proof resource failure unwinds through the original database guard',async t=>{
 const f=await fixture(t),unexpected=Symbol('files');Object.assign(f.operation.resources,{async files(){throw unexpected;}});await assert.rejects(f.runtime.fingerprint(),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal(f.held,0);
});

test('publication context captures supplemental entry, membership and support in original SQL order',async t=>{
 const f=await fixture(t);await f.seed();await f.db.run('insert into manuscript_bibliography_members values(?1,?2,?3)',[id,'entry','refs.bib']);f.setPublication(input=>{if(input.kind==='supplemental'){assert.deepEqual(input.entries,[{bibtexEntry:'@article{a,title={原文}}',memberPaths:['refs.bib']}]);return {kind:'supplemental',projection:{entries:['projected entry'],supportPaths:['refs.bib']}};}return defaultPublication(input);});assert.deepEqual(await context(f.runtime),{target:'refs.bib',entries:['projected entry'],support:'support'});assert.ok(f.physical.includes('read:main.tex'));assert.equal(f.blocked,false);
});

for(const column of ['entry','member','support'] as const)test('context '+column+' text corruption retains Database failure at its original read',async t=>{
 const f=await fixture(t);await f.seed();await f.db.run('insert into manuscript_bibliography_members values(?1,?2,?3)',[id,'entry','refs.bib']);if(column==='entry')await f.db.exec('update manuscript_bibliography_entries set bibtex_entry=null');if(column==='member')await f.db.exec('update manuscript_bibliography_members set relative_path=null');if(column==='support')await f.db.exec('update manuscript_bibliography_files set support_content=null');f.setPublication(input=>input.kind==='supplemental'?{kind:'supplemental',projection:{entries:[],supportPaths:['refs.bib']}}:defaultPublication(input));await assert.rejects(context(f.runtime),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'bibliography');return true;});assert.equal(f.blocked,false);
});

test('publish writes actual UTF-8 bytes, indexes bigint length, records SQL state and caches exact proof bytes',async t=>{
 const f=await fixture(t),saved=outcome();assert.deepEqual(await publishContext(f.runtime,saved),{target:'refs.bib',entries:[],support:''});assert.deepEqual(await f.access.read('refs.bib'),[nextText,nextHash]);assert.deepEqual(f.indexes,[{path:'refs.bib',bytes:BigInt(Buffer.byteLength(nextText)),hash:nextHash}]);assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files'))?.content_hash,nextHash);assert.equal((await f.db.get('select content_hash from managed_bibliographies'))?.content_hash,nextHash);assert.deepEqual(saved.value,{status:'committed',itemId:id});assert.equal(f.proofs.current(id,Uint8Array.from(fingerprint)),true);assert.equal(f.held,0);assert.equal(f.blocked,false);
});

test('publication comparison re-observes a file changed during Native wait before writing',async t=>{
 const f=await fixture(t),seen:(string|null)[]=[];f.setPublication(async input=>{if(input.kind!=='compare')return defaultPublication(input);seen.push(input.actualSha256);if(seen.length===1)await f.access.save('refs.bib','concurrent',oldHash);return {kind:'compared',result:{kind:'write',expected:seen.length===1?oldHash:sha('concurrent')}};});await publishContext(f.runtime,outcome());assert.deepEqual(seen,[oldHash,sha('concurrent')]);assert.equal((await f.access.read('refs.bib'))[1],nextHash);assert.equal(f.indexes.length,1);
});

test('publication conflict preserves physical content and marks managed status without indexing',async t=>{
 const f=await fixture(t),saved=outcome();f.setPublication(input=>input.kind==='compare'?{kind:'compared',result:{kind:'conflict'}}:defaultPublication(input));await assert.rejects(publishContext(f.runtime,saved),error=>native(error,'bibliography_conflict'));assert.equal((await f.access.read('refs.bib'))[1],oldHash);assert.equal((await f.db.get('select status from managed_bibliographies'))?.status,'conflict');assert.equal(f.indexes.length,0);assert.equal(saved.value.status,'unknown');assert.equal(f.proofs.current(id,Uint8Array.from(fingerprint)),false);
});

test('physical save refusal keeps its category and Native request identity before SQL publication',async t=>{
 const f=await fixture(t),saved=outcome();f.setIoFault('save',new TextFileError('FileConflict'));await assert.rejects(publishContext(f.runtime,saved),error=>{assert.ok(native(error,'file_conflict'));assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-'+f.requests.length);return true;});assert.equal(saved.value.status,'unknown');assert.equal(f.indexes.length,0);assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files'))?.content_hash,oldHash);
});

test('index failure after physical save preserves the written file and unknown save outcome',async t=>{
 const f=await fixture(t),saved=outcome(),failure=new PluginDataError('synthetic_index_failed','index failed',key,'index',1,'write');f.setIndexError(failure);await assert.rejects(publishContext(f.runtime,saved),error=>{assert.ok(native(error,'synthetic_index_failed'));assert.equal(error.dataError,failure);return true;});assert.equal((await f.access.read('refs.bib'))[1],nextHash);assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files'))?.content_hash,oldHash);assert.equal(saved.value.status,'unknown');assert.equal(f.indexes.length,0);assert.equal(f.held,0);
});

test('projection SQL failure preserves already written bytes and preceding SQL effects without inventing rollback',async t=>{
 const f=await fixture(t),saved=outcome();await f.db.exec("create trigger deny_projection before update of content_hash on manuscript_bibliography_files begin select raise(abort,'synthetic projection refusal');end");await assert.rejects(publishContext(f.runtime,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.sqliteCode,'ConstraintViolation');return true;});assert.equal((await f.access.read('refs.bib'))[1],nextHash);assert.equal(f.indexes.length,1);assert.equal((await f.db.get('select content_hash from managed_bibliographies'))?.content_hash,nextHash);assert.equal((await f.db.get('select content_hash from manuscript_bibliography_files'))?.content_hash,oldHash);assert.equal(saved.value.status,'unknown');
});

test('unexpected save failure remains unchanged with physical-write outcome unknown',async t=>{
 const f=await fixture(t),saved=outcome(),unexpected=Symbol('save');f.setIoFault('save',unexpected);await assert.rejects(publishContext(f.runtime,saved),error=>error===unexpected);assert.equal(saved.value.status,'unknown');assert.equal(f.indexes.length,0);assert.equal(f.blocked,false);
});

test('verify uses actual file reads and original metadata refresh with exact UTF-8 length',async t=>{
 const f=await fixture(t),saved=outcome();await verify(f.runtime,saved);assert.ok(f.physical.includes('checkIdentity:'));assert.equal(f.physical.filter(event=>event==='read:refs.bib').length,2);assert.deepEqual(f.indexes,[{path:'refs.bib',bytes:BigInt(Buffer.byteLength(originalText)),hash:oldHash}]);assert.deepEqual(saved.value,{status:'committed',itemId:id});assert.equal((await f.access.read('refs.bib'))[1],oldHash);
});

test('verify mismatch records conflict and leaves the original file untouched',async t=>{
 const f=await fixture(t),saved=outcome();f.setPublication(input=>input.kind==='verify'?{kind:'verified',matches:false}:defaultPublication(input));await assert.rejects(verify(f.runtime,saved),error=>native(error,'bibliography_conflict'));assert.equal((await f.db.get('select status from managed_bibliographies'))?.status,'conflict');assert.equal((await f.access.read('refs.bib'))[1],oldHash);assert.equal(f.indexes.length,0);assert.equal(saved.value.status,'unknown');
});

test('verify discards a stale match when file bytes change during its decision',async t=>{
 const f=await fixture(t),seen:(string|null)[]=[];f.setPublication(async input=>{if(input.kind!=='verify')return defaultPublication(input);seen.push(input.actualSha256);if(seen.length===1)await f.access.save('refs.bib','concurrent',oldHash);return {kind:'verified',matches:seen.length===1};});await assert.rejects(verify(f.runtime,outcome()),error=>native(error,'bibliography_conflict'));assert.deepEqual(seen,[oldHash,sha('concurrent')]);assert.equal(f.indexes.length,0);assert.equal((await f.access.read('refs.bib'))[0],'concurrent');
});

test('verify original file identity refusal precedes Native and preserves file error category',async t=>{
 const f=await fixture(t);f.setIoFault('checkIdentity',new TextFileError('InvalidManuscriptId'));await assert.rejects(verify(f.runtime,outcome()),error=>native(error,'invalid_input'));assert.equal(f.requests.length,0);assert.equal(f.indexes.length,0);
});
