import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {Sql,ASSETS} from '../../src/runtime-plugins/writing-projects/compile/resources.mts';
import * as repository from '../../src/runtime-plugins/writing-projects/compile/repository.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {statements,migration} from './writing-compile-repository-sql.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const id='synthetic-manuscript',big=9007199254740993n;
async function fixture(t:TestContext){
 const db=await sqlite3.open(':memory:');t.after(async()=>{db.authorizer(null);if(db.inTransaction)await db.exec('ROLLBACK');await db.close();});
 await db.exec("pragma foreign_keys=on;create table manuscripts(id text primary key,root_path text,status text,updated_at text);create table content_objects(sha256 text primary key,relative_path text,mime_type text,byte_size integer,created_at text);");await db.exec(migration);await db.run("insert into manuscripts(id,root_path,status) values(?1,'main.tex','active')",[id]);
 const manifest={id:'writing_projects'},selected={packageKey:'synthetic-compile-package',manifest},resources:string[]=[];
 const catalog={async resource(key:string,name:string){assert.equal(key,selected.packageKey);resources.push(name);if(name==='manifest.json')return {bytes:encodeJsonValue(manifest)};const sql=statements[name.replace(/^data\//u,'')];assert.ok(sql);return {bytes:Buffer.from(sql)};}};
 const value:unknown=await Reflect.apply(Sql.load,Sql,[catalog,selected]);assert.ok(value instanceof Sql);const sql=value;
 function override(name:string,text:string):Sql{const value:unknown=Reflect.construct(Sql,[ASSETS.map(([asset])=>asset===name?text:statements[asset])]);assert.ok(value instanceof Sql);return value;}
 async function queued(){return repository.createRun(sql,db,id,'xelatex');}
 const completion=(changes:Partial<repository.CompileCompletion>={}):repository.CompileCompletion=>({status:'succeeded',inputHash:'original-input',toolchainJson:'{"original":true}',rawOutput:'original log\u0000中文 🧪',exitCode:0,diagnostics:[{severity:'warning',message:'original warning',file:'main.tex',line:big,column:big+2n}],pdf:{sha256:'original-pdf',objectRelativePath:'aa/bb/original.pdf',byteSize:big+4n},log:{relativePath:'cache/compile.log',byteSize:big+6n},synctex:{relativePath:'cache/main.synctex.gz',byteSize:big+8n},...changes});
 return {db,sql,resources,override,queued,completion};
}
function writing(error:unknown,kind:WritingError['kind']):error is WritingError{assert.ok(error instanceof WritingError);assert.equal(error.kind,kind);return true;}
const getSql=(exit='null',status="'queued'",idColumn='?1')=>`select ${idColumn},'manuscript','xelatex',${status},'raw',${exit},null,null where ?1 is not null`;

test('loads all original compile resources with Core digest checks and creates the original queued record',async t=>{
 const f=await fixture(t),run=await f.queued();assert.match(run.id,/^[0-9a-f-]{36}$/u);assert.deepEqual({...run,id:'run'}, {id:'run',manuscriptId:id,engine:'xelatex',status:'queued',diagnostics:[],artifacts:[],rawOutput:'',exitCode:null,startedAt:null,finishedAt:null});assert.equal(f.resources.filter(path=>path.startsWith('data/')).length,19);
});

for(const mode of ['number','mixed','bigint'] as const)test('original completion preserves exact integer rows and restores '+mode+' mode',async t=>{
 const f=await fixture(t);f.db.configure('integerMode',mode);const run=await f.queued();await repository.markRunning(f.sql,f.db,run.id);await repository.finishRun(f.sql,f.db,run.id,f.completion());const result=await repository.getRun(f.sql,f.db,run.id);assert.equal(result.status,'succeeded');assert.equal(result.rawOutput,f.completion().rawOutput);assert.deepEqual(result.diagnostics,f.completion().diagnostics);assert.deepEqual(result.artifacts,[{kind:'log',byteSize:big+6n,contentHash:null},{kind:'pdf',byteSize:big+4n,contentHash:'original-pdf'},{kind:'synctex',byteSize:big+8n,contentHash:null}]);assert.equal(f.db.integerMode,mode);assert.equal(f.db.inTransaction,false);assert.equal((await f.db.get('select last_successful_compile_run_id from manuscripts'))?.last_successful_compile_run_id,run.id);assert.deepEqual(await repository.runInputContext(f.sql,f.db,run.id),{manuscriptId:id,inputHash:'original-input'});assert.deepEqual(await repository.synctexRunContext(f.sql,f.db,run.id),{manuscriptId:id,rootPath:'main.tex',toolchainJson:'{"original":true}',inputManifestHash:'original-input'});assert.equal(await repository.pdfObjectPath(f.sql,f.db,run.id),'aa/bb/original.pdf');
});

test('failed PDF is the latest PDF result while the last successful identity stays on the successful run',async t=>{
 const f=await fixture(t),first=await f.queued();await repository.finishRun(f.sql,f.db,first.id,f.completion());const failed=await f.queued();await repository.finishRun(f.sql,f.db,failed.id,f.completion({status:'failed',exitCode:1}));const queued=await f.queued();assert.equal((await repository.latestRun(f.sql,f.db,id))?.id,queued.id);assert.equal((await repository.latestPdfRun(f.sql,f.db,id))?.id,failed.id);assert.equal((await f.db.get('select last_successful_compile_run_id from manuscripts'))?.last_successful_compile_run_id,first.id);assert.equal((await f.db.get('select count(*) as n from content_objects'))?.n,1);const cancelled=await f.queued().then(()=>{throw new Error('must refuse active duplicate');},error=>error);assert.ok(writing(cancelled,'CompileAlreadyRunning'));
});

for(const status of ['queued','running'] as const)test('active '+status+' compile is protected by the original partial unique index',async t=>{
 const f=await fixture(t),run=await f.queued();if(status==='running')await repository.markRunning(f.sql,f.db,run.id);await assert.rejects(f.queued(),error=>writing(error,'CompileAlreadyRunning'));assert.equal((await f.db.get('select count(*) as n from manuscript_compile_runs'))?.n,1);
});

test('missing and archived manuscript retain the original not-found category before insertion',async t=>{const f=await fixture(t);await assert.rejects(repository.createRun(f.sql,f.db,'missing','xelatex'),error=>writing(error,'ManuscriptNotFound'));await f.db.exec("update manuscripts set status='archived'");await assert.rejects(f.queued(),error=>writing(error,'ManuscriptNotFound'));});

test('every real SQLite constraint on compile creation keeps the original compile-already-running mapping',async t=>{const f=await fixture(t);await assert.rejects(repository.createRun(f.sql,f.db,id,'invalid-engine'),error=>writing(error,'CompileAlreadyRunning'));});

test('mark running and cancellation retain row-change and terminal-run not-found rules',async t=>{
 const f=await fixture(t),run=await f.queued();await repository.requestCancellation(f.sql,f.db,run.id);assert.equal((await f.db.get('select cancellation_requested as value from manuscript_compile_runs'))?.value,1);await repository.markRunning(f.sql,f.db,run.id);await assert.rejects(repository.markRunning(f.sql,f.db,run.id),error=>writing(error,'CompileRunNotFound'));await repository.finishRun(f.sql,f.db,run.id,f.completion({status:'cancelled',diagnostics:[],pdf:null,log:null,synctex:null}));await assert.rejects(repository.requestCancellation(f.sql,f.db,run.id),error=>writing(error,'CompileRunNotFound'));
});

test('absent reads retain optional latest and each original required missing category',async t=>{
 const f=await fixture(t);assert.equal(await repository.latestRun(f.sql,f.db,id),null);assert.equal(await repository.latestPdfRun(f.sql,f.db,id),null);for(const action of [repository.getRun,repository.pdfObjectPath,repository.runInputContext])await assert.rejects(action(f.sql,f.db,'missing'),error=>writing(error,'CompileRunNotFound'));await assert.rejects(repository.synctexRunContext(f.sql,f.db,'missing'),error=>writing(error,'SynctexUnavailable'));
});

for(const value of ['2147483648','-2147483649',"'1'",'CAST(1 AS REAL)'])test('exit code '+value+' is rejected by the original integer/i32 row contract',async t=>{
 const f=await fixture(t),sql=f.override('project-compile-get.v1.sql',getSql(value));await assert.rejects(repository.getRun(sql,f.db,'run'),error=>writing(error,'Database'));assert.equal(f.db.integerMode,'number');
});
for(const value of [-2147483648,2147483647])test('exit code i32 boundary '+value+' remains valid',async t=>{const f=await fixture(t);assert.equal((await repository.getRun(f.override('project-compile-get.v1.sql',getSql(String(value))),f.db,'run')).exitCode,value);});

test('run status is decoded before the original identity columns',async t=>{const f=await fixture(t);await assert.rejects(repository.getRun(f.override('project-compile-get.v1.sql',getSql('null','null','null')),f.db,'run'),error=>{assert.ok(writing(error,'Database'));assert.match(error.message,/index 3/);return true;});});

for(const asset of ['project-compile-diagnostics.v1.sql','project-compile-artifacts.v1.sql'])test(asset+' decodes the current row before later SQLite failure',async t=>{
 const f=await fixture(t),run=await f.queued(),text=asset.includes('diagnostics')?"select case n when 1 then null else json('PRIVATE_LATE_FAILURE') end,'text',null,null,null from(select 1 n union all select 2) where ?1 is not null":"select case n when 1 then null else json('PRIVATE_LATE_FAILURE') end,1,null from(select 1 n union all select 2) where ?1 is not null";await assert.rejects(repository.getRun(f.override(asset,text),f.db,run.id),error=>{assert.ok(writing(error,'Database'));assert.match(error.message,/index 0/);assert.equal(error.message.includes('PRIVATE_LATE_FAILURE'),false);return true;});
});

test('query_row ignores a later failure after the first valid result',async t=>{
 const f=await fixture(t),sql=f.override('project-compile-root.v1.sql',"select 'main.tex' where ?1 is not null union all select json('PRIVATE_LATE_FAILURE')");assert.equal((await repository.createRun(sql,f.db,id,'xelatex')).status,'queued');
});

for(const asset of ['project-compile-diagnostics.v1.sql','project-compile-artifacts.v1.sql'])test(asset+' refuses REAL even when mathematically integral',async t=>{
 const f=await fixture(t),run=await f.queued(),text=asset.includes('diagnostics')?"select 'warning','message',null,cast(1 as real),null where ?1 is not null":"select 'pdf',cast(1 as real),null where ?1 is not null";await assert.rejects(repository.getRun(f.override(asset,text),f.db,run.id),error=>writing(error,'Database'));
});

test('diagnostic rows fail before artifact queries execute',async t=>{const f=await fixture(t),run=await f.queued(),sql=f.override('project-compile-diagnostics.v1.sql',"select null,'message',null,null,null where ?1 is not null");await f.db.exec('drop table manuscript_compile_artifacts');await assert.rejects(repository.getRun(sql,f.db,run.id),error=>{assert.ok(writing(error,'Database'));assert.match(error.message,/index 0/);return true;});});

for(const phase of ['BEGIN','COMMIT'] as const)test(phase+' refusal retains a real database failure and original transaction cleanup',async t=>{
 const f=await fixture(t),run=await f.queued();f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:phase}]});await assert.rejects(repository.finishRun(f.sql,f.db,run.id,f.completion()),error=>writing(error,'Database'));assert.equal(f.db.inTransaction,false);assert.equal((await repository.getRun(f.sql,f.db,run.id)).status,'queued');assert.equal((await f.db.get('select count(*) as n from content_objects'))?.n,0);
});

for(const table of ['manuscript_compile_diagnostics','content_objects','manuscript_compile_artifacts'])test(table+' insertion failure rolls back the original complete SQL prefix',async t=>{
 const f=await fixture(t),run=await f.queued();await f.db.exec(`create trigger refusal before insert on ${table} begin select raise(abort,'synthetic failure');end`);await assert.rejects(repository.finishRun(f.sql,f.db,run.id,f.completion()),error=>writing(error,'Database'));assert.equal((await repository.getRun(f.sql,f.db,run.id)).status,'queued');assert.equal(f.db.inTransaction,false);assert.equal((await f.db.get('select count(*) as n from content_objects'))?.n,0);assert.equal((await f.db.get('select last_successful_compile_run_id from manuscripts'))?.last_successful_compile_run_id,null);
});

test('rollback denial retains the original database failure and leaves settlement visible to the caller guard',async t=>{
 const f=await fixture(t),run=await f.queued();await f.db.exec("create trigger refusal before insert on manuscript_compile_diagnostics begin select raise(abort,'synthetic failure');end");f.db.authorizer({default:'allow',deny:[{action:sqlite3.TRANSACTION,arg1:'ROLLBACK'}]});await assert.rejects(repository.finishRun(f.sql,f.db,run.id,f.completion()),error=>writing(error,'Database'));assert.equal(f.db.inTransaction,true);f.db.authorizer(null);await f.db.exec('ROLLBACK');assert.equal((await repository.getRun(f.sql,f.db,run.id)).status,'queued');
});

test('an error after the real COMMIT does not undo the already persisted run and artifacts',async t=>{
 const f=await fixture(t),run=await f.queued(),original=f.db.exec.bind(f.db);Object.defineProperty(f.db,'exec',{configurable:true,value:async(text:string)=>{await original(text);if(text==='COMMIT')await f.db.get('select * from missing_after_commit');}});await assert.rejects(repository.finishRun(f.sql,f.db,run.id,f.completion()),error=>writing(error,'Database'));assert.equal(f.db.inTransaction,false);assert.equal((await repository.getRun(f.sql,f.db,run.id)).status,'succeeded');assert.equal((await f.db.get('select count(*) as n from manuscript_compile_artifacts'))?.n,3);
});

for(const cause of [undefined,Symbol('unknown prepare')])test('unknown read '+String(cause)+' preserves the thrown identity and restores integer mode',async t=>{
 const f=await fixture(t);Object.defineProperty(f.db,'prepare',{value:()=>{throw cause;}});let caught=false;try{await repository.getRun(f.sql,f.db,'run');}catch(error){caught=true;assert.equal(error,cause);}assert.equal(caught,true);assert.equal(f.db.integerMode,'number');
});

test('internal failure truncates by original Unicode scalar count and leaves terminal runs unchanged',async t=>{const f=await fixture(t),run=await f.queued(),text='🧪'.repeat(3999)+'中EXCESS';await repository.failInternal(f.sql,f.db,run.id,text);assert.equal((await repository.getRun(f.sql,f.db,run.id)).rawOutput,'🧪'.repeat(3999)+'中');await repository.failInternal(f.sql,f.db,run.id,'replacement');assert.equal((await repository.getRun(f.sql,f.db,run.id)).rawOutput,'🧪'.repeat(3999)+'中');});

for(const [asset,text]of [['project-compile-diagnostics.v1.sql',"select 'warning','message',null,CAST(1 AS REAL),null where ?1 is not null"],['project-compile-artifacts.v1.sql',"select 'pdf',CAST(1 AS REAL),null where ?1 is not null"]] as const)test(asset+' rejects REAL despite its integral numeric value',async t=>{const f=await fixture(t),run=await f.queued();await assert.rejects(repository.getRun(f.override(asset,text),f.db,run.id),error=>writing(error,'Database'));});

for(const cause of [undefined,Symbol('unknown write')])test('unknown write '+String(cause)+' preserves identity without database recasting',async t=>{const f=await fixture(t),run=await f.queued();Object.defineProperty(f.db,'run',{value:()=>{throw cause;}});let caught=false;try{await repository.markRunning(f.sql,f.db,run.id);}catch(error){caught=true;assert.equal(error,cause);}assert.equal(caught,true);});

test('known finalize failure follows original ignored Statement Drop result',async t=>{
 const f=await fixture(t),run=await f.queued(),prepare=f.db.prepare.bind(f.db);Object.defineProperty(f.db,'prepare',{value:async(text:string)=>{const statement=await prepare(text),finalize=statement.finalize.bind(statement);Object.defineProperty(statement,'finalize',{value:async()=>{await finalize();await f.db.exec('select * from missing_finalize');}});return statement;}});assert.equal((await repository.getRun(f.sql,f.db,run.id)).id,run.id);assert.equal(f.db.integerMode,'number');
});

test('unknown finalize unwind preserves identity and restores integer mode',async t=>{
 const f=await fixture(t),run=await f.queued(),prepare=f.db.prepare.bind(f.db),cause=Symbol('finalize unwind');Object.defineProperty(f.db,'prepare',{value:async(text:string)=>{const statement=await prepare(text),finalize=statement.finalize.bind(statement);Object.defineProperty(statement,'finalize',{value:async()=>{await finalize();throw cause;}});return statement;}});await assert.rejects(repository.getRun(f.sql,f.db,run.id),error=>error===cause);assert.equal(f.db.integerMode,'number');
});

test('queued record remains committed when the original post-insert readback fails',async t=>{const f=await fixture(t),sql=f.override('project-compile-get.v1.sql','select * from missing_readback where id=?1');await assert.rejects(repository.createRun(sql,f.db,id,'xelatex'),error=>writing(error,'Database'));assert.equal((await f.db.get('select count(*) as n from manuscript_compile_runs'))?.n,1);assert.equal(f.db.inTransaction,false);});

test('u64 byte counts retain original signed SQL cast and schema rejection instead of rounding',async t=>{const f=await fixture(t),run=await f.queued();await assert.rejects(repository.finishRun(f.sql,f.db,run.id,f.completion({pdf:{sha256:'overflow',objectRelativePath:'overflow.pdf',byteSize:1n<<63n}})),error=>writing(error,'Database'));assert.equal((await repository.getRun(f.sql,f.db,run.id)).status,'queued');assert.equal((await f.db.get('select count(*) as n from content_objects'))?.n,0);});

test('completion with no diagnostics or artifacts retains original zero-row UPDATE behavior',async t=>{const f=await fixture(t);await repository.finishRun(f.sql,f.db,'missing',f.completion({diagnostics:[],pdf:null,log:null,synctex:null}));assert.equal(f.db.inTransaction,false);assert.equal((await f.db.get('select count(*) as n from manuscript_compile_runs'))?.n,0);});
