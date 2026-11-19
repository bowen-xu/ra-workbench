import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdir,mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {Domain} from '../../src/runtime-plugins/writing-projects/compile/domain.mts';
import {AgentCompileSource} from '../../src/runtime-plugins/writing-projects/compile/workspace.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import * as query from '../../src/runtime-plugins/writing-projects/compile/query.mts';
import * as synctex from '../../src/runtime-plugins/writing-projects/compile/synctex.mts';
import {detect} from '../../src/runtime-plugins/writing-projects/compile/read.mts';
import {Sql} from '../../src/runtime-plugins/writing-projects/compile/resources.mts';
import {WritingError} from '../../src/agent/writing-error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {InputSerde,DecisionSerde,type Input as ProjectInput} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {Input,Decision,CompileRun,LatexToolchainInfo} from '@research-assistant/workbench-backend-sdk/writing-compile';
const key='synthetic-compile-package';
function wire<Value>(codec:Serde<Value>,value:unknown):Value{return codec.decode(encodeJsonValue(writeShape(codec.shape,value)));}
const run:CompileRun={id:'run',manuscriptId:'manuscript',engine:'xelatex',status:'succeeded',rawOutput:'original output',exitCode:0,startedAt:null,finishedAt:null,diagnostics:[{severity:'warning',message:'original diagnostic',file:null,line:9007199254740993n,column:null}],artifacts:[{kind:'pdf',byteSize:9007199254740995n,contentHash:'original hash'}]};
function fixture(){
 const inputs:ProjectInput[]=[];let selected:(input:Input)=>Decision|Promise<Decision>=()=>({kind:'accepted'}),released=0,acquired=0;
 const operation={[Symbol.dispose](){released++;}};
 const service={async projectDecision(selectedKey:string,raw:ProjectInput){assert.equal(selectedKey,key);const input=wire(InputSerde,raw);inputs.push(input);assert.equal(input.kind,'compile');if(input.kind!=='compile')throw new Error('wrong outer protocol');const decision=wire(DecisionSerde,{kind:'compile',decision:await selected(input.input)});return {instanceId:'compile-instance',requestId:'compile-request-'+inputs.length,output:{decision}};},async projectOperation(selectedKey:string){assert.equal(selectedKey,key);acquired++;return operation;}};
 const value:unknown=Reflect.construct(Binding,[service,{},key]);assert.ok(value instanceof Binding);const domain=new Domain(value);
 return {domain,binding:value,inputs,setDecision(value:typeof selected){selected=value;},get released(){return released;},get acquired(){return acquired;}};
}
function native(error:unknown,code:string):error is NativeHostError{assert.ok(error instanceof NativeHostError);assert.equal(error.code,code);return true;}
async function physical(t:TestContext){
 const parent=path.resolve('.tmp/tests/writing-compile-protocol');await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'case-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const snapshot=path.join(root,'snapshot'),output=path.join(root,'output');await mkdir(snapshot);await mkdir(output);await writeFile(path.join(snapshot,'main.tex'),'synthetic source');await writeFile(path.join(root,'outside.tex'),'outside source');
 // A finite external-tool port written in TypeScript; no TeX executable is inspected or launched.
 const executable=path.join(root,'synthetic-synctex.mts');await writeFile(executable,'#!'+process.execPath+'\nprocess.stdout.write(process.argv[2]==="view"?"original forward output":"original inverse output");\n',{mode:0o700});
 const toolchain:LatexToolchainInfo={available:true,tools:[{name:'latexmk',available:true,path:executable,version:'synthetic'},{name:'synctex',available:true,path:executable,version:'synthetic'}],supportedEngines:['xelatex'],checkedAt:'original-time'};
 const toolchainJson=JSON.stringify(toolchain),request={runtimeHome:root,toolchainJson,snapshot,outputDirectory:output,pdf:path.join(output,'main.pdf')};
 return {root,snapshot,output,executable,toolchain,request};
}

test('projectRun uses the original phase inside the original compile envelope and retains exact values',async()=>{
 const f=fixture();f.setDecision(input=>{assert.equal(input.phase,'projectRun');if(input.phase!=='projectRun')throw new Error('wrong phase');assert.deepEqual(input.run,run);return {kind:'run',run:input.run};});assert.deepEqual(await f.domain.run(run),run);assert.equal(f.inputs.length,1);
});

for(const [reason,code]of [['invalidPath','invalid_input'],['synctexNoResult','synctex_no_result'],['invalidEngine','invalid_engine'],['toolchainUnavailable','toolchain_unavailable']] as const)test('compile rejection '+reason+' retains the original code and Native identity',async()=>{
 const f=fixture();f.setDecision(()=>({kind:'rejected',reason}));await assert.rejects(f.domain.run(run),error=>{assert.ok(native(error,code));assert.equal(error.instanceId,'compile-instance');assert.equal(error.requestId,'compile-request-1');return true;});
});

test('unexpected projectRun decision keeps the original mismatch identity',async()=>{const f=fixture();await assert.rejects(f.domain.run(run),error=>{assert.ok(native(error,'plugin_host_response_mismatch'));assert.equal(error.requestId,'compile-request-1');return true;});});

for(const cause of [undefined,Symbol('compile unwind'),new Error('unknown failure')])test('unknown compile cause '+String(cause)+' is never recast through a fake WritingError',()=>{
 const f=fixture();let caught=false;try{f.domain.error(cause);}catch(error){caught=true;assert.equal(error,cause);}assert.equal(caught,true);
});

for(const kind of ['QueryWorker','Database'] as const)test('known storage '+kind+' retains its original category',()=>{
 const f=fixture(),cause=new StorageError(kind,'safe original cause'),error=f.domain.error(cause);assert.ok(native(error,kind==='QueryWorker'?'db_query_worker_failed':'storage_error'));assert.match(error.message,/safe original cause/);assert.equal(error.requestId,null);
});

test('known TextFileError follows the original writing conversion before Native projection',async()=>{
 const f=fixture();await f.domain.call({phase:'validateEngine',engine:'xelatex'});const error=f.domain.error(new TextFileError('FileConflict'));assert.ok(native(error,'file_conflict'));assert.equal(error.requestId,'compile-request-1');
});

test('real SQLite errors keep safe database classification and the latest Native request',async t=>{
 const f=fixture(),db=await sqlite3.open(':memory:');t.after(()=>db.close());await f.domain.call({phase:'validateEngine',engine:'xelatex'});let cause:unknown;try{await db.get('select * from PRIVATE_MISSING_TABLE');}catch(error){cause=error;}const error=f.domain.error(cause);assert.ok(native(error,'storage_error'));assert.equal(error.saveDatabaseError?.phase,'compile');assert.equal(error.message.includes('PRIVATE_MISSING_TABLE'),false);assert.equal(error.requestId,'compile-request-1');
});

test('toolchain read acquisition failure retains original storage failure instead of calling a missing factory',async()=>{
 const f=fixture(),cause=new StorageError('QueryWorker','safe original read failure');await assert.rejects(Reflect.apply(detect,undefined,[{async connection(){throw cause;}},f.domain]),error=>native(error,'db_query_worker_failed'));assert.equal(f.inputs.length,0);
});

test('formal forward validation retains the original run identity and scoped path rejection before SQL',async()=>{
 const f=fixture(),sql:unknown=Reflect.construct(Sql,[[]]);assert.ok(sql instanceof Sql);await assert.rejects(Reflect.apply(synctex.forward,undefined,[{},f.domain,sql,'original-run','../outside.tex',1,2]),error=>native(error,'invalid_input'));assert.deepEqual(f.inputs,[{kind:'compile',input:{phase:'validateForward',runId:'original-run',relativePath:'../outside.tex',line:1}}]);
});

test('formal inverse preserves signed zero and IEEE NaN bits before database access',async()=>{
 const f=fixture(),sql:unknown=Reflect.construct(Sql,[[]]);assert.ok(sql instanceof Sql);const cause=new StorageError('Database','safe acquisition');await assert.rejects(Reflect.apply(synctex.inverse,undefined,[{async connection(){throw cause;}},f.domain,sql,'original-run',3,-0,NaN]),error=>native(error,'storage_error'));assert.deepEqual(f.inputs,[{kind:'compile',input:{phase:'validateInverse',runId:'original-run',page:3,xBits:0x8000000000000000n,yBits:synctex.floatBits(NaN)}}]);
});

test('forward output uses actual process IO and preserves the original raw bytes in the phase request',async t=>{
 const f=fixture(),p=await physical(t);f.setDecision(input=>{assert.equal(input.phase,'forwardOutput');if(input.phase!=='forwardOutput')throw new Error('wrong phase');assert.equal(input.rawOutput,'original forward output');return {kind:'forwardLocations',locations:[{page:2,xBits:synctex.floatBits(-0),yBits:synctex.floatBits(123.5),widthBits:synctex.floatBits(12.25),heightBits:synctex.floatBits(4.75)}]};});assert.deepEqual(await query.forward(f.domain,p.request,'main.tex',5,6),[{page:2,x:-0,y:123.5,width:12.25,height:4.75}]);
});

test('inverse candidates are resolved by the real scoped IO before the original second phase',async t=>{
 const f=fixture(),p=await physical(t);f.setDecision(input=>{if(input.phase==='inverseCandidates'){assert.equal(input.rawOutput,'original inverse output');return {kind:'inverseCandidates',candidates:{items:[{input:'main.tex',line:4,column:0},{input:'../outside.tex',line:9,column:2}],generatedInput:true}};}assert.equal(input.phase,'inverseResolved');if(input.phase!=='inverseResolved')throw new Error('wrong phase');assert.deepEqual(input.locations,[{relativePath:'main.tex',line:4,column:null}]);assert.equal(input.invalidInput,true);assert.equal(input.generatedInput,true);return {kind:'inverseLocations',locations:input.locations};});assert.deepEqual(await query.inverse(f.domain,p.request,2,3.25,4.5),[{relativePath:'main.tex',line:4,column:null}]);
});

test('a missing forward source retains the original file error before process or Native dispatch',async t=>{
 const f=fixture(),p=await physical(t);await assert.rejects(query.forward(f.domain,p.request,'missing.tex',1,1),error=>native(error,'not_found'));assert.equal(f.inputs.length,0);
});

test('unexpected filesystem resolution errors preserve their original Node identity',async t=>{
 const f=fixture(),p=await physical(t);f.setDecision(()=>({kind:'inverseCandidates',candidates:{items:[{input:'missing.tex',line:4,column:1}],generatedInput:false}}));await assert.rejects(query.inverse(f.domain,p.request,1,0,0),error=>{assert.ok(error instanceof Error);assert.ok('code' in error&&error.code==='ENOENT');assert.equal(error instanceof NativeHostError,false);return true;});
});

test('Agent workspace forwards the original phase, null run ID, line and IEEE coordinates',async t=>{
 const f=fixture(),p=await physical(t);f.setDecision(input=>{if(input.phase==='validateForward'||input.phase==='validateInverse'){assert.equal(input.runId,null);return {kind:'accepted'};}if(input.phase==='forwardOutput')return {kind:'forwardLocations',locations:[]};if(input.phase==='inverseCandidates')return {kind:'inverseCandidates',candidates:{items:[],generatedInput:false}};if(input.phase==='inverseResolved')return {kind:'inverseLocations',locations:[]};throw new Error('unexpected phase');});await using source=await AgentCompileSource.new(f.binding);assert.deepEqual(await source.forward(p.request,'main.tex',1,0),[]);assert.deepEqual(await source.inverse(p.request,2,-0,3.5),[]);assert.equal(f.acquired,1);
});

test('Agent workspace recipe and diagnostics use original phase order, options and exact diagnostic values',async t=>{
 const f=fixture(),p=await physical(t),request={rootPath:'main.tex',engine:'xelatex',draft:true,stopOnFirstError:false,fromScratch:true,outputDirectory:p.output};f.setDecision(input=>{if(input.phase==='validateToolchain'){assert.deepEqual(input.toolchain,p.toolchain);return {kind:'accepted'};}if(input.phase==='engineArgument')return {kind:'engineArgument',argument:'xelatex'};if(input.phase==='flags'){assert.deepEqual(input.options,{draft:true,stopOnFirstError:false,fromScratch:true});return {kind:'flags',flags:['draftGraphics','fromScratch']};}if(input.phase==='diagnostics'){assert.equal(input.rawOutput,'original log');return {kind:'diagnostics',items:run.diagnostics};}throw new Error('unexpected phase');});const source=await AgentCompileSource.new(f.binding);try{const recipe=await source.recipe(p.toolchain,request);assert.equal(recipe.program,await realpath(p.executable));assert.equal(recipe.arguments[1],'-xelatex');assert.ok(recipe.arguments.includes('-gg'));assert.equal(recipe.arguments.at(-1),'main.tex');assert.deepEqual(await source.diagnostics('original log'),run.diagnostics);assert.deepEqual(f.inputs.map(input=>input.kind==='compile'?input.input.phase:input.kind),['validateToolchain','engineArgument','flags','diagnostics']);}finally{await source[Symbol.asyncDispose]();}assert.equal(f.released,1);
});

for(const [label,bits,expected]of [['subnormal',1n,Number.MIN_VALUE],['infinity',0x7ff0000000000000n,Infinity],['NaN',0x7ff8000000000001n,NaN]] as const)test('forward result converts original '+label+' IEEE bits to public PDF coordinates',async t=>{
 const f=fixture(),p=await physical(t);f.setDecision(()=>({kind:'forwardLocations',locations:[{page:1,xBits:bits,yBits:0n,widthBits:0n,heightBits:0n}]}));assert.deepEqual(await query.forward(f.domain,p.request,'main.tex',1,0),[{page:1,x:expected,y:0,width:0,height:0}]);
});
