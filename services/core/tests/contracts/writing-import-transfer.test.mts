import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFile,readFile,mkdir,readdir,truncate,symlink,access} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {crc32} from 'node:zlib';
import {ZipFile} from 'yazl';
import {importResources,publishResources,normalizeResources,resourceSource} from '../../src/runtime-plugins/writing-projects/files/bibliography/resource-import.mts';
import {importProject,normalizeProject,insertImport,registerImport,cleanupImport,duplicateProject} from '../../src/runtime-plugins/writing-projects/files/bibliography/project-transfer.mts';
import {captureResult} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import {stageResource,publishFiles,createNoteAsset,copyAndHash,type StagedResource} from '../../src/writing-resource-files.mts';
import {SourceZipArchive,copyZip,copyDirectory,exportSource,verifyZipHeaders} from '../../src/writing-transfer-files.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {failure} from '../../src/runtime-plugins/writing-projects/index.mts';
import type {ZipHeader} from '@research-assistant/workbench-backend-sdk/writing-transfer';
import type {OutcomeState} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import {fixture,defaultTransfer,key,sha,sourceText,bibText,projectFiles} from './writing-import-transfer-fixture.mts';
function outcome():OutcomeState{return {value:{status:'notStarted'}};}
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}
async function missing(filename:string){await assert.rejects(access(filename));}
async function zip(filename:string,entries:readonly (readonly[string,string])[]){const writer=new ZipFile(),stream=writer.outputStream;if(!(stream instanceof Readable))throw new Error('expected Node output');writer.on('error',(cause:Error)=>stream.destroy(cause));for(const[name,text]of entries)writer.addBuffer(Buffer.from(text),name,{compress:false});const collecting=(async()=>{const chunks:Uint8Array[]=[];for await(const chunk of stream){const value:unknown=chunk;assert.ok(value instanceof Uint8Array);chunks.push(value);}return Buffer.concat(chunks);})();writer.end();const bytes=await collecting;await writeFile(filename,bytes);return bytes;}

test('captureResult retains known Native errors and rethrows unexpected exceptions unchanged',async()=>{
 const expected=failure('synthetic','original',key),captured=await captureResult(async()=>{throw expected;});assert.deepEqual(captured,{ok:false,error:expected});for(const value of [new Error('unexpected'),Symbol('unexpected')])await assert.rejects(captureResult(async()=>{throw value;}),error=>error===value);
});

test('staging hashes actual bytes, preserves source and publishes in original order',async t=>{
 const f=await fixture(t),staging=path.join(f.directory,'staged');await mkdir(staging);const source=await f.source('a.bin',new Uint8Array([0,255,1])),resource=await stageResource(source,f.root,'assets',staging,new Set(),{value:0n});assert.equal(resource.byteSize,3n);assert.equal(resource.sha256,'47ffa3ea45a70b8a41c2c0825df323c00a8b7a01c1ea06083cc41dddcc001123');assert.deepEqual(await readFile(resource.stagedPath),Buffer.from([0,255,1]));const paths=await publishFiles(f.root,[resource]);assert.deepEqual(paths,[path.join(f.root,'assets/a.bin')]);assert.deepEqual(await readFile(source),Buffer.from([0,255,1]));
});

test('resource helper maps the real TextFileError category without wrapping it as the cause',async t=>{
 const f=await fixture(t);await createNoteAsset(f.root,'note/a.bin',Buffer.from('first'));await assert.rejects(createNoteAsset(f.root,'note/a.bin',Buffer.from('second')),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'FileConflict');assert.equal(error.cause,undefined);return true;});
});

test('oversized sparse source is rejected before creating destination bytes',async t=>{
 const f=await fixture(t),source=await f.source('large.bin',''),target=path.join(f.directory,'large-copy');await truncate(source,512*1024*1024+1);await assert.rejects(copyAndHash(source,target),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'FileTooLarge');return true;});await missing(target);
});

test('resource upload stages actual binary bytes then commits exact bigint indexing',async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('a.bin','binary 数据');const result=await importResources(f.runtime,'assets',[source],saved);assert.deepEqual(result,{importedPaths:['assets/a.bin'],byteSize:BigInt(Buffer.byteLength('binary 数据'))});assert.equal(await readFile(path.join(f.root,'assets/a.bin'),'utf8'),'binary 数据');assert.equal(f.indexes[0]?.bytes,result.byteSize);assert.deepEqual(saved.value,{status:'committed',itemId:f.id});assert.deepEqual(await f.staging(),[]);assert.equal(f.lifecycle.length,0);
});

for(const [label,destination,sources,code]of [['empty','assets',[],'file_too_large'],['count','assets',Array.from({length:257},()=>'/unused'),'file_too_large'],['parent','../outside',['/unused'],'invalid_input']] as const)test('upload rejects '+label+' before project lookup or filesystem changes',async t=>{
 const f=await fixture(t),saved=outcome();await assert.rejects(importResources(f.runtime,destination,sources,saved),error=>native(error,code));assert.equal(f.requests.length,0);assert.equal(saved.value.status,'notStarted');assert.deepEqual(await f.staging(),[]);
});

test('duplicate basenames fail before publication and staging is removed',async t=>{
 const f=await fixture(t),first=await f.source('one/a.bin','first'),second=await f.source('two/a.bin','second');await assert.rejects(importResources(f.runtime,'assets',[first,second],outcome()),error=>native(error,'file_conflict'));await missing(path.join(f.root,'assets/a.bin'));assert.deepEqual(await f.staging(),[]);assert.equal(f.indexes.length,0);
});

test('source symlink keeps unsafe-path failure and leaves source and target intact',async t=>{
 const f=await fixture(t),target=await f.source('a.bin','source'),linked=path.join(f.sources,'linked.bin');await symlink(target,linked);await assert.rejects(importResources(f.runtime,'assets',[linked],outcome()),error=>native(error,'unsafe_path'));assert.equal(await readFile(target,'utf8'),'source');assert.deepEqual(await f.staging(),[]);
});

test('malformed UTF-8 bibliography fails as original Io before parsing or publication',async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('refs.bib',new Uint8Array([0xc3,0x28]));await assert.rejects(importResources(f.runtime,'assets',[source],saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/稿件文件操作失败/);return true;});assert.equal(f.lifecycle.length,0);assert.equal(f.indexes.length,0);assert.equal(saved.value.status,'notStarted');assert.deepEqual(await f.staging(),[]);await missing(path.join(f.root,'assets/refs.bib'));
});

test('resource normalization keeps BOM/original text and updates staged byte/hash metadata',async t=>{
 const f=await fixture(t),saved=outcome(),original='\ufeff'+bibText,source=await f.source('refs.bib',original);f.setAdoption(input=>{if(input.kind==='normalizeResources'){assert.deepEqual(input.sources,[['assets/refs.bib',original]]);return {kind:'resourcesNormalized',plan:{files:[['assets/refs.bib','normalized 中文']],mapping:{},documentMapping:{}}};}return f.decideAdoption(input);});const result=await importResources(f.runtime,'assets',[source],saved);assert.equal(await readFile(path.join(f.root,'assets/refs.bib'),'utf8'),'normalized 中文');assert.equal(result.byteSize,BigInt(Buffer.byteLength('normalized 中文')));assert.equal(f.indexes[0]?.hash,sha('normalized 中文'));assert.deepEqual(f.originals,[[['assets/refs.bib',original]]]);assert.deepEqual(f.lifecycle,['recover','adopt','publish','recover','adoptOriginals','publish','regenerate']);
});

test('resource source converts map entries including __proto__ to the public record contract',async t=>{
 const f=await fixture(t),map=new Map([['__proto__','safe'],['a','b']]);f.setAdoption(input=>{assert.equal(input.kind,'resourceSource');if(input.kind!=='resourceSource')throw new Error('unexpected');assert.equal(Object.prototype.hasOwnProperty.call(input.mapping,'__proto__'),true);assert.equal(input.mapping.__proto__,'safe');assert.equal(input.mapping.a,'b');return {kind:'resourceSource',text:'rewritten'};});assert.equal(await resourceSource(f.runtime,'original',map,false),'rewritten');assert.equal(Object.getPrototypeOf(map),Map.prototype);
});

test('existing document mappings are checked without replacing production source files',async t=>{
 const f=await fixture(t),source=await f.source('refs.bib',bibText),original=(await f.access.read('main.tex'))[0],seen:boolean[]=[];f.setAdoption(input=>{if(input.kind==='normalizeResources')return {kind:'resourcesNormalized',plan:{files:[],mapping:{},documentMapping:{old:'new'}}};if(input.kind==='resourceSource'){seen.push(input.existing);assert.equal(input.source,original);return {kind:'resourceSource',text:'must not save'};}return f.decideAdoption(input);});await importResources(f.runtime,'assets',[source],outcome());assert.deepEqual(seen,[true]);assert.equal((await f.access.read('main.tex'))[0],original);
});

test('index refusal rolls back SQL and removes newly published files',async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('a.bin','bytes'),expected=new PluginDataError('index_refused','refused',key,'index',1,'write');f.setIndexError(expected);await assert.rejects(importResources(f.runtime,'assets',[source],saved),error=>{assert.ok(native(error,'index_refused'));assert.equal(error.dataError,expected);return true;});await missing(path.join(f.root,'assets/a.bin'));assert.deepEqual(await f.db.all('select * from synthetic_file_index'),[]);assert.equal(saved.value.status,'rolledBack');assert.equal(f.blocked,false);assert.deepEqual(await f.staging(),[]);
});

for(const afterCommit of [false,true])test('resource commit error '+(afterCommit?'retains committed files and fences admission':'rolls back and removes files'),async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('a.bin','bytes');let injected=false;f.setExec(async(sql,next)=>{if(sql==='COMMIT'&&!injected){injected=true;if(afterCommit)await next();throw new Error('synthetic commit failure');}await next();});await assert.rejects(importResources(f.runtime,'assets',[source],saved),error=>native(error,'storage_error'));assert.equal(saved.value.status,afterCommit?'unknown':'rolledBack');assert.equal(f.blocked,afterCommit);assert.equal((await f.db.all('select * from synthetic_file_index')).length,afterCommit?1:0);if(afterCommit)assert.equal(await readFile(path.join(f.root,'assets/a.bin'),'utf8'),'bytes');else await missing(path.join(f.root,'assets/a.bin'));assert.deepEqual(await f.staging(),[]);
});

test('storage acquisition refusal after publication removes files and keeps Storage diagnostics',async t=>{
 const f=await fixture(t),saved=outcome(),staging=path.join(f.directory,'staged');await mkdir(staging);const source=await f.source('a.bin','bytes'),resource=await stageResource(source,f.root,'assets',staging,new Set(),{value:0n});f.setAcquisition(new DataError('Unavailable'));await assert.rejects(publishResources(f.runtime,f.root,[resource],saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/DATA_RUNTIME_UNAVAILABLE/);return true;});assert.equal(saved.value.status,'rolledBack');await missing(path.join(f.root,'assets/a.bin'));
});

test('unknown indexing exception preserves published bytes and unwinds through the actual guard',async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('a.bin','bytes'),unexpected=Symbol('index');f.setIndexError(unexpected);await assert.rejects(importResources(f.runtime,'assets',[source],saved),error=>error===unexpected);assert.equal(saved.value.status,'unknown');assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);assert.equal(await readFile(path.join(f.root,'assets/a.bin'),'utf8'),'bytes');
});

test('post-commit bibliography adoption refusal keeps published resources and committed SQL',async t=>{
 const f=await fixture(t),saved=outcome(),source=await f.source('refs.bib',bibText),expected=failure('adoption_refused','late refusal',key);Object.assign(f.runtime,{async adoptWithOriginals(){throw expected;}});await assert.rejects(importResources(f.runtime,'assets',[source],saved),error=>error===expected);assert.equal(saved.value.status,'committed');assert.equal(await readFile(path.join(f.root,'assets/refs.bib'),'utf8'),bibText);assert.equal((await f.db.all('select * from synthetic_file_index')).length,1);assert.deepEqual(await f.staging(),[]);
});

test('directory project import runs original creation, normalization, registration and follow-up order',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome(),result=await importProject(f.runtime,'  Imported  ',f.sources,'main.tex',saved);assert.equal(result.manuscript.id,f.id);assert.equal(result.manuscript.title,'Imported');assert.equal(result.manuscript.rootPath,'main.tex');assert.equal(result.fileCount,2n);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),sourceText);assert.equal(await readFile(path.join(f.root,'refs.bib'),'utf8'),bibText);assert.deepEqual(f.originals,[[['refs.bib',bibText]]]);assert.deepEqual(f.lifecycle,['adoptOriginals','regenerate']);assert.deepEqual(f.indexes.map(row=>row.bytes),[BigInt(Buffer.byteLength(sourceText)),BigInt(Buffer.byteLength(bibText))]);assert.equal(saved.value.status,'committed');assert.equal(f.held,0);
});

test('project normalization preserves original bibliography and rewrites only declared staged files',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.root,'main.tex'),sourceText);await writeFile(path.join(f.root,'refs.bib'),bibText);f.setAdoption(input=>input.kind==='normalizeResources'?{kind:'resourcesNormalized',plan:{files:[['refs.bib','normalized bibliography']],mapping:{old:'new'},documentMapping:{}}}:input.kind==='resourceSource'?{kind:'resourceSource',text:'rewritten tex'}:f.decideAdoption(input));assert.deepEqual(await normalizeProject(f.runtime,f.root,projectFiles),[['refs.bib',bibText]]);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),'rewritten tex');assert.equal(await readFile(path.join(f.root,'refs.bib'),'utf8'),'normalized bibliography');
});

test('project normalization rejects invalid UTF-8 bibliography without Native parse',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.root,'refs.bib'),new Uint8Array([0xff]));await assert.rejects(normalizeProject(f.runtime,f.root,projectFiles),error=>native(error,'storage_error'));assert.equal(f.requests.filter(input=>input.kind==='bibliographyAdoption').length,0);
});

test('metadata rejection preserves original reason and leaves no imported project record',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome();f.setDecide(async input=>{const output=await f.decide(input);if(output.kind==='creation')return {...output,plan:{...output.plan,metadata:{kind:'rejected',reason:'invalidManuscript'}}};return output;});await assert.rejects(importProject(f.runtime,'invalid',f.sources,null,saved),error=>{assert.ok(native(error,'invalid_input'));assert.equal(error.saveOutcome?.status,'rolledBack');return true;});assert.equal((await f.db.all('select * from manuscripts')).length,0);await missing(f.root);assert.equal(saved.value.status,'rolledBack');
});

test('invalid selected root compensates directory and project creation while preserving external source',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome();f.setTransfer(input=>input.kind==='selectRoot'?{kind:'root',relativePath:'other.tex'}:defaultTransfer(input));await assert.rejects(importProject(f.runtime,'Imported',f.sources,null,saved),error=>native(error,'plugin_host_response_mismatch'));await missing(f.root);assert.equal((await f.db.all('select * from manuscripts')).length,0);assert.equal(await readFile(path.join(f.sources,'main.tex'),'utf8'),sourceText);assert.equal(saved.value.status,'rolledBack');
});

test('project SQL refusal keeps Database origin before successful compensation',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome();await f.db.exec("create trigger deny_import before insert on manuscripts begin select raise(abort,'synthetic insert refusal');end");await assert.rejects(importProject(f.runtime,'Imported',f.sources,null,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.sqliteCode,'ConstraintViolation');assert.equal(error.saveOutcome?.status,'rolledBack');return true;});assert.equal(saved.value.status,'rolledBack');
});

test('cleanup SQL failure preserves the original mismatch and appends cleanup diagnostics',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome();await f.db.exec("create trigger deny_cleanup before delete on manuscripts begin select raise(abort,'synthetic cleanup refusal');end");f.setTransfer(input=>input.kind==='selectRoot'?{kind:'root',relativePath:'other.tex'}:defaultTransfer(input));await assert.rejects(importProject(f.runtime,'Imported',f.sources,null,saved),error=>{assert.ok(native(error,'plugin_host_response_mismatch'));assert.match(error.cleanupError??'',/storage_error/);assert.equal(error.saveOutcome?.status,'unknown');return true;});assert.equal(saved.value.status,'unknown');assert.equal((await f.db.all('select * from manuscripts')).length,1);
});

test('unexpected register error fences admission and avoids ordinary import compensation',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome(),unexpected=Symbol('index');f.setIndexError(unexpected);await assert.rejects(importProject(f.runtime,'Imported',f.sources,null,saved),error=>error===unexpected);assert.equal(f.blocked,true);assert.equal((await f.db.all('select * from manuscripts')).length,1);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),sourceText);
});

test('unknown transaction outcome avoids deleting an import that may already exist',async t=>{
 const f=await fixture(t,{fresh:true}),saved=outcome(),expected=failure('late_unknown','unknown',key);Object.assign(f.runtime,{async adoptWithOriginals(){saved.value={status:'unknown'};throw expected;}});await assert.rejects(importProject(f.runtime,'Imported',f.sources,null,saved),error=>error===expected);assert.equal(saved.value.status,'unknown');assert.equal((await f.db.all('select * from manuscripts')).length,1);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),sourceText);
});

test('directory copying rejects symlinks and refuses replacing existing target files',async t=>{
 const f=await fixture(t),target=path.join(f.directory,'copy');await mkdir(target);await writeFile(path.join(target,'main.tex'),'existing');await assert.rejects(copyDirectory(f.sources,target,{files:['main.tex'],byteSize:0n,rootCandidates:[]}),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'Io');return true;});assert.equal(await readFile(path.join(target,'main.tex'),'utf8'),'existing');await symlink(path.join(f.sources,'main.tex'),path.join(f.sources,'linked.tex'));await assert.rejects(copyDirectory(f.sources,target,{files:['linked.tex'],byteSize:0n,rootCandidates:[]}),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'SymlinkNotAllowed');return true;});
});

test('ZIP copy validates standard CRC and keeps exact Unicode member bytes',async t=>{
 const f=await fixture(t),filename=path.join(f.sources,'source.zip'),target=path.join(f.directory,'unzipped');assert.equal(crc32(Buffer.from('123456789')),0xcbf43926);await zip(filename,[['文献.tex','Unicode 文本']]);using archive=await SourceZipArchive.open(filename);const header=archive.header(0);verifyZipHeaders(archive,[header]);await copyZip(archive,target,[{archiveIndex:0n,relativePath:header.name,byteSize:header.size}]);assert.equal(await readFile(path.join(target,header.name),'utf8'),'Unicode 文本');
});

test('corrupt ZIP payload with unchanged length/header CRC is refused as original I/O failure',async t=>{
 const f=await fixture(t),filename=path.join(f.sources,'corrupt.zip'),payload='unique stored payload',bytes=await zip(filename,[['main.tex',payload]]),offset=bytes.indexOf(Buffer.from(payload));assert.ok(offset>=0);bytes[offset]=bytes[offset]===0?1:0;await writeFile(filename,bytes);using archive=await SourceZipArchive.open(filename);const header=archive.header(0);await assert.rejects(copyZip(archive,path.join(f.directory,'unzipped'),[{archiveIndex:0n,relativePath:'main.tex',byteSize:header.size}]),error=>{assert.ok(error instanceof WritingError);assert.equal(error.kind,'Io');assert.match(error.message,/Invalid checksum/);return true;});
});

test('ZIP project import retains actual header selection, file content and held archive path',async t=>{
 const f=await fixture(t,{fresh:true}),filename=path.join(f.sources,'source.zip');await zip(filename,[['main.tex',sourceText],['refs.bib',bibText]]);const headers:ZipHeader[]=[];{using archive=await SourceZipArchive.open(filename);for(let i=0;i<archive.length;i++)headers.push(archive.header(i));}f.setTransfer(input=>input.kind==='inspectImport'?{kind:'zip',headers,entries:headers.map((header,index)=>({archiveIndex:BigInt(index),relativePath:header.name,byteSize:header.size}))}:defaultTransfer(input));const result=await importProject(f.runtime,'ZIP',filename,null,outcome());assert.equal(result.fileCount,2n);assert.equal(await readFile(path.join(f.root,'refs.bib'),'utf8'),bibText);
});

test('source export uses real writer output and conflict-safe publication',async t=>{
 const f=await fixture(t),destination=path.join(f.directory,'export.zip'),result=await exportSource(f.sources,destination,projectFiles);assert.equal(result.fileCount,2n);assert.equal(result.byteSize,BigInt(Buffer.byteLength(sourceText)+Buffer.byteLength(bibText)));using archive=await SourceZipArchive.open(destination);assert.equal(archive.length,2);assert.equal(archive.header(0).name,'main.tex');assert.equal(archive.header(1).name,'refs.bib');await assert.rejects(exportSource(f.sources,destination,projectFiles));assert.equal((await readdir(f.directory)).some(name=>name.startsWith('.writing-export-')),false);
});
