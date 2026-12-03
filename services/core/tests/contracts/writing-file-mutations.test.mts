import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {readFile,writeFile as writeBytes,mkdir,symlink,access} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {writeFile} from '../../src/runtime-plugins/project-files/files/save.mts';
import {change} from '../../src/runtime-plugins/project-files/files/changes.mts';
import {deleteProject} from '../../src/runtime-plugins/project-files/files/deletion.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {failure} from '../../src/runtime-plugins/project-files/index.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import type {OutcomeState} from '../../src/runtime-plugins/project-files/files/checkpoints.mts';
import type {FileChangeRequest} from '@research-assistant/workbench-backend-sdk/writing-file';
import type {ReferenceKeeper} from '../../src/agent/repository/record-references.mts';
import {fixture,key,sha} from './writing-file-mutations-fixture.mts';
const outcome=():OutcomeState=>({value:{status:'notStarted'}});
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}
function dataError(code='fixture_refused'){return new PluginDataError(code,'synthetic resource refusal',key,'project.sources.file-upsert',1,'write');}
async function missing(filename:string){await assert.rejects(access(filename));}
type Fixture=Awaited<ReturnType<typeof fixture>>;
/** A Core owner whose rows still refer to the record, over one table of this fixture. */
function referring(table:string,reason:string):ReferenceKeeper{return {reason,async refersTo(db){return Boolean((await db.get(`select exists(select 1 from ${table}) as present`))?.present);},async removeFor(){assert.fail('a record that is still referred to is not deleted');}};}
/** A Core owner that keeps rows only for the record and settles them after its deletion. */
function following(table:string,fails=false):ReferenceKeeper{return {reason:'仅随记录存在的行',refersTo:async()=>false,async removeFor(db){if(fails)throw new Error('owner store unavailable');await db.run(`delete from ${table}`);}};}
async function withDependents(t:TestContext){const f=await fixture(t);await f.archived();await f.db.exec("create table fixture_dependents(value text);insert into fixture_dependents values('referred')");return f;}
/** The record as the package statement reads it. */
async function records(f:Fixture){return (await f.operation.resources.projects.get(f.db,f.id)).rows.length;}
async function rows(f:Fixture,table:string){return (await f.db.get(`select count(*) as count from ${table}`))?.count;}

for(const mode of ['Save','Create'] as const)test(mode+' persists actual bytes, exact index and original raw response path',async t=>{
 const f=await fixture(t),saved=outcome(),relative=mode==='Create'?' new.tex ':' main.tex ',request=f.request('new 中文 🧪',relative),operation=f.makeOperation({kind:'List'});const result=await writeFile(operation,request,mode,f.record,saved);assert.deepEqual(result,{kind:'Read',file:{relativePath:relative,content:request.content,sha256:sha(request.content)}});assert.equal(await readFile(path.join(f.root,relative.trim()),'utf8'),request.content);const rows=await f.indexed();assert.equal(rows[0]?.byte_size,BigInt(Buffer.byteLength(request.content)));assert.equal(rows[0]?.sha256,sha(request.content));assert.deepEqual(saved.value,{status:'committed',itemId:f.id});assert.equal(f.held,0);assert.equal(f.db.inTransaction,false);
});

test('Create refuses an existing file without changing bytes or indexed state',async t=>{
 const f=await fixture(t),saved=outcome(),before=await readFile(path.join(f.root,'main.tex'),'utf8');await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Create',f.record,saved),error=>{assert.ok(native(error,'file_conflict'));assert.equal(error.requestId,'request-2');return true;});assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),before);assert.deepEqual(await f.indexed(),[]);assert.equal(saved.value.status,'notStarted');
});

test('save CAS mismatch keeps the original file, request identity and not-started outcome',async t=>{
 const f=await fixture(t),saved=outcome(),before=await readFile(path.join(f.root,'main.tex'),'utf8');await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request('new','main.tex','a'.repeat(64)),'Save',f.record,saved),error=>{assert.ok(native(error,'file_conflict'));assert.equal(error.requestId,'request-2');return true;});assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),before);assert.equal(saved.value.status,'notStarted');
});

for(const stage of ['prepareFileSave','finishFileSave'] as const)test(stage+' rejects changed original request fields before physical I/O',async t=>{
 const f=await fixture(t),saved=outcome();f.setDecide(async input=>{const result=await f.decide(input);if(input.kind===stage&&result.kind==='fileSavePrepared')return {...result,preparation:{...result.preparation,request:{...result.preparation.request,content:'changed'}}};if(input.kind===stage&&result.kind==='fileSave')return {...result,plan:{...result.plan,preparation:{...result.plan.preparation,request:{...result.plan.preparation.request,content:'changed'}}}};return result;});await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>native(error,'plugin_host_response_mismatch'));assert.deepEqual(f.physical,[]);assert.equal(saved.value.status,'notStarted');
});

test('save recaptures project facts after Native wait before writing the file',async t=>{
 const f=await fixture(t),saved=outcome();f.setDecide(async input=>{if(input.kind==='finishFileSave')await f.db.run('update manuscripts set title=?1 where id=?2',['concurrent',f.id]);return f.decide(input);});await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>{assert.ok(native(error,'plugin_data_snapshot_changed'));assert.equal(error.requestId,'request-2');return true;});assert.deepEqual(f.physical,[]);assert.equal(saved.value.status,'notStarted');
});

test('physical save I/O failure conservatively keeps unknown outcome and original diagnostics',async t=>{
 const f=await fixture(t),saved=outcome();f.setPhysicalFault('save',new TextFileError('Io',new Error('synthetic disk failure')));await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/synthetic disk failure/);assert.equal(error.requestId,'request-2');return true;});assert.equal(saved.value.status,'unknown');assert.deepEqual(await f.indexed(),[]);
});

test('known indexing refusal rolls back SQL but keeps the saved physical bytes',async t=>{
 const f=await fixture(t),saved=outcome(),expected=dataError();f.setIndexError(expected);await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>{assert.ok(native(error,'fixture_refused'));assert.equal(error.dataError,expected);assert.equal(error.requestId,'request-2');return true;});assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),f.request().content);assert.equal(saved.value.status,'unknown');assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);assert.deepEqual(await f.indexed(),[]);
});

for(const cause of [undefined,Symbol('index unwind')])test('unexpected catalog '+String(cause)+' cannot be swallowed as a successful save',async t=>{
 const f=await fixture(t),saved=outcome();Object.defineProperty(f.record,'record',{value(){throw cause;}});let rejected=false;try{await writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved);}catch(error){rejected=true;assert.equal(error,cause);}assert.equal(rejected,true);assert.equal(saved.value.status,'unknown');assert.equal(f.db.inTransaction,true);assert.equal(f.blocked,true);assert.equal(await readFile(path.join(f.root,'main.tex'),'utf8'),f.request().content);
});

test('save COMMIT refusal rolls back index and keeps bytes for explicit retry',async t=>{
 const f=await fixture(t),saved=outcome();f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'COMMIT'}]});await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'commit');return true;});assert.equal(saved.value.status,'unknown');assert.equal(f.db.inTransaction,false);assert.deepEqual(await f.indexed(),[]);assert.equal(f.blocked,false);
});

test('save rollback refusal appends diagnostics and blocks admission',async t=>{
 const f=await fixture(t),saved=outcome(),expected=dataError();f.setIndexError(expected);f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>{assert.ok(native(error,'fixture_refused'));assert.equal(error.saveRollbackError?.phase,'rollback');return true;});assert.equal(saved.value.status,'unknown');assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);
});

test('post-COMMIT save failure keeps committed index and uncertain outcome',async t=>{
 const f=await fixture(t),saved=outcome();f.setExec(async(sql,next)=>{await next();if(sql==='COMMIT')await f.db.get('select * from missing_after_commit');});await assert.rejects(writeFile(f.makeOperation({kind:'List'}),f.request(),'Save',f.record,saved),error=>native(error,'storage_error'));assert.equal(saved.value.status,'unknown');assert.equal((await f.indexed()).length,1);assert.equal(f.db.inTransaction,false);
});

for(const variant of ['save','change','delete'] as const)test(variant+' acquisition failure keeps original storage category',async t=>{
 const f=await fixture(t),saved=outcome();f.setAcquisition(new DataError('Unavailable'));const operation=f.makeOperation({kind:'List'}),action=variant==='save'?writeFile(operation,f.request(),'Save',f.record,saved):variant==='change'?change(operation,{kind:'delete',manuscriptId:f.id,relativePath:'other.tex'},f.changes,saved):deleteProject(operation,f.manager,f.deletion,saved);await assert.rejects(action,error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/DATA_RUNTIME_UNAVAILABLE/);return true;});assert.deepEqual(f.physical,[]);assert.equal(saved.value.status,'notStarted');
});

test('file rename preserves bytes and original autocommit index prefix',async t=>{
 const f=await fixture(t),saved=outcome();await f.access.save('other.tex','source bytes',null);await f.seedIndex('other.tex');const request:FileChangeRequest={kind:'rename',manuscriptId:f.id,fromPath:' other.tex ',toPath:' moved.tex '},result=await change(f.makeOperation({kind:'List'}),request,f.changes,saved);assert.equal(result.kind,'Project');await missing(path.join(f.root,'other.tex'));assert.equal(await readFile(path.join(f.root,'moved.tex'),'utf8'),'source bytes');assert.equal((await f.indexed())[0]?.relative_path,'moved.tex');assert.equal(saved.value.status,'committed');assert.equal(f.db.inTransaction,false);
});

test('root rename writes metadata and reads back the actual updated manuscript',async t=>{
 const f=await fixture(t),saved=outcome();await f.seedIndex();f.setChangeAction({kind:'rename',touchDestination:true,onUnindexed:'fileNotFound',rootMetadata:{kind:'ready',metadata:{title:'Renamed',rootPath:'renamed.tex'}}});const result=await change(f.makeOperation({kind:'List'}),{kind:'rename',manuscriptId:f.id,fromPath:'main.tex',toPath:'renamed.tex'},f.changes,saved);assert.equal(result.kind,'Project');if(result.kind!=='Project')throw new Error('unexpected');assert.equal(result.project.rootPath,'renamed.tex');assert.equal(result.project.title,'Renamed');assert.equal(saved.value.status,'committed');
});

test('unindexed rename keeps moved bytes and original refusal instead of reversing the physical change',async t=>{
 const f=await fixture(t),saved=outcome();await f.access.save('other.tex','unindexed',null);await assert.rejects(change(f.makeOperation({kind:'List'}),{kind:'rename',manuscriptId:f.id,fromPath:'other.tex',toPath:'moved.tex'},f.changes,saved),error=>{assert.ok(native(error,'not_found'));assert.equal(error.requestId,'request-2');return true;});assert.equal(await readFile(path.join(f.root,'moved.tex'),'utf8'),'unindexed');assert.equal(saved.value.status,'unknown');
});

test('late root metadata rejection retains the already moved file and index prefix',async t=>{
 const f=await fixture(t),saved=outcome();await f.seedIndex();f.setChangeAction({kind:'rename',touchDestination:false,onUnindexed:'fileNotFound',rootMetadata:{kind:'rejected',reason:'invalidManuscript'}});await assert.rejects(change(f.makeOperation({kind:'List'}),{kind:'rename',manuscriptId:f.id,fromPath:'main.tex',toPath:'moved.tex'},f.changes,saved),error=>native(error,'invalid_input'));assert.equal((await f.indexed())[0]?.relative_path,'moved.tex');await access(path.join(f.root,'moved.tex'));assert.equal(saved.value.status,'unknown');
});

test('post-commit root readback decision failure preserves committed outcome',async t=>{
 const f=await fixture(t),saved=outcome(),expected=failure('readback_refused','original',key);await f.seedIndex();f.setChangeAction({kind:'rename',touchDestination:false,onUnindexed:'fileNotFound',rootMetadata:{kind:'ready',metadata:{title:'Renamed',rootPath:'moved.tex'}}});f.setDecide(input=>{if(input.kind==='getProject')throw expected;return f.decide(input);});await assert.rejects(change(f.makeOperation({kind:'List'}),{kind:'rename',manuscriptId:f.id,fromPath:'main.tex',toPath:'moved.tex'},f.changes,saved),error=>error===expected);assert.equal(saved.value.status,'committed');assert.equal((await f.db.get('select root_path from manuscripts'))?.root_path,'moved.tex');
});

for(const kind of ['rename','delete'] as const)test('physical '+kind+' error is mapped only from the actual TextFileError',async t=>{
 const f=await fixture(t),saved=outcome();f.setPhysicalFault(kind,new TextFileError('FileNotFound'));const request:FileChangeRequest=kind==='rename'?{kind,manuscriptId:f.id,fromPath:'missing.tex',toPath:'next.tex'}:{kind,manuscriptId:f.id,relativePath:'missing.tex'};await assert.rejects(change(f.makeOperation({kind:'List'}),request,f.changes,saved),error=>native(error,'not_found'));assert.equal(saved.value.status,'notStarted');
});

test('file deletion removes actual bytes and index while leaving the other source intact',async t=>{
 const f=await fixture(t),saved=outcome();await f.access.save('other.tex','delete me',null);await f.seedIndex('other.tex');const result=await change(f.makeOperation({kind:'List'}),{kind:'delete',manuscriptId:f.id,relativePath:'other.tex'},f.changes,saved);assert.equal(result.kind,'Deleted');await missing(path.join(f.root,'other.tex'));await access(path.join(f.root,'main.tex'));assert.deepEqual(await f.indexed(),[]);assert.equal(saved.value.status,'committed');
});

test('file deletion SQL refusal preserves missing physical bytes and the original SQL identity',async t=>{
 const f=await fixture(t),saved=outcome();await f.access.save('other.tex','delete me',null);await f.seedIndex('other.tex');await f.db.exec("create trigger deny_delete before delete on manuscript_files begin select raise(abort,'PRIVATE_FILE_DELETE');end");await assert.rejects(change(f.makeOperation({kind:'List'}),{kind:'delete',manuscriptId:f.id,relativePath:'other.tex'},f.changes,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.dataError?.resourceId,'native.project.files.file-delete');assert.equal(error.message.includes('PRIVATE_FILE_DELETE'),false);return true;});await missing(path.join(f.root,'other.tex'));assert.equal((await f.indexed()).length,1);assert.equal(saved.value.status,'unknown');
});

test('unknown change exception preserves its identity without being recast as a file failure',async t=>{
 const f=await fixture(t),saved=outcome(),unexpected=Symbol('physical');f.setPhysicalFault('delete',unexpected);await assert.rejects(change(f.makeOperation({kind:'List'}),{kind:'delete',manuscriptId:f.id,relativePath:'other.tex'},f.changes,saved),error=>error===unexpected);assert.equal(saved.value.status,'notStarted');
});

test('archived project deletion removes only its actual source/cache and commits original SQL',async t=>{
 const f=await fixture(t),saved=outcome(),shared=path.join(f.directory,'content','shared');await f.archived();await f.seedIndex();await writeBytes(shared,'shared content');const result=await deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved);assert.equal(result.kind,'Deleted');await missing(path.dirname(f.root));await missing(f.cacheRoot);assert.deepEqual(await f.db.all('select * from manuscripts'),[]);assert.deepEqual(await f.indexed(),[]);assert.equal(await readFile(shared,'utf8'),'shared content');assert.deepEqual(saved.value,{status:'committed',itemId:f.id});assert.equal(f.held,0);
});

test('a Core owner that still refers to the record refuses the deletion before any removal',async t=>{
 const f=await withDependents(t),saved=outcome();f.keepers.push(referring('fixture_dependents','Agent 变更集'));await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/Agent 变更集/);assert.equal(error.requestId,'request-2');return true;});await access(f.root);await access(f.cacheRoot);assert.equal(await records(f),1);assert.equal(await rows(f,'fixture_dependents'),1);assert.equal(saved.value.status,'notStarted');assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('what Core owners keep only for the record goes with it in the same transaction',async t=>{
 const f=await withDependents(t),saved=outcome();await f.db.exec("create table fixture_retained(value text);insert into fixture_retained values('kept')");f.keepers.push(following('fixture_dependents'),following('fixture_retained'));const result=await deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved);assert.equal(result.kind,'Deleted');assert.equal(await records(f),0);assert.equal(await rows(f,'fixture_dependents'),0);assert.equal(await rows(f,'fixture_retained'),0);assert.deepEqual(saved.value,{status:'committed',itemId:f.id});assert.equal(f.db.inTransaction,false);assert.equal(f.held,0);
});

test('a Core owner that cannot remove its rows keeps the record and the uncertain outcome',async t=>{
 const f=await withDependents(t),saved=outcome();f.keepers.push(following('fixture_dependents',true));await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/owner store unavailable/);assert.equal(error.message.includes('undefined'),false);assert.equal(error.requestId,'request-2');return true;});assert.equal(await records(f),1);assert.equal(await rows(f,'fixture_dependents'),1);assert.equal(saved.value.status,'unknown');assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);await missing(path.dirname(f.root));await missing(f.cacheRoot);
});

test('a Core owner that cannot read its rows fails the deletion before any removal',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();f.keepers.push({reason:'Agent 变更集',refersTo:async()=>{throw new Error('owner store unavailable');},removeFor:async()=>{assert.fail('nothing was deleted');}});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.match(error.message,/owner store unavailable/);assert.equal(error.requestId,'request-2');return true;});await access(f.root);await access(f.cacheRoot);assert.equal(await records(f),1);assert.equal(saved.value.status,'notStarted');assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('active shared CompileManager prevents deletion before path, SQL or Native work',async t=>{
 const f=await fixture(t),saved=outcome();await f.manager.register('active-run',f.id);await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>native(error,'compile_already_running'));assert.equal(f.requests.length,0);assert.equal(saved.value.status,'notStarted');await access(f.root);await f.manager.finish('active-run');
});

test('shared compile admission remains held across both Native waits and actual deletion',async t=>{
 const f=await fixture(t);await f.archived();let joined:Promise<void>|undefined,finished=false;f.setDecide(async input=>{if(input.kind==='prepareDeletion'){joined=f.manager.register('late-run',f.id).then(()=>{finished=true;});await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(finished,false);}if(input.kind==='verifyDeletion')assert.equal(finished,false);return f.decide(input);});await deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,outcome());assert.ok(joined);await joined;assert.equal(finished,true);await f.manager.finish('late-run');
});

test('deletion validates the original manuscript identifier before touching storage',async t=>{
 const f=await fixture(t),saved=outcome(),operation=f.makeOperation({kind:'List'});Object.defineProperty(operation,'manuscriptId',{value:'bad-id'});await assert.rejects(deleteProject(operation,f.manager,f.deletion,saved),error=>native(error,'invalid_input'));assert.equal(f.requests.length,0);assert.equal(f.events.filter(x=>x==='acquire').length,0);
});

test('active project Native refusal remains an ordinary known failure instead of a compile error',async t=>{
 const f=await fixture(t),saved=outcome();f.setDecide(input=>input.kind==='prepareDeletion'?{kind:'rejected',reason:'manuscriptMustBeArchived'}:f.decide(input));await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'invalid_input'));assert.equal(error.requestId,'request-1');return true;});assert.equal(saved.value.status,'notStarted');await access(f.root);
});

for(const phase of ['prepareDeletion','verifyDeletion'] as const)test(phase+' rejects the wrong manuscript identity before directory removal',async t=>{
 const f=await fixture(t);await f.archived();f.setDecide(async input=>{const result=await f.decide(input);if(input.kind===phase&&(result.kind==='deletion'||result.kind==='deletionNeedsCompileCheck'))return {...result,manuscriptId:'different'};return result;});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,outcome()),error=>native(error,'plugin_host_response_mismatch'));await access(f.root);await access(f.cacheRoot);
});

test('compile observation change keeps original DataError instead of double-wrapping Native error',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();f.setDecide(async input=>{if(input.kind==='verifyDeletion')await f.db.run('insert into manuscript_compile_runs values(?1,?2,?3)',['new-run',f.id,'queued']);return f.decide(input);});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'plugin_data_snapshot_changed'));assert.ok(error.dataError instanceof PluginDataError);assert.equal(error.dataError.safeCause,'writing_project_compile_state_changed');assert.equal(error.requestId,'request-2');assert.equal(error.message.includes('undefined'),false);return true;});assert.equal(saved.value.status,'notStarted');await access(f.root);assert.equal(f.db.inTransaction,false);
});

test('cache symlink preflight protects the source and the external target before removing either root',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();const unsafe=path.join(f.directory,'unsafe-cache');await mkdir(unsafe);await symlink(f.exports,path.join(unsafe,f.id));Object.assign(f.operation.store,{writingCacheDirectory(){return unsafe;}});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>native(error,'unsafe_path'));await access(f.root);await access(f.exports);assert.equal(saved.value.status,'notStarted');
});

test('project SQL refusal rolls back metadata after irreversible source/cache removal',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();await f.db.exec("create trigger deny_project_delete before delete on manuscripts begin select raise(abort,'PRIVATE_PROJECT_DELETE');end");await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.dataError?.resourceId,'native.project.files.delete');assert.equal(error.requestId,'request-2');assert.equal(error.message.includes('PRIVATE_PROJECT_DELETE'),false);return true;});assert.equal(saved.value.status,'unknown');await missing(path.dirname(f.root));await missing(f.cacheRoot);assert.equal((await f.db.all('select * from manuscripts')).length,1);assert.equal(f.db.inTransaction,false);assert.equal(f.blocked,false);
});

test('deletion COMMIT denial restores SQL while retaining removed physical directories',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'COMMIT'}]});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'delete_commit');return true;});assert.equal(saved.value.status,'unknown');assert.equal((await f.db.all('select * from manuscripts')).length,1);await missing(f.root);assert.equal(f.blocked,false);
});

test('deletion rollback refusal keeps original failure plus recovery diagnostic and blocks admission',async t=>{
 const f=await fixture(t),saved=outcome();await f.archived();await f.db.exec("create trigger deny_project_delete before delete on manuscripts begin select raise(abort,'synthetic');end");f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,saved),error=>{assert.ok(native(error,'storage_error'));assert.equal(error.saveRollbackError?.phase,'delete_rollback');assert.equal(error.requestId,'request-2');return true;});assert.equal(saved.value.status,'unknown');assert.equal(f.blocked,true);assert.equal(f.db.inTransaction,true);
});

test('unexpected deletion unwind is not relabeled as a compile-process error',async t=>{
 const f=await fixture(t),unexpected=Symbol('delete');f.setDecide(()=>{throw unexpected;});await assert.rejects(deleteProject(f.makeOperation({kind:'List'}),f.manager,f.deletion,outcome()),error=>error===unexpected);await f.manager.register('after-unwind',f.id);await f.manager.finish('after-unwind');
});

test('catalog projection rejects a stale source hash without changing error/body rows',async t=>{
 const f=await fixture(t),content='actual';await f.db.run('insert into writing_note_catalog values(?1,?2,?3,null,?4,null)',[f.id,'notes/test.ranote',sha('old'),'pending']);await assert.rejects(f.record.recordProjection(f.db,{manuscriptId:f.id,path:'notes/test.ranote',content,hash:sha(content)},{kind:'invalid',cause:'invalid note'},'duplicate'),error=>native(error,'file_conflict'));assert.equal((await f.db.get('select state from writing_note_catalog'))?.state,'pending');
});

test('catalog invalid projection records the original cause and removes the old searchable body',async t=>{
 const f=await fixture(t),content='invalid raw note',relative='notes/test.ranote';await f.db.run('insert into writing_note_catalog values(?1,?2,?3,?4,?5,null)',[f.id,relative,sha(content),'old-note','ready']);await f.db.run('insert into writing_note_catalog_body values(?1,?2,?3,?3)',[f.id,relative,'old body']);await f.record.recordProjection(f.db,{manuscriptId:f.id,path:relative,content,hash:sha(content)},{kind:'invalid',cause:'original parse error'},'duplicate');const row=await f.db.get('select * from writing_note_catalog');assert.equal(row?.state,'error');assert.equal(row?.error_cause,'original parse error');assert.equal(row?.note_id,null);assert.deepEqual(await f.db.all('select * from writing_note_catalog_body'),[]);
});

test('catalog duplicate identity uses the real unique constraint code and retains the existing note',async t=>{
 const f=await fixture(t),content='projected raw',relative='notes/test.ranote';await f.db.run('insert into writing_note_catalog values(?1,?2,?3,?4,?5,null)',[f.id,'notes/existing.ranote',sha('old'),'shared-id','ready']);await f.db.run('insert into writing_note_catalog values(?1,?2,?3,null,?4,null)',[f.id,relative,sha(content),'pending']);await f.record.recordProjection(f.db,{manuscriptId:f.id,path:relative,content,hash:sha(content)},{kind:'ready',noteId:'shared-id',text:'body',foldedText:'body'},'original duplicate');const row=await f.db.get('select * from writing_note_catalog where relative_path=?1',[relative]);assert.equal(row?.state,'error');assert.equal(row?.error_cause,'original duplicate');assert.equal((await f.db.get('select note_id from writing_note_catalog where relative_path=?1',['notes/existing.ranote']))?.note_id,'shared-id');
});

test('ready catalog projection writes the provided identity, body and folded text unchanged',async t=>{
 const f=await fixture(t),content='raw note bytes',relative='notes/ready.ranote';await f.db.run('insert into writing_note_catalog values(?1,?2,?3,null,?4,null)',[f.id,relative,sha(content),'pending']);await f.record.recordProjection(f.db,{manuscriptId:f.id,path:relative,content,hash:sha(content)},{kind:'ready',noteId:'ready-id',text:'正文 🧪',foldedText:'provided folded text'},'duplicate');const row=await f.db.get('select * from writing_note_catalog where relative_path=?1',[relative]);assert.equal(row?.state,'ready');assert.equal(row?.note_id,'ready-id');assert.equal(row?.error_cause,null);const body=await f.db.get('select * from writing_note_catalog_body where relative_path=?1',[relative]);assert.equal(body?.search_text,'正文 🧪');assert.equal(body?.folded_text,'provided folded text');
});
