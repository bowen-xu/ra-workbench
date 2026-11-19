import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile,readdir,access} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writingNoteAssetPath} from '@research-assistant/workbench-backend-sdk/resource-path';
import {recover} from '../../src/runtime-plugins/writing-projects/files/recovery.mts';
import {exportSource} from '../../src/runtime-plugins/writing-projects/files/transfer.mts';
import {noteAsset} from '../../src/runtime-plugins/writing-projects/files/note-assets.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {failure} from '../../src/runtime-plugins/writing-projects/index.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {SourceZipArchive} from '../../src/writing-transfer-files.mts';
import type {OutcomeState} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import {fixture,key,sha} from './writing-file-recovery-fixture.mts';
const outcome=():OutcomeState=>({value:{status:'notStarted'}});
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}
function originalData(code='index_refused'){return new PluginDataError(code,'original resource refusal',key,'writing.projects.file-upsert',1,'write');}
async function missing(file:string){await assert.rejects(access(file));}

test('pending-empty recovery keeps the prior outcome and performs no physical or index writes',async t=>{
 const f=await fixture(t),saved:OutcomeState={value:{status:'committed',itemId:'prior'}};await recover(f.makeOperation({kind:'List'}),saved);assert.deepEqual(saved.value,{status:'committed',itemId:'prior'});assert.deepEqual(f.physical,[]);assert.deepEqual(await f.indexed(),[]);assert.equal(f.held,0);
});

test('redo writes actual Unicode bytes then indexes exact length and clears original SQL payload',async t=>{
 const f=await fixture(t),saved=outcome(),[old,previous]=await f.access.read('main.tex'),content='\\cite{new} 中文 🧪';await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content}]});await recover(f.makeOperation({kind:'List'}),saved);assert.notEqual(old,content);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),content);const rows=await f.indexed();assert.equal(rows.length,1);assert.equal(rows[0]?.byte_size,BigInt(Buffer.byteLength(content)));assert.equal(rows[0]?.sha256,sha(content));assert.deepEqual(await f.remaining(),[]);assert.deepEqual(saved.value,{status:'committed',itemId:f.id});assert.deepEqual(f.physical,['read:main.tex','save:main.tex']);assert.equal(f.held,0);
});

test('already-applied redo skips saving but repairs index and clears the pending payload',async t=>{
 const f=await fixture(t),content='already applied';await writeFile(path.join(f.root,'main.tex'),content);await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous:'a'.repeat(64),content}]});f.setPhysicalError('save',new Error('must not save'));await recover(f.makeOperation({kind:'List'}),outcome());assert.deepEqual(f.physical,['read:main.tex']);assert.equal((await f.indexed())[0]?.sha256,sha(content));assert.deepEqual(await f.remaining(),[]);
});

test('redo conflict preserves user bytes and pending payload with the recovery request identity',async t=>{
 const f=await fixture(t),saved=outcome(),before=await readFile(path.join(f.root,'main.tex'),'utf8');await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous:'a'.repeat(64),content:'new'}]});await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,'file_conflict'));assert.equal(error.instanceId,'instance');assert.equal(error.requestId,'request-1');return true;});assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),before);assert.equal((await f.remaining()).length,1);assert.equal(saved.value.status,'notStarted');assert.equal(f.blocked,false);
});

test('later redo conflict retains the earlier applied file and index for retry',async t=>{
 const f=await fixture(t),saved=outcome(),[,previous]=await f.access.read('main.tex');await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content:'first'},{path:'refs.bib',previous:'a'.repeat(64),content:'second'}]});await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>native(error,'file_conflict'));assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),'first');assert.equal((await f.indexed()).length,1);assert.equal((await f.remaining()).length,1);assert.equal(saved.value.status,'unknown');
});

for(const method of ['read','save'])test('redo '+method+' failure retains original file error and the correct outcome',async t=>{
 const f=await fixture(t),saved=outcome(),[,previous]=await f.access.read('main.tex');await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content:'new'}]});f.setPhysicalError(method,new TextFileError(method==='read'?'FileNotFound':'Io',new Error('synthetic I/O')));await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,method==='read'?'not_found':'storage_error'));assert.equal(error.requestId,'request-1');return true;});assert.equal(saved.value.status,method==='read'?'notStarted':'unknown');assert.equal((await f.remaining()).length,1);assert.deepEqual(await f.indexed(),[]);
});

for(const transaction of [false,true])test('redo index refusal '+(transaction?'fences an unsettled transaction':'preserves an autocommitted file'),async t=>{
 const f=await fixture(t),saved=outcome(),[,previous]=await f.access.read('main.tex'),expected=originalData();await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content:'new'}]});if(transaction)f.setIndexHook(db=>db.exec('BEGIN'));f.setIndexError(expected);await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,'index_refused'));assert.equal(error.dataError,expected);assert.equal(error.requestId,'request-1');return true;});assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),'new');assert.equal(saved.value.status,'unknown');assert.equal(f.blocked,transaction);assert.equal(f.db.inTransaction,transaction);assert.equal((await f.remaining()).length,1);
});

for(const transaction of [false,true])test('redo clear refusal '+(transaction?'blocks further admission':'retains the redo and indexed bytes'),async t=>{
 const f=await fixture(t),saved=outcome(),[,previous]=await f.access.read('main.tex'),expected=originalData('clear_refused');await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content:'new'}]});Object.defineProperty(f.resources,'clear',{value:async()=>{if(transaction)await f.db.exec('BEGIN');throw expected;}});await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,'clear_refused'));assert.equal(error.requestId,'request-1');return true;});assert.equal(saved.value.status,'unknown');assert.equal((await f.indexed()).length,1);assert.equal((await f.remaining()).length,1);assert.equal(f.blocked,transaction);
});

test('pending snapshot changes during Native wait are rejected before file I/O',async t=>{
 const f=await fixture(t),saved=outcome();await f.pending();f.setRecovery({fileKind:'tex',writes:[]});f.setDecide(async input=>{if(input.kind==='prepareFileRecovery')await f.pending('concurrent payload');return f.decide(input);});await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,'plugin_data_snapshot_changed'));assert.equal(error.dataError?.safeCause,'writing_citation_redo_read_set_changed');assert.equal(error.requestId,'request-1');return true;});assert.deepEqual(f.physical,[]);assert.equal(saved.value.status,'notStarted');
});

for(const afterDecision of [false,true])test('redo acquisition failure '+(afterDecision?'keeps the observed Native identity':'fails before deciding'),async t=>{
 const f=await fixture(t),saved=outcome();if(afterDecision)f.setDecide(input=>{const result=f.decide(input);f.setAcquisition(new DataError('Unavailable'));return result;});else f.setAcquisition(new StorageError('DatabaseBusy'));await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,afterDecision?/DATA_RUNTIME_UNAVAILABLE/:/数据库正被另一个操作占用/);assert.equal(error.requestId,afterDecision?'request-1':null);return true;});assert.deepEqual(f.physical,[]);assert.equal(saved.value.status,'notStarted');
});

test('recovery acquisition failure after saving keeps the actual bytes and unknown outcome',async t=>{
 const f=await fixture(t),saved=outcome(),[,previous]=await f.access.read('main.tex');await f.pending();f.setRecovery({fileKind:'tex',writes:[{path:'main.tex',previous,content:'new'}]});const acquire=f.operation.store.connection.bind(f.operation.store);let count=0;Object.defineProperty(f.operation.store,'connection',{value:()=>{if(++count===3)throw new DataError('Unavailable');return acquire();}});await assert.rejects(recover(f.makeOperation({kind:'List'}),saved),error=>native(error,'storage_error'));assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),'new');assert.equal(saved.value.status,'unknown');assert.deepEqual(await f.indexed(),[]);assert.equal((await f.remaining()).length,1);
});

test('recovery rejects a mismatched manuscript identity before touching files',async t=>{
 const f=await fixture(t);f.setDecide(input=>input.kind==='prepareFileRecovery'?{kind:'fileRecovery',manuscriptId:'other',recovery:null}:f.decide(input));await assert.rejects(recover(f.makeOperation({kind:'List'}),outcome()),error=>{assert.ok(native(error,'plugin_host_response_mismatch'));assert.equal(error.requestId,'request-1');return true;});assert.deepEqual(f.physical,[]);
});

test('unknown recovery exceptions retain their identity instead of becoming data or file errors',async t=>{
 const f=await fixture(t),unexpected=Symbol('unexpected');Object.defineProperty(f.resources,'pending',{value:async()=>{throw unexpected;}});await assert.rejects(recover(f.makeOperation({kind:'List'}),outcome()),error=>error===unexpected);assert.equal(f.held,0);
});

test('file operation read keeps the requested path while trimming only the physical lookup',async t=>{
 const f=await fixture(t);f.setDecide(async input=>{const result=await f.decide(input);if(input.kind==='getProject'){assert.equal(input.rows.rows[0]?.length,7);assert.equal(result.kind,'project');if(result.kind!=='project')throw new Error('expected finite project');assert.equal(result.manuscript.id,f.id);assert.equal(result.manuscript.title,'Original');assert.equal(result.manuscript.rootPath,'main.tex');assert.equal(result.manuscript.status,'active');}return result;});const [text,hash]=await f.access.read('main.tex'),result=await f.makeOperation({kind:'Read',relativePath:' main.tex '}).run();assert.deepEqual(result,{kind:'Read',file:{relativePath:' main.tex ',content:text,sha256:hash}});assert.deepEqual(f.events.filter(event=>event.startsWith('io:')),['io:acquire','io:release']);assert.equal(f.held,0);
});

test('file operation attaches original failure outcome and releases its bibliography lease',async t=>{
 const f=await fixture(t);f.setPhysicalError('read',new TextFileError('FileNotFound'));await assert.rejects(f.makeOperation({kind:'Read',relativePath:'missing.tex'}).run(),error=>{assert.ok(native(error,'not_found'));assert.equal(error.saveOutcome?.status,'notStarted');assert.equal(error.requestId,'request-2');return true;});assert.equal(f.events.at(-1),'io:release');
});

test('unexpected operation unwind keeps its identity and releases the real bibliography mutex',async t=>{
 const f=await fixture(t),unexpected=Symbol('unwind');f.setDecide(()=>{throw unexpected;});await assert.rejects(f.makeOperation({kind:'List'}).run(),error=>error===unexpected);assert.equal(f.events.at(-1),'io:release');
});

for(const unexpected of [false,true])test('bibliography mutex acquisition '+(unexpected?'does not reclassify unknown exceptions':'returns a storage failure'),async t=>{
 const f=await fixture(t),cause=unexpected?Symbol('io'):new DataError('Unavailable');f.setIoError(cause);await assert.rejects(f.makeOperation({kind:'List'}).run(),error=>unexpected?error===cause:native(error,'storage_error'));assert.equal(f.requests.length,0);
});

for(const kind of ['Update','Link'] as const)test(kind+' validates its mutation before any outer recovery',async t=>{
 const f=await fixture(t),expected=failure('validation_refused','original',key);f.setDecide(input=>{assert.equal(input.kind,'bibliographyMutation');throw expected;});const call=kind==='Update'?{kind,entryId:'entry',expected:'old',draft:null}:{kind,entryId:'entry',itemId:'item'};await assert.rejects(f.makeOperation({kind:'Bibliography',call,resources:f.runtime.sql}).run(),error=>error===expected);assert.equal(f.requests.some(input=>input.kind==='prepareFileRecovery'),false);assert.equal(expected.saveOutcome?.status,'notStarted');assert.equal(f.events.at(-1),'io:release');
});

test('source export awaits destination validation and publishes a real archive through FileOperation',async t=>{
 const f=await fixture(t),destination=path.join(f.exports,'source.zip');f.setTransfer(input=>{assert.equal(input.kind,'inspectExport');return {kind:'files',files:['main.tex','refs.bib']};});const result=await f.makeOperation({kind:'ExportSource',destination,renameOnConflict:false}).run();assert.equal(result.kind,'Exported');if(result.kind!=='Exported')throw new Error('unexpected result');assert.equal(result.result.fileCount,2n);assert.equal(result.result.destinationPath,destination);using archive=await SourceZipArchive.open(destination);assert.equal(archive.length,2);assert.equal(f.events.some(event=>event==='io:acquire'),false);
});

test('source conflict numbering preserves the previous file and inspects only the selected attempt',async t=>{
 const f=await fixture(t),destination=path.join(f.exports,'source.zip');await writeFile(destination,'keep');f.setTransfer(()=>({kind:'files',files:['main.tex']}));const result=await exportSource(f.makeOperation({kind:'List'}),destination,true);assert.equal(result.destinationPath,path.join(f.exports,'source (1).zip'));assert.equal(await readFile(destination,'utf8'),'keep');assert.equal(f.requests.filter(input=>input.kind==='transfer').length,1);
});

test('source export rejects managed destination before any Native inspection',async t=>{
 const f=await fixture(t);await assert.rejects(exportSource(f.makeOperation({kind:'List'}),path.join(f.root,'source.zip'),false),error=>native(error,'invalid_input'));assert.equal(f.requests.length,0);
});

test('source Native refusal retains code and request identity without retrying the numbering loop',async t=>{
 const f=await fixture(t),destination=path.join(f.exports,'source.zip');f.setTransfer(()=>({kind:'rejected',code:'unsafe_path',message:'original source refusal'}));await assert.rejects(exportSource(f.makeOperation({kind:'List'}),destination,true),error=>{assert.ok(native(error,'unsafe_path'));assert.equal(error.message,'original source refusal');assert.equal(error.requestId,'request-2');return true;});assert.equal(f.requests.filter(input=>input.kind==='transfer').length,1);await missing(destination);
});

for(const known of [true,false])test('export acquisition '+(known?'preserves storage diagnostics':'preserves an unexpected exception'),async t=>{
 const f=await fixture(t),cause=known?new DataError('Unavailable'):Symbol('acquire');f.setAcquisition(cause);await assert.rejects(exportSource(f.makeOperation({kind:'List'}),path.join(f.exports,'source.zip'),false),error=>known?native(error,'storage_error'):error===cause);assert.equal(f.requests.length,0);
});

test('note asset import registers actual bytes and returns the original image display identity',async t=>{
 const f=await fixture(t),saved=outcome(),bytes=Buffer.from([0,255,1,2]),operation=f.makeOperation({kind:'List'}),result=await noteAsset(operation,{kind:'Import',displayName:'display',mimeType:'image/png',bytes},saved);assert.equal(result.kind,'NoteAsset');if(result.kind!=='NoteAsset')throw new Error('unexpected result');assert.equal(result.asset.displayName,result.asset.assetId+'.png');const relative=writingNoteAssetPath(result.asset.assetId);assert.deepEqual(await readFile(path.join(f.root,relative)),bytes);const indexed=await f.indexed();assert.equal(indexed[0]?.relative_path,relative);assert.equal(indexed[0]?.byte_size,4n);assert.equal(indexed[0]?.sha256,createHash('sha256').update(bytes).digest('hex'));assert.deepEqual(saved.value,{status:'committed',itemId:f.id});const read=await noteAsset(operation,{kind:'Read',assetId:result.asset.assetId},outcome());assert.deepEqual(read,{kind:'AssetBytes',bytes});
});

test('asset export keeps existing destination bytes and reports a bigint file count',async t=>{
 const f=await fixture(t),operation=f.makeOperation({kind:'List'}),result=await noteAsset(operation,{kind:'Import',displayName:'data',mimeType:'application/octet-stream',bytes:Buffer.from('asset')},outcome());assert.equal(result.kind,'NoteAsset');if(result.kind!=='NoteAsset')throw new Error('unexpected');const destination=path.join(f.exports,'asset.bin');await writeFile(destination,'old');const exported=await noteAsset(operation,{kind:'Export',assetId:result.asset.assetId,destinationPath:destination},outcome());assert.equal(exported.kind,'Exported');if(exported.kind!=='Exported')throw new Error('unexpected');assert.equal(exported.result.fileCount,1n);assert.equal(exported.result.destinationPath,path.join(f.exports,'asset (1).bin'));assert.equal(await readFile(destination,'utf8'),'old');assert.equal(await readFile(exported.result.destinationPath,'utf8'),'asset');
});

test('asset refusal stops before creating bytes and keeps the validation request identity',async t=>{
 const f=await fixture(t),saved=outcome();f.setDecide(input=>input.kind==='noteAsset'?{kind:'noteAsset',decision:{kind:'rejected',reason:'invalidPath'}}:f.decide(input));await assert.rejects(noteAsset(f.makeOperation({kind:'List'}),{kind:'Import',displayName:'bad',mimeType:'bad',bytes:Buffer.from('bytes')},saved),error=>{assert.ok(error instanceof NativeHostError);assert.equal(error.requestId,'request-2');return true;});assert.equal(saved.value.status,'notStarted');await missing(path.join(f.root,'.ranote-assets'));assert.deepEqual(await f.indexed(),[]);
});

test('asset index refusal rolls back and removes the newly created attachment',async t=>{
 const f=await fixture(t),saved=outcome(),expected=originalData();f.setIndexError(expected);await assert.rejects(noteAsset(f.makeOperation({kind:'List'}),{kind:'Import',displayName:'data',mimeType:'application/octet-stream',bytes:Buffer.from('bytes')},saved),error=>{assert.ok(native(error,'index_refused'));assert.equal(error.dataError,expected);assert.equal(error.requestId,'request-2');return true;});assert.equal(saved.value.status,'rolledBack');assert.deepEqual(await readdir(path.join(f.root,'.ranote-assets')),[]);assert.deepEqual(await f.indexed(),[]);assert.equal(f.blocked,false);
});

test('unknown asset index unwind retains bytes and blocks admission through the actual guard',async t=>{
 const f=await fixture(t),saved=outcome(),unexpected=Symbol('index');f.setIndexError(unexpected);await assert.rejects(noteAsset(f.makeOperation({kind:'List'}),{kind:'Import',displayName:'data',mimeType:'application/octet-stream',bytes:Buffer.from('bytes')},saved),error=>error===unexpected);assert.equal((await readdir(path.join(f.root,'.ranote-assets'))).length,1);assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);
});

test('asset storage acquisition keeps original category before any Native call',async t=>{
 const f=await fixture(t);f.setAcquisition(new DataError('Unavailable'));await assert.rejects(noteAsset(f.makeOperation({kind:'List'}),{kind:'Read',assetId:'unused'},outcome()),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/DATA_RUNTIME_UNAVAILABLE/);assert.equal(error.requestId,null);return true;});assert.equal(f.requests.length,0);
});
