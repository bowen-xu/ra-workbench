import type {ConversationId} from '@research-assistant/agent-core/conversation';
import {NoticeChannel,NoticeError} from '../../src/agent/service-slot.mts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import type {ModelRequest,ModelResponse} from '@research-assistant/agent-core/model';
import {RunError} from '@research-assistant/agent-core/runner';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {AgentServiceError} from '../../src/agent/service.mts';
import {AgentCancellation} from '../../src/agent/cancellation.mts';
import {NativeStopRuntime} from '../../src/agent/compaction-hook-config/native/stop/runtime.mts';
import {persistFollowUp,StopPromptCommitError} from '../../src/agent/compaction-hook-config/native/stop/commit.mts';
import {NativeStopHandlers,RecordedStopRun,StopCollectedOutcome,StopRecordedError} from '../../src/agent/compaction-hook-config/native/stop.mts';
import {SqliteStopHookAudit} from '../../src/agent/repository/stop-hook-audit.mts';
import {StopTarget} from '../../src/agent/stop-hook-process.mts';
import {preview} from '../../src/agent/compaction-hook-spill.mts';
import {Fixture} from '../original/agent/hook-native-original/fixture.mts';

function feedback(){return new RecordedStopRun(randomUUID(),false,[[randomUUID(),randomUUID(),StopCollectedOutcome.into({kind:'Completed',output:{status:{kind:'blocked',feedback:'retry'},system_message:null}})]]);}
function stopped(f:Fixture){
  const handlers=new NativeStopHandlers([],'stop',StopTarget.Stop),audit=new SqliteStopHookAudit(f.store.sharedAgentConnection());
  const runtime=new NativeStopRuntime(handlers,f.sessions,audit,f.record,new AgentCancellation(),'default',StopTarget.Stop);
  const request:ModelRequest={requestId:randomUUID(),model:f.record.input.model,messages:[],tools:[],maxOutputTokens:100,parallelToolCalls:false,reasoningEffort:null,capturedHistory:null};
  const response:ModelResponse={responseId:'synthetic',actualModel:f.record.input.model,actualModelObserved:false,text:'',output:[],toolCalls:[],usage:{inputTokens:null,outputTokens:null},endTurn:null};
  return{handlers,runtime,request,response};
}
for(const original of [new Error('synthetic unexpected commit'),Object.freeze({synthetic:'unexpected commit'})])test(`feedback preserves an unexpected commit failure: ${original instanceof Error?'Error':'object'}`,async t=>{
  const f=await Fixture.create(t,true);t.mock.method(f.sessions,'commitPayload',async()=>{throw original;});
  await assert.rejects(persistFollowUp(f.sessions,f.record,feedback()),cause=>cause===original);
});
test('known feedback rejection retains the service failure, invocation, item and source-bearing payload',async t=>{
  const f=await Fixture.create(t,true),result=feedback(),original=new AgentServiceError('Unavailable');let captured:EventPayload|undefined;
  t.mock.method(f.sessions,'commitPayload',async(_conversation:ConversationId,_request:string,payload:EventPayload)=>{captured=payload;throw original;});
  await assert.rejects(persistFollowUp(f.sessions,f.record,result),cause=>{assert.ok(cause instanceof StopPromptCommitError);assert.equal(cause.kind,'Commit');assert.equal(cause.original,original);assert.equal(cause.invocation_id,result.invocation_id);assert.ok(captured?.type==='itemAccepted');assert.equal(cause.item_id,captured.itemId);assert.ok(captured.kind.type==='hookPrompt');assert.equal(captured.kind.invocationId,result.invocation_id);const resolution=result.resolution();assert.ok(resolution.kind==='FollowUp');assert.deepEqual(captured.kind.fragments,resolution.parts.map(part=>({runId:part.run_id,inputText:part.input_text})));return true;});
});
test('feedback commit forwards the owning cancellation signal to the durable service',async t=>{
  const f=await Fixture.create(t,true),controller=new AbortController();let received:AbortSignal|undefined;
  t.mock.method(f.sessions,'commitPayload',async (_conversation:ConversationId,_request:string,_payload:EventPayload,signal?:AbortSignal)=>{received=signal;throw new AgentServiceError('Unavailable');});
  await assert.rejects(persistFollowUp(f.sessions,f.record,feedback(),controller.signal),cause=>cause instanceof StopPromptCommitError&&cause.kind==='Commit');
  assert.equal(received,controller.signal);
});
test('Stop dispatch keeps unknown exceptions outside the closed native/runner diagnostic variants',async t=>{
  const f=await Fixture.create(t,true),value=stopped(f),original=Object.freeze({synthetic:'unexpected dispatch'});
  t.mock.method(value.handlers,'runRecorded',async()=>{throw original;});
  await assert.rejects(value.runtime.run(f.record.turn_id,value.request,value.response,false),cause=>cause===original);
});
test('Stop storage failure retains safe SQLite code and all original operation identities',async t=>{
  const f=await Fixture.create(t,true),value=stopped(f),invocation=randomUUID(),original=Object.assign(new Error('SYNTHETIC_PRIVATE_SQL'),{errno:2067});
  t.mock.method(value.handlers,'runRecorded',async()=>{throw new StopRecordedError('Storage',invocation,original);});
  await assert.rejects(value.runtime.run(f.record.turn_id,value.request,value.response,false),cause=>{assert.ok(cause instanceof RunError);assert.equal(cause.code,'EventSinkDiagnostic');assert.ok(cause.diagnostic);assert.deepEqual(cause.diagnostic.toValue(),{code:'stop_hook_failure',phase:'audit',safeCause:'storage_failure',conversationId:f.record.conversation_id,turnId:f.record.turn_id,requestId:f.record.request_id,operationId:invocation,sqliteExtendedCode:2067n});assert.doesNotMatch(cause.message,/SYNTHETIC_PRIVATE_SQL/u);return true;});
});
test('spilled Unicode output respects each byte budget while retaining a complete artifact locator',()=>{
  const text='α🙂汉字'.repeat(100),locator='hook-artifact://synthetic-resource';
  for(const budget of [256n,257n,258n,259n]){const value=preview(text,locator,budget);assert.equal(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(value)),value);assert.ok(BigInt(Buffer.byteLength(value))<=budget);assert.ok(value.includes('hook output truncated'));assert.ok(value.endsWith(locator));assert.doesNotMatch(value,/\ufffd/u);}
});

test('blocking and nonblocking notices share the same lag, drain and closed observations',async()=>{
  const channel=new NoticeChannel<number>(2);using first=channel.subscribe(),second=channel.subscribe();assert.equal(channel.receiverCount(),2);
  assert.throws(()=>first.tryRecv(),cause=>cause instanceof NoticeError&&cause.kind==='Empty');
  channel.send(1);channel.send(2);channel.send(3);
  assert.throws(()=>first.tryRecv(),cause=>cause instanceof NoticeError&&cause.kind==='Lagged'&&cause.skipped===1);
  assert.equal(first.tryRecv(),2);assert.equal(await first.recv(),3);
  channel.send(4);channel.close();assert.equal(first.tryRecv(),4);assert.throws(()=>first.tryRecv(),cause=>cause instanceof NoticeError&&cause.kind==='Closed');
  assert.throws(()=>second.tryRecv(),cause=>cause instanceof NoticeError&&cause.kind==='Lagged'&&cause.skipped===2);assert.equal(second.tryRecv(),3);assert.equal(await second.recv(),4);await assert.rejects(second.recv(),cause=>cause instanceof NoticeError&&cause.kind==='Closed');
});

test('disposing a notice receiver drains its real pending wait and releases exactly its own subscription',async()=>{
  const channel=new NoticeChannel<number>(2),receiver=channel.subscribe();assert.equal(channel.receiverCount(),1);const pending=receiver.recv();const rejected=assert.rejects(pending,cause=>cause instanceof NoticeError&&cause.kind==='Closed');receiver[Symbol.dispose]();await rejected;assert.equal(channel.receiverCount(),0);receiver[Symbol.dispose]();assert.equal(channel.receiverCount(),0);assert.throws(()=>receiver.tryRecv(),cause=>cause instanceof NoticeError&&cause.kind==='Closed');
});
