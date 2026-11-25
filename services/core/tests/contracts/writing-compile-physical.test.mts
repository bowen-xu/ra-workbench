import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,writeFile,readFile,rm,symlink,open,readdir,chmod} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import sqlite3 from '@appthreat/sqlite3';
import {WritingError} from '../../src/agent/writing-error.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {StorageError} from '../../src/storage/error.mts';
import {SerdeError} from '@research-assistant/workbench-backend-sdk/serde';
import * as execution from '../../src/runtime-plugins/writing-projects/compile/execution.mts';
import * as processOwner from '../../src/runtime-plugins/writing-projects/compile/process.mts';
import * as io from '../../src/runtime-plugins/writing-projects/compile/synctex-io.mts';
import * as snapshot from '../../src/runtime-plugins/writing-projects/compile/snapshot.mts';
import * as cache from '../../src/runtime-plugins/writing-projects/compile/cache.mts';
import * as artifacts from '../../src/runtime-plugins/writing-projects/compile/artifacts.mts';
import {CompileManager} from '../../src/compile-activity.mts';
import {fixture,pdfBytes,hash} from './writing-compile-physical-fixture.mts';
function writing(error:unknown,kind:WritingError['kind']):error is WritingError{assert.ok(error instanceof WritingError);assert.equal(error.kind,kind);return true;}
function errno(code='EIO'){return Object.assign(new Error('safe original I/O failure'),{code});}

test('shared conversion retains known error identity and original file/storage/JSON categories',()=>{
 const existing=new WritingError('InvalidPath');assert.equal(WritingError.from(existing),existing);assert.equal(WritingError.from(new TextFileError('FileConflict')).kind,'FileConflict');const storage=new StorageError('QueryWorker','original worker failure');assert.equal(WritingError.from(storage).original,storage);assert.equal(WritingError.from(storage).code(),'db_query_worker_failed');const json=new SerdeError();assert.equal(WritingError.fromJson(json).original,json);const io=errno();assert.equal(WritingError.fromIo(io).original,io);
});
for(const error of [undefined,Symbol('unwind'),new Error('unknown'),new TypeError('invalid internal value')])test('shared conversion preserves unknown '+String(error),()=>{let caught=false;try{WritingError.from(error);}catch(actual){caught=true;assert.equal(actual,error);}assert.equal(caught,true);});

test('prepare uses actual AppStore guards, original SQL, isolated snapshot and source hash',async t=>{
 const f=await fixture(t),prepared=await f.prepared();assert.equal(prepared.inputHash,await snapshot.sourceManifestHash(f.source));assert.equal(await readFile(path.join(prepared.snapshot,'main.tex'),'utf8'),await f.files());assert.equal((await f.readRun(prepared.runId)).status,'running');assert.equal(f.db.inTransaction,false);assert.equal(prepared.latexmk,f.executable);
});

test('prepare keeps already running record when a missing root is discovered after snapshot creation',async t=>{const f=await fixture(t),run=await f.queued();await assert.rejects(execution.prepare(f.store,f.sql,run.id,f.id,'missing.tex',f.toolchain),error=>writing(error,'FileNotFound'));assert.equal((await f.readRun(run.id)).status,'running');});

test('prepare preserves scoped path rejection as WritingError before the snapshot is returned',async t=>{const f=await fixture(t),run=await f.queued();await assert.rejects(execution.prepare(f.store,f.sql,run.id,f.id,'../outside.tex',f.toolchain),error=>writing(error,'InvalidPath'));});

test('source hash and snapshot surface actual missing-directory I/O without losing the original cause',async t=>{const f=await fixture(t);await assert.rejects(snapshot.sourceManifestHash(path.join(f.directory,'missing')),error=>{assert.ok(writing(error,'Io'));assert.ok(error.original instanceof Error&&'code' in error.original&&error.original.code==='ENOENT');return true;});});

test('snapshot preserves original source bytes and note exclusion without modifying input',async t=>{const f=await fixture(t);await mkdir(path.join(f.source,'notes'));await writeFile(path.join(f.source,'notes','ignored.ranote'),'ignored note');const before=await snapshot.sourceManifestHash(f.source);await writeFile(path.join(f.source,'notes','ignored.ranote'),'changed note');assert.equal(await snapshot.sourceManifestHash(f.source),before);const target=path.join(f.directory,'copy');await mkdir(target);assert.equal(await snapshot.snapshotSource(f.source,target),before);assert.equal(await readFile(path.join(target,'main.tex'),'utf8'),await f.files());await assert.rejects(readFile(path.join(target,'notes','ignored.ranote')));});

test('snapshot rejects source symlinks using the original safe-path category',async t=>{const f=await fixture(t);await symlink(f.executable,path.join(f.source,'link.tex'));await assert.rejects(snapshot.sourceManifestHash(f.source),error=>writing(error,'SymlinkNotAllowed'));});

test('launch preserves fixed flags, original option JSON and stdout/stderr combination through real process IO',async t=>{const f=await fixture(t),prepared=await f.prepared(),options={draft:true,stopOnFirstError:false,fromScratch:true},launched=await execution.launch(prepared,options,f.toolchain,'xelatex',['draftGraphics','fromScratch'],{load:()=>false});assert.equal(launched.state(),'completed');assert.equal(launched.successful(),true);assert.match(launched.rawOutput,/^Compile options: \{"draft":true,"stopOnFirstError":false,"fromScratch":true\}\noriginal stdout\n--- stderr ---\noriginal stderr$/u);});

test('launch invokes exact fixed arguments and limits the child environment to original allowed keys',async t=>{const f=await fixture(t),prepared=await f.prepared(),executable=await f.script('process.stdout.write(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),keys:Object.keys(process.env).sort(),home:process.env.HOME,tmp:process.env.TMPDIR}));','inspect.mts');const launched=await execution.launch({...prepared,latexmk:executable},{draft:false,stopOnFirstError:true,fromScratch:false},f.toolchain,'pdf',['haltOnError'],{load:()=>false});const value:unknown=JSON.parse(launched.outcome.stdout);assert.ok(value!==null&&typeof value==='object'&&'args' in value&&'cwd' in value&&'keys' in value&&'home' in value&&'tmp' in value);assert.deepEqual(value.args,['-norc','-pdf','-interaction=nonstopmode','-file-line-error','-synctex=1','-latexoption=-no-shell-escape','-outdir='+prepared.output,'main.tex','-halt-on-error']);assert.equal(value.cwd,prepared.snapshot);assert.equal(value.home,prepared.toolchainHome);assert.equal(value.tmp,prepared.temporary);assert.ok(Array.isArray(value.keys));assert.deepEqual(value.keys.filter(key=>process.platform!=='darwin'||key!=='__CF_USER_TEXT_ENCODING'),process.env.LANG===undefined?['HOME','PATH','TMPDIR']:['HOME','LANG','PATH','TMPDIR']);});

for(const status of ['succeeded','failed'] as const)test('finish '+status+' retains real PDF bytes, SQL artifacts and original current-input identity',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);await writeFile(path.join(prepared.output,'main.synctex.gz'),'synthetic synctex');await execution.finish(f.store,f.sql,prepared,f.launched('completed',status==='failed'?1:0),f.completion(status),f.toolchain);const run=await f.readRun(prepared.runId);assert.equal(run.status,status);assert.deepEqual(run.diagnostics,f.completion().diagnostics);assert.deepEqual(await artifacts.pdf(f.store,f.sql,run.id),pdfBytes);assert.equal(await artifacts.current(f.store,f.sql,run.id),true);assert.deepEqual(run.artifacts.map(item=>item.kind),['log','pdf','synctex']);await writeFile(path.join(f.source,'main.tex'),'changed');assert.equal(await artifacts.current(f.store,f.sql,run.id),false);assert.deepEqual(await artifacts.pdf(f.store,f.sql,run.id),pdfBytes);});

for(const status of ['cancelled','timedOut'] as const)test('finish '+status+' does not publish an otherwise valid PDF',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);await execution.finish(f.store,f.sql,prepared,f.launched(status==='timedOut'?'timedOut':'cancelled'),f.completion(status),f.toolchain);const run=await f.readRun(prepared.runId);assert.equal(run.status,status==='timedOut'?'timed_out':status);assert.deepEqual(run.artifacts.map(item=>item.kind),['log']);});

test('failed truncated PDF is excluded while its log and original failure status are retained',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared,Buffer.from('%PDF-1.7\nno end marker'));await execution.finish(f.store,f.sql,prepared,f.launched('completed',1),f.completion('failed'),f.toolchain);assert.deepEqual((await f.readRun(prepared.runId)).artifacts.map(item=>item.kind),['log']);});

test('successful invalid PDF retains original process error and already written log',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared,Buffer.from('invalid'));await assert.rejects(execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain),error=>writing(error,'Process'));assert.equal(await readFile(path.join(prepared.output,'compile.log'),'utf8'),'original raw log');assert.equal((await f.readRun(prepared.runId)).status,'running');});

test('recoverable PDF treats a missing path and symlink as absent while ENOTDIR stays an I/O failure',async t=>{const f=await fixture(t),filename=path.join(f.directory,'sample.pdf');assert.equal(await execution.recoverablePdf(filename),false);await writeFile(filename,pdfBytes);await symlink(filename,filename+'.link');assert.equal(await execution.recoverablePdf(filename+'.link'),false);await assert.rejects(execution.recoverablePdf(filename+'/child'),error=>writing(error,'Io'));});

test('oversized PDF uses original bounded metadata check without reading its sparse payload',async t=>{const f=await fixture(t),prepared=await f.prepared();await using file=await open(path.join(prepared.output,'main.pdf'),'w');await file.truncate(256*1024*1024+1);assert.equal(await execution.recoverablePdf(path.join(prepared.output,'main.pdf')),false);await assert.rejects(execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain),error=>writing(error,'Process'));});

test('oversized SyncTeX preserves the earlier physical PDF publication while SQL completion remains unapplied',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);await using file=await open(path.join(prepared.output,'main.synctex.gz'),'w');await file.truncate(256*1024*1024+1);await assert.rejects(execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain),error=>writing(error,'Process'));const digest=hash(pdfBytes),target=path.join(f.store.contentDirectory(),digest.slice(0,2),digest.slice(2,4),digest+'.pdf');assert.deepEqual(await readFile(target),pdfBytes);assert.equal((await f.readRun(prepared.runId)).status,'running');assert.equal((await f.db.get('select count(*) as n from content_objects'))?.n,0);});

test('PDF destination I/O failure keeps the original cause instead of a missing factory TypeError',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);await rm(f.store.contentDirectory(),{recursive:true});await writeFile(f.store.contentDirectory(),'blocked');await assert.rejects(execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain),error=>writing(error,'Io'));});

test('actual PDF byte read failure preserves its original I/O category',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);await execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain);const digest=hash(pdfBytes);await rm(path.join(f.store.contentDirectory(),digest.slice(0,2),digest.slice(2,4),digest+'.pdf'));await assert.rejects(artifacts.pdf(f.store,f.sql,prepared.runId),error=>writing(error,'Io'));});

test('artifact cancellation records the original SQL request before shared CompileManager cancellation',async t=>{const f=await fixture(t),run=await f.queued(),manager=new CompileManager(),flag=await manager.register(run.id,f.id);await artifacts.cancel(f.store,f.sql,manager,run.id);assert.equal(flag.load(),true);assert.equal((await f.db.get('select cancellation_requested as value from manuscript_compile_runs'))?.value,1);await manager.finish(run.id);});

test('cache protection read rejects missing or mistyped original metadata instead of coercing values',async t=>{const f=await fixture(t);await assert.rejects(cache.cleanupManuscriptRuns(f.sql,f.store,'missing',null),error=>writing(error,'Database'));await f.db.run('update manuscripts set last_successful_compile_run_id=?1',[Buffer.from([1,2])]);await assert.rejects(cache.cleanupManuscriptRuns(f.sql,f.store,f.id,null),error=>writing(error,'Database'));});

test('cache and artifact storage failures are converted only from known original categories',async t=>{const f=await fixture(t);await assert.rejects(cache.directorySize(path.join(f.directory,'missing')),error=>writing(error,'Io'));await assert.rejects(io.ensureCurrentInput(f.store.manuscriptDirectory(),'bad-id','hash'),error=>writing(error,'InvalidManuscriptId'));});

test('invalid serialized toolchain retains original JSON classification before launching anything',async t=>{const f=await fixture(t);for(const text of ['{','{}'])await assert.rejects(io.runSynctex(f.directory,text,f.directory,[]),error=>writing(error,'Json'));});

test('real SyncTeX port combines output and keeps original nonzero exit classification',async t=>{const f=await fixture(t);assert.equal(await io.runSynctex(f.directory,JSON.stringify(f.toolchain),f.directory,['view']),'original stdout\noriginal stderr');const executable=await f.script('process.exitCode=7;','failed.mts'),toolchain={...f.toolchain,tools:[{name:'synctex',available:true,path:executable,version:'synthetic'}]};await assert.rejects(io.runSynctex(f.directory,JSON.stringify(toolchain),f.directory,[]),error=>writing(error,'SynctexNoResult'));});

test('forward SyncTeX preserves the explicit snapshot dot segment used by TeX inputs',async t=>{
 const f=await fixture(t),prepared=await f.prepared(),relative='sections/introduction.tex';
 await mkdir(path.join(prepared.snapshot,'sections')); await writeFile(path.join(prepared.snapshot,relative),'\\section{Forward}');
 const executable=await f.script('process.stdout.write(JSON.stringify(process.argv.slice(2)));','synctex-args.mts');
 const toolchain={...f.toolchain,tools:[{name:'synctex',available:true,path:executable,version:'synthetic'}]};
 const output=await io.forwardOutput(f.directory,JSON.stringify(toolchain),prepared.snapshot,prepared.output,path.join(prepared.output,'main.pdf'),relative,1,1);
 const args:unknown=JSON.parse(output); assert.ok(Array.isArray(args));
 assert.equal(args[0],'view'); assert.equal(args[1],'-i'); assert.equal(args[2],`1:1:${prepared.snapshot}${path.sep}.${path.sep}${relative}`);
 assert.equal(args[3],'-o'); assert.equal(args[4],path.join(prepared.output,'main.pdf'));
});

test('inverse resolution retains original missing-file I/O and canonical snapshot escape classification',async t=>{const f=await fixture(t);await assert.rejects(io.resolveInputs(f.source,[{input:'missing.tex',line:1,column:null}]),error=>writing(error,'Io'));await symlink(f.executable,path.join(f.source,'outside.tex'));assert.deepEqual(await io.resolveInputs(f.source,[{input:'outside.tex',line:1,column:null},{input:'main.tex',line:2,column:0}]),{locations:[{relativePath:'main.tex',line:2,column:null}],invalidInput:true});});

test('bounded process reader converts an actual stream I/O error while retaining activity prefix',async()=>{const cause=errno(),reader=Readable.from((async function*(){yield Buffer.from('prefix');throw cause;})()),activity={value:0n};await assert.rejects(processOwner.readLimited(reader,activity),error=>{assert.ok(writing(error,'Io'));assert.equal(error.original,cause);return true;});assert.equal(activity.value,1n);});

for(const cause of [Symbol('reader unwind'),new TypeError('invalid chunk')])test('bounded reader preserves unknown '+String(cause),async()=>{const reader=Readable.from((async function*(){throw cause;})());await assert.rejects(processOwner.readLimited(reader,{value:0n}),error=>error===cause);});

for(const encoded of ['{','{"available":true}'])test('SyncTeX toolchain decoding '+encoded+' returns original JSON failure before process IO',async t=>{const f=await fixture(t);await assert.rejects(io.runSynctex(f.directory,encoded,f.directory,[]),error=>writing(error,'Json'));});

test('SyncTeX retains actual raw stdout/stderr and rejects a real nonzero tool outcome',async t=>{const f=await fixture(t);assert.equal(await io.runSynctex(f.directory,JSON.stringify(f.toolchain),f.directory,[]),'original stdout\noriginal stderr');const executable=await f.script('process.stderr.write("no match");process.exitCode=1;','nonzero.mts'),toolchain={...f.toolchain,tools:[{name:'synctex',available:true,path:executable,version:null}]};await assert.rejects(io.runSynctex(f.directory,JSON.stringify(toolchain),f.directory,[]),error=>writing(error,'SynctexNoResult'));});

test('SyncTeX resolves original retained path suffixes and preserves mixed valid/outside candidates',async t=>{const f=await fixture(t),prepared=await f.prepared();const resolved=await io.resolveInputs(prepared.snapshot,[{input:'/expired/source/main.tex',line:3,column:0},{input:path.join(f.directory,'tool.mts'),line:5,column:2}]);assert.deepEqual(resolved,{locations:[{relativePath:'main.tex',line:3,column:null}],invalidInput:true});});

test('SyncTeX canonicalization IO keeps its original cause and stale input remains separately unavailable',async t=>{const f=await fixture(t),prepared=await f.prepared();await assert.rejects(io.resolveInputs(prepared.snapshot,[{input:'missing.tex',line:1,column:1}]),error=>writing(error,'Io'));await assert.rejects(io.ensureCurrentInput(f.store.manuscriptDirectory(),f.id,'wrong hash'),error=>writing(error,'SynctexUnavailable'));});

test('SyncTeX run paths require actual snapshot, PDF and SyncTeX files under the original run',async t=>{const f=await fixture(t),prepared=await f.prepared();await assert.rejects(io.runPaths(f.store.writingCacheDirectory(),prepared.runId,f.id,'main.tex'),error=>writing(error,'SynctexUnavailable'));await f.writePdf(prepared);await writeFile(path.join(prepared.output,'main.synctex.gz'),'synctex');assert.deepEqual(await io.runPaths(f.store.writingCacheDirectory(),prepared.runId,f.id,'main.tex'),{snapshot:prepared.snapshot,outputDirectory:prepared.output,pdf:path.join(prepared.output,'main.pdf')});});

test('SQL completion refusal leaves previously published PDF bytes and original running record',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'COMMIT'}]});await assert.rejects(execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain),error=>writing(error,'Database'));assert.equal((await f.readRun(prepared.runId)).status,'running');assert.equal(f.db.inTransaction,false);const digest=hash(pdfBytes);assert.deepEqual(await readFile(path.join(f.store.contentDirectory(),digest.slice(0,2),digest.slice(2,4),digest+'.pdf')),pdfBytes);});

test('cache cleanup after successful SQL completion remains best effort and cannot reverse publication',async t=>{const f=await fixture(t),prepared=await f.prepared();await f.writePdf(prepared);const connection=f.store.connection.bind(f.store);let calls=0;Object.defineProperty(f.store,'connection',{value:()=>{if(++calls===2)throw new StorageError('Database','safe cleanup failure');return connection();}});await execution.finish(f.store,f.sql,prepared,f.launched(),f.completion(),f.toolchain);assert.equal((await f.readRun(prepared.runId)).status,'succeeded');});

test('unknown preparation unwind preserves its identity through nested original writing boundaries',async t=>{const f=await fixture(t),cause=Symbol('prepare unwind');Object.defineProperty(f.store,'connection',{value:()=>{throw cause;}});await assert.rejects(execution.prepare(f.store,f.sql,'run',f.id,'main.tex',f.toolchain),error=>error===cause);});

test('a missing SQL cancellation target does not cancel an otherwise registered shared task',async t=>{const f=await fixture(t),manager=new CompileManager(),flag=await manager.register('missing',f.id);await assert.rejects(artifacts.cancel(f.store,f.sql,manager,'missing'),error=>writing(error,'CompileRunNotFound'));assert.equal(flag.load(),false);await manager.finish('missing');});

for(const cause of [errno(),Symbol('reader unwind')])test('process observes early reader '+String(cause)+' only after its owned child exits',async t=>{
 const f=await fixture(t),marker=path.join(f.directory,'child-finished'),executable=await f.script('import {writeFileSync} from "node:fs";setTimeout(()=>writeFileSync('+JSON.stringify(marker)+',"finished"),120);','wait.mts'),original=Readable.prototype[Symbol.asyncIterator];let injected=false;
 const mock=t.mock.method(Readable.prototype,Symbol.asyncIterator,function(this:Readable){if(!injected){injected=true;return(async function*(){yield Buffer.from('prefix');throw cause;})();}return original.call(this);});
 try{await assert.rejects(processOwner.run({executable,args:[]},{load:()=>false},3000n),error=>writing(error,cause instanceof Error?'Io':'Process'));}finally{mock.mock.restore();}
 assert.equal(await readFile(marker,'utf8'),'finished');
});

test('missing executable remains an original Process failure rather than an I/O or factory error',async t=>{const f=await fixture(t);await assert.rejects(processOwner.run({executable:path.join(f.directory,'missing-executable'),args:[]},{load:()=>false},1000n),error=>{assert.ok(writing(error,'Process'));assert.match(error.message,/ENOENT/u);return true;});});
