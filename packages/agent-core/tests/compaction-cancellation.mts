// Node cancellation contracts for the original CompactionStrategy Future and textual transport owner.
import assert from 'node:assert/strict';
import test from 'node:test';
import {PassThrough} from 'node:stream';
import {once} from 'node:events';
import {setImmediate as nextTurn,setTimeout as delay} from 'node:timers/promises';
import {ModelError,ModelTransport,type ModelRequest,type ModelStream,type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {RunError,type RetryWait} from '@research-assistant/agent-core/runner';
import {text_compaction} from '@research-assistant/agent-core/context';
import {TokenBudgetResetStrategy} from '@research-assistant/agent-core/context/token-budget/reset';
import {CompactionFailure,prepareCompaction,type CompactionBinding,type CompactionRequest} from '@research-assistant/agent-core/context/compaction-strategy';
const model={providerId:'test',modelId:'text',revision:null};
const id='73c2cc81-c807-43d6-8aa2-ad285ebd61f4';
const binding:CompactionBinding={model,strategy_id:'test.text',state_schema:1,kind:'text_summary'};
const source:ModelRequest={requestId:id,model,messages:[{kind:'user',content:[{kind:'text',text:'source'}],sourceItemId:null}],tools:[],maxOutputTokens:32,parallelToolCalls:false,reasoningEffort:null,capturedHistory:null};
const input=(selected:CompactionBinding):CompactionRequest=>({operation_id:id,conversation_id:id,turn_id:id,history_revision:0n,phase:'manual',binding:selected,source,max_result_bytes:4096n});
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{promise,resolve};}
const canceled=(cause:unknown)=>cause instanceof CompactionFailure&&cause.code==='Model'&&cause.modelError?.code==='Canceled';
abstract class Transport extends ModelTransport{override capabilities(){return{vision:false,tools:false,parallelTools:false,reasoningEfforts:[]};}}
test('canceled reset compaction preserves the original model cancellation class',async()=>{
 const strategy=new TokenBudgetResetStrategy(model),controller=new AbortController();controller.abort();
 await assert.rejects(prepareCompaction(strategy,input(strategy.binding()),controller.signal),canceled);
});
test('text compaction forwards cancel to a pending read and joins actual stream release',{timeout:2000},async()=>{
 const physical=new PassThrough(),closed=once(physical,'close'),cleanup=deferred<void>(),entered=deferred<void>();let released=0;
 class Stream implements ModelStream{
  async next(signal?:AbortSignal):Promise<ModelStreamEvent|null>{assert.ok(signal);const abort=()=>physical.destroy();signal.addEventListener('abort',abort,{once:true});entered.resolve();try{await closed;await cleanup.promise;throw new ModelError('Canceled');}finally{signal.removeEventListener('abort',abort);}}
  async[Symbol.asyncDispose](){physical.destroy();await closed;await cleanup.promise;released++;}
 }
 class Owner extends Transport{override async start(){return new Stream();}}
 const strategy=new text_compaction.TextCompactionStrategy(new Owner(),binding),controller=new AbortController(),result=prepareCompaction(strategy,input(binding),controller.signal);await entered.promise;controller.abort();await closed;let finished=false;void result.then(()=>{finished=true;},()=>{finished=true;});await nextTurn();assert.equal(physical.destroyed,true);assert.equal(finished,false);assert.equal(released,0);cleanup.resolve();await assert.rejects(result,canceled);assert.equal(released,1);
});
test('text compaction forwards cancel while the stream is being created',{timeout:2000},async()=>{
 const physical=new PassThrough(),closed=once(physical,'close'),cleanup=deferred<void>(),entered=deferred<void>();let released=0;
 class Owner extends Transport{
  override async start(_request:ModelRequest,signal?:AbortSignal):Promise<ModelStream>{assert.ok(signal);const abort=()=>physical.destroy();signal.addEventListener('abort',abort,{once:true});entered.resolve();try{await closed;await cleanup.promise;throw new ModelError('Canceled');}finally{signal.removeEventListener('abort',abort);released++;}}
 }
 const strategy=new text_compaction.TextCompactionStrategy(new Owner(),binding),controller=new AbortController(),result=prepareCompaction(strategy,input(binding),controller.signal);await entered.promise;controller.abort();await closed;let finished=false;void result.then(()=>{finished=true;},()=>{finished=true;});await nextTurn();assert.equal(finished,false);cleanup.resolve();await assert.rejects(result,canceled);assert.equal(released,1);
});
test('text retry wait consumes the same cancellation signal and makes no later request',{timeout:2000},async()=>{
 let requests=0;const entered=deferred<void>();
 class Owner extends Transport{override async start():Promise<ModelStream>{requests++;throw new ModelError('HttpRateLimited',429);}}
 class Wait implements RetryWait{async wait(ms:bigint,signal?:AbortSignal){assert.ok(signal);entered.resolve();try{await delay(Number(ms),undefined,{signal});}catch(cause){if(signal.aborted)throw RunError.fromModel(new ModelError('Canceled'));throw cause;}}}
 const strategy=new text_compaction.TextCompactionStrategy(new Owner(),binding).withRetryPolicy({max_attempts:2,base_delay_ms:10000n,max_delay_ms:10000n},new Wait()),controller=new AbortController(),result=prepareCompaction(strategy,input(binding),controller.signal);await entered.promise;controller.abort();await assert.rejects(result,canceled);assert.equal(requests,1);
});
