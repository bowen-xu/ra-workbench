import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentModelPreparationError} from '../../src/agent/model.mts';
import {preparedForPreview,resolverForPreview} from '../../src/ai/agent-configuration/preview.mts';
import {AiCommandError,AiError} from '../../src/ai/error.mts';
import {WordExplanationManager,explainDictionaryWord,followUpDictionaryWord,type WordFollowUpRequest} from '../../src/ai/word-explanation.mts';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {callOnce} from '../../src/ai/bounded-text-once.mts';
import {input} from '../../src/ai/word-explanation.mts';
import {tableExists,migrationChecksum} from '../../src/storage/integrity.mts';
import {applyMigration} from '../../src/storage/migration-execution.mts';
import {StorageError} from '../../src/storage/error.mts';
import {fixture} from './attachment-pdf-execution-fixture.mts';

const model={providerId:'openai',modelId:'gpt-5.6-terra',revision:'synthetic-word-v1'},account=randomUUID();
const request=Object.freeze({word:'work',before:'In this ',after:', we study vision.'});
const explanation={translation:'本研究',explanation:'指本文的研究工作。'};
async function setup(t:TestContext,respond:(request:Request)=>Promise<Response>){
  const f=await fixture(t);let calls=0,preparations=0;
  const prepared=await preparedForPreview(model,null,null,{vision:false,tools:false,parallelTools:false,reasoningEfforts:[]},{respond:async request=>{calls++;return respond(request);}},account);
  const models=resolverForPreview(f.store,async(host,selection)=>{preparations++;assert.equal(host,'Reading');assert.equal(selection,null);return prepared;});
  return {...f,prepared,models,calls:()=>calls,preparations:()=>preparations};
}
function response(content:string):Response{
  const frames=[{type:'response.created',response:{id:'synthetic-response'}},{type:'response.output_item.added',item:{type:'message',id:'synthetic-message',role:'assistant',phase:'final_answer',content:[]}},{type:'response.output_text.delta',item_id:'synthetic-message',delta:content},{type:'response.output_item.done',item:{type:'message',id:'synthetic-message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:content}]}},{type:'response.completed',response:{id:'synthetic-response',end_turn:true}}];
  return new Response(frames.map(frame=>`data: ${JSON.stringify(frame)}\n\n`).join(''),{status:200,headers:{'content-type':'text/event-stream'}});
}
function commandCode(code:string){return (cause:unknown)=>cause instanceof AiCommandError&&cause.code()===code;}

test('word explanation and local follow-up unwrap the actual single response and retain model identity',async t=>{
  let replies=0;const bodies:JsonValue[]=[];const f=await setup(t,async sent=>{bodies.push(decodeJsonValue(new Uint8Array(await sent.arrayBuffer())));return response(JSON.stringify(replies++===0?explanation:{text:'这里的 work 是研究工作。'}));}),manager=new WordExplanationManager();
  const value=await explainDictionaryWord(f.models,manager,randomUUID(),request);assert.deepEqual(value,{...explanation,providerId:model.providerId,modelId:model.modelId,modelRevision:model.revision});assert.equal(manager.active.size,0);
  const followRequest:WordFollowUpRequest=Object.freeze({context:request,explanation,messages:Object.freeze([{role:'user' as const,text:'为什么不是劳动？'}])});const follow=await followUpDictionaryWord(f.models,manager,randomUUID(),followRequest);assert.deepEqual(follow,{text:'这里的 work 是研究工作。',providerId:model.providerId,modelId:model.modelId,modelRevision:model.revision});assert.equal(f.calls(),2);assert.equal(f.preparations(),2);assert.equal(manager.active.size,0);for(const body of bodies){assert.ok(isJsonObject(body));assert.deepEqual(body.tools,[]);assert.equal(body.max_output_tokens,undefined);}
});
for(const raw of ['null','[]','{"translation":"译义"}','{"translation":"译义","explanation":"说明","tool":"forbidden"}'])test(`invalid single-response content is rejected without replay: ${raw}`,async t=>{
  const f=await setup(t,async()=>response(raw)),manager=new WordExplanationManager();await assert.rejects(explainDictionaryWord(f.models,manager,randomUUID(),request),commandCode('invalid_response'));assert.equal(f.calls(),1);assert.equal(manager.active.size,0);
});
test('provider HTTP failure retains its status and does not retry or leak a request owner',async t=>{
  const f=await setup(t,async()=>new Response('synthetic response body must stay private',{status:429})),manager=new WordExplanationManager();
  await assert.rejects(explainDictionaryWord(f.models,manager,randomUUID(),request),cause=>{assert.ok(cause instanceof AiCommandError);assert.equal(cause.code(),'rate_limited');assert.match(cause.message,/429/u);assert.doesNotMatch(cause.message,/response body must stay private/u);return true;});assert.equal(f.calls(),1);assert.equal(manager.active.size,0);
});
test('cancellation before admission does not prepare or call the model',async t=>{
  const f=await setup(t,async()=>assert.fail('must not send')),manager=new WordExplanationManager(),id=randomUUID();await manager.cancel(id);await assert.rejects(explainDictionaryWord(f.models,manager,id,request),commandCode('canceled'));assert.equal(f.preparations(),0);assert.equal(f.calls(),0);assert.equal(manager.active.size,0);
});
test('in-flight cancellation drains the owned provider request before removing the word request',async t=>{
  const entered=Promise.withResolvers<void>();let providerSettled=false;
  const f=await setup(t,sent=>new Promise<Response>((_resolve,reject)=>{const abort=()=>{providerSettled=true;reject(new DOMException('synthetic canceled request','AbortError'));};sent.signal.addEventListener('abort',abort,{once:true});entered.resolve();if(sent.signal.aborted)abort();})),manager=new WordExplanationManager(),id=randomUUID();
  const pending=explainDictionaryWord(f.models,manager,id,request);const rejected=assert.rejects(pending,commandCode('canceled'));await entered.promise;assert.equal(manager.active.size,1);await manager.cancel(id);await rejected;assert.equal(providerSettled,true);assert.equal(manager.active.size,0);assert.equal(f.calls(),1);
});
test('pre-canceled bounded transport returns the original cancellation instead of an Outcome object',async t=>{
  const f=await setup(t,async()=>assert.fail('must not send')),signal=new CancellationSignal();await signal.cancel();await assert.rejects(callOnce(f.prepared,input(request),signal),cause=>cause instanceof AiError&&cause.code()==='canceled');assert.equal(f.calls(),0);
});
for(const kind of ['Credentials','Settings'] as const)test(`model preparation preserves original ${kind} classification and owner cleanup`,async t=>{
  const f=await setup(t,async()=>assert.fail('must not send')),manager=new WordExplanationManager();t.mock.method(f.models,'prepare',async()=>{throw new AgentModelPreparationError(kind);});await assert.rejects(explainDictionaryWord(f.models,manager,randomUUID(),request),commandCode(kind==='Credentials'?'credential_missing':'invalid_input'));assert.equal(f.calls(),0);assert.equal(manager.active.size,0);
});
for(const mode of ['mixed','bigint'] as const)test(`migration replay validates recorded checksums with SQLite ${mode} integer results`,async t=>{
  const f=await fixture(t);f.db.configure('integerMode',mode);await f.db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL);CREATE TABLE migration_checksums(version INTEGER PRIMARY KEY,sha256 TEXT NOT NULL,recorded_at TEXT NOT NULL);');
  const sql='CREATE TABLE bounded_reading_fixture(id TEXT PRIMARY KEY,body TEXT);';await applyMigration(f.db,9000,sql);assert.equal(await tableExists(f.db,'bounded_reading_fixture'),true);assert.equal(await tableExists(f.db,'missing_reading_fixture'),false);await f.db.run("INSERT INTO bounded_reading_fixture VALUES('original','keep')");await applyMigration(f.db,9000,sql);assert.equal((await f.db.get("SELECT body FROM bounded_reading_fixture WHERE id='original'"))?.body,'keep');assert.equal((await f.db.get('SELECT sha256 FROM migration_checksums WHERE version=9000'))?.sha256,migrationChecksum(sql));
  await f.db.run("UPDATE migration_checksums SET sha256='synthetic mismatch' WHERE version=9000");await assert.rejects(applyMigration(f.db,9000,sql),cause=>cause instanceof StorageError&&cause.kind==='MigrationIntegrity');assert.equal((await f.db.get('SELECT sha256 FROM migration_checksums WHERE version=9000'))?.sha256,'synthetic mismatch');assert.equal(f.db.integerMode,mode);
});
