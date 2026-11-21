import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import {RunError} from '@research-assistant/agent-core/runner';
import {NativeFixture} from '../original/agent/model-transport-original/native-fixture.mts';
import {Fixture as LeaseFixture,manifest,input} from '../original/agent/workspace/lease-fixture.mts';
import {borrowMutable} from '../original/agent/model-contracts-original/fixture.mts';
import {OriginalCompileWorkspaceTools} from '../original/agent/writing-submission-original/tools-compile-workspace-test-hooks-original.mts';
import type {CompiledOutput} from '../../src/agent/writing-submission/tools/compile-workspace.mts';
import {Compiler} from '../../src/agent/writing-submission/tools/compile-workspace/compiler.mts';
import {Host} from '../../src/agent/writing-submission/tools/shell.mts';
import {ProcessRegistry,type ProcessOutcome} from '../../src/agent/process.mts';
import type {WritingWorkspaceCompileSource} from '../../src/agent/workspace-compile.mts';
import type {Binding} from '../../src/agent/repository/execution-workspaces.mts';

class BoundCompiler extends OriginalCompileWorkspaceTools {
  static create(fixture:NativeFixture,record:SubmissionRecord,scope:WorkspaceIdentity,source:WritingWorkspaceCompileSource):BoundCompiler {
    const manuscript=randomUUID(),binding:Binding={conversation_id:record.conversation_id,request_id:record.request_id,
      turn_id:record.turn_id,context_snapshot_id:record.context_snapshot_id,manuscript_id:manuscript,
      lease_id:scope.lease_id,manifest_hash:'a'.repeat(64)},registry=new ProcessRegistry();
    return new BoundCompiler(fixture.app,record,binding,new Host(fixture.app,binding,record,registry),
      {conversation_id:record.conversation_id,request_id:record.request_id,manuscript_id:manuscript},
      record.context_snapshot_id,scope,binding.manifest_hash,registry,source,null);
  }
  async detect(){return this.detectedToolchain(await Compiler.select(this));}
  finish(output:CompiledOutput){return this.finishCompiledOutput(output);}
}
function source(detected:()=>void):WritingWorkspaceCompileSource {
  return {async detect(_root,_home){detected();return {available:false,tools:[],supportedEngines:['pdflatex'],checkedAt:'synthetic-detection'};},
    recipe(){throw new RunError('ToolUnavailable');},diagnostics(){return[];}};
}

test('original compile clones isolate frozen values while retaining the same process and work-copy owners',async t=>{
  const fixture=await NativeFixture.create(t),record=await fixture.record('frozen compile input'),scope=manifest().identity;
  let calls=0;
  const compiler=BoundCompiler.create(fixture,record,scope,source(()=>{calls++;}));
  assert.equal((await compiler.detect()).checkedAt,'synthetic-detection');assert.equal(calls,1);
  compiler.toolchain={available:true,tools:[{name:'latexmk',available:true,path:'/synthetic/latexmk',version:'fixture'}],supportedEngines:['pdflatex'],checkedAt:'frozen'};
  const detected=await compiler.detect();assert.equal(calls,1);borrowMutable(detected.tools).splice(0);assert.equal(compiler.toolchain.tools.length,1);
  const callback=()=>undefined;compiler.beforeOutput=callback;
  const clone=compiler.clone();
  assert.notEqual(clone,compiler);assert.notEqual(clone.store,compiler.store);
  assert.equal(clone.store.sharedAgentConnection(),compiler.store.sharedAgentConnection());
  assert.equal(clone.workspace,compiler.workspace);assert.equal(clone.registry,compiler.registry);
  assert.equal(clone.beforeOutput,callback);assert.notEqual(clone.compilerSource,compiler.compilerSource);
  borrowMutable(clone.record.input).text='changed clone';borrowMutable(clone.binding).turn_id=randomUUID();
  borrowMutable(clone.scope).lease_id=randomUUID();clone.receipt.manuscript_id=randomUUID();
  assert.ok(clone.toolchain);borrowMutable(clone.toolchain.tools).splice(0);
  assert.equal(compiler.record.input.text,'frozen compile input');assert.equal(compiler.binding.turn_id,record.turn_id);
  assert.equal(compiler.scope.lease_id,scope.lease_id);assert.notEqual(clone.receipt.manuscript_id,compiler.receipt.manuscript_id);
  assert.equal(compiler.toolchain.tools.length,1);await compiler.registry.shutdown();
});

test('original post-process hook remains awaited before the same failed-result cleanup',async t=>{
  const fixture=await NativeFixture.create(t),record=await fixture.record('retained compile cleanup');
  await using files=await LeaseFixture.new();const store=await files.store(),value=manifest(),lease=files.own(await store.create(value,input()));
  const compiler=BoundCompiler.create(fixture,record,value.identity,source(()=>undefined));
  const directory=join(await lease.workingDirectory(),'.research-assistant-compile-hook');await mkdir(directory);
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;}),released=new Promise<void>(resolve=>{release=resolve;});
  compiler.beforeOutput=async()=>{await writeFile(join(directory,'hook-evidence'),'before cleanup');entered();await released;};
  const empty={head:new Uint8Array(),tail:new Uint8Array(),omittedBytes:0n},outcome:ProcessOutcome={reason:'completed',exit:{code:0,signal:null},drained:true,stdout:empty,stderr:empty,terminal:null,error:null,resourceError:null};
  const pending=compiler.finish({directory,rootPath:'main.tex',outcome,resultId:randomUUID(),lease,compiler:await Compiler.select(compiler),forgotten:new Error('original forget failure')});
  try{await started;await access(join(directory,'hook-evidence'));}finally{release();}
  await assert.rejects(pending,cause=>cause instanceof RunError&&cause.code==='EventSink');
  await assert.rejects(access(directory),cause=>typeof cause==='object'&&cause!==null&&'code'in cause&&cause.code==='ENOENT');
  assert.equal(await lease.readText('sections/main.tex'),'user buffer');await compiler.registry.shutdown();
});
